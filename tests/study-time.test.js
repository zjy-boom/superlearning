import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { changeTime, emptyTime } from '../server/study-time.js';
import { openStudyHost } from '../server/study-host.js';

test('calendar follows real local midnights through a daylight saving change', () => {
  const log = emptyTime();
  changeTime(
    log,
    { kind: 'start', version: 0, zone: 'America/New_York' },
    Date.parse('2026-03-08T04:50:00Z'),
  );
  const stop = () =>
    changeTime(log, { kind: 'stop', version: 1 }, Date.parse('2026-03-09T04:10:00Z'));
  stop();
  assert.throws(stop, { status: 409 });
  assert.deepEqual(log.timedMs, {
    '2026-03-07': 600000,
    '2026-03-08': 23 * 3600000,
    '2026-03-09': 600000,
  });
});

test('daily manual minutes can be corrected or cleared and conflicting edits are rejected', () => {
  const log = emptyTime();
  const set = (previous, minutes, date = '2026-11-27') =>
    changeTime(
      log,
      { kind: 'manual', date, previous, minutes, zone: 'Asia/Singapore' },
      Date.parse('2026-11-26T17:00Z'),
    );
  set(0, 30);
  set(0, 30);
  assert.throws(() => set(0, 45), { status: 409 });
  assert.equal(log.manualMinutes['2026-11-27'], 30);
  for (const date of ['2026-11-28', '2026-02-30'])
    assert.throws(() => set(0, 15, date), { status: 400 });
  assert.throws(() => set(30, -1), { status: 400 });
  set(30, 0);
  assert.deepEqual(log.manualMinutes, {});
});

test('timer survives restart and splits across midnight in the starting time zone', async (t) => {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'heatmap-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let at = Date.parse('2026-11-26T15:45Z');
  const config = { dir, now: () => at };
  const first = await openStudyHost(config);
  await first.changeStudyTime({ kind: 'start', version: 0, zone: 'Asia/Singapore' });
  await first.stop();
  at = Date.parse('2026-11-26T16:15Z');
  const second = await openStudyHost(config);
  t.after(() => second.stop());
  assert.equal(second.studyTime().active.zone, 'Asia/Singapore');
  const stopped = await second.changeStudyTime({ kind: 'stop', version: 1, zone: 'UTC' });
  assert.deepEqual(stopped.timedMs, { '2026-11-26': 900000, '2026-11-27': 900000 });
  assert.equal(stopped.active, null);
});
