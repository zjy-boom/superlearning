import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../server/index.js';
import { openStudyHost } from '../server/study-host.js';

const env = {
  MODEL_BASE_URL: 'https://api.deepseek.com',
  MODEL_NAME: 'deepseek-flash',
  MODEL_API_KEY: 'test-only',
};
const quote = '选择这一句 & 举例';
const markdown =
  '太远的上文不应被发送。' +
  '甲'.repeat(770) +
  '\n\n## 前文\n\n' +
  '**选择**这一句 &amp; 举例\n\n再看：**选择**这一句 &amp; 举例\n\n后文：概念不同。';
const visible =
  '太远的上文不应被发送。' +
  '甲'.repeat(770) +
  '前文' +
  quote +
  '再看：' +
  quote +
  '后文：概念不同。';
const first = {
  chatId: 'older-chat',
  messageIndex: 1,
  start: visible.lastIndexOf(quote),
  end: visible.lastIndexOf(quote) + quote.length,
  quote,
  question: '这里的词为什么重复？',
  requestId: 'margin-one',
};
async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-annotation-'));
  const messages = [
    { role: 'user', text: '请讲讲递归。' },
    {
      role: 'assistant',
      text: markdown,
      thinking: { text: '私有模型字段' },
      sources: [{ name: '不相关文件' }],
    },
  ];
  await writeFile(
    path.join(dir, 'state.json'),
    JSON.stringify({
      format: 1,
      pending: [],
      events: [],
      messages: [],
      chats: [{ id: first.chatId, messages }],
    }),
  );
  let host = await openStudyHost({ dir, env });
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    get host() {
      return host;
    },
    async reopen() {
      await host.stop();
      host = await openStudyHost({ dir, env });
    },
  };
}
const modelAnswer = (content) =>
  Response.json({
    choices: [{ finish_reason: 'stop', message: { content, reasoning_content: '推理字段' } }],
  });

test('document notes validate extracted text, retain local threads across reload, and cannot cross workspaces or units', async (t) => {
  const w = await workspace(t);
  const foreign = await workspace(t);
  const bytes = await readFile(
    new URL('./fixtures/course-documents/recursion.pptx', import.meta.url),
  );
  const { id: documentId } = await w.host.documents.add('递归.pptx', bytes);
  const anchor = { documentId, unit: 2, quote: '边界', start: 4, end: 6 };
  const question = { ...anchor, question: '这两个字指什么？', requestId: 'doc-note' };
  const prompts = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const prompt = JSON.parse(JSON.parse(options.body).messages[1].content);
    prompts.push(prompt);
    return modelAnswer('在这里停止递归。');
  });
  await assert.rejects(foreign.host.annotations.ask(question), { status: 404 });
  await assert.rejects(w.host.annotations.ask({ ...question, unit: 1 }), { status: 409 });
  await assert.rejects(w.host.annotations.ask({ ...question, unit: 0 }), { status: 400 });
  await assert.rejects(w.host.annotations.ask({ ...question, chatId: first.chatId }), {
    status: 400,
  });
  assert.equal(prompts.length, 0);
  const [note, retry] = await Promise.all([
    w.host.annotations.ask(question),
    w.host.annotations.ask(question),
  ]);
  assert.deepEqual(retry, note);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].before, '第二张的');
  assert.equal(prompts[0].after, '条件');
  assert.doesNotMatch(JSON.stringify(prompts[0]), /第一张|请讲讲递归/);
  assert.deepEqual(w.host.annotations.list({ documentId, unit: 1 }), []);
  assert.deepEqual(w.host.annotations.list({ documentId, unit: 2 }), [note]);
  assert.deepEqual(w.host.annotations.list(first.chatId), []);
  const follow = {
    documentId,
    unit: 2,
    annotationId: note.id,
    question: '举个例子。',
    requestId: 'doc-follow',
  };
  await assert.rejects(w.host.annotations.ask({ ...follow, unit: 1 }), { status: 404 });
  const updated = await w.host.annotations.ask(follow);
  assert.deepEqual(prompts.at(-1).previousQuestions, [
    { question: question.question, answer: note.turns[0].answer },
  ]);
  await w.reopen();
  assert.deepEqual(await w.host.annotations.ask(follow), updated);
  assert.deepEqual(w.host.annotations.documentUnits(documentId), [{ unit: 2, count: 1 }]);
  assert.throws(() => foreign.host.annotations.documentUnits(documentId), { status: 404 });
  assert.equal(prompts.length, 2);
  const agreement = (
    await w.host.create({
      annotation: { documentId, unit: 2, annotationId: note.id },
      wakeAt: Date.now() + 86_400_000,
      requestId: 'doc-tomorrow',
    })
  ).agreement;
  assert.deepEqual(agreement.annotation, {
    documentId,
    unit: 2,
    annotationId: note.id,
    quote: anchor.quote,
    stuck: follow.question,
  });
  assert.equal(
    w.host.annotations.list({ documentId, unit: 2 })[0].continuation.agreementId,
    agreement.id,
  );
  await w.host.removeDocument(documentId);
  assert.equal(w.host.snapshot().agreement.annotation, undefined);
  await assert.rejects(w.host.annotations.ask(follow), { status: 404 });
  await w.host.documents.add('递归.pptx', bytes);
  assert.deepEqual(w.host.annotations.list({ documentId, unit: 2 }), []);
});

