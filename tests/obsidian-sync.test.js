import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { openObsidianSync } from '../server/obsidian-sync.js';
import { openReview } from '../server/review.js';
import { createServer } from '../server/index.js';

async function directory(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'obsidian-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('notes survive restart; first scan, retries, unchanged and stale notes do not create fresh learning signals', async (t) => {
  const dir = await directory(t);
  let at = Date.now();
  const now = () => at;
  let store = await openObsidianSync({ dir, now });
  const { code } = store.manage({ action: 'pair' });
  const { token } = store.pair({ code, folder: '数学' });
  assert.throws(() => store.pair({ code, folder: '数学' }), { status: 401 });
  const first = {
    op: 'upsert',
    seq: 1,
    path: '复习/矩阵.md',
    markdown: '原笔记',
    mtime: at,
    baseline: true,
  };
  assert.deepEqual(store.sync(token, first), { nextSeq: 2 });
  assert.deepEqual(store.recent(), []);
  const edit = { ...first, seq: 2, markdown: '补充矩阵秩', baseline: false, mtime: ++at };
  store.sync(token, edit);
  store = await openObsidianSync({ dir, now });
  assert.deepEqual(store.cursor(token), { nextSeq: 3 });
  assert.deepEqual(store.sync(token, edit), { nextSeq: 3 });
  assert.throws(() => store.sync(token, { ...edit, markdown: '不同修改' }), { status: 409 });
  assert.throws(() => store.sync(token, { ...edit, seq: 4 }), { status: 409 });
  assert.equal(store.read(first.path).markdown, edit.markdown);
  store.sync(token, { ...edit, seq: 3, mtime: ++at });
  store.sync(token, { ...edit, seq: 4, path: '很久以前.md', mtime: at - 86_400_001 });
  store.sync(token, { ...edit, seq: 5, path: '时钟偏快.md', mtime: at + 60_000 });
  ++at;
  assert.deepEqual(store.recent(), [{ title: '矩阵', modifiedAt: edit.mtime }]);
  assert.equal(JSON.stringify(store.status()).includes('补充矩阵秩'), false);
  for (const bad of ['../秘密.md', 'a/.private/x.md', '/x.md', 'x.txt', 'C:\\x.md']) {
    assert.throws(() => store.sync(token, { ...edit, seq: 6, path: bad }), { status: 400 });
  }
  assert.throws(() => store.sync(token, { ...edit, seq: 6, markdown: '字'.repeat(50_000) }), {
    status: 413,
  });
  assert.deepEqual(store.cursor(token), { nextSeq: 6 });
  store.sync(token, { op: 'delete', seq: 6, path: first.path });
  assert.throws(() => store.read(first.path), { status: 404 });
  assert.deepEqual(store.recent(), []);
  const expired = store.manage({ action: 'pair' });
  at = expired.expiresAt;
  assert.throws(() => store.pair({ code: expired.code, folder: '新' }), { status: 401 });
  assert.deepEqual(store.cursor(token), { nextSeq: 7 });
  const replacement = store.manage({ action: 'pair' });
  const next = store.pair({ code: replacement.code, folder: '新' });
  assert.throws(() => store.cursor(token), { status: 401 });
  assert.deepEqual(store.status().files, []);
  store.sync(next.token, { ...first, path: '新.md' });
  const pending = store.manage({ action: 'pair' });
  store.manage({ action: 'revoke' });
  assert.throws(() => store.cursor(next.token), { status: 401 });
  assert.throws(() => store.pair({ code: pending.code, folder: '旧' }), { status: 401 });
  assert.deepEqual(store.status().files, []);
});

test('reminders receive one changed section heading, without paragraphs or ambiguous sections', async (t) => {
  const time = Date.now();
  const store = await openObsidianSync({ dir: await directory(t), now: () => time });
  const { code } = store.manage({ action: 'pair' });
  const { token } = store.pair({ code, folder: '网络' });
  const original = '---\nauthor: me\n---\n# 基础\n## 解析\n原文\n## 缓存\n旧答案';
  const note = {
    op: 'upsert',
    path: '基础.md',
    mtime: time,
    seq: 1,
    baseline: true,
    markdown: original,
  };
  store.sync(token, note);
  const first = original.replace('旧答案', '不应出现在模型上下文的答案');
  store.sync(token, { ...note, seq: 2, baseline: false, markdown: first });
  assert.deepEqual(store.recent(), [{ title: '基础', modifiedAt: time, heading: '缓存' }]);
  store.sync(token, {
    ...note,
    seq: 3,
    baseline: false,
    markdown: original.replace('原文', '解释'),
  });
  assert.deepEqual(store.recent(), [{ title: '基础', modifiedAt: time }]);
});

test('only the originating workspace can read or manage the folder; native credentials can only send changes', async (t) => {
  const env = {
    REVIEW_CODES: 'first-obsidian-test-workspace,second-obsidian-test-workspace',
    REVIEW_ORIGIN: 'https://sync.example.test',
  };
  const review = await openReview({ env, dir: await directory(t) });
  const server = createServer({}, null, review);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await review.stop();
  });
  function request(route, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: server.address().port,
          path: route,
          method: body ? 'POST' : 'GET',
          headers: { host: 'sync.example.test', 'content-type': 'application/json', ...headers },
        },
        (res) => {
          const parts = [];
          res.on('data', (chunk) => parts.push(chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString()) }),
          );
        },
      );
      req.on('error', reject);
      req.end(body && JSON.stringify(body));
    });
  }
  const [a, b] = env.REVIEW_CODES.split(',').map((code) => ({
    origin: env.REVIEW_ORIGIN,
    cookie: 'review=' + review.login(code),
  }));
  const web = '/api/companion/obsidian';
  assert.equal((await request(web)).status, 401);
  const pair = await request(web, { action: 'pair' }, a);
  assert.equal(pair.status, 200);
  const result = await request('/api/obsidian/pair', { code: pair.body.code, folder: '学习' });
  assert.equal(result.status, 200);
  const bearer = { authorization: 'Bearer ' + result.body.token };
  const sync = '/api/obsidian/sync';
  assert.equal((await request(sync, null, a)).status, 401);
  assert.equal((await request(sync, null, bearer)).body.nextSeq, 1);
  assert.equal(
    (
      await request(
        sync,
        {
          seq: 1,
          op: 'upsert',
          path: 'a.md',
          markdown: '一段私有正文',
          baseline: false,
          mtime: Date.now(),
        },
        bearer,
      )
    ).status,
    200,
  );
  assert.equal((await request(web, null, bearer)).status, 401);
  assert.equal((await request(web + '?path=a.md', null, b)).status, 404);
  assert.equal((await request(web + '?path=a.md', null, a)).body.markdown, '一段私有正文');
  assert.deepEqual((await request(web, null, b)).body.files, []);
  assert.equal(
    (await request(web, { action: 'revoke' }, { ...a, origin: 'https://other.test' })).status,
    403,
  );
  assert.equal((await request(web, { action: 'revoke' }, a)).body.connected, false);
  assert.equal((await request(sync, null, bearer)).status, 401);
  assert.equal((await request(web + '?path=a.md', null, a)).status, 404);
});
