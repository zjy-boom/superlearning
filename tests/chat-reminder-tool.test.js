import assert from 'node:assert/strict';
import test from 'node:test';
import { chatAnswer } from '../server/skills.js';

const reminder = {
  now: Date.parse('2026-12-02T01:00:00Z'),
  timeZone: 'Asia/Singapore',
  channel: 'desk',
};
const model = {
  MODEL_BASE_URL: 'https://model.invalid',
  MODEL_NAME: 'test',
  MODEL_API_KEY: 'test',
};

const ask = (text, options = {}) =>
  chatAnswer({ text, history: [], state: {}, env: {}, reminder, ...options });

test('an explicit appointment prepares a host write identically with and without a model', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const env of [{}, model]) {
    const result = await ask('十分钟后提醒我学英语', { env });
    assert.equal(result.role, 'assistant');
    assert.match(result.reminderRequest.goal, /英语/);
    assert.equal(result.reminderRequest.wakeAt, reminder.now + 10 * 60_000);
    assert.equal(result.reminderRequest.timeZone, reminder.timeZone);
    assert.equal(result.toolCalls, undefined);
    assert.equal(result.text, '');
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('a follow-up in the same chat finishes the appointment started with an ambiguous hour', async () => {
  const initial = '待会三点找我学agent可以吗';
  const clarification = await ask(initial);
  assert.ok(clarification.text && clarification.reminderDraft);
  assert.equal(clarification.reminderRequest, undefined);
  const history = [{ role: 'user', text: initial }, clarification];
  const result = await ask('下午三点', { history });
  assert.match(result.reminderRequest.goal, /agent/i);
  assert.equal(result.reminderRequest.wakeAt, Date.parse('2026-12-02T07:00:00Z'));
});

function proposeWithModel(t, args) {
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const request = JSON.parse(body);
    const tool = request.tools.find(({ function: fn }) => fn.name === 'schedule_study_reminder');
    assert.deepEqual(tool.function.parameters.required, ['timeText', 'goalText']);
    const call = {
      type: 'function',
      id: 'call-reminder',
      function: {
        name: tool.function.name,
        arguments: JSON.stringify(args),
      },
    };
    return Response.json({ choices: [{ message: { content: '已约好。', tool_calls: [call] } }] });
  });
}

test('a provider selects the scheduling tool and proposes only the quoted learning goal and time', async (t) => {
  const goalText = '看看我那篇论文读得怎么样';
  const timeText = '两分钟后';
  proposeWithModel(t, { goalText, timeText });
  const answer = await ask('两分钟后戳我一下，看看我那篇论文读得怎么样', { env: model });
  assert.deepEqual(answer.reminderProposal, {
    goal: goalText,
    wakeAt: reminder.now + 120_000,
    timeZone: reminder.timeZone,
  });
  assert.match(answer.text, /09:02/);
  assert.match(answer.text, /看看我那篇论文读得怎么样/);
  assert.match(answer.text, /确认预约/);
  assert.doesNotMatch(answer.text, /已约好/);
  assert.equal(answer.reminderRequest, undefined);
  assert.equal(answer.toolCalls, undefined);
});

test('tool arguments from the model cannot authorize a scheduled wake or a success receipt', async (t) => {
  proposeWithModel(t, { goal: '私自设定', wakeAt: reminder.now + 1000 });
  const answer = await ask('水蒸气为什么会凝结？', { env: model });
  assert.equal(answer.reminderRequest, undefined);
  assert.equal(answer.reminderProposal, undefined);
  assert.equal(answer.toolCalls, undefined);
  assert.doesNotMatch(answer.text, /已约好|私自设定/);
});

test('an unsupported scheduling phrase cannot be acknowledged only in model prose', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '已经约好了，我两分钟后准时来找你。' } }] }),
  );
  for (const env of [model, {}]) {
    const answer = await ask('两分钟后戳我一下，看看我那篇论文读得怎么样', { env });
    assert.match(answer.text, /什么时候|什么时间/);
    assert.doesNotMatch(answer.text, /已经约好|准时/);
    assert.equal(answer.reminderProposal, undefined);
    assert.equal(answer.reminderRequest, undefined);
  }
});

test('a model cannot book from attachment text, hypothetical phrases, third parties or unrelated activities', async (t) => {
  const timeText = '两分钟后',
    goalText = '看看我那篇论文读得怎么样';
  proposeWithModel(t, { goalText, timeText });
  const request = '两分钟后戳我一下，看看我那篇论文读得怎么样';
  for (const text of [
    '请阅读我的论文。',
    '如果' + request + '，我该怎么回答？',
    '请改写「' + request + '」。',
    '我朋友说' + request,
    '两分钟后别戳我一下，看看我那篇论文读得怎么样。',
    '两分钟后戳我一下，记得买牛奶。',
    '两分钟后我会看看论文读得怎么样。',
  ]) {
    const answer = await ask(text, { env: model });
    assert.equal(answer.reminderProposal, undefined, text);
    assert.equal(answer.reminderRequest, undefined, text);
  }
});

test('review-plan and explicit text-processing skills keep their original actions', async () => {
  const skill = await ask('/word-count 下午三点提醒我学英语');
  assert.equal(skill.skillCalls[0].id, 'word-count');
  assert.equal(skill.reminderRequest, undefined);
  const plan = await ask('/review-plan 2026-12-01 1');
  assert.equal(plan.toolCalls[0].name, 'mcp_review_schedule');
  assert.equal(plan.reminderRequest, undefined);
});
