import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { createServer } from '../server/index.js';
import { localReply } from '../server/coach.js';

async function listen(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return 'http://127.0.0.1:' + server.address().port;
}
const post = (url, data) =>
  fetch(url + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

test('the normal entry point serves the study desk, its mascot, and the local coach', async (t) => {
  const url = await listen(t, createServer({}));
  assert.match(await (await fetch(url)).text(), /我的自习桌/);
  assert.equal((await fetch(url + '/assets/kanshan.png')).headers.get('content-type'), 'image/png');
  assert.deepEqual(await (await fetch(url + '/api/status')).json(), {
    mode: 'local',
    studyAgent: 'opendot-pi-durable',
  });
  const answer = await (await post(url, { input: '想复习导数' })).json();
  assert.equal(answer.mode, 'local');
  assert.match(answer.proposal, /例题/);
});

test('the API rejects malformed input and private project files stay private', async (t) => {
  const url = await listen(t, createServer({}));
  for (const data of [null, {}, { input: '  ' }, { input: '字'.repeat(601) }]) {
    assert.equal((await post(url, data)).status, 400);
  }
  assert.equal((await fetch(url + '/.env')).status, 404);
  assert.equal((await fetch(url + '/server/index.js')).status, 404);
  assert.equal((await fetch(url + '/api/chat', { method: 'POST', body: 'invalid' })).status, 415);
});

test('the local companion remembers a reflection and diagnoses a concrete sticking point', () => {
  assert.match(
    localReply({ input: '接着上次学', goal: '', history: [], lastNote: '练习链式法则' }).text,
    /练习链式法则/,
  );
  assert.match(
    localReply({ input: '我卡住了', goal: '复习导数', history: [], lastNote: '' }).text,
    /题目的最后一句/,
  );
});

test('the model adapter passes recent context, validates proposals and falls back on failure', async (t) => {
  let calls = 0;
  let received;
  const provider = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
    if (calls++ > 0) {
      res.writeHead(503);
      return res.end();
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ text: '试写一个例句。', proposal: '用新词写一个例句' }),
            },
          },
        ],
      }),
    );
  });
  const upstream = await listen(t, provider);
  const url = await listen(
    t,
    createServer({
      MODEL_BASE_URL: upstream + '/v1/',
      MODEL_NAME: 'test-model',
      MODEL_API_KEY: 'test-only',
    }),
  );
  const data = {
    input: '帮我拆解目标',
    goal: '背单词',
    lastNote: '昨天学过动词',
    history: [{ role: 'user', text: '复习英语' }],
  };
  const answer = await (await post(url, data)).json();
  assert.equal(answer.mode, 'model');
  assert.equal(answer.proposal, '用新词写一个例句');
  assert.equal(received.url, '/v1/chat/completions');
  assert.equal(received.auth, 'Bearer test-only');
  assert.match(JSON.stringify(received.body.messages), /昨天学过动词/);
  assert.equal((await (await post(url, data)).json()).mode, 'fallback');
});
