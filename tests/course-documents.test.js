import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { openCourseDocuments } from '../server/course-documents.js';
import { openStudyHost } from '../server/study-host.js';
import { createServer } from '../server/index.js';
import { runToolTurn } from '../server/tool-harness.js';
import { createChatTools } from '../server/tools/chat-tools.js';

const fixtures = new URL('./fixtures/course-documents/', import.meta.url);
const fixture = (name) => readFile(new URL(name, fixtures));
test('deleting a source during a decision invalidates it and retries at the original wake', async (t) => {
  let now = Date.now(),
    started,
    finish;
  const entered = new Promise((resolve) => (started = resolve));
  const gate = new Promise((resolve) => (finish = resolve));
  const attempts = [];
  const host = await openStudyHost({
    dir: await directory(t),
    now: () => now,
    plan: async (agreement) => {
      attempts.push(agreement.source?.documentId);
      if (attempts.length === 1) {
        started();
        await gate;
      }
      return {
        mode: 'local',
        action: 'invite',
        text: agreement.source ? '旧出处里的秘密' : '新的通用邀请',
      };
    },
  });
  t.after(() => host.stop());
  const note = await host.documents.add('中文课件.docx', await fixture('recursion.docx'));
  await host.create({
    goal: '五分钟复习',
    timeZone: 'Asia/Shanghai',
    wakeAt: new Date(now + 1000).toISOString(),
    source: { documentId: note.id, index: 3 },
  });
  now += 1000;
  const old = host.tick();
  await entered;
  await host.removeDocument(note.id);
  finish();
  await old;
  await host.tick();
  assert.deepEqual(attempts, [note.id, undefined]);
  const texts = host.snapshot().messages.map((m) => m.text);
  assert.ok(texts.includes('新的通用邀请'));
  assert.ok(!texts.includes('旧出处里的秘密'));
});
async function directory(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'course-docs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('PDF page locations and Chinese text persist; pages without text remain readable', async (t) => {
  const dir = await directory(t);
  const docs = await openCourseDocuments({ dir });
  const bytes = await fixture('recursion.pdf');
  const pdf = await docs.add('递归.pdf', bytes);
  assert.equal(pdf.unitCount, 2);
  assert.equal(docs.read(pdf.id, 2).label, '第 2 页');
  assert.match(docs.read(pdf.id, 2).text, /递归的终止条件/);
  assert.deepEqual(
    docs.search('终止条件', pdf.id).map((r) => r.index),
    [2],
  );
  assert.deepEqual(docs.download(pdf.id).bytes, bytes);
  assert.equal((await docs.add(pdf.name, bytes)).id, pdf.id);
  assert.equal((await openCourseDocuments({ dir })).get(pdf.id).units.length, 2);
  const scanned = await docs.add('图片.pdf', await fixture('empty.pdf'));
  assert.equal(docs.read(scanned.id, 1).text, '');
  assert.equal(docs.get(scanned.id).units[0].hasText, false);
  assert.equal(docs.list().length, 2);
});
test('Word paragraph numbers include empty paragraphs; slides follow presentation order', async (t) => {
  const docs = await openCourseDocuments({ dir: await directory(t) });
  const doc = await docs.add('讲义.docx', await fixture('recursion.docx'));
  assert.equal(doc.unitCount, 3);
  assert.equal(docs.read(doc.id, 2).text, '');
  assert.equal(docs.read(doc.id, 3).label, '递归基础 · 第 3 段');
  assert.match(docs.read(doc.id, 3).text, /缩小问题/);
  assert.deepEqual(
    docs.search('缩小问题', doc.id).map((u) => u.index),
    [3],
  );
  const answer = await runToolTurn({
    input: '请读第 3 段',
    env: {},
    documents: docs,
    documentIds: [doc.id],
  });
  assert.match(answer.text, /缩小问题/);
  assert.deepEqual(answer.sources, [
    { documentId: doc.id, index: 3, name: doc.name, label: '递归基础 · 第 3 段' },
  ]);
  const slides = await docs.add('课件.pptx', await fixture('recursion.pptx'));
  assert.equal(docs.read(slides.id, 1).text, '第一张的递归定义');
  assert.equal(docs.read(slides.id, 2).text, '第二张的边界条件');
  assert.equal(docs.read(slides.id, 2).label, '第 2 张幻灯片');
  await assert.rejects(
    docs.add('错误.docx', await fixture('recursion.pptx')),
    (e) => e.status === 422,
  );
  assert.throws(
    () => docs.read(slides.id, 0),
    (e) => e.status === 400,
  );
});
test('Word retains opening order across nested paragraphs and empty first paragraphs', async (t) => {
  const docs = await openCourseDocuments({ dir: await directory(t) });
  const doc = await docs.add('含文本框的讲义.docx', await fixture('nested.docx'));
  const outline = docs.get(doc.id);
  assert.equal(outline.firstReadableIndex, 2);
  assert.deepEqual(
    outline.units.map((u) => [u.index, u.label, u.hasText]),
    [
      [1, '第 1 段', false],
      [2, '第 2 段', true],
      [3, '第 3 段', true],
      [4, '第 4 段', true],
    ],
  );
  assert.deepEqual(
    outline.units.map((u) => docs.read(doc.id, u.index).text),
    ['', '外层结尾', '文本框', '末段'],
  );
  const empty = await fixture('blank.docx');
  const blank = await docs.add('空白.docx', empty);
  assert.ok(docs.get(blank.id).units.every((unit) => !unit.hasText));
  const tooMany = await fixture('paragraph-limit.docx');
  await assert.rejects(
    docs.add('超长.docx', tooMany),
    (e) => e.status === 413 && /5000/.test(e.message),
  );
  assert.equal(docs.list().length, 2);
});
test('one document read covers all extracted Word paragraphs with their original locations', async (t) => {
  const docs = await openCourseDocuments({ dir: await directory(t) });
  const doc = await docs.add('讲义.docx', await fixture('nested.docx'));
  const tool = createChatTools(docs, [doc.id]).find((tool) => tool.name === 'document_read');
  const result = tool.run({ documentId: doc.id });
  assert.match(result.text, /全部可提取正文/);
  for (const text of ['外层结尾', '文本框', '末段']) assert.ok(result.text.includes(text));
  assert.deepEqual(
    result.sources.map((source) => source.index),
    [2, 3, 4],
  );
  assert.throws(() => tool.run({ documentId: 'not-attached' }), /请先/);
  assert.throws(() => tool.run({ documentId: doc.id, offset: 20 }), /编号/);
});

