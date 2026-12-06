import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import webpush from 'web-push';
import { openStudyHost } from './study-host.js';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });

function subscriptionFor(value) {
  let url;
  try {
    url = new URL(value?.endpoint);
  } catch {
    throw fail(400, '通知订阅地址无效。');
  }
  const supported =
    /^(fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/i;
  if (
    url.protocol !== 'https:' ||
    !supported.test(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    url.href.length > 4096
  )
    throw fail(400, '此浏览器的推送服务尚未支持。');
  const keys = value?.keys;
  if (!/^[\w-]{87}={0,2}$/.test(keys?.p256dh || '') || !/^[\w-]{22}={0,2}$/.test(keys?.auth || ''))
    throw fail(400, '请使用浏览器生成的通知订阅。');
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export async function openReview({
  env,
  dir,
  sendPush = webpush.sendNotification.bind(webpush),
  now = Date.now,
}) {
  const origin = new URL(env.REVIEW_ORIGIN);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (
    (!local && origin.protocol !== 'https:') ||
    !['https:', 'http:'].includes(origin.protocol) ||
    origin.origin !== env.REVIEW_ORIGIN
  )
    throw new Error('REVIEW_ORIGIN 须为完整 HTTPS 源，本机可用 HTTP，请勿添加路径。');
  const codes = [
    ...new Set(
      (env.REVIEW_CODES || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
  if (!codes.length || codes.some((v) => v.length < 16 || v.length > 128))
    throw new Error('请设置 REVIEW_CODES，每个测试账号使用独立的至少 16 位体验码。');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keyFile = path.join(dir, 'push-keys.json');
  try {
    await writeFile(keyFile, JSON.stringify(webpush.generateVAPIDKeys()), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const keys = JSON.parse(await readFile(keyFile, 'utf8'));
  const sessions = new Map();
  const logins = new Map();
  const owners = new Map();
  let bindings = Promise.resolve();
  for (const code of codes) {
    const subdir = path.join(dir, digest('workspace:' + code));
    const host = await openStudyHost({ dir: subdir, now, env });
    const file = path.join(subdir, 'device.json');
    let subscription = null;
    try {
      subscription = JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (subscription) owners.set(subscription.endpoint, subdir);
    function save(value, expected) {
      const work = bindings.then(async () => {
        if (expected && subscription?.endpoint !== expected) return;
        if (value && owners.has(value.endpoint) && owners.get(value.endpoint) !== subdir)
          throw fail(409, '这台设备已关联其他体验码，请先在原账号关闭通知。');
        await writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
        await rename(file + '.tmp', file);
        if (subscription) owners.delete(subscription.endpoint);
        subscription = value;
        if (value) owners.set(value.endpoint, subdir);
        host.setChannel(value ? channel : null);
      });
      bindings = work.catch(() => {});
      return work;
    }
    const channel = {
      type: 'webpush',
      async send(text, exercise, source, annotationAgreementId) {
        const target = subscription;
        if (!target) return { accepted: false };
        try {
          await sendPush(
            target,
            JSON.stringify({
              title: '看山同桌',
              body: text.slice(0, 400),
              ...(exercise ? { exercise } : {}),
              ...(annotationAgreementId ? { agreementId: annotationAgreementId } : {}),
              ...(source ? { source: { documentId: source.documentId, index: source.index } } : {}),
            }),
            {
              TTL: 300,
              timeout: 10000,
              vapidDetails: { ...keys, subject: env.REVIEW_CONTACT || origin.origin },
            },
          );
          return { accepted: true };
        } catch (err) {
          if (err.statusCode === 404 || err.statusCode === 410) await save(null, target.endpoint);
          return { accepted: false };
        }
      },
    };
    if (subscription) host.setChannel(channel);
    const token = digest('session:' + code);
    sessions.set(token, {
      host,
      pushInfo: () => ({
        key: keys.publicKey,
        subscribed: !!subscription,
        device: subscription ? digest(subscription.endpoint) : null,
      }),
      bind: (value) => save(subscriptionFor(value)),
      unbind: (endpoint) => {
        if (typeof endpoint !== 'string' || !endpoint) throw fail(400, '请选择已订阅的设备。');
        return save(null, endpoint);
      },
    });
    logins.set(digest(code), token);
  }
  return {
    origin,
    local,
    login(code) {
      return typeof code === 'string' && logins.get(digest(code));
    },
    session(cookie = '') {
      return sessions.get(/(?:^|;\s*)review=([a-f\d]{64})(?:;|$)/.exec(cookie)?.[1]);
    },
    obsidianFor(credential) {
      for (const { host } of sessions.values()) {
        if (host.obsidian.owns(credential)) return host.obsidian;
      }
    },
    start() {
      for (const { host } of sessions.values()) host.start();
    },
    async stop() {
      await Promise.all([...sessions.values()].map(({ host }) => host.stop()));
    },
  };
}
