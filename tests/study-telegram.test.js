import assert from 'node:assert/strict';
import test from 'node:test';
import { createTelegramChannel } from '../server/study-telegram.js';

const accepted = (result) => ({ ok: true, json: async () => ({ ok: true, result }) });
const waitForAbort = (signal) =>
  new Promise((_, reject) => {
    if (signal.aborted) reject(new Error('aborted'));
    else signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });

test('Telegram binds one private conversation and persists the cursor only after handling its reply', async (t) => {
  let offset = 10;
  const reads = [];
  const replies = [];
  let settled;
  const idle = new Promise((resolve) => {
    settled = resolve;
  });
  const message = (id, chat, text) => ({ update_id: id, message: { chat, text } });
  const ours = { type: 'private', id: 730 };
  const channel = createTelegramChannel({
    token: 'test-token',
    chatId: '730',
    readOffset: () => offset,
    saveOffset: (next) => {
      offset = next;
    },
    onReply: (reply) => {
      replies.push(reply);
      assert.equal(offset, 13);
    },
    fetchImpl: async (url, { signal, body }) => {
      assert.ok(url.endsWith('/getUpdates'));
      reads.push(JSON.parse(body));
      if (reads.length === 1)
        return accepted([
          message(9, ours, '重复'),
          message(10, { type: 'private', id: 555 }, '别人的私聊'),
          message(11, { type: 'group', id: -730 }, '群消息'),
          message(12, ours, '/start'),
          message(13, ours, '下午在纸上写了一句'),
        ]);
      settled();
      return waitForAbort(signal);
    },
  });
  t.after(() => channel.stop());
  channel.start();
  channel.start();
  await idle;
  assert.deepEqual(replies, [{ id: 'telegram:13', text: '下午在纸上写了一句' }]);
  assert.deepEqual(
    reads.map((read) => read.offset),
    [10, 14],
  );
  assert.deepEqual(reads[0].allowed_updates, ['message']);
});

test('Telegram leaves a failed incoming reply unconfirmed across a restart', async () => {
  let offset = 42;
  let attempts = 0;
  let notifyFailure, notifySuccess;
  const failed = new Promise((resolve) => {
    notifyFailure = resolve;
  });
  const committed = new Promise((resolve) => {
    notifySuccess = resolve;
  });
  const channel = createTelegramChannel({
    token: 'test-token',
    chatId: 123,
    readOffset: () => offset,
    saveOffset: (next) => {
      offset = next;
      notifySuccess();
    },
    async onReply() {
      attempts++;
      if (attempts === 1) throw new Error('private message or credential');
    },
    onError: notifyFailure,
    fetchImpl: async (_url, { body, signal }) => {
      if (JSON.parse(body).offset !== 42) return waitForAbort(signal);
      return accepted([
        { update_id: 42, message: { chat: { id: 123, type: 'private' }, text: '开工' } },
      ]);
    },
  });
  try {
    channel.start();
    assert.doesNotMatch((await failed).message, /private message or credential/);
    await channel.stop();
    assert.equal(offset, 42);
    channel.start();
    await committed;
    assert.equal(attempts, 2);
    assert.equal(offset, 43);
  } finally {
    await channel.stop();
  }
});

test('outbound status means acceptance and ambiguous failures are redacted without resending', async () => {
  const payloads = [];
  const channel = createTelegramChannel({
    token: 'private-test-token',
    chatId: 456,
    fetchImpl: async (url, { body }) => {
      assert.ok(url.endsWith('/sendMessage'));
      payloads.push(JSON.parse(body));
      if (payloads.length === 2) throw new Error('private-test-token and private body');
      return accepted({ message_id: 7 });
    },
  });
  assert.deepEqual(await channel.send('先写一句'), { accepted: true });
  await assert.rejects(channel.send('再写一句'), /Telegram 请求结果未知/);
  await assert.rejects(channel.send(' '), /长度/);
  assert.deepEqual(payloads, [
    { chat_id: '456', text: '先写一句' },
    { chat_id: '456', text: '再写一句' },
  ]);
});