test('document annotation HTTP requests use the current teaching preference and a deleted upload cannot regain a pending answer', async (t) => {
  const { host } = await workspace(t);
  const bytes = await readFile(
    new URL('./fixtures/course-documents/recursion.pptx', import.meta.url),
  );
  const { id: documentId } = await host.documents.add('递归.pptx', bytes);
  host.memory.apply({
    action: 'add',
    kind: 'preference',
    source: 'reflection',
    text: '拿数字举例',
    requestId: 'document-style',
  });
  const server = createServer({}, host);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const url = 'http://127.0.0.1:' + server.address().port + '/api/companion/annotations';
  const httpFetch = globalThis.fetch;
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    started.resolve(JSON.parse(JSON.parse(options.body).messages[1].content));
    await finish.promise;
    return modelAnswer('先用 1 举例。');
  });
  const question = {
    documentId,
    unit: 1,
    start: 4,
    end: 6,
    quote: '递归',
    question: '什么意思？',
    requestId: 'http-doc',
  };
  const ask = () =>
    httpFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(question),
    });
  const answer = ask();
  try {
    const reachedModel = await Promise.race([started.promise, answer.then((r) => r.status)]);
    assert.match(JSON.stringify(reachedModel.learningMemories), /拿数字举例/);
    await host.removeDocument(documentId);
    await host.documents.add('递归.pptx', bytes);
  } finally {
    finish.resolve();
  }
  assert.equal((await answer).status, 409);
  const unitUrl = url + '?documentId=' + documentId + '&unit=1';
  assert.deepEqual(await (await httpFetch(unitUrl)).json(), { annotations: [] });
  const retry = await ask();
  assert.equal(retry.status, 200);
  const saved = await retry.json();
  assert.equal(saved.turns[0].answer, '先用 1 举例。');
  assert.deepEqual(await (await httpFetch(unitUrl)).json(), { annotations: [saved] });
  assert.equal((await httpFetch(unitUrl + '&chatId=older-chat')).status, 400);
  const documentUrl = url + '?documentId=' + documentId;
  await host.annotations.ask({ ...question, unit: 2, quote: '边界', requestId: 'second-page' });
  await host.annotations.ask({
    ...question,
    start: 0,
    end: 3,
    quote: '第一张',
    requestId: 'another-note',
  });
  t.mock.method(host.documents, 'read', () =>
    assert.fail('counting notes must not load page text'),
  );
  assert.deepEqual(await (await httpFetch(documentUrl)).json(), {
    units: [
      { unit: 1, count: 2 },
      { unit: 2, count: 1 },
    ],
  });
  assert.equal((await httpFetch(url + '?documentId=missing')).status, 404);
  assert.equal((await httpFetch(documentUrl + '&chatId=older-chat')).status, 400);
});

