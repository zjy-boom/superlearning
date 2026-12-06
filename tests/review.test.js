import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import test from 'node:test';
import { openReview } from '../server/review.js';
import { createServer } from '../server/index.js';

const codes = ['review-one-sample-code', 'review-two-sample-code'];
const env = { REVIEW_CODES: codes.join(','), REVIEW_ORIGIN: 'https://judge.example.test' };

async function directory(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'review-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('judge sign-in protects the study API behind HTTPS and isolates the two accounts', async (t) => {
  const review = await openReview({ dir: await directory(t), env });
  const server = createServer({}, null, review);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await review.stop();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (route, data, cookie, origin = env.REVIEW_ORIGIN) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        base + route,
        {
          method: data ? 'POST' : 'GET',
          headers: {
            Host: 'judge.example.test',
            origin,
            'Content-Type': 'application/json',
            ...(cookie ? { cookie } : {}),
          },
        },
        (res) => {
          const parts = [];
          res.on('data', (part) => parts.push(part));
          res.on('end', () =>
            resolve(
              new Response(Buffer.concat(parts), { status: res.statusCode, headers: res.headers }),
            ),
          );
        },
      );
      req.on('error', reject);
      req.end(data && JSON.stringify(data));
    });
  assert.equal((await call('/api/companion/state')).status, 401);
  assert.equal((await call('/companion.html')).status, 302);
  assert.equal(
    (await call('/api/review/login', { code: codes[0] }, null, 'https://other.example')).status,
    403,
  );
  const login = async (code) => {
    const response = await call('/api/review/login', { code });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    return cookie.split(';')[0];
  };
  const first = await login(codes[0]);
  const second = await login(codes[1]);
  const zhihu = '/api/companion/zhihu/search';
  assert.equal((await call(zhihu, { query: '链式法则' })).status, 401);
  assert.equal(
    (await call(zhihu, { query: '链式法则' }, first, 'https://other.example')).status,
    403,
  );
  assert.equal((await call(zhihu, { query: '链式法则' }, first)).status, 503);
  const chat = await (await call('/api/companion/chats', { text: '示例' }, first)).json();
  const annotationRoute = '/api/companion/annotations?chatId=' + encodeURIComponent(chat.id);
  assert.equal((await call(annotationRoute)).status, 401);
  assert.equal((await call(annotationRoute, null, second)).status, 404);
  assert.deepEqual(await (await call(annotationRoute, null, first)).json(), { annotations: [] });
  assert.equal(
    (
      await call(
        '/api/companion/annotations',
        { chatId: chat.id, requestId: 'other-user', question: '什么意思？' },
        second,
      )
    ).status,
    404,
  );
  const memory = '/api/companion/memory';
  assert.equal((await call(memory)).status, 401);
  const added = await call(
    memory,
    {
      action: 'add',
      requestId: 'review-add',
      kind: 'progress',
      topic: '线代',
      text: '停在特征向量',
      source: 'chat',
    },
    first,
  );
  assert.equal(added.status, 200);
  const [fact] = (await added.json()).items;
  assert.equal(fact.source, 'manual');
  assert.deepEqual(await (await call(memory, null, second)).json(), { items: [] });
  const forget = {
    action: 'forget',
    id: fact.id,
    revision: fact.revision,
    requestId: 'review-forget',
  };
  assert.equal((await call(memory, forget, second)).status, 404);
  assert.deepEqual(await (await call(memory, forget, first)).json(), { items: [] });
  assert.equal(
    (
      await call(
        '/api/companion/agreements',
        { goal: '数学第一题', wakeAt: Date.now() + 60000 },
        first,
      )
    ).status,
    201,
  );
  assert.equal((await (await call('/api/companion/state', null, second)).json()).agreement, null);
  for (const route of ['/study-sw.js', '/study.webmanifest', '/review.html', '/js/phone.js'])
    assert.equal((await call(route)).status, 200);
});

