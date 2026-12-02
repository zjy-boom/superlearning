import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

test('reopened, replayed and continued threads show safe text for a historical assistant protocol leak', async (t) => {
  const f = await fixture(t);
  const userText = '请解释这个原样引用的标记 <｜｜DSML｜｜invoke>';
  const request = { text: userText, requestId: 'old-chat' };
  const initialChat = await f.host.chat(request);
  const file = path.join(f.dir, 'state.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  saved.chats[0].messages[1].text =
    '<｜｜DSML｜｜function_calls><｜｜DSML｜｜invoke name="document_read">opaque-document-id</｜｜DSML｜｜invoke></｜｜DSML｜｜function_calls>';
  await writeFile(file, JSON.stringify(saved));
  await f.restart();
  const thread = f.host.chats()[0];
  assert.equal(thread.messages[0].text, userText);
  assert.doesNotMatch(thread.messages[1].text, /DSML|opaque-document-id/);
  assert.ok(thread.messages[1].text.trim());
  const replay = await f.host.chat(request);
  assert.deepEqual(replay, thread);
  const next = await f.host.chat({ id: initialChat.id, text: '接着说' });
  assert.deepEqual(next.messages.slice(0, 2), thread.messages);
});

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

test('a synced note can inform a desk invitation without leaking its title or counting study time', async (t) => {
  const f = await fixture(t);
  const phone = [];
  f.host.setChannel({
    send: async (text) => {
      phone.push(text);
      return { accepted: true };
    },
  });
  await f.host.create(agreement);
  const { code } = await f.host.obsidian.manage({ action: 'pair' });
  const { token } = await f.host.obsidian.pair({ code, folder: '我的笔记' });
  const note = {
    op: 'upsert',
    path: '演讲提纲.md',
    markdown: '今天想到一个新的开场。',
    baseline: false,
    mtime: agreement.wakeAt - minute,
  };
  f.at(note.mtime);
  await f.host.obsidian.sync(token, { ...note, seq: 1 });
  f.at(agreement.wakeAt);
  await f.host.tick();
  const view = f.host.snapshot();
  assert.match(view.messages[0].text, /演讲提纲/);
  assert.doesNotMatch(view.messages[0].text, /今天想到一个|已经完成|学了.*分钟/);
  assert.equal(phone.length, 1);
  assert.doesNotMatch(phone[0], /演讲提纲|今天想到一个/);
  const timeBefore = f.host.studyTime();
  f.at(agreement.wakeAt + minute);
  await f.host.obsidian.sync(token, {
    ...note,
    seq: 2,
    mtime: agreement.wakeAt + minute,
    markdown: '试过另一个开场。',
  });
  await f.restart();
  f.at(agreement.wakeAt + 2 * minute);
  await f.host.tick();
  assert.equal(f.host.snapshot().messages.length, 1);
  assert.equal(f.host.snapshot().agreement.status, 'quiet');
  assert.match(f.host.snapshot().events.at(-1).label, /本轮不再跟进/);
  assert.deepEqual(f.host.studyTime(), timeBefore);
});

test('an edit synced while a decision is in flight makes the next tick reconsider with current data', async (t) => {
  let entered, release;
  const waiting = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const contexts = [];
  const f = await fixture(t, {
    plan: async (_a, context) => {
      contexts.push(context);
      if (contexts.length === 1) {
        entered();
        await gate;
      }
      return { action: 'invite', text: '从这一步开始。', mode: 'local' };
    },
  });
  const { code } = await f.host.obsidian.manage({ action: 'pair' });
  const { token } = await f.host.obsidian.pair({ code, folder: '我的笔记' });
  await f.host.create(agreement);
  f.at(agreement.wakeAt);
  const inFlight = f.host.tick();
  await waiting;
  try {
    await f.host.obsidian.sync(token, {
      seq: 1,
      op: 'upsert',
      path: '开场.md',
      mtime: agreement.wakeAt,
      baseline: false,
      markdown: '写下一个问题。',
    });
  } finally {
    release();
  }
  await inFlight;
  assert.equal(f.host.snapshot().messages.length, 0);
  await f.host.tick();
  assert.equal(f.host.snapshot().messages.length, 1);
  assert.deepEqual(contexts[0].recentNotes, []);
  assert.equal(contexts[1].recentNotes[0].title, '开场');
  assert.notEqual(contexts[1].databasePath, contexts[0].databasePath);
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
