import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createLessonService } from '../server/lesson.js';
import { openReview } from '../server/review.js';
import {
  readingNote,
  readingPassages,
  sampleSegment,
  sampleTopic,
} from '../server/lesson-reading.js';

test('the authored demo is stable with a configured model and completion needs explicit confirmation', async () => {
  const f = fixture(configured);
  const start = { requestId: 'demo', topic: sampleTopic, demo: true };
  let item = await f.service.start(start);
  assert.equal(item.demo, true);
  assert.equal(f.service.list().lessons[0].demo, true);
  assert.equal((await f.service.start({ ...start, requestId: 'demo-again' })).id, item.id);
  await assert.rejects(
    f.service.finish({
      requestId: 'early',
      lessonId: item.id,
      afterSegmentId: item.segments[0].id,
    }),
    { status: 409 },
  );
  while (!item.complete)
    item = await f.service.next({
      requestId: 'part' + item.segments.length,
      lessonId: item.id,
      afterSegmentId: item.segments.at(-1).id,
    });
  assert.equal(item.finishedAt, null);
  const done = { requestId: 'done', lessonId: item.id, afterSegmentId: item.segments.at(-1).id };
  const result = await f.service.finish(done);
  assert.ok(result.finishedAt > 0);
  assert.equal(f.service.list().lessons[0].finishedAt, result.finishedAt);
  assert.equal((await f.reopen().finish(done)).finishedAt, result.finishedAt);
});

test('sample tutor distinguishes a reason, two examples, and a question outside the sample', () => {
  const segment = sampleSegment(1);
  const why = readingNote(segment, '提取', 1, '为什么？');
  const first = readingNote(segment, '提取', 1, '举个例子。');
  const second = readingNote(segment, '提取', 1, '可以换个例子吗？', [
    { role: 'assistant', text: first.text },
  ]);
  assert.equal(why.mode, 'demo');
  assert.equal(first.mode, 'demo');
  assert.equal(second.mode, 'demo');
  assert.equal(new Set([why.text, first.text, second.text]).size, 3);
  assert.equal(readingNote(segment, '提取', 1, '请解释量子力学').mode, 'reading');
});

function fixture(env = {}) {
  let state = { chats: [{ id: 'old-thread', messages: [] }] };
  const options = {
    env,
    read: () => state,
    update: async (fn) => {
      const next = structuredClone(state);
      fn(next);
      state = next;
    },
  };
  return {
    service: createLessonService(options),
    reopen: () => createLessonService(options),
    state: () => state,
  };
}

test('course, side questions, and progress persist on disk and stay inside one review account', async (t) => {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'lesson-restart-'));
  const codes = ['workspace-first-testing', 'workspace-other-testing'];
  const env = { REVIEW_ORIGIN: 'http://localhost:4173', REVIEW_CODES: codes.join(',') };
  let review = await openReview({ dir, env });
  t.after(async () => {
    await review.stop();
    assert.equal(path.dirname(dir), root);
    await rm(dir, { recursive: true, force: true });
  });
  const account = (i) => review.session('review=' + review.login(codes[i])).host.lessons;
  const lesson = await account(0).start({ topic: sampleTopic, demo: true, requestId: 'start' });
  const segment = lesson.segments[0].id;
  const branch = await account(0).tutor({
    lessonId: lesson.id,
    segmentId: segment,
    quote: '间隔复习',
    question: '为什么？',
    requestId: 'tutor',
  });
  assert.deepEqual(account(1).list().lessons, []);
  assert.throws(() => account(1).get(lesson.id), { status: 404 });
  await review.stop();
  review = await openReview({ dir, env });
  assert.deepEqual(account(0).get(lesson.id), branch);
  assert.equal(account(0).list().lessons[0].segmentCount, 1);
});
const configured = {
  MODEL_BASE_URL: 'http://localhost/test',
  MODEL_API_KEY: 'mock-only',
  MODEL_NAME: 'fake',
};

test('a demo reveals one passage at a time; retries, refresh, and parallel clicks keep the same progress', async () => {
  const f = fixture();
  const start = { requestId: 'open', topic: sampleTopic };
  const [a, b] = await Promise.all([f.service.start(start), f.service.start(start)]);
  assert.deepEqual(a, b);
  assert.equal(a.segments.length, 1);
  assert.equal(a.segments[0].mode, 'demo');
  const second = { requestId: 'next', lessonId: a.id, afterSegmentId: a.segments[0].id };
  const [c, d] = await Promise.all([f.service.next(second), f.service.next(second)]);
  assert.equal(c.segments.length, 2);
  assert.deepEqual(c, d);
  const reopened = f.reopen();
  assert.deepEqual(await reopened.next(second), c);
  assert.deepEqual(reopened.get(a.id), c);
  await assert.rejects(reopened.next({ ...second, requestId: 'stale' }), { status: 409 });
  await assert.rejects(reopened.start({ ...start, topic: '改过的标题' }), { status: 409 });
  assert.deepEqual(f.state().chats, [{ id: 'old-thread', messages: [] }]);
});