test('background wake dispatches once to the bound device, respects offline progress, restores binding', async (t) => {
  const dir = await directory(t);
  let time = Date.now();
  const sent = [];
  const options = {
    dir,
    env,
    now: () => time,
    sendPush: async (sub, body) => sent.push([sub.endpoint, JSON.parse(body)]),
  };
  let review = await openReview(options);
  t.after(() => review.stop());
  const first = review.session('review=' + review.login(codes[0]));
  const second = review.session('review=' + review.login(codes[1]));
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const sub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/example',
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  };
  assert.throws(
    () => first.bind({ ...sub, endpoint: 'https://unrelated.example/test' }),
    /推送服务/,
  );
  await first.bind(sub);
  await assert.rejects(second.bind(sub), /其他体验码/);
  await first.host.create({
    goal: '写开场白',
    wakeAt: time + 1000,
    maxFollowUps: 1,
    followUpMinutes: 1,
  });
  time += 1100;
  await first.host.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].title, '看山同桌');
  assert.equal(first.host.snapshot().channel.type, 'webpush');
  await first.host.receive('下午在纸上写了半页');
  await review.stop();
  review = await openReview(options);
  const restored = review.session('review=' + review.login(codes[0]));
  time += 65000;
  await restored.host.tick();
  assert.equal(sent.length, 1);
  assert.equal(restored.pushInfo().subscribed, true);
  await restored.unbind(sub.endpoint);
  assert.equal(restored.host.snapshot().channel.type, 'desk');
});

test('scheduled web push keeps the original private exercise, answering that exercise cancels the follow-up', async (t) => {
  let time = Date.now();
  const sent = [];
  const options = {
    dir: await directory(t),
    env,
    now: () => time,
    sendPush: async (_device, payload) => sent.push(JSON.parse(payload)),
  };
  let review = await openReview(options);
  t.after(() => review.stop());
  const first = review.session('review=' + review.login(codes[0]));
  const other = review.session('review=' + review.login(codes[1]));
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  await first.bind({
    endpoint: 'https://fcm.googleapis.com/fcm/send/exercise-test',
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  });
  const book = await first.host.changeNotebook({
    action: 'create',
    requestId: 'sample',
    title: '网络',
    sections: [
      { title: 'DNS', text: 'DNS 是分布式域名系统。' },
      { title: 'TTL', text: 'TTL 是缓存记录的有效期。' },
    ],
  });
  const exercise = { notebookId: book.id, sectionId: book.sections[0].id };
  const agreement = {
    goal: '复习域名解析',
    wakeAt: time + 1000,
    exercise,
    followUpMinutes: 1,
    maxFollowUps: 1,
  };
  await assert.rejects(other.host.create(agreement), { status: 404 });
  await assert.rejects(
    first.host.create({ ...agreement, exercise: { ...exercise, sectionId: 'unknown' } }),
    { status: 404 },
  );
  await first.host.create(agreement);
  await first.host.changeNotebook({
    action: 'visit',
    requestId: 'other-section',
    id: book.id,
    sectionId: book.sections[1].id,
    activity: 'read',
  });
  await review.stop();
  review = await openReview(options);
  const restored = review.session('review=' + review.login(codes[0])).host;
  assert.deepEqual(restored.snapshot().agreement.exercise, exercise);
  time += 1100;
  await restored.tick();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].exercise, exercise);
  assert.ok(sent[0].body.includes(book.sections[0].quiz.prompt));
  await restored.changeNotebook({
    action: 'skip',
    id: book.id,
    sectionId: exercise.sectionId,
    requestId: 'skip',
  });
  assert.equal(restored.snapshot().agreement.status, 'invited');
  await restored.changeNotebook({
    action: 'answer',
    id: book.id,
    sectionId: book.sections[1].id,
    requestId: 'else',
    answer: 'TTL',
  });
  assert.equal(restored.snapshot().agreement.status, 'invited');
  await restored.changeNotebook({
    action: 'answer',
    id: book.id,
    sectionId: exercise.sectionId,
    requestId: 'started',
    answer: 'DNS',
  });
  assert.equal(restored.snapshot().agreement.status, 'engaged');
  time += 65000;
  await restored.tick();
  assert.equal(sent.length, 1);
});
