import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';

test('OpenDot commits send and silence at the first wake and distinguishes a model failure', async (t) => {
  const replies = [
    '{"action":"invite","text":"先把题目里的已知条件写一行。"}',
    '{"action":"wait"}',
    'not-json',
  ];
  const calls = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    calls.push({ url: req.url, key: req.headers.authorization, body: JSON.parse(body) });
    const content = replies.shift();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'test',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'test',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((r) => {
        http.close(r);
        http.closeAllConnections();
      }),
  );
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'opendot-planner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    MODEL_BASE_URL: 'http://127.0.0.1:' + http.address().port + '/v1',
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'test',
  };
  let now = Date.now();
  const host = await openStudyHost({ dir, env, now: () => now });
  t.after(() => host.stop());
  const sent = [];
  host.setChannel({
    send: async (text) => {
      sent.push(text);
      return { accepted: true };
    },
  });
  for (const [index, label] of ['OpenDot 模型判断', '同桌决定安静', '模型调用失败'].entries()) {
    if (index) await host.receive('学完了');
    await host.create({ goal: '复习积分', material: '分部积分', wakeAt: now + 1000 });
    now += 1000;
    await host.tick();
    await host.tick();
    assert.ok(
      host.snapshot().events.some((e) => e.label.includes(label)),
      JSON.stringify(host.snapshot().events.map((e) => e.label)),
    );
  }
  assert.deepEqual(sent, ['先把题目里的已知条件写一行。']);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/v1/chat/completions');
  assert.equal(calls[0].key, 'Bearer test-key');
  assert.match(JSON.stringify(calls[0].body.messages), /分部积分/);
});
