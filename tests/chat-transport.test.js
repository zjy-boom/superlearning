import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.js';
import { openStudyHost } from '../server/study-host.js';

async function listen(t, host, env = {}) {
  const server = createServer(env, host);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port + '/api/companion/chats';
}

const post = (url, body, accept = 'application/x-ndjson') =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: accept },
    body: JSON.stringify(body),
  });

test('stream sends only real status before the saved final thread, with regular JSON still supported', async (t) => {
  const gate = Promise.withResolvers();
  const saved = { id: 'thread', messages: [{ role: 'assistant', text: '读完了。' }] };
  const url = await listen(t, {
    async chat(data, onProgress) {
      if (onProgress) {
        onProgress('accepted');
        onProgress('reading');
        onProgress('reading');
        onProgress('thinking');
        onProgress('private-debug-information');
        await gate.promise;
        onProgress('composing');
        onProgress('continuing');
      }
      return saved;
    },
  });
  assert.deepEqual(await (await post(url, { text: '你好' }, 'application/json')).json(), saved);
  const response = await post(url, { text: '看看这份讲义' });
  assert.match(response.headers.get('content-type'), /x-ndjson/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const { value: before } = await reader.read();
  assert.match(before, /"stage":"accepted"/);
  assert.doesNotMatch(before, /private-debug-information|读完了。/);
  gate.resolve();
  let all = before;
  for (let chunk; !(chunk = await reader.read()).done; ) all += chunk.value;
  assert.deepEqual(
    all
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [
      { type: 'status', stage: 'accepted' },
      { type: 'status', stage: 'reading' },
      { type: 'status', stage: 'thinking' },
      { type: 'status', stage: 'composing' },
      { type: 'status', stage: 'continuing' },
      { type: 'done', thread: saved },
    ],
  );
});

test('thinking mode reaches model skills and is retained per turn and replay', async (t) => {
  const env = {
    MODEL_NAME: 'deepseek-flash',
    MODEL_BASE_URL: 'https://api.deepseek.com',
    MODEL_API_KEY: 'test-only',
  };
  const dir = await mkdtemp(path.resolve('.runtime/chat-thinking-'));
  let host = await openStudyHost({ dir, env });
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const url = await listen(t, host, env);
  const localUrl = await listen(t, { chats: () => [] });
  assert.equal((await (await fetch(url)).json()).deepThinkingAvailable, true);
  assert.equal((await (await fetch(localUrl)).json()).deepThinkingAvailable, false);
  let calls = 0;
  const send = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (target, options) => {
    if (target === url) return send(target, options);
    assert.equal(target, env.MODEL_BASE_URL + '/chat/completions');
    assert.equal(JSON.parse(options.body).thinking?.type, 'enabled');
    calls++;
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: { content: '你是怎么验证结果的？', reasoning_content: '先确认提问的目标。' },
        },
      ],
    });
  });
  const request = {
    text: '问我一道题',
    skillId: 'hs-grill',
    deepThinking: true,
    requestId: 'think-skill',
  };
  const response = await post(url, request);
  const events = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.stage === 'thinking'));
  const saved = events.at(-1).thread;
  assert.equal(saved.messages[0].deepThinking, true);
  assert.equal(saved.messages[1].thinking.text, '先确认提问的目标。');
  assert.equal(saved.messages[1].skillCalls[0].id, 'hs-grill');
  assert.equal((await post(url, { ...request, deepThinking: 'true' })).status, 400);
  assert.equal((await post(url, { ...request, deepThinking: false })).status, 409);
  await host.stop();
  host = await openStudyHost({ dir, env });
  assert.deepEqual(await host.chat(request), saved);
  assert.equal(calls, 1);
});

test('validation keeps its HTTP error; a later stream failure terminates the turn without leaking internal detail', async (t) => {
  const url = await listen(t, {
    async chat({ text }, onProgress) {
      if (!text) throw Object.assign(Error('请写下问题。'), { status: 400 });
      onProgress?.('accepted');
      throw Error('private stack trace');
    },
  });
  const invalid = await post(url, {});
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: '请写下问题。' });
  const failed = await post(url, { text: '开始' });
  assert.match(failed.headers.get('content-type'), /x-ndjson/);
  const events = (await failed.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).status, 500);
  assert.doesNotMatch(events.at(-1).error, /stack trace/);
});

test('follow-up messages inherit file IDs without redisplaying the same attachment as newly sent', async (t) => {
  const dir = await mkdtemp(path.resolve('.runtime/chat-attachment-'));
  const host = await openStudyHost({ dir, env: {} });
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const fixture = (name) =>
    readFile(new URL('./fixtures/course-documents/' + name, import.meta.url));
  const doc = await host.documents.add('讲义.docx', await fixture('recursion.docx'));
  const pdf = await host.documents.add('练习.pdf', await fixture('recursion.pdf'));
  const stages = [];
  const first = await host.chat({ text: '请读第 3 段', documentIds: [doc.id] }, (s) =>
    stages.push(s),
  );
  assert.deepEqual(stages, ['accepted', 'reading']);
  const next = await host.chat({ id: first.id, text: '再读第 3 段' });
  assert.deepEqual(next.messages.at(-2).documentIds, [doc.id]);
  assert.equal(next.messages.at(-2).attachments, undefined);
  assert.equal(next.messages.at(-1).sources[0].documentId, doc.id);
  const add = await host.chat({ id: first.id, text: '请读第 2 页', documentIds: [doc.id, pdf.id] });
  assert.deepEqual(
    add.messages.at(-2).attachments.map((f) => f.id),
    [pdf.id],
  );
  const cleared = await host.chat({ id: first.id, text: '你好', documentIds: [] });
  assert.deepEqual(cleared.messages.at(-2).documentIds, []);
  assert.equal(cleared.messages.at(-2).attachments, undefined);
});

test('reconnecting a pending turn joins the original request without a second model call', async (t) => {
  const dir = await mkdtemp(path.resolve('.runtime/chat-reconnect-'));
  const host = await openStudyHost({
    dir,
    env: {
      MODEL_BASE_URL: 'https://model.invalid',
      MODEL_NAME: 'test',
      MODEL_API_KEY: 'local-test',
    },
  });
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const endpoint = await listen(t, host);
  const networkFetch = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === endpoint) return networkFetch(url, options);
    calls++;
    entered.resolve();
    await release.promise;
    return Response.json({ choices: [{ message: { content: '我们来学。' } }] });
  });
  const data = { text: '你好', requestId: 'reconnect-test' };
  const first = await post(endpoint, data);
  await entered.promise;
  const reader = first.body.pipeThrough(new TextDecoderStream()).getReader();
  let progress = '';
  while (!progress.includes('"stage":"composing"')) progress += (await reader.read()).value;
  await reader.cancel();
  const reconnect = await post(endpoint, data);
  try {
    assert.equal((await post(endpoint, { ...data, text: '另一个问题' })).status, 409);
  } finally {
    release.resolve();
  }
  const events = (await reconnect.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const saved = events.at(-1).thread;
  assert.equal(saved.messages.at(-1).text, '我们来学。');
  assert.deepEqual(await host.chat(data), saved);
  assert.equal(calls, 1);
  assert.equal(host.chats()[0].messages.length, 2);
});
