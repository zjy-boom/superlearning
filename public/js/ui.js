const paths = {
  desk: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  plan: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M8 2v4m8-4v4M8 12l2 2 5-5m-7 8h8"/>',
  book: '<path d="M3 5c4-1 6-1 9 1 3-2 5-2 9-1v14c-4-1-6-1-9 1-3-2-5-2-9-1ZM12 6v14"/>',
  settings:
    '<path d="m9 3 1-1h4l1 3 3 .8 2 .2 2 3-2 2v2l2 2-2 3-3-.1-2 1-1 3h-4l-1-3-2-1-3 .1-2-3 2-2v-2l-2-2 2-3 3-.2 2-.8Z"/><circle cx="12" cy="12" r="3"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  chat: '<path d="M20 11a8 8 0 0 1-8 8H8l-5 3 1-6a8 8 0 1 1 16-5Z"/><path d="M8 11h.1m4 0h.1m4 0h.1"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  sliders:
    '<path d="M3 7h6m5 0h7M3 17h11m5 0h2"/><circle cx="11" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>',
  play: '<path fill="currentColor" stroke="none" d="M6 3v18l15-9Z"/>',
  pause: '<path d="M8 4v16m8-16v16" stroke-width="3"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  send: '<path d="m3 10 18-7-7 18-3-8Zm8 3L21 3"/>',
  spark: '<path d="m12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3Z"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  pencil: '<path d="m4 15 12-12 5 5L9 20l-6 1Zm9-9 5 5"/>',
  brain:
    '<path d="M12 5c-2-4-7-2-7 1-3 0-4 5-2 7-2 4 1 7 4 6 1 3 5 2 5-1V5Zm0 0c2-4 7-2 7 1 3 0 4 5 2 7 2 4-1 7-4 6-1 3-5 2-5-1"/><path d="M7 9c0 2 1 3 3 3m7-3c0 2-1 3-3 3"/>',
};

export function icon(name) {
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    (paths[name] || '') +
    '</svg>'
  );
}
export const glyph = (name) => '<i data-icon="' + name + '">' + icon(name) + '</i>';
export const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const $ = (selector) => document.querySelector(selector);
export const prettyTime = (ms) =>
  ms < 60_000 ? Math.floor(ms / 1000) + ' 秒' : Math.floor(ms / 60_000) + ' 分钟';

export const starters = [
  { title: '回忆 5 个英语单词', minutes: 5, icon: 'book', color: '' },
  { title: '独立做一道数学例题', minutes: 15, icon: 'pencil', color: 'warm' },
  { title: '用自己的话总结一页笔记', minutes: 10, icon: 'brain', color: 'blue' },
];

export function starterList() {
  return (
    '<p class="suggest-label">从一个小任务开始</p>' +
    starters
      .map(
        (s, i) =>
          '<div class="task-row"><span class="seed-icon ' +
          s.color +
          '">' +
          glyph(s.icon) +
          '</span><div class="task-title">' +
          s.title +
          '</div><span class="task-meta">' +
          s.minutes +
          ' 分钟</span><button class="row-btn" data-seed="' +
          i +
          '" aria-label="添加' +
          s.title +
          '">' +
          glyph('plus') +
          '</button></div>',
      )
      .join('')
  );
}

export function taskRows(tasks, busy, dates = false) {
  return tasks
    .map(
      (t) =>
        '<div class="task-row"><button class="task-check ' +
        (t.done ? 'done' : '') +
        '" data-check="' +
        esc(t.id) +
        '" aria-pressed="' +
        t.done +
        '" aria-label="切换任务完成状态：' +
        esc(t.title) +
        '">' +
        (t.done ? glyph('check') : '') +
        '</button><div><div class="task-title ' +
        (t.done ? 'done-title' : '') +
        '">' +
        esc(t.title) +
        '</div>' +
        (dates ? '<small>' + esc(t.day) + '</small>' : '') +
        '</div><span class="task-meta">' +
        glyph('clock') +
        t.minutes +
        ' 分钟</span>' +
        (!t.done
          ? '<button class="row-btn" data-start="' +
            esc(t.id) +
            '" aria-label="开始专注：' +
            esc(t.title) +
            '" ' +
            (busy ? 'disabled' : '') +
            '>' +
            glyph('play') +
            '</button>'
          : '') +
        '</div>',
    )
    .join('');
}

export function chatRows(messages) {
  return messages
    .slice(-50)
    .map(
      (m) =>
        '<div class="msg ' +
        (m.role === 'user' ? 'user' : '') +
        '">' +
        (m.role === 'assistant'
          ? '<span class="avatar"><img src="/assets/kanshan.png" alt="看山"></span>'
          : '') +
        '<div class="bubble">' +
        esc(m.text) +
        (m.proposal
          ? '<button data-proposal="' +
            esc(m.id) +
            '" ' +
            (m.accepted ? 'disabled' : '') +
            '>' +
            (m.accepted ? '已加入计划' : '＋ 加入计划 · 5 分钟') +
            '</button>'
          : '') +
        '</div></div>',
    )
    .join('');
}