test('a tomorrow agreement resolves the exact highlight, keeps the learner’s question and survives reopening', async (t) => {
  const w = await workspace(t);
  const request = {
    goal: '接着看这一句',
    requestId: 'tomorrow',
    wakeAt: Date.now() + 86400000,
    annotation: { ...first, stuck: '第二处为什么重复？' },
  };
  const saved = (await w.host.create(request)).agreement;
  assert.equal(saved.annotation?.quote, quote);
  assert.equal(saved.annotation.stuck, request.annotation.stuck);
  assert.equal(w.host.annotations.list(first.chatId)[0].id, saved.annotation.annotationId);
  await w.reopen();
  assert.equal((await w.host.create(request)).agreement.id, saved.id);
  await assert.rejects(
    w.host.create({ ...request, annotation: { ...request.annotation, chatId: 'foreign' } }),
    { status: 404 },
  );
  assert.deepEqual(w.host.snapshot().agreement, saved);
});

test('a corrected teaching reflection is used in a fresh annotation and can be forgotten', async (t) => {
  const { host } = await workspace(t);
  const add = (text, requestId) =>
    host.memory.apply({ action: 'add', kind: 'preference', source: 'reflection', text, requestId });
  add('把步骤画出来', 'style-first');
  const { item } = add('拿两个实际数字算给我看', 'style-next');
  const prompts = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    prompts.push(JSON.parse(options.body).messages);
    return modelAnswer('先取 2 和 3。');
  });
  const note = await host.annotations.ask(first);
  assert.match(JSON.stringify(prompts[0]), /拿两个实际数字算给我看/);
  assert.doesNotMatch(JSON.stringify(prompts[0]), /把步骤画出来/);
  assert.equal(host.memory.recall('再来一道', { purpose: 'chat' })[0].id, item.id);
  assert.equal(host.memory.recall('接着学', { purpose: 'wake' })[0].id, item.id);
  host.memory.apply({
    action: 'forget',
    id: item.id,
    revision: item.revision,
    requestId: 'forget-style',
  });
  await host.annotations.ask({
    chatId: first.chatId,
    annotationId: note.id,
    question: '再讲一遍',
    requestId: 'after-forget',
  });
  assert.doesNotMatch(JSON.stringify(prompts[1]), /拿两个实际数字算给我看|先取 2 和 3/);
});

test('retrying an old annotation booking after a confirmed replacement never restores it', async (t) => {
  const { host } = await workspace(t);
  const original = {
    goal: '原句',
    annotation: { ...first, stuck: '第一次的卡点' },
    requestId: 'first-booking',
    wakeAt: Date.now() + 86400000,
  };
  const a = (await host.create(original)).agreement;
  const replacement = {
    ...original,
    annotation: { ...first, stuck: '新的卡点' },
    requestId: 'next-booking',
    wakeAt: a.wakeAt + 60000,
  };
  await assert.rejects(host.create(replacement), { status: 409 });
  await assert.rejects(
    host.create({ ...replacement, replace: { id: a.id, version: a.version + 1 } }),
    { status: 409 },
  );
  const next = (await host.create({ ...replacement, replace: { id: a.id, version: a.version } }))
    .agreement;
  await host.receive('学完了');
  await assert.rejects(host.create(original), { status: 409 });
  assert.equal(host.snapshot().agreement.id, next.id);
  assert.equal(host.snapshot().agreement.status, 'closed');
});

