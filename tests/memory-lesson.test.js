import assert from 'node:assert/strict';
import test from 'node:test';
import { createLessonService } from '../server/lesson.js';
import { createNotebookCoach } from '../server/notebook-coach.js';

const env = { MODEL_NAME: 'example', MODEL_API_KEY: 'test', MODEL_BASE_URL: 'http://model.test' };
const topic = '线性代数';
const preference = { kind: 'preference', topic: '', text: '先用小图讲概念。' };
const progress = { kind: 'progress', topic, text: '上次看到了矩阵乘法。' };
const ref = { id: 'course-stop', revision: 1 };

function capturePrompts(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const [system, user] = JSON.parse(options.body).messages;
    const input = JSON.parse(user.content);
    calls.push({ system: system.content, input });
    const reply = input.number
      ? JSON.stringify({ title: '矩阵', text: '把矩阵想成一个方格。', done: false })
      : '可以先画一个两行两列的小方格。';
    return Response.json({ choices: [{ message: { content: reply } }] });
  });
  return calls;
}

test('teacher and tutor recall fresh course memory without carrying a side question into the next segment', async (t) => {
  const calls = capturePrompts(t);
  const state = {};
  const queries = [];
  let current = [preference, progress];
  const service = createLessonService({
    env,
    read: () => state,
    update: async (fn) => fn(state),
    memoryContext: (query) => {
      queries.push(query);
      return current.length ? { facts: { learningMemories: current }, refs: [ref] } : {};
    },
    memoryIsCurrent: () => current.length > 0,
  });
  const start = await service.start({ requestId: 'start', topic });
  const piece = start.segments[0];
  await service.tutor({
    requestId: 'ask',
    lessonId: start.id,
    segmentId: piece.id,
    quote: '矩阵',
    question: '这和我另一个有关英语的作业有什么关系？',
  });
  current = [];
  await service.next({ requestId: 'more', lessonId: start.id, afterSegmentId: piece.id });
  await service.tutor({
    requestId: 'retry-tutor',
    lessonId: start.id,
    segmentId: piece.id,
    quote: '矩阵',
    question: '再举个例子。',
  });
  assert.deepEqual(queries, [topic, topic, topic, topic]);
  for (const call of calls.slice(0, 2)) {
    assert.deepEqual(call.input.learningMemories, [preference, progress]);
    assert.match(call.system, /learningMemories/);
    assert.ok(!call.system.includes(progress.text));
  }
  assert.equal(calls[2].input.learningMemories, undefined);
  assert.equal(calls[2].input.lastSegment, undefined);
  assert.deepEqual(calls[2].input.previousHeadings, []);
  assert.equal(calls[3].input.segment, undefined);
  assert.equal(calls[3].input.quote, '矩阵');
  assert.deepEqual(calls[3].input.history, []);
  assert.deepEqual(piece.memoryRefs, [ref]);
  assert.deepEqual(service.get(start.id).branches[0].messages[1].memoryRefs, [ref]);
  assert.ok(!JSON.stringify(calls[2].input).includes('英语'));
  assert.ok(!JSON.stringify(state).includes(progress.text));
});

test('notebook explanations retrieve by book and section rather than the student answer', async (t) => {
  const calls = capturePrompts(t);
  const attempt = { id: 'a', outcome: 'correct', answer: '这是当场写下的答案' };
  const section = {
    id: 's',
    title: '行列式',
    text: '方阵有行列式。',
    cards: [],
    quiz: { prompt: '方阵有什么？', answer: '行列式' },
    attempts: [attempt],
  };
  const state = { notebooks: [{ id: 'b', title: topic, sections: [section] }] };
  const queries = [];
  const coach = createNotebookCoach({
    env,
    read: () => state,
    update: async (fn) => fn(state),
    memoryContext: (query) => {
      queries.push(query);
      return { facts: { learningMemories: [preference] }, refs: [ref] };
    },
    memoryIsCurrent: () => true,
  });
  const params = { id: 'b', sectionId: 's', attemptId: 'a' };
  const reply = await coach(params);
  assert.deepEqual(await coach(params), reply);
  assert.equal(queries.length, 1);
  assert.ok(queries[0].includes(topic) && queries[0].includes(section.title));
  assert.ok(!queries[0].includes(attempt.answer));
  assert.deepEqual(calls[0].input.learningMemories, [preference]);
  assert.deepEqual(attempt.coachingMemoryRefs, [ref]);
  assert.match(calls[0].system, /learningMemories/);
  assert.ok(!JSON.stringify(state).includes(preference.text));
});

test('inherited classroom references protect indirect output and are checked inside the commit', async (t) => {
  const calls = capturePrompts(t);
  const state = {};
  let recalled = true;
  let valid = true;
  let forgetAtCommit = false;
  const service = createLessonService({
    env,
    read: () => state,
    memoryContext: () => (recalled ? { facts: { learningMemories: [progress] }, refs: [ref] } : {}),
    memoryIsCurrent: () => valid,
    update: async (fn) => {
      if (forgetAtCommit) valid = false;
      return fn(state);
    },
  });
  const start = await service.start({ requestId: 'start', topic });
  recalled = false;
  const second = await service.next({
    requestId: 'more',
    lessonId: start.id,
    afterSegmentId: start.segments[0].id,
  });
  assert.deepEqual(second.segments[1].memoryRefs, [ref]);
  assert.equal(calls[1].input.learningMemories, undefined);
  assert.equal(calls[1].input.lastSegment, start.segments[0].text);
  const next = { requestId: 'third', lessonId: start.id, afterSegmentId: second.segments[1].id };
  forgetAtCommit = true;
  await assert.rejects(service.next(next), { status: 409 });
  assert.equal(service.get(start.id).segments.length, 2);
  const retry = await service.next(next);
  assert.equal(retry.segments.length, 3);
  assert.equal(retry.segments[2].memoryRefs, undefined);
  assert.deepEqual(calls.at(-1).input.previousHeadings, []);
  assert.equal(calls.at(-1).input.lastSegment, undefined);
});

test('a memory revision during notebook coaching leaves the original attempt available to retry', async (t) => {
  const calls = capturePrompts(t);
  const attempt = { id: 'a', outcome: 'correct', answer: '方格' };
  const section = {
    id: 's',
    title: '矩阵',
    cards: [],
    text: '原文',
    quiz: { prompt: '题目', answer: '方格' },
    attempts: [attempt],
  };
  const state = { notebooks: [{ id: 'b', title: topic, sections: [section] }] };
  let valid = true;
  const coach = createNotebookCoach({
    env,
    read: () => state,
    memoryContext: () => (valid ? { facts: { learningMemories: [progress] }, refs: [ref] } : {}),
    memoryIsCurrent: () => valid,
    update: async (fn) => {
      valid = false;
      return fn(state);
    },
  });
  const params = { id: 'b', sectionId: 's', attemptId: 'a' };
  await assert.rejects(coach(params), { status: 409 });
  assert.equal(attempt.coaching, undefined);
  await coach(params);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input.learningMemories, undefined);
  assert.equal(attempt.coachingMemoryRefs, undefined);
});
