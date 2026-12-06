import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { modelConfigured, reply } from './coach.js';
import { describeModel } from './model-profiles.js';
import { searchZhihu } from './zhihu-search.js';
import { openStudyHost } from './study-host.js';
import { createTelegramChannel } from './study-telegram.js';
import { openReview } from './review.js';
import { documentSizeError, maxDocumentBytes } from '../public/js/document-limits.js';
import { documentPreviewAsset } from './document-preview-assets.js';

const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.zip': 'application/zip',
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const send = (res, status, data) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
};

async function streamChat(res, companion, data) {
  let lastStage;
  const write = (event) => {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) {
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
    }
    res.write(JSON.stringify(event) + '\n');
  };
  try {
    const thread = await companion.chat(data, (stage) => {
      if (
        stage === lastStage ||
        !['accepted', 'reading', 'searching', 'thinking', 'composing', 'continuing'].includes(stage)
      )
        return;
      lastStage = stage;
      write({ type: 'status', stage });
    });
    write({ type: 'done', thread });
  } catch (error) {
    if (!res.headersSent) throw error;
    write({
      type: 'error',
      status: error.status || 500,
      error: error.status ? error.message : '这次回复未能完成，请重试。',
    });
  }
  if (!res.destroyed) res.end();
}

async function readJson(req, limit = 32768) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw fail(415, '请发送 JSON。');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw fail(413, '消息太长。');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw fail(400, '消息格式有误。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(400, '消息格式有误。');
  return data;
}

async function readDocument(req, contentLength) {
  const body = contentLength > 0 ? Buffer.allocUnsafe(contentLength) : null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (size + chunk.length > maxDocumentBytes) {
      req.resume();
      throw fail(413, documentSizeError());
    }
    if (body) chunk.copy(body, size);
    else chunks.push(chunk);
    size += chunk.length;
  }
  return body ? body.subarray(0, size) : Buffer.concat(chunks, size);
}

async function readContext(req) {
  const data = await readJson(req);
  if (typeof data.input !== 'string' || !data.input.trim() || data.input.length > 600)
    throw fail(400, '请输入 1 至 600 字。');
  const short = (value) => (typeof value === 'string' ? value.slice(0, 600) : '');
  return {
    input: data.input.trim(),
    goal: short(data.goal),
    lastNote: short(data.lastNote),
    history: (Array.isArray(data.history) ? data.history : [])
      .slice(-8)
      .filter((m) => m && ['user', 'assistant'].includes(m.role) && typeof m.text === 'string')
      .map((m) => ({ role: m.role, text: short(m.text) })),
  };
}

function requireLocalWorkspace(req) {
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
  if (!loopback || !localHost || req.headers.forwarded || req.headers['x-forwarded-for'])
    throw fail(403, '此学习桌仅供本机或私有 SSH 转发使用。');
}

