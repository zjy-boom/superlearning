export const STORAGE_KEY = 'kanshan.study.v1';
export const uid = () => globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + Math.random();
export const localDay = (time = Date.now()) => new Date(time).toLocaleDateString('sv-SE');

export function task(title, minutes = 25, day = localDay()) {
  return { id: uid(), title, minutes, day, done: false };
}

export function message(role, text, extra = {}) {
  return { id: uid(), role, text, time: Date.now(), ...extra };
}

export function initialState(now = Date.now()) {
  return {
    version: 1,
    tasks: [],
    sessions: [],
    timer: null,
    minutes: 25,
    reminders: true,
    desktopAlerts: false,
    nextNudge: now + 5 * 60_000,
    messages: [
      message(
        'assistant',
        '我把旁边的位置留给你了。今天想学点什么？告诉我一个目标，我们一起找出第一步。',
      ),
    ],
  };
}

export function start(
  state,
  title,
  taskId,
  now = Date.now(),
  duration = state.minutes * 60_000,
  demo = false,
) {
  if (state.timer) return;
  state.timer = {
    id: uid(),
    title,
    taskId,
    duration,
    remaining: duration,
    end: now + duration,
    checked: false,
    demo,
  };
  state.messages.push(
    message(
      'assistant',
      '我陪你开始「' +
        title +
        '」。' +
        (state.reminders || demo
          ? '先打开手边的材料，到一半时我会来看看。'
          : '先打开手边的材料，我们收尾时再见。'),
    ),
  );
}

export function remaining(timer, now = Date.now()) {
  return Math.max(0, timer.end === null ? timer.remaining : timer.end - now);
}

export function pause(state, now = Date.now()) {
  if (!state.timer || state.timer.end === null || remaining(state.timer, now) === 0) return;
  state.timer.remaining = remaining(state.timer, now);
  state.timer.end = null;
}

export function resume(state, now = Date.now()) {
  if (state.timer?.end === null) state.timer.end = now + state.timer.remaining;
}

export function finish(state, now = Date.now()) {
  const timer = state.timer;
  if (!timer) return;
  const ended = timer.end === null ? now : Math.min(now, timer.end);
  state.sessions.unshift({
    id: timer.id,
    title: timer.title,
    taskId: timer.taskId,
    ended,
    elapsed: Math.max(0, timer.duration - remaining(timer, now)),
    note: '',
    reviewed: false,
  });
  state.timer = null;
  state.nextNudge = now + 5 * 60_000;
  state.messages.push(
    message(
      'assistant',
      '「' + timer.title + '」这轮结束了。写下一件你现在会做的事，或者留一句下次从哪里继续。',
    ),
  );
}

export function dueEvent(state, now = Date.now()) {
  const t = state.timer;
  if (t && t.end !== null) {
    if (remaining(t, now) === 0) return 'finish';
    if ((state.reminders || t.demo) && !t.checked && remaining(t, now) <= t.duration / 2)
      return 'check';
  }
  if (
    !t &&
    state.reminders &&
    now >= state.nextNudge &&
    state.tasks.some((item) => !item.done && item.day <= localDay(now))
  )
    return 'nudge';
  return '';
}

export function advance(state, now = Date.now()) {
  const event = dueEvent(state, now);
  if (event === 'finish') finish(state, now);
  if (event === 'check') {
    state.timer.checked = true;
    state.messages.push(
      message(
        'assistant',
        '学到一半啦。「' + state.timer.title + '」进展怎么样？如果卡住了，把最难的那一步告诉我。',
      ),
    );
  }
  if (event === 'nudge') {
    const next = state.tasks.find((item) => !item.done && item.day <= localDay(now));
    state.messages.push(
      message('assistant', '还想一起做「' + next.title + '」吗？先用一分钟翻到对应的那页就好。'),
    );
    state.nextNudge = now + 30 * 60_000;
  }
  return event;
}