test('an old Markdown reply anchors the second repeated selection; only local context and that note reach the model', async (t) => {
  const w = await workspace(t);
  const { host } = w;
  const mainBefore = host.chats();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return modelAnswer('这一处是强调第二步。');
  });
  const note = await host.annotations.ask(first);
  assert.equal(note.start, visible.lastIndexOf(quote));
  assert.equal(note.turns[0].answer, '这一处是强调第二步。');
  assert.equal(calls[0].tools, undefined);
  assert.deepEqual(calls[0].thinking, { type: 'disabled' });
  const facts = JSON.parse(calls[0].messages[1].content);
  assert.equal(facts.quote, quote);
  assert.equal(facts.mainQuestion, '请讲讲递归。');
  assert.ok(facts.before.endsWith('再看：'));
  assert.equal(facts.after, '后文：概念不同。');
  assert.doesNotMatch(JSON.stringify(calls[0]), /太远的上文|私有模型字段|不相关文件/);
  const other = await host.annotations.ask({
    ...first,
    start: visible.indexOf(quote),
    end: visible.indexOf(quote) + quote.length,
    question: '别处的问题',
    requestId: 'margin-other',
  });
  assert.notEqual(note.id, other.id);
  const follow = {
    chatId: first.chatId,
    annotationId: note.id,
    question: '能给个例子吗？',
    requestId: 'follow',
  };
  const result = await host.annotations.ask(follow);
  assert.equal(result.turns.length, 2);
  assert.deepEqual(JSON.parse(calls.at(-1).messages[1].content).previousQuestions, [
    { question: first.question, answer: note.turns[0].answer },
  ]);
  assert.deepEqual(host.chats(), mainBefore);
  assert.doesNotMatch(JSON.stringify(host.annotations.list(first.chatId)), /推理字段/);
  await host.chat({ id: first.chatId, text: '回到原来的话题。' });
  assert.doesNotMatch(
    JSON.stringify(calls.at(-1)),
    /这里的词为什么重复|能给个例子吗|别处的问题|这一处是强调第二步/,
  );
  await w.reopen();
  // A retry on the reopened host belongs to the same saved annotation.
  assert.deepEqual(await w.host.annotations.ask(follow), result);
  assert.equal(calls.length, 4);
});

test('two passages can be answered out of order and reopen with their own questions', async (t) => {
  const w = await workspace(t);
  const otherStart = visible.indexOf(quote);
  const other = {
    ...first,
    start: otherStart,
    end: otherStart + quote.length,
    requestId: 'another-passage',
    question: '第一处是什么意思？',
  };
  const delayed = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const prompt = JSON.parse(JSON.parse(options.body).messages[1].content);
    if (prompt.question === first.question) {
      started.resolve();
      await delayed.promise;
    }
    return modelAnswer('回答：' + prompt.question);
  });
  const firstReply = w.host.annotations.ask(first);
  try {
    await started.promise;
    const otherReply = await w.host.annotations.ask(other);
    assert.equal(otherReply.turns[0].answer, '回答：' + other.question);
  } finally {
    delayed.resolve();
    await firstReply;
  }
  await w.reopen();
  const saved = w.host.annotations.list(first.chatId);
  assert.equal(saved.length, 2);
  for (const request of [first, other]) {
    const note = saved.find((item) => item.start === request.start);
    assert.deepEqual(note.turns, [
      {
        requestId: request.requestId,
        question: request.question,
        answer: '回答：' + request.question,
      },
    ]);
  }
});

test('untrusted anchors never call the model and rapid duplicate requests join one answer; a failed answer can be retried', async (t) => {
  const { host } = await workspace(t);
  const gate = Promise.withResolvers();
  let count = 0;
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    count++;
    await gate.promise;
    return modelAnswer('已经解答。');
  });
  await assert.rejects(host.annotations.ask({ ...first, chatId: 'foreign' }), { status: 404 });
  await assert.rejects(host.annotations.ask({ ...first, messageIndex: 0 }), { status: 400 });
  await assert.rejects(host.annotations.ask({ ...first, quote: '造'.repeat(quote.length) }), {
    status: 409,
  });
  await assert.rejects(host.annotations.ask({ ...first, annotationId: 'missing' }), {
    status: 404,
  });
  assert.equal(count, 0);
  const held = host.annotations.ask(first);
  const joined = host.annotations.ask(first);
  await assert.rejects(host.annotations.ask({ ...first, requestId: 'other' }), { status: 409 });
  await assert.rejects(host.annotations.ask({ ...first, question: '另一个问题' }), { status: 409 });
  gate.resolve();
  const [a, b] = await Promise.all([held, joined]);
  assert.deepEqual(a, b);
  assert.equal(count, 1);
  const follow = {
    chatId: first.chatId,
    annotationId: a.id,
    question: '继续。',
    requestId: 'second',
  };
  mock.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await assert.rejects(host.annotations.ask(follow), { status: 503 });
  assert.equal(host.annotations.list(first.chatId)[0].turns.length, 1);
  mock.mock.mockImplementation(async () => modelAnswer('再举一个例子。'));
  assert.equal((await host.annotations.ask(follow)).turns.length, 2);
});
