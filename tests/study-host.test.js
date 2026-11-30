import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openStudyHost } from '../server/study-host.js';

const runtime = fileURLToPath(new URL('../.runtime', import.meta.url));
const start = Date.UTC(2026, 4, 1);
const minute = 60_000;
const agreement = {
  goal: '写一段演讲稿',
  material: '学习材料里提到城市绿地和公共空间。',
  wakeAt: start + 10 * minute,
  maxFollowUps: 1,
  followUpMinutes: 2,
};

async function fixture(t, options = {}) {
  await mkdir(runtime, { recursive: true });
  const dir = await mkdtemp(path.join(runtime, 'study-host-test-'));
  let clock = start;
  const config = { dir, now: () => clock, ...options };
  let host = await openStudyHost(config);
  t.after(async () => {
    await host.stop();
    assert.equal(path.dirname(dir), runtime);
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    get host() {
      return host;
    },
    at(value) {
      clock = value;
    },
    async restart() {
      await host.stop();
      host = await openStudyHost(config);
    },
  };
}

test('with the desk closed, the host prepares a real file and recovers the same wake without duplication', async (t) => {
  const f = await fixture(t);
  await f.host.create(agreement);
  await f.host.tick();
  assert.equal(f.host.snapshot().draft, null);
  f.at(agreement.wakeAt - minute);
  await f.host.tick();
  let view = f.host.snapshot();
  assert.equal(view.messages.length, 0);
  const body = await readFile(path.join(f.dir, 'drafts', view.draft.filename), 'utf8');
  assert.ok(body.includes(agreement.material));
  assert.equal(body, view.draft.body);
  await f.restart();
  f.at(agreement.wakeAt);
  await f.host.tick();
  view = f.host.snapshot();
  assert.equal(view.channel.type, 'desk');
  assert.equal(view.messages.length, 1);
  assert.doesNotMatch(
    view.events.map((event) => event.label).join(' '),
    /手机渠道已受理|手机已送达/,
  );
  await f.restart();
  await f.host.tick();
  assert.deepEqual(f.host.snapshot().messages, view.messages);
  f.at(agreement.wakeAt + 2 * minute);
  await f.host.tick();
  assert.equal(f.host.snapshot().messages.length, 2);
  f.at(agreement.wakeAt + 4 * minute);
  await f.host.tick();
  assert.equal(f.host.snapshot().messages.length, 2);
});

test('a pause while the model is thinking cancels its stale decision, and a new appointment runs', async (t) => {
  let planning;
  let release;
  const entered = new Promise((resolve) => {
    planning = resolve;
  });
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const f = await fixture(t, {
    plan: async () => {
      if (calls++ === 0) {
        planning();
        await blocked;
      }
      return { action: 'invite', text: '可以开始今天的学习了。', mode: 'local' };
    },
  });
  await f.host.create(agreement);
  f.at(agreement.wakeAt);
  const inFlight = f.host.tick();
  await entered;
  try {
    await f.host.pause();
    await f.host.reschedule(agreement.wakeAt + minute);
  } finally {
    release();
  }
  await inFlight;
  assert.equal(f.host.snapshot().messages.length, 0);
  f.at(agreement.wakeAt + minute);
  await f.host.tick();
  assert.equal(f.host.snapshot().messages.length, 1);
  assert.equal(calls, 2);
});

test('student-reported offline progress survives a restart and cancels the queued follow-up', async (t) => {
  const f = await fixture(t);
  await f.host.create(agreement);
  f.at(agreement.wakeAt);
  await f.host.tick();
  const report = '我下午在纸上写了半页，还没同步';
  f.at(agreement.wakeAt + minute);
  await f.host.receive(report, 'telegram:20');
  const acknowledged = f.host.snapshot();
  assert.equal(acknowledged.agreement.status, 'engaged');
  assert.ok(acknowledged.events.some((event) => event.label.includes(report)));
  await f.restart();
  await f.host.receive(report, 'telegram:20');
  f.at(agreement.wakeAt + 2 * minute);
  await f.host.tick();
  assert.deepEqual(f.host.snapshot().messages, acknowledged.messages);
});

test('an uncertain phone delivery stays on the desk without another outgoing nudge', async (t) => {
  const f = await fixture(t);
  let attempts = 0;
  f.host.setChannel({
    async send() {
      attempts++;
      throw new Error('connection lost');
    },
  });
  await f.host.create(agreement);
  f.at(agreement.wakeAt);
  await f.host.tick();
  assert.equal(attempts, 1);
  const view = f.host.snapshot();
  assert.equal(view.messages.length, 1);
  assert.ok(view.events.some((event) => event.label.includes('投递结果未知')));
  f.at(agreement.wakeAt + 2 * minute);
  await f.host.tick();
  assert.equal(attempts, 1);
});

test('student writing is saved verbatim, survives a restart and rejects an older tab', async (t) => {
  const f = await fixture(t);
  const view = await f.host.create(agreement);
  const firstSave = {
    agreementId: view.agreement.id,
    writingRevision: view.agreement.writingRevision,
  };
  const text = '  我每天经过这片绿地。\n\n它让我想到一个问题。';
  await f.host.write({ ...firstSave, text });
  f.at(agreement.wakeAt);
  await f.host.tick();
  await f.restart();
  assert.equal(f.host.snapshot().agreement.writing, text);
  assert.equal(f.host.snapshot().agreement.status, 'engaged');
  assert.equal(f.host.snapshot().messages.length, 0);
  await assert.rejects(f.host.write({ ...firstSave, text: '旧标签页的草稿' }), { status: 409 });
  assert.equal(f.host.snapshot().agreement.writing, text);
  const revision = f.host.snapshot().agreement.writingRevision;
  const saved = await readFile(
    path.join(f.dir, 'drafts', `${firstSave.agreementId}-student-${revision}.md`),
    'utf8',
  );
  assert.equal(saved, text);
});