test('large document reads label excerpts and show material from the beginning, middle and end', () => {
  const text = '开场依据' + '前'.repeat(5000) + '中央论点' + '后'.repeat(5000) + '结尾限制';
  const unit = { index: 9, label: '第 9 页', text };
  const doc = { name: '研究.pdf', units: [unit] };
  const docs = { get: () => doc };
  const tool = createChatTools(docs, ['mine']).find((tool) => tool.name === 'document_read');
  const result = tool.run({ documentId: 'mine' });
  assert.ok(result.text.length <= 5000);
  assert.match(result.text, /节选/);
  for (const phrase of ['开场依据', '中央论点', '结尾限制'])
    assert.ok(result.text.includes(phrase));
  assert.deepEqual(result.sources, [
    { documentId: 'mine', name: doc.name, index: 9, label: '第 9 页' },
  ]);
  doc.units = Array.from({ length: 151 }, (_, i) => ({
    index: i + 1,
    label: `第 ${i + 1} 页`,
    text: `出处${i + 1}。` + '正文'.repeat(220),
  }));
  const sampled = tool.run({ documentId: 'mine' });
  assert.ok(sampled.text.length <= 5000);
  assert.match(sampled.text, /节选/);
  assert.match(sampled.text, /出处1。/);
  assert.match(sampled.text, /出处151。/);
  assert.ok(sampled.sources.some(({ index }) => index > 40 && index < 110));
  for (const source of sampled.sources) assert.ok(sampled.text.includes(`出处${source.index}。`));
});
test('repeated Word chapter labels do not displace the document body', () => {
  const units = Array.from({ length: 94 }, (_, i) => ({
    index: i + 1,
    label: '关于把每一处证据正确带回原文位置的很长章节标题（试读） · 第 ' + (i + 1) + ' 段',
    text: '独立段落' + i + '：' + '这一段的实质内容。'.repeat(3),
  }));
  const tool = createChatTools({ get: () => ({ name: '方案.docx', kind: 'docx', units }) }, [
    'mine',
  ]).find((t) => t.name === 'document_read');
  const out = tool.run({ documentId: 'mine' });
  assert.match(out.text, /全部可提取正文/);
  assert.ok(out.text.length <= 5000);
  for (const u of units) assert.ok(out.text.includes(u.text));
  for (const source of out.sources) assert.equal(source.label, units[source.index - 1].label);
});
test('a long table or many short paragraphs preserve neighboring rows across the available excerpt budget', () => {
  const units = Array.from({ length: 500 }, (_, i) => ({
    index: i + 1,
    label: '审查细则 · 第 ' + (i + 1) + ' 段',
    text: '表格行 ' + (i + 1) + ' 对应的测量值为 ' + i * 3 + '。',
  }));
  const tool = createChatTools({ get: () => ({ name: '明细.docx', kind: 'docx', units }) }, [
    'mine',
  ]).find((t) => t.name === 'document_read');
  const sample = tool.run({ documentId: 'mine' });
  assert.match(sample.text, /节选/);
  assert.ok(sample.text.length > 4000 && sample.text.length <= 5000);
  const included = units.filter((u) => sample.text.includes(u.text));
  assert.ok(included.length > 100);
  assert.ok(included.some((u, i) => i > 1 && included[i - 2].index === u.index - 2));
  assert.ok(included.some((u) => u.index === 1));
  assert.ok(included.some((u) => u.index === 500));
  assert.ok(included.some((u) => u.index > 225 && u.index < 275));
});
test('HTTP upload/download requires the right workspace; deletion revokes an agreement source without dropping its scheduled wake', async (t) => {
  let now = Date.now();
  const decisions = [];
  const a = await openStudyHost({
    dir: await directory(t),
    now: () => now,
    plan: async (agreement) => {
      decisions.push(agreement);
      return { action: 'invite', mode: 'local', text: '学习时间到了' };
    },
  });
  const b = await openStudyHost({ dir: await directory(t) });
  const review = {
    origin: new URL('https://review.example'),
    session: (cookie) => (cookie === 'a' ? { host: a } : cookie === 'b' ? { host: b } : null),
  };
  const server = createServer({}, null, review);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await a.stop();
    await b.stop();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/companion/documents';
  // node:http allows the same Host header as the HTTPS reverse proxy.
  const { request } = await import('node:http');
  function call(
    url,
    { method = 'GET', cookie = '', data, origin = 'https://review.example', contentLength } = {},
  ) {
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method,
          headers: {
            Host: 'review.example',
            origin,
            cookie,
            'Content-Type': 'application/octet-stream',
            ...(contentLength !== undefined ? { 'Content-Length': contentLength } : {}),
          },
        },
        (res) => {
          const parts = [];
          res.on('data', (c) => parts.push(c));
          res.on('end', () =>
            resolve({ code: res.statusCode, raw: Buffer.concat(parts), headers: res.headers }),
          );
        },
      );
      req.on('error', reject);
      req.end(data);
    });
  }
  // The two-slide deck embeds a 2048 × 2048 PNG. Gzip keeps the tracked fixture small.
  const bytes = gunzipSync(await fixture('lecture-image.pptx.gz'));
  assert.ok(bytes.length > 12 * 1024 * 1024);
  assert.equal((await call(base)).code, 401);
  const tooLarge = await call(base + '?name=oversized.pptx', {
    method: 'POST',
    cookie: 'a',
    contentLength: 50 * 1024 * 1024 + 1,
  });
  assert.equal(tooLarge.code, 413);
  assert.match(JSON.parse(tooLarge.raw).error, /50 MiB/);
  const uploaded = await call(base + '?name=slides.pptx', {
    method: 'POST',
    data: bytes,
    cookie: 'a',
  });
  assert.equal(uploaded.code, 201);
  const { id } = JSON.parse(uploaded.raw);
  const url = base + '?id=' + id;
  assert.equal(
    JSON.parse((await call(url + '&unit=2', { cookie: 'a' })).raw).text,
    '第二张的边界条件',
  );
  assert.equal((await call(url + '&unit=1', { cookie: 'b' })).code, 404);
  assert.equal((await call(url + '&download=1', { cookie: 'b' })).code, 404);
  const original = await call(url + '&download=1', { cookie: 'a' });
  assert.deepEqual(original.raw, bytes);
  assert.match(original.headers['content-disposition'], /^attachment;/);
  await assert.rejects(b.chat({ text: '这份课件', documentIds: [id] }), (e) => e.status === 404);
  const wake = now + 60_000;
  await a.create({
    goal: '读递归',
    wakeAt: new Date(wake).toISOString(),
    timeZone: 'Asia/Shanghai',
    source: { documentId: id, index: 1 },
  });
  assert.equal(a.snapshot().agreement.source.label, '第 1 张幻灯片');
  assert.equal(
    (await call(url, { method: 'DELETE', cookie: 'a', origin: 'https://other.example' })).code,
    403,
  );
  assert.equal((await call(url, { method: 'DELETE', cookie: 'a' })).code, 200);
  assert.equal((await call(url, { cookie: 'a' })).code, 404);
  assert.equal(a.snapshot().agreement.source, undefined);
  now = wake;
  await a.tick();
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].source, undefined);
});
