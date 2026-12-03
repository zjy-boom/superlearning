import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
