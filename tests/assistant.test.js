import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';
import { answerQuestion } from '../server/assistant.js';

test('ordinary threads work without an agreement and survive restart', async (t) => {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'thread-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const h = await openStudyHost({ dir });
  const thread = await h.chat({ text: '统计字数：明天见' });
  assert.match(thread.messages[1].text, /3 个/);
  const second = await h.chat({ id: thread.id, text: '整理成清单：打印讲义；出门' });
  assert.match(second.messages[3].text, /• 打印讲义\n• 出门/);
  assert.equal(h.snapshot().agreement, null);
  await h.stop();
  const reopened = await openStudyHost({ dir });
  assert.deepEqual(reopened.chats(), [second]);
  await reopened.stop();
});

test('general model prompt answers outside the study workflow and keeps conversation context', async (t) => {
  let messages;
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    messages = JSON.parse(opts.body).messages;
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '可以写成：请确认会议时间。' } }] }),
    };
  });
  const answer = await answerQuestion('写得更正式些', [{ role: 'user', text: '写一封会议邀请' }], {
    MODEL_NAME: 'test',
    MODEL_BASE_URL: 'https://example.invalid',
    MODEL_API_KEY: 'test',
  });
  assert.match(answer, /会议/);
  assert.equal(messages[1].content, '写一封会议邀请');
  assert.equal(messages.at(-1).content, '写得更正式些');
});
