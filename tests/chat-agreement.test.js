import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { openStudyHost } from '../server/study-host.js';

const initial = Date.parse('2026-12-02T14:30:00+08:00');
const zone = 'Asia/Singapore';

async function workspace(t, plan, env = {}) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'chat-reminder-'));
  let time = initial;
  const open = () => openStudyHost({ dir, now: () => time, plan, env });
  let host = await open();
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    get host() {
      return host;
    },
    advance(ms) {
      time += ms;
    },
    async restart() {
      await host.stop();
      host = await open();
    },
  };
}

test('the screenshot request books through chat; a retry and restart keep one wake and one mobile delivery', async (t) => {
  const work = await workspace(t, async () => ({
    action: 'invite',
    mode: 'model',
    text: '先写一个 agent 可以用的工具。',
  }));
  const input = { text: '待会三点找我学agent可以吗', timeZone: zone, requestId: 'book-three' };
  const sent = [];
  const phone = {
    type: 'webpush',
    send: async (text) => {
      sent.push(text);
      return { accepted: true };
    },
  };
  work.host.setChannel(phone);
  const thread = await work.host.chat(input);
  const msg = thread.messages.at(-1);
  assert.equal(msg.toolCalls?.[0]?.name, 'schedule_study_reminder');
  assert.equal(msg.toolCalls[0].status, 'ok');
  assert.match(msg.text, /15:00/);
  assert.equal(msg.reminderReceipt.agreementId, work.host.snapshot().agreement.id);
  assert.equal(work.host.snapshot().agreement.wakeAt, initial + 30 * 60_000);
  assert.match(work.host.snapshot().agreement.goal, /agent/i);
  await work.restart();
  work.host.setChannel(phone);
  const retried = await work.host.chat(input);
  assert.equal(retried.id, thread.id);
  assert.equal(retried.messages.length, 2);
  work.advance(30 * 60_000);
  await work.host.tick();
  await work.host.tick();
  assert.equal(sent.length, 1);
});

test('a clarification survives refresh, keeps its goal and cannot be answered from another chat or workspace', async (t) => {
  const work = await workspace(t);
  const other = await workspace(t);
  const thread = await work.host.chat({ text: '三点提醒我学线代', timeZone: zone });
  const first = thread.messages.at(-1);
  assert.ok(first.reminderDraft);
  assert.ok(!first.reminderReceipt);
  assert.equal(work.host.snapshot().agreement, null);
  await work.restart();
  await work.host.chat({ text: '下午三点', timeZone: zone });
  assert.equal(work.host.snapshot().agreement, null);
  await assert.rejects(other.host.chat({ id: thread.id, text: '下午三点', timeZone: zone }), {
    status: 404,
  });
  const saved = await work.host.chat({ id: thread.id, text: '下午三点', timeZone: zone });
  assert.match(saved.messages.at(-1).text, /手机通知/);
  assert.equal(work.host.snapshot().agreement.wakeAt, initial + 30 * 60_000);
  assert.match(work.host.snapshot().agreement.goal, /线代/);
  assert.equal(other.host.snapshot().agreement, null);
});

test('model-selected wording becomes a preview and only the next confirmation installs it', async (t) => {
  const work = await workspace(t, undefined, {
    MODEL_BASE_URL: 'https://model.invalid',
    MODEL_API_KEY: 'synthetic',
    MODEL_NAME: 'test',
  });
  const model = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            role: 'assistant',
            tool_calls: [
              {
                id: 'schedule-preview',
                type: 'function',
                function: {
                  name: 'schedule_study_reminder',
                  arguments: JSON.stringify({ timeText: '两分钟后', goalText: '论文读得怎么样' }),
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const preview = await work.host.chat({
    text: '两分钟后戳我一下，看看我那篇论文读得怎么样',
    timeZone: zone,
  });
  assert.ok(preview.messages.at(-1).reminderProposal);
  assert.equal(work.host.snapshot().agreement, null);
  await work.restart();
  const saved = await work.host.chat({ id: preview.id, text: '确认预约', timeZone: zone });
  assert.equal(
    saved.messages.at(-1).reminderReceipt?.agreementId,
    work.host.snapshot().agreement.id,
  );
  assert.equal(work.host.snapshot().agreement.wakeAt, initial + 120000);
  assert.equal(model.mock.callCount(), 1);
});

test('an existing agreement requires explicit replacement and an outdated confirmation cannot close a newer agreement', async (t) => {
  const work = await workspace(t);
  const old = (await work.host.create({ goal: '英语阅读', wakeAt: initial + 5 * 60_000 }))
    .agreement;
  const phrase = '今天下午三点提醒我学线代';
  const first = await work.host.chat({ text: phrase, timeZone: zone });
  assert.ok(first.messages.at(-1).reminderReplacement);
  assert.equal(work.host.snapshot().agreement.id, old.id);
  await work.host.reschedule(initial + 8 * 60_000);
  const stale = await work.host.chat({ id: first.id, text: '确认替换', timeZone: zone });
  assert.equal(stale.messages.at(-1).toolCalls[0].status, 'error');
  assert.equal(work.host.snapshot().agreement.id, old.id);
  const second = await work.host.chat({ text: phrase, timeZone: zone });
  const undo = await work.host.chat({ id: second.id, text: '保留原约定', timeZone: zone });
  assert.ok(!undo.messages.at(-1).reminderReceipt);
  assert.equal(work.host.snapshot().agreement.id, old.id);
  const third = await work.host.chat({ text: phrase, timeZone: zone });
  const confirm = { id: third.id, text: '确认替换', timeZone: zone, requestId: 'confirm' };
  const installed = (await work.host.chat(confirm)).messages.at(-1).reminderReceipt;
  assert.ok(installed);
  assert.notEqual(installed.agreementId, old.id);
  assert.match(work.host.snapshot().agreement.goal, /线代/);
  assert.equal(
    (await work.host.chat(confirm)).messages.at(-1).reminderReceipt.agreementId,
    installed.agreementId,
  );
});
