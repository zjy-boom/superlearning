import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReminderTurn, resolveReminderTime } from '../server/chat-reminder-intent.js';

const timeZone = 'Asia/Singapore';
const date = (clock) => Date.parse('2026-12-02T' + clock + '+08:00');

test('provider time evidence must be an unambiguous standalone time fragment', () => {
  assert.equal(
    resolveReminderTime('在明天下午三点', date('14:30'), timeZone),
    date('15:00') + 86400000,
  );
  assert.equal(resolveReminderTime('待会三点！', date('14:30'), timeZone), date('15:00'));
  for (const value of [
    '三点',
    '不要下午三点',
    '文中提到上午八点',
    '明天下午三点或下午四点',
    '今天 07:00',
    '如果三点',
  ]) {
    assert.equal(resolveReminderTime(value, date('14:30'), timeZone), null, value);
  }
});
function turn(text, now = date('09:00'), history = [], zone = timeZone) {
  return parseReminderTurn({ text, now, timeZone: zone, history });
}
function after(result) {
  assert.equal(result.status, 'clarify');
  return [{ role: 'assistant', reminderDraft: JSON.parse(JSON.stringify(result.draft)) }];
}

test('the screenshot books a near-term appointment, or resolves its clock through the same chat', () => {
  const question = '待会三点找我学agent可以吗';
  assert.deepEqual(turn(question, date('14:30')), {
    status: 'ready',
    goal: '学agent',
    wakeAt: date('15:00'),
    timeZone,
  });
  const draft = turn(question);
  assert.match(draft.text, /上午还是下午/);
  assert.equal(draft.draft.originalText, question);
  assert.deepEqual(turn('下午', date('09:02'), after(draft)), {
    status: 'ready',
    goal: '学agent',
    wakeAt: date('15:00'),
    timeZone,
  });
  assert.deepEqual(turn('下午三点', date('09:02'), after(draft)), {
    status: 'ready',
    goal: '学agent',
    wakeAt: date('15:00'),
    timeZone,
  });
});

test('explicit clocks, elapsed minutes, and days are interpreted at the user timezone', () => {
  for (const [question, expected] of [
    ['请在今天下午三点半提醒我复习英语', date('15:30')],
    ['明天 15:30 叫我学英语', date('15:30') + 86400000],
    ['明早八点一刻找我学英语', date('08:15') + 86400000],
    ['下午三点四十五分来找我学 agent 吧', date('15:45')],
    ['两分钟后提醒我学 agent', date('09:02')],
    ['24 小时后提醒我复习', date('09:00') + 86400000],
    ['半个小时后叫我学习', date('09:30')],
    ['约个学习提醒，16:00 复习线代', date('16:00')],
  ]) {
    const result = turn(question);
    assert.equal(result?.status, 'ready', question);
    assert.equal(result.wakeAt, expected, question);
  }
});

test('missing details persist only until an immediate relevant response', () => {
  const withoutGoal = turn('两分钟后提醒我');
  const history = after(withoutGoal);
  assert.equal(turn('英语', date('09:01'), history).wakeAt, date('09:02'));
  assert.equal(turn('什么是条件概率？', date('09:01'), history), null);
  assert.equal(turn('算了', date('09:01'), history).status, 'cancelled');
  assert.equal(
    turn('线性代数', date('09:01'), [...history, { role: 'assistant', text: '另一个话题' }]),
    null,
  );
  const withoutTime = turn('请提醒我学英语');
  assert.equal(turn('明天下午三点', date('09:02'), after(withoutTime)).goal, '学英语');
  const past = turn('今天早上八点叫我学中文');
  assert.match(past.text, /已经过了/);
  assert.equal(turn('明天', date('09:02'), after(past)).wakeAt, date('08:00') + 86400000);
  assert.equal(turn('英语', date('09:03'), history).status, 'clarify');
});

test('mentions, other tasks and hypothetical reminders cannot schedule a study wake', () => {
  for (const q of [
    '待会',
    '我打算下午三点学agent',
    '如果下午三点提醒我学英语，会怎么样？',
    '比如三点叫我学英语',
    '把“三点提醒我学习”翻译成英文',
    '我朋友说三点找我学英语',
    '请不要三点找我学英语',
    '你有设置提醒的功能吗？',
    '能不能告诉我怎么设置学习提醒',
    '/mcp 三点提醒我学习',
    '下午三点提醒我取快递',
    '每天三点提醒我学英语',
    '若是个工具，会怎么提醒我学习',
    '你刚才叫我学英语了吗？',
  ])
    assert.equal(turn(q), null, q);
});

test('daylight-saving gaps and repeated hours require clarification, and elapsed times cross them exactly', () => {
  const zone = 'America/New_York';
  const spring = Date.parse('2026-03-08T00:30:00-05:00');
  const fall = Date.parse('2026-11-01T00:30:00-04:00');
  assert.match(turn('今天02:30提醒我复习', spring, [], zone).text, /时钟/);
  assert.match(turn('今天01:30提醒我复习', fall, [], zone).text, /时钟/);
  assert.equal(turn('三小时后提醒我学英语', spring, [], zone).wakeAt, spring + 10800000);
  assert.equal(
    turn('今天03:30提醒我复习', spring, [], zone).wakeAt,
    Date.parse('2026-03-08T03:30:00-04:00'),
  );
});
