import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advance,
  dueEvent,
  finish,
  initialState,
  pause,
  remaining,
  resume,
  start,
  task,
} from '../public/js/study.js';

test('a session checks in once and records its scheduled end after a late wake-up', () => {
  const state = initialState(0);
  start(state, '复习导数', 'math', 1000, 30000);
  assert.equal(advance(state, 15999), '');
  assert.equal(advance(state, 16000), 'check');
  assert.equal(advance(state, 17000), '');
  assert.equal(advance(state, 80000), 'finish');
  assert.equal(state.sessions[0].ended, 31000);
  assert.equal(state.sessions[0].elapsed, 30000);
  assert.equal(state.sessions[0].taskId, 'math');
  assert.equal(advance(state, 81000), '');
  assert.equal(state.sessions.length, 1);
});

test('pause survives serialization and excludes time spent on a break', () => {
  const state = initialState(0);
  start(state, '阅读', null, 1000, 60000);
  pause(state, 21000);
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(remaining(restored.timer, 500000), 40000);
  assert.equal(dueEvent(restored, 500000), '');
  resume(restored, 500000);
  finish(restored, 505000);
  finish(restored, 506000);
  assert.equal(restored.sessions.length, 1);
  assert.equal(restored.sessions[0].elapsed, 25000);
});

test('idle nudges apply to due unfinished tasks and respect a cooldown', () => {
  const state = initialState(0);
  state.tasks.push(task('明年再做', 5, '2099-01-01'));
  assert.equal(advance(state, 300000), '');
  state.tasks.push(task('背单词', 5, '1969-12-01'));
  assert.equal(advance(state, 300000), 'nudge');
  assert.equal(advance(state, 305000), '');
  state.reminders = false;
  assert.equal(advance(state, 3_000_000), '');
});

test('a demo delivers its check-in without changing the student’s reminder preference', () => {
  const state = initialState(0);
  state.reminders = false;
  start(state, '演示', null, 0, 30000, true);
  assert.equal(advance(state, 15000), 'check');
  assert.equal(state.reminders, false);
  finish(state, 30000);
  start(state, '正常学习', null, 60000, 60000);
  assert.equal(advance(state, 90000), '');
});

test('retrying start preserves the active goal and finishing does not mark the task done', () => {
  const state = initialState();
  const item = task('写提纲');
  state.tasks.push(item);
  start(state, item.title, item.id, 0, 60000);
  start(state, '另一个目标', null, 1000, 30000);
  assert.equal(state.timer.title, '写提纲');
  finish(state, 5000);
  assert.equal(item.done, false);
});
