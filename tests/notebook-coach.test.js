import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';
import { createServer } from '../server/index.js';

test('notebook coaching is explicit, grounded in the saved attempt, concurrent-safe and reusable', async (t) => {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'notebook-coach-'));
  let started, release;
  const requested = new Promise((r) => {
    started = r;
  });
  const gate = new Promise((r) => {
    release = r;
  });
  const requests = [];
  const provider = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    started();
    await gate;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: { content: 'DNS 会把域名解析为地址，你写的 IP 描述的是查询的结果。' },
            finish_reason: 'stop',
          },
        ],
      }),
    );
  });
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const env = {
    MODEL_NAME: 'mock',
    MODEL_BASE_URL: 'http://127.0.0.1:' + provider.address().port,
    MODEL_API_KEY: 'test-only',
  };
  const host = await openStudyHost({ dir: path.join(dir, 'student'), env });
  const other = await openStudyHost({ dir: path.join(dir, 'other'), env });
  const api = createServer(env, host);
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + api.address().port;
  const post = (data) =>
    fetch(base + '/api/companion/notebooks/coach', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify(data),
    });
  t.after(async () => {
    release();
    await host.stop();
    await other.stop();
    await Promise.all([api, provider].map((s) => new Promise((r) => s.close(r))));
    await rm(dir, { recursive: true, force: true });
  });
  const book = await host.changeNotebook({
    action: 'create',
    requestId: 'create',
    title: '网络',
    sections: [
      { title: '解析', text: '**DNS** 负责将域名转换为 IP 地址。' },
      { title: '私密的其他章节', text: 'unrelated-confidential-paragraph' },
    ],
  });
  const selection = { id: book.id, sectionId: book.sections[0].id };
  assert.equal(book.coachAvailable, true);
  await host.changeNotebook({ ...selection, action: 'answer', requestId: 'wrong', answer: 'IP' });
  const attempt = { ...selection, attemptId: 'wrong' };
  const first = post(attempt),
    second = post(attempt);
  await requested;
  const another = await host.changeNotebook({ ...selection, action: 'skip', requestId: 'later' });
  assert.equal(another.sections[0].attempts.length, 2);
  await assert.rejects(other.coachNotebook(attempt), { status: 404 });
  assert.equal((await post({ ...selection, attemptId: 'later' })).status, 409);
  release();
  const a = await first,
    b = await second;
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), await b.json());
  assert.equal(requests.length, 1);
  assert.ok(!JSON.stringify(requests[0]).includes('unrelated-confidential-paragraph'));
  const input = JSON.parse(requests[0].messages[1].content);
  assert.equal(input.studentAnswer, 'IP');
  assert.ok(input.question.includes('____'));
  assert.ok(input.passage.includes('DNS'));
  const graded = host.notebook(book.id).sections[0].attempts[0];
  assert.equal(graded.outcome, 'retry');
  assert.ok(graded.coaching.includes('DNS'));
  const offline = await openStudyHost({ dir: path.join(dir, 'student') });
  try {
    assert.equal(offline.notebook(book.id).coachAvailable, false);
    assert.equal((await offline.coachNotebook(attempt)).text, graded.coaching);
    await offline.changeNotebook({
      ...selection,
      action: 'answer',
      requestId: 'new',
      answer: 'DNS',
    });
    await assert.rejects(offline.coachNotebook({ ...selection, attemptId: 'new' }), {
      status: 503,
    });
  } finally {
    await offline.stop();
  }
  assert.equal(requests.length, 1);
});