test('reader mode labels ungenerated source, validates quotes, and bounds passages', async () => {
  const f = fixture();
  await assert.rejects(f.service.start({ requestId: 'no-source', topic: '热力学' }), {
    status: 422,
  });
  const a = await f.service.start({
    requestId: 'start',
    topic: '自带讲义',
    source: '第一段里有细胞。\n第二段讲细胞核。',
  });
  const first = a.segments[0];
  assert.equal(first.mode, 'reading');
  const q = {
    requestId: 'ask',
    lessonId: a.id,
    segmentId: first.id,
    quote: '细胞',
    question: '它是什么？',
  };
  await assert.rejects(f.service.tutor({ ...q, quote: '伪造选区' }), { status: 400 });
  const sidebar = await f.service.tutor(q);
  assert.equal(sidebar.branches[0].messages[1].mode, 'reading');
  assert.deepEqual(sidebar.segments, a.segments);
  assert.deepEqual(await f.service.tutor(q), sidebar);
  const end = await f.service.next({
    requestId: 'advance',
    lessonId: a.id,
    afterSegmentId: first.id,
  });
  assert.equal(end.complete, true);
  await assert.rejects(
    f.service.tutor({
      ...q,
      requestId: 'wrong-branch',
      segmentId: end.segments[1].id,
      branchId: sidebar.branches[0].id,
    }),
    { status: 409 },
  );
  const long = readingPassages(('测'.repeat(449) + '🙂。').repeat(10));
  assert.ok(long.every((p) => p.length <= 450 && !/[\uD800-\uDBFF]$/.test(p)));
});

test('teacher ignores tutor branches; tutor sends only the chosen segment and that anchor’s own history', async (t) => {
  const f = fixture(configured);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    const messages = JSON.parse(opts.body).messages;
    const teacher = messages[0].content.includes('主讲。给');
    calls.push({ teacher, facts: JSON.parse(messages[1].content) });
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: teacher
                ? JSON.stringify({
                    title: '今天的概念',
                    text: '体积变化，可以观察到气球变大。',
                    done: false,
                  })
                : '模型返回的助教解释。',
            },
          },
        ],
      }),
    };
  });
  const a = await f.service.start({
    requestId: 'start',
    topic: '体积',
    source: '第一段。\n第二段。',
  });
  const segment = a.segments[0].id;
  const q = {
    lessonId: a.id,
    segmentId: segment,
    quote: '体积变化',
    question: '独立问题 A',
    requestId: 'ask-a',
  };
  const b = await f.service.tutor(q);
  await f.service.tutor({
    ...q,
    branchId: b.branches[0].id,
    requestId: 'again',
    question: '独立问题 B',
  });
  await f.service.tutor({ ...q, quote: '气球', requestId: 'ask-c', question: '独立问题 C' });
  await f.service.next({ requestId: 'next', lessonId: a.id, afterSegmentId: segment });
  assert.equal(calls.length, 5);
  assert.equal(calls[1].facts.quote, '体积变化');
  assert.match(JSON.stringify(calls[2].facts.history), /独立问题 A/);
  assert.deepEqual(calls[3].facts.history, []);
  assert.doesNotMatch(JSON.stringify(calls[4].facts), /独立问题|助教解释/);
  assert.equal(calls[4].facts.passage, '第二段。');
  assert.equal(f.service.get(a.id).complete, true);
});

test('provider failure keeps the current place and releases the request for retry', async (t) => {
  const f = fixture(configured);
  let attempt = 0;
  t.mock.method(globalThis, 'fetch', async () =>
    ++attempt === 1
      ? { ok: false }
      : {
          ok: true,
          json: async () => ({
            choices: [
              { message: { content: '{"title":"开始","text":"概念正文。","done":false}' } },
            ],
          }),
        },
  );
  const start = { requestId: 'retry', topic: '主题' };
  await assert.rejects(f.service.start(start), { status: 503 });
  assert.deepEqual(f.service.list().lessons, []);
  assert.equal((await f.service.start(start)).segments.length, 1);
});
