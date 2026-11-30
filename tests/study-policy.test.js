import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAgreement,
  decideReply,
  makeInvitation,
  prepareDraft,
} from '../server/study-policy.js';

const now = Date.UTC(2026, 3, 1);
const agreement = createAgreement(
  {
    goal: '写一份演讲稿',
    material: '主题是城市中的公共空间',
    wakeAt: '2026-04-02T20:00:00+08:00',
    timeZone: 'Asia/Shanghai',
    tone: 'firm',
  },
  now,
);

test('agreements use an absolute wake time and an explicitly chosen follow-up budget', () => {
  assert.equal(agreement.wakeAt, Date.UTC(2026, 3, 2, 12));
  assert.equal(agreement.maxFollowUps, 0);
  assert.equal(createAgreement({ ...agreement, maxFollowUps: 1 }, now).maxFollowUps, 1);
  for (const change of [
    { goal: '  ' },
    { wakeAt: now - 1 },
    { wakeAt: 'tomorrow' },
    { timeZone: 'x/y' },
    { maxFollowUps: 2 },
    { followUpMinutes: 0 },
  ]) {
    assert.throws(() => createAgreement({ ...agreement, ...change }, now));
  }
});

test('the draft retains provided material and a confirmed stopping point; invitations leave room for offline study', () => {
  const draft = prepareDraft(agreement, '第二个例子');
  assert.ok(draft.body.includes(agreement.material));
  assert.ok(draft.body.includes('第二个例子'));
  const invite = makeInvitation(agreement);
  assert.match(invite, /不用回我/);
  assert.doesNotMatch(invite, /备好了|现在动手|又拖/);
  assert.match(makeInvitation(agreement, { followUp: true, prepared: true }), /草稿也备好了/);
});

test('self-reports preserve the words of the student, including offline work', () => {
  const report = '我下午在纸上写了半页，还没同步';
  assert.equal(decideReply(agreement, report).kind, 'progress');
  assert.equal(decideReply(agreement, report).progress, report);
  assert.equal(decideReply(agreement, '我已经学过了').kind, 'progress');
  assert.equal(decideReply(agreement, '我正在写第二段').kind, 'started');
  assert.equal(decideReply(agreement, '这个目标已经做完了').kind, 'finished');
  assert.notEqual(decideReply(agreement, '我已经做完了第一题').kind, 'finished');
});

test('an explicit current admission allows firmness within the agreed tone', () => {
  const reply = '我还没开始，又在拖';
  assert.match(decideReply(agreement, reply).reply, /现在动手/);
  assert.doesNotMatch(decideReply({ ...agreement, tone: 'gentle' }, reply).reply, /现在动手/);
  assert.doesNotMatch(decideReply(agreement, '我还没开始').reply, /现在动手/);
  assert.match(decideReply(agreement, '一直拖着没动笔').reply, /现在动手/);
  const tired = decideReply(agreement, '我今天实在学不动了');
  assert.match(tired.reply, /先歇会儿/);
  assert.doesNotMatch(tired.reply, /现在动手/);
  assert.equal(tired.progress, undefined);
});

test('an abbreviated past self-report counts even without the aspect particle 了', () => {
  for (const text of ['下午在纸上已写半页', '已写半页', '提前写一点点', '我刚做两道题']) {
    const result = decideReply(agreement, text);
    assert.equal(result.kind, 'progress', text);
    assert.equal(result.progress, text);
  }
  for (const text of [
    '没提前写一点点',
    '我还没写半页',
    '我想提前写一点点',
    '写半页',
    '她提前写一点点',
  ]) {
    assert.equal(decideReply(agreement, text).progress, undefined, text);
  }
});

test('ambiguous messages, conditional statements and negations do not become learning facts', () => {
  for (const text of [
    '嗯',
    '我还没写完',
    '如果我已经写了半页怎么办',
    '她说已经写完了',
    '我不想暂停',
    '我正在写吗？',
    '我打算写半页',
  ]) {
    const result = decideReply(agreement, text);
    assert.equal(result.kind, 'message', text);
    assert.equal(result.progress, undefined);
  }
});

test('pause, reschedule, resume and a confirmed stopping point are distinct', () => {
  assert.equal(decideReply(agreement, '今天别再催了').kind, 'pause');
  assert.equal(decideReply(agreement, '请恢复提醒').kind, 'resume');
  assert.equal(decideReply(agreement, '晚一点再来').kind, 'reschedule');
  assert.equal(decideReply(agreement, '改到明天').kind, 'reschedule');
  const stopped = decideReply(agreement, '先走了，下次从第二个例子接着写');
  assert.equal(stopped.kind, 'stop_point');
  assert.equal(stopped.stopPoint, '第二个例子');
});
