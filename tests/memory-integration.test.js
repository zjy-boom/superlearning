import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { openStudyHost } from '../server/study-host.js';

async function hostFor(t, options = {}) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'memory-integration-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const open = () => openStudyHost({ dir, ...options });
  return { host: await open(), open };
}

test('a fresh chat recalls the current course after restart; retrying a forgotten write is harmless', async (t) => {
  let { host, open } = await hostFor(t);
  t.after(() => host.stop());
  const save = { text: '记住：线代学到第三章', requestId: 'first-stop' };
  const original = await host.chat(save);
  const [fact] = host.memory.list();
  assert.equal(fact.sourceChatId, original.id);
  await host.stop();
  host = await open();
  assert.match((await host.chat({ text: '线性代数学到哪里了？' })).messages.at(-1).text, /第三章/);
  assert.doesNotMatch(
    (await host.chat({ text: '英语学到哪里了？' })).messages.at(-1).text,
    /第三章/,
  );
  await host.chat({ text: '记住：线代学到第五章' });
  const changed = host.memory.list()[0];
  assert.equal(changed.id, fact.id);
  assert.ok(changed.revision > fact.revision);
  const latest = (await host.chat({ text: '线代学到哪里了？' })).messages.at(-1);
  assert.match(latest.text, /第五章/);
  assert.doesNotMatch(latest.text, /第三章/);
  const remove = { text: '忘记：线代学到第五章', requestId: 'remove-stop' };
  const forgotten = await host.chat(remove);
  assert.equal((await host.chat(remove)).id, forgotten.id);
  assert.equal((await host.chat(save)).id, original.id);
  await assert.rejects(host.chat({ ...save, text: '记住：英语学到第三章' }), { status: 409 });
  assert.deepEqual(host.memory.list(), []);
  assert.doesNotMatch(
    (await host.chat({ id: original.id, text: '线代学到哪里了？' })).messages.at(-1).text,
    /第三章|第五章/,
  );
});

test('a wake discards a superseded stop and delivers only a generic notification', async (t) => {
  let at = Date.now();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const prompts = [],
    sent = [];
  const { host } = await hostFor(t, {
    now: () => at,
    plan: async (_a, context) => {
      const facts = context.learningMemories.map((m) => m.text);
      prompts.push(facts);
      if (prompts.length === 1) {
        started.resolve();
        await release.promise;
      }
      return { action: 'invite', mode: 'model', text: facts.join(' ') };
    },
  });
  t.after(() => host.stop());
  host.setChannel({
    send: async (text) => {
      sent.push(text);
      return { accepted: true };
    },
  });
  for (const [topic, text] of [
    ['线代', '停在特征向量'],
    ['英语', '停在虚拟语气'],
  ])
    host.memory.apply({
      action: 'add',
      requestId: topic === '线代' ? 'math' : 'english',
      kind: 'progress',
      topic,
      text,
    });
  await host.create({ goal: '复习线性代数', wakeAt: at + 1000 });
  at += 1000;
  const pending = host.tick();
  await started.promise;
  host.memory.apply({
    action: 'add',
    requestId: 'new-stop',
    kind: 'progress',
    topic: '线代',
    text: '接着做对角化',
  });
  release.resolve();
  await pending;
  assert.deepEqual(sent, []);
  assert.equal(host.snapshot().agreement.status, 'scheduled');
  await host.tick();
  assert.deepEqual(prompts, [['停在特征向量'], ['接着做对角化']]);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /对角化|特征向量|虚拟语气/);
  assert.match(host.snapshot().messages.at(-1).text, /对角化/);
});

test('the local scheduler can pick up the last saved course stop with the desk closed', async (t) => {
  let at = Date.now();
  const { host, open } = await hostFor(t, { now: () => at });
  await host.chat({ text: '记住：线代学到相似矩阵' });
  await host.create({ goal: '复习线性代数', wakeAt: at + 1000 });
  await host.stop();
  const cloud = await open();
  t.after(() => cloud.stop());
  const sent = [];
  cloud.setChannel({
    send: async (text) => {
      sent.push(text);
      return { accepted: true };
    },
  });
  at += 1000;
  await cloud.tick();
  assert.match(cloud.snapshot().messages.at(-1).text, /相似矩阵/);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0], /相似矩阵/);
});

test('an exercise wake finds its course through the bound notebook', async (t) => {
  let at = Date.now();
  let recalled;
  const { host } = await hostFor(t, {
    now: () => at,
    plan: async (_agreement, context) => {
      recalled = context.learningMemories.map((row) => row.text);
      return { action: 'wait', mode: 'model' };
    },
  });
  t.after(() => host.stop());
  const book = await host.changeNotebook({
    action: 'create',
    requestId: 'mathbook',
    title: '线性代数',
    sections: [{ title: '行列式', text: '行列式可以描述线性映射下的体积变化。' }],
  });
  await host.chat({ text: '记住：线代学到行列式展开' });
  await host.chat({ text: '记住：英语学到虚拟语气' });
  await host.create({
    goal: '做今天这道题',
    wakeAt: at + 1000,
    exercise: { notebookId: book.id, sectionId: book.sections[0].id },
  });
  at += 1000;
  await host.tick();
  assert.deepEqual(recalled, ['线代学到行列式展开']);
});

test('tonight uses the agreement timezone, and retrying a one-off pause leaves the next agreement intact', async (t) => {
  const at = Date.parse('2026-11-30T23:30:00+08:00');
  const { host } = await hostFor(t, { now: () => at });
  t.after(() => host.stop());
  await host.create({ goal: '今晚学英语', wakeAt: at + 5 * 60_000, timeZone: 'Asia/Singapore' });
  const request = { text: '今晚别催我', requestId: 'tonight' };
  const paused = await host.chat(request);
  assert.equal(host.snapshot().agreement.status, 'paused');
  await host.reschedule(at + 60 * 60_000);
  assert.equal((await host.chat(request)).id, paused.id);
  await host.chat({ text: '今晚别催我' });
  assert.equal(host.snapshot().agreement.status, 'scheduled');
  await host.chat({ text: '这次别催我' });
  assert.equal(host.snapshot().agreement.status, 'paused');
  assert.deepEqual(host.memory.list(), []);
});