export function createServer(env = process.env, personalHost = null, review = null) {
  let active = 0;
  let uploads = 0;
  let modelCalls = [];
  return http.createServer(async (req, res) => {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      let pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname === '/healthz' && req.method === 'GET') return send(res, 200, { ready: true });
      let companion = personalHost;
      if (review && req.headers.host !== review.origin.host) throw fail(403, '体验地址不匹配。');
      if (pathname === '/api/obsidian/pair' || pathname === '/api/obsidian/sync') {
        if (!review) requireLocalWorkspace(req);
        const pairing = pathname.endsWith('/pair');
        if (req.method !== 'POST' && (pairing || req.method !== 'GET'))
          throw fail(405, '请求方法无效。');
        const payload = pairing ? await readJson(req, 2048) : null;
        const credential = pairing
          ? payload.code
          : /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1];
        const store = review ? review.obsidianFor(credential) : personalHost?.obsidian;
        if (!store || !store.owns(credential))
          throw fail(401, '文件夹连接无效，请在看山重新配对。');
        if (pairing) return send(res, 200, store.pair(payload));
        const cursor = store.cursor(credential);
        if (req.method === 'GET') return send(res, 200, cursor);
        return send(res, 200, store.sync(credential, await readJson(req, 800 * 1024)));
      }
      if (review) {
        if (req.method === 'POST' && req.headers.origin !== review.origin.origin)
          throw fail(403, '请从评委体验页提交。');
        const session = review.session(req.headers.cookie);
        if (pathname === '/api/review/login' && req.method === 'POST') {
          const { code } = await readJson(req);
          const token = review.login(code);
          if (!token) throw fail(401, '体验码无效，请使用参赛材料里的测试账号。');
          res.setHeader(
            'Set-Cookie',
            'review=' +
              token +
              '; Path=/; SameSite=Strict; HttpOnly; Max-Age=2592000' +
              (review.origin.protocol === 'https:' ? '; Secure' : ''),
          );
          return send(res, 200, { ok: true });
        }
        if (pathname === '/') pathname = session ? '/companion.html' : '/review.html';
        if (pathname === '/companion.html' && !session) {
          res.writeHead(302, { Location: '/review.html', 'Cache-Control': 'no-store' });
          return res.end();
        }
        if (pathname.startsWith('/api/companion/') || pathname === '/api/review/phone') {
          if (!session) throw fail(401, '请先输入评委体验码。');
          companion = session.host;
        }
        if (pathname === '/api/review/phone') {
          if (req.method === 'POST') {
            const data = await readJson(req);
            if (data.subscription === null) await session.unbind(data.endpoint);
            else await session.bind(data.subscription);
          } else if (req.method !== 'GET') throw fail(405, '请求方法无效。');
          return send(res, 200, session.pushInfo());
        }
        if (pathname === '/api/chat' || pathname === '/index.html')
          throw fail(404, '请使用评委学习桌。');
      }
      if (pathname.startsWith('/api/companion/')) {
        if (!review) requireLocalWorkspace(req);
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
          throw fail(403, '请求来源无效。');
        if (!companion) throw fail(503, '督学工作区尚未启动。');
        if (pathname === '/api/companion/zhihu/search') {
          if (req.method !== 'POST') throw fail(405, '请求方法无效。');
          if (!req.headers.origin) throw fail(403, '请从当前学习工作区搜索。');
          const { query } = await readJson(req, 2048);
          return send(res, 200, { items: await searchZhihu(query, env.ZHIHU_ACCESS_SECRET) });
        }
        if (pathname === '/api/companion/documents') {
          const query = new URL(req.url, 'http://localhost').searchParams;
          const docs = companion.documents;
          const id = query.get('id');
          if (req.method === 'POST' && query.get('ocr') === '1') {
            if (!req.headers.origin) throw fail(403, '请从当前工作区识别扫描页。');
            return send(res, 200, await docs.recognize(id, Number(query.get('unit'))));
          }
          if (req.method === 'DELETE') {
            if (!req.headers.origin || (review && req.headers.origin !== review.origin.origin))
              throw fail(403, '请从当前工作区删除课件。');
            return send(res, 200, await companion.removeDocument(id));
          }
          if (req.method === 'GET') {
            if (!id) return send(res, 200, { documents: docs.list() });
            if (query.get('download') === '1') {
              const { name, bytes } = docs.download(id);
              res.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': 'application/octet-stream',
                'Content-Disposition':
                  "attachment; filename*=UTF-8''" +
                  encodeURIComponent(name).replace(
                    /['()*]/g,
                    (ch) => '%' + ch.charCodeAt(0).toString(16),
                  ),
              });
              return res.end(bytes);
            }
            return send(
              res,
              200,
              query.has('unit')
                ? docs.read(id, Number(query.get('unit')), { includeOcr: true })
                : docs.get(id),
            );
          }
          if (req.method !== 'POST') throw fail(405, '请求方法无效。');
          if (
            ![
              'application/octet-stream',
              'application/pdf',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            ].includes(req.headers['content-type']?.split(';')[0])
          )
            throw fail(415, '请直接上传 PDF、DOCX 或 PPTX 文件。');
          const contentLength = Number(req.headers['content-length']);
          if (contentLength > maxDocumentBytes) {
            res.setHeader('Connection', 'close');
            throw fail(413, documentSizeError(contentLength));
          }
          if (uploads >= 2) throw fail(429, '正在解析其他课件，请稍后重试。');
          uploads++;
          try {
            const bytes = await readDocument(req, contentLength);
            return send(res, 201, await docs.add(query.get('name'), bytes));
          } finally {
            uploads--;
          }
        }
        if (pathname === '/api/companion/obsidian' && req.method === 'GET') {
          const relativePath = new URL(req.url, 'http://localhost').searchParams.get('path');
          return send(
            res,
            200,
            relativePath === null
              ? companion.obsidian.status()
              : companion.obsidian.read(relativePath),
          );
        }
        if (pathname === '/api/companion/memory' && req.method === 'GET')
          return send(res, 200, { items: companion.memory.list() });
        if (pathname === '/api/companion/projects' && req.method === 'GET')
          return send(res, 200, companion.projects());
        if (pathname === '/api/companion/notebooks' && req.method === 'GET') {
          const id = new URL(req.url, 'http://localhost').searchParams.get('id');
          return send(res, 200, id === null ? companion.notebooks() : companion.notebook(id));
        }
        if (pathname === '/api/companion/skills' && req.method === 'GET')
          return send(res, 200, companion.skills());
        if (pathname === '/api/companion/lessons' && req.method === 'GET') {
          const id = new URL(req.url, 'http://localhost').searchParams.get('id');
          return send(
            res,
            200,
            id === null ? await companion.lessons.list() : await companion.lessons.get(id),
          );
        }
        if (pathname === '/api/companion/time' && req.method === 'GET')
          return send(res, 200, companion.studyTime());
        if (pathname === '/api/companion/annotations' && req.method === 'GET') {
          const params = new URL(req.url, 'http://localhost').searchParams;
          const chatId = params.get('chatId');
          const documentId = params.get('documentId');
          if (documentId !== null && chatId !== null) throw fail(400, '一次只能选择一处原文。');
          if (documentId !== null && !params.has('unit'))
            return send(res, 200, { units: companion.annotations.documentUnits(documentId) });
          const target =
            documentId !== null ? { documentId, unit: Number(params.get('unit')) } : { chatId };
          return send(res, 200, { annotations: companion.annotations.list(target) });
        }
        if (pathname === '/api/companion/models') {
          if (req.method === 'GET') return send(res, 200, companion.models.list());
          if (req.method !== 'POST') throw fail(405, '请求方法无效。');
          if (!req.headers.origin) throw fail(403, '请从当前工作区配置模型。');
          return send(res, 200, await companion.models.change(await readJson(req, 8192)));
        }
        if (pathname === '/api/companion/chats' && req.method === 'GET') {
          const status = companion.models?.status() ?? describeModel(env);
          return send(res, 200, {
            threads: companion.chats(),
            model: status.configured,
            deepThinkingAvailable: status.deepThinkingAvailable,
            modelStatus: status,
          });
        }
        if (pathname === '/api/companion/state' && req.method === 'GET')
          return send(res, 200, { ...companion.snapshot(), reviewMode: !!review });
        if (req.method !== 'POST') throw fail(405, '请求方法无效。');
        const data = await readJson(
          req,
          pathname === '/api/companion/notebooks' ? 384 * 1024 : 96 * 1024,
        );
        switch (pathname) {
          case '/api/companion/annotations':
            return send(res, 200, await companion.annotations.ask(data));
          case '/api/companion/teaching-reflection': {
            const { item } = companion.memory.apply({
              action: 'add',
              kind: 'preference',
              source: 'reflection',
              text: data.text,
              requestId: data.requestId,
            });
            return send(res, 200, { item });
          }
          case '/api/companion/memory': {
            const { action, id, revision, text, kind, topic, requestId } = data;
            companion.memory.apply({
              action,
              id,
              revision,
              text,
              kind,
              topic,
              requestId,
              source: 'manual',
            });
            return send(res, 200, { items: companion.memory.list() });
          }
          case '/api/companion/obsidian':
            return send(res, 200, companion.obsidian.manage(data));
          case '/api/companion/notebooks/coach':
            return send(res, 200, await companion.coachNotebook(data));
          case '/api/companion/notebooks':
            return send(
              res,
              data.action === 'create' ? 201 : 200,
              await companion.changeNotebook(data),
            );
          case '/api/companion/projects':
            return send(res, 200, await companion.changeProjects(data));
          case '/api/companion/skills':
            return send(res, 200, await companion.changeSkills(data));
          case '/api/companion/lessons':
            return send(res, 201, await companion.lessons.start(data));
          case '/api/companion/lessons/next':
            return send(res, 200, await companion.lessons.next(data));
          case '/api/companion/lessons/tutor':
            return send(res, 200, await companion.lessons.tutor(data));
          case '/api/companion/lessons/finish':
            return send(res, 200, await companion.lessons.finish(data));
          case '/api/companion/time':
            return send(res, 200, await companion.changeStudyTime(data));
          case '/api/companion/chats':
            if (
              req.headers.accept?.split(',').some((type) => type.trim() === 'application/x-ndjson')
            )
              return await streamChat(res, companion, data);
            return send(res, 200, await companion.chat(data));
          case '/api/companion/agreements':
            return send(res, 201, await companion.create(data));
          case '/api/companion/reply':
            return send(res, 200, await companion.receive(data.text));
          case '/api/companion/writing':
            return send(res, 200, await companion.write(data));
          case '/api/companion/reschedule':
            return send(res, 200, await companion.reschedule(data.wakeAt));
          case '/api/companion/pause':
            return send(res, 200, await companion.pause());
          default:
            throw fail(404, '页面不存在。');
        }
      }
      if (pathname === '/api/status' && req.method === 'GET')
        return send(res, 200, {
          mode: modelConfigured(env) ? 'model' : 'local',
          studyAgent: 'opendot-pi-durable',
        });
      if (pathname === '/api/chat' && req.method === 'POST') {
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
          throw fail(403, '请求来源无效。');
        const context = await readContext(req);
        if (modelConfigured(env)) {
          modelCalls = modelCalls.filter((t) => Date.now() - t < 60_000);
          if (active >= 4 || modelCalls.length >= 30)
            throw fail(429, '同桌正在处理其他消息，请稍后重试。');
          modelCalls.push(Date.now());
        }
        active++;
        try {
          return send(res, 200, await reply(context, env));
        } finally {
          active--;
        }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, '请求方法无效。');
      const previewAsset = documentPreviewAsset(pathname);
      if (previewAsset) {
        const bytes = await readFile(previewAsset.file);
        res.writeHead(200, { 'Content-Type': previewAsset.type, 'Cache-Control': 'no-cache' });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }
      if (pathname === '/document-preview.html') {
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src blob: data:; media-src blob: data:; font-src blob: data:; frame-src 'none'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
        );
      }
      const name =
        pathname === '/' ? (personalHost ? 'companion.html' : 'index.html') : pathname.slice(1);
      const pluginDownload = name === 'downloads/kanshan-folder-sync.zip';
      if (
        !pluginDownload &&
        name !== 'document-preview.html' &&
        !/^(index\.html|companion\.html|review\.html|study-sw\.js|study\.webmanifest|style\.css|css\/[a-z-]+\.css|js\/[a-z-]+\.js|assets\/[a-z-]+\.(png|svg))$/.test(
          name,
        )
      )
        throw fail(404, '页面不存在。');
      const file = await readFile(path.join(publicRoot, name));
      res.writeHead(200, {
        'Cache-Control': 'no-cache',
        ...(pluginDownload
          ? { 'Content-Disposition': 'attachment; filename="kanshan-folder-sync.zip"' }
          : {}),
        'Content-Type':
          types[path.extname(name)] +
          (name.endsWith('.png') || pluginDownload ? '' : '; charset=utf-8'),
      });
      res.end(req.method === 'HEAD' ? undefined : file);
    } catch (error) {
      send(res, error.status || (error.code === 'ENOENT' ? 404 : 500), {
        error: error.status ? error.message : '资源暂时不可用。',
      });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  const railway = Boolean(process.env.RAILWAY_ENVIRONMENT_ID);
  const host = process.env.HOST || (railway ? '0.0.0.0' : '127.0.0.1');
  if (railway && !process.env.REVIEW_ORIGIN && process.env.RAILWAY_PUBLIC_DOMAIN)
    process.env.REVIEW_ORIGIN = 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN;
  if (
    railway &&
    (!process.env.REVIEW_CODES ||
      !process.env.REVIEW_ORIGIN ||
      !process.env.RAILWAY_VOLUME_MOUNT_PATH)
  )
    throw new Error('Railway 工作区需要公网域名、持久卷和 REVIEW_CODES。');
  const root = fileURLToPath(new URL('../.runtime/companion/', import.meta.url));
  const review =
    process.env.REVIEW_ORIGIN || process.env.REVIEW_CODES
      ? await openReview({
          dir:
            process.env.REVIEW_DATA_DIR ||
            process.env.RAILWAY_VOLUME_MOUNT_PATH ||
            path.join(root, '..', 'review'),
          env: process.env,
        })
      : null;
  const companion = review
    ? null
    : await openStudyHost({
        dir: process.env.STUDY_DATA_DIR || root,
        env: process.env,
      });
  let telegram;
  if (!review && (process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_CHAT_ID)) {
    telegram = createTelegramChannel({
      token: process.env.TELEGRAM_BOT_TOKEN,
      chatId: process.env.TELEGRAM_CHAT_ID,
      onReply: ({ id, text }) => companion.receive(text, id),
      readOffset: companion.readOffset,
      saveOffset: companion.saveOffset,
      onError: (err) => console.error(err.message),
    });
    companion.setChannel(telegram);
  }
  const server = createServer(process.env, companion, review);
  server.listen(port, host, () => {
    (review || companion).start();
    telegram?.start();
    console.log(
      '看山同桌已启动 ' +
        (review?.origin.origin || 'http://' + host + ':' + server.address().port) +
        (review ? '/review.html' : '/companion.html'),
    );
  });
  async function stop() {
    await telegram?.stop();
    await (review || companion).stop();
    server.close();
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
