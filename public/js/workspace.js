const el = (id) => document.getElementById(id);
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
};
const endpoint = '/api/companion/lessons';
const demo = '什么是间隔复习';
const views = {
  desk: '学习工作台',
  hub: '进阶学习体验',
  notebook: '学习笔记本',
  reader: '分段课堂',
  chat: '自由对话',
  study: '学习约定',
  time: '学习热力图',
  memory: '学习记忆',
  skills: '技能仓库',
  projects: '项目',
  documents: '课件库',
  setup: '新建课堂',
};
let setupLocation = null;
let view = 'chat';
let epoch = 0;
let listEpoch = 0;
let lesson;
let summaries = [];
let index = 0;
let quote = '';
let branch = null;
let model = false;
let pending = false;
const retries = new Map();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let finishViewMotion;

// Keep the original panel alive for its exit without reserving a second layout slot.
// Its hidden / inert state changes immediately so keyboard and route handlers see
// the new page even while the previous page's last frame is fading.
function changePanel(previous, next) {
  finishViewMotion?.();
  const animate = document.body.dataset.view && !reducedMotion.matches && next.animate;
  const rect = animate ? previous.getBoundingClientRect() : null;
  const display = rect && getComputedStyle(previous).display;
  const moveFocus = previous.contains(document.activeElement);
  previous.hidden = true;
  next.hidden = false;
  if (moveFocus) {
    const heading = next.querySelector('h1, h2') || el('view-title');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  if (!rect?.width || !rect.height) return;
  previous.inert = true;
  for (const [key, value] of Object.entries({
    x: rect.left + 'px',
    y: rect.top + 'px',
    w: rect.width + 'px',
    h: rect.height + 'px',
    display,
  }))
    previous.style.setProperty('--route-' + key, value);
  previous.classList.add('workspace-leaving');
  const timing = { easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
  const exit = previous.animate([{ opacity: 1 }, { opacity: 0 }], {
    ...timing,
    duration: 250,
    fill: 'forwards',
  });
  const enter = next.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, duration: 280 });
  const finish = () => {
    if (finishViewMotion !== finish) return;
    finishViewMotion = null;
    previous.classList.remove('workspace-leaving');
    for (const key of ['x', 'y', 'w', 'h', 'display'])
      previous.style.removeProperty('--route-' + key);
    previous.inert = false;
    exit.cancel();
    enter.cancel();
  };
  finishViewMotion = finish;
  enter.addEventListener('finish', finish, { once: true });
}
reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches) finishViewMotion?.();
});

export function switchView(next, hash = '#' + next) {
  if (view !== next) {
    changePanel(el(view + '-view'), el(next + '-view'));
    epoch++;
    lock(false);
  }
  view = next;
  el(next + '-view').hidden = false;
  el('view-title').textContent =
    next === 'chat' && !document.body.classList.contains('has-chat') ? '看山同桌' : views[next];
  for (const [id, active] of [
    ['home-nav', ['desk', 'reader', 'setup', 'hub', 'notebook', 'documents'].includes(next)],
    ['open-study', next === 'study'],
    ['open-skills', next === 'skills'],
    ['open-time', next === 'time'],
    ['open-memory', next === 'memory'],
    ['new-chat', next === 'chat'],
  ]) {
    if (active) el(id).setAttribute('aria-current', 'page');
    else el(id).removeAttribute('aria-current');
  }
  document.body.dataset.view = next;
  if (location.hash !== hash)
    history.pushState(null, '', location.pathname + location.search + hash);
  const filing = el('file-resource');
  filing.hidden =
    next !== 'reader' && next !== 'notebook' && !(next === 'chat' && filing.dataset.chat);
  document.dispatchEvent(new CustomEvent('kanshan:view-changed', { detail: { view: next } }));
  hideSelection();
}
async function request(suffix = '', body) {
  const key = body && suffix + JSON.stringify(body);
  if (key && !retries.has(key)) retries.set(key, crypto.randomUUID());
  const res = await fetch(
    endpoint + suffix,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, requestId: retries.get(key) }),
        }
      : { cache: 'no-store' },
  );
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '暂时无法读取课堂。');
  if (key) retries.delete(key);
  return data;
}
function renderList() {
  const list = el('my-lessons');
  list.replaceChildren();
  if (!summaries.length) {
    list.append(
      node('p', '还没有课堂。可以先读上面的示范课，或把自己的讲义带进来。', 'empty-list'),
    );
    return;
  }
  for (const item of summaries) {
    const b = node('button', '', 'lesson-row'),
      name = node('span', '');
    name.append(
      node('strong', item.title),
      node('small', item.finishedAt ? '已读完' : '已讲 ' + item.segmentCount + ' 段'),
    );
    b.append(node('i', '▤', 'lesson-icon'), name, node('b', '→'));
    b.onclick = () => openLesson(item.id);
    list.append(b);
  }
}
async function refreshList() {
  const generation = ++listEpoch;
  try {
    const data = await request();
    if (generation !== listEpoch) return;
    summaries = data.lessons;
    model = data.model;
    renderList();
  } catch (err) {
    if (generation === listEpoch) el('my-lessons').textContent = err.message;
  }
}
function home() {
  switchView('desk');
  refreshList();
}
function showSetup(topic = '', source = '', location = null) {
  setupLocation = location;
  el('course-topic').value = topic.slice(0, 160);
  el('course-source').value = source.slice(0, 16000);
  el('course-guidance').textContent = model
    ? '主讲每次只讲一段，由你决定何时继续。'
    : '本地阅读可使用自己的材料或示范课。粘贴材料后就能按段阅读。';
  el('course-error').textContent = '';
  switchView('setup');
  el(topic ? 'course-source' : 'course-topic').focus();
}
function showLesson(data, initialIndex) {
  if (!data.segments?.length) throw Error('课堂缺少讲义。请重新打开。');
  lesson = data;
  index = Math.max(0, Math.min(data.segments.length - 1, initialIndex ?? data.segments.length - 1));
  quote = '';
  branch = null;
  switchView('reader', '#lesson=' + encodeURIComponent(lesson.id) + '&part=' + (index + 1));
  renderReader();
  el('reader-view').scrollTop = 0;
}
async function openLesson(id, initialIndex) {
  const generation = ++epoch;
  try {
    const data = await request('?id=' + encodeURIComponent(id));
    if (epoch === generation) showLesson(data, initialIndex);
  } catch (err) {
    if (epoch === generation) el('desk-note').textContent = err.message;
  }
}
async function create(topic, source, trigger, error, isDemo = false) {
  if (trigger.disabled) return;
  const generation = epoch;
  error.textContent = '正在准备第一段…';
  trigger.disabled = true;
  try {
    const data = await request('', {
      topic,
      source,
      ...(isDemo ? { demo: true } : setupLocation ? { location: setupLocation } : {}),
    });
    document.dispatchEvent(new Event('kanshan:resources-changed'));
    if (epoch === generation && (isDemo || view === 'setup')) {
      showLesson(data);
      error.textContent = '';
    }
    refreshList();
  } catch (err) {
    if (epoch === generation) error.textContent = err.message;
  } finally {
    trigger.disabled = false;
  }
}
function switchSegment(i) {
  if (pending) return;
  index = i;
  quote = '';
  branch = null;
  renderReader();
  el('segment-title').focus();
}
function renderReader() {
  const seg = lesson.segments[index];
  history.replaceState(
    null,
    '',
    location.pathname +
      location.search +
      '#lesson=' +
      encodeURIComponent(lesson.id) +
      '&part=' +
      (index + 1),
  );
  el('lesson-title').textContent = lesson.title;
  el('review-later').hidden = !lesson.finishedAt;
  el('reader-meta').textContent = '分段课堂';
  el('segment-number').textContent = '第 ' + (index + 1) + ' 段';
  el('segment-mode').textContent =
    { model: '主讲讲解', reading: '原文阅读', demo: '内置示范' }[seg.mode] || '主讲';
  el('segment-title').textContent = seg.title;
  el('segment-body').textContent = seg.text;
  el('segment-tabs').replaceChildren(
    ...lesson.segments.map((_, i) => {
      const b = node('button', '第 ' + (i + 1) + ' 段');
      b.setAttribute('aria-current', String(i === index));
      b.onclick = () => switchSegment(i);
      return b;
    }),
  );
  const last = index === lesson.segments.length - 1;
  el('lesson-progress').textContent = lesson.finishedAt
    ? '本课已读完'
    : lesson.complete && last
      ? '最后一段'
      : '按自己的节奏阅读';
  el('lesson-next').textContent =
    last && lesson.finishedAt
      ? '回到工作台'
      : last && lesson.complete
        ? '读懂了，完成本课'
        : last
          ? '读懂了，继续 →'
          : '下一段 →';
  el('reader-note').textContent = '';
  el('ask-selection').textContent = '问助教这一段 ↗';
  renderTutor();
}
function renderTutor() {
  const seg = lesson.segments[index];
  const branches = (lesson.branches || []).filter((b) => b.segmentId === seg.id);
  el('branch-list').replaceChildren(
    ...branches.map((b, i) => {
      const button = node('button', '提问 ' + (i + 1));
      button.title = b.quote;
      button.setAttribute('aria-pressed', String(branch?.id === b.id));
      button.onclick = () => {
        if (!pending) selectQuote(b.quote, b);
      };
      return button;
    }),
  );
  el('tutor-active').hidden = !quote;
  el('return-reading').hidden = !quote;
  el('tutor-quote').textContent = quote;
  el('tutor-chat').replaceChildren();
  for (const m of branch?.messages || []) {
    el('tutor-chat').append(
      node(
        'small',
        m.role === 'user'
          ? '你'
          : m.mode === 'reading'
            ? '原文对照'
            : m.mode === 'demo'
              ? '示范讲解'
              : '助教',
      ),
      node('p', m.text),
    );
  }
  el('tutor-note').textContent = '';
  el('tutor-question').value = '';
}
function selectQuote(text, existing) {
  if (pending) return;
  quote = text.trim();
  if (!quote) return;
  branch =
    existing ||
    (lesson.branches || []).find(
      (b) => b.segmentId === lesson.segments[index].id && b.quote === quote,
    ) ||
    null;
  hideSelection();
  renderTutor();
  el('tutor-question').focus({ preventScroll: true });
  if (matchMedia('(max-width:920px)').matches)
    el('tutor-active').scrollIntoView({ block: 'start' });
}
const selectionButton = node('button', '问助教 ↗', 'selection-button');
selectionButton.type = 'button';
selectionButton.hidden = true;
document.body.append(selectionButton);
let selectedText = '';
function hideSelection() {
  selectionButton.hidden = true;
  selectedText = '';
}
function inspectSelection() {
  const s = window.getSelection();
  const body = el('segment-body');
  if (
    view !== 'reader' ||
    pending ||
    !s?.rangeCount ||
    s.isCollapsed ||
    !body.contains(s.anchorNode) ||
    !body.contains(s.focusNode)
  ) {
    hideSelection();
    return;
  }
  const text = s.toString().trim();
  if (!text || text.length > 600) {
    hideSelection();
    return;
  }
  selectedText = text;
  const r = s.getRangeAt(0).getBoundingClientRect();
  selectionButton.hidden = false;
  selectionButton.style.left = Math.max(8, Math.min(innerWidth - 94, r.left)) + 'px';
  selectionButton.style.top = Math.max(8, Math.min(innerHeight - 44, r.top - 42)) + 'px';
}
let selectionFrame = 0;
document.addEventListener('selectionchange', () => {
  if (view === 'reader' && !selectionFrame)
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = 0;
      inspectSelection();
    });
});
selectionButton.onpointerdown = (e) => e.preventDefault();
selectionButton.onclick = () => {
  if (selectedText) selectQuote(selectedText);
};
el('reader-view').addEventListener('scroll', hideSelection);
el('ask-selection').onclick = () =>
  selectQuote(selectedText || lesson.segments[index].text.slice(0, 600));
el('return-reading').onclick = () => {
  el('segment-title').focus();
  el('segment-title').scrollIntoView({ block: 'center' });
};
function lock(value) {
  pending = value;
  el('lesson-next').disabled = value;
  el('tutor-form').querySelector('button').disabled = value;
  el('ask-selection').disabled = value;
}
el('lesson-next').onclick = async () => {
  if (pending) return;
  if (index < lesson.segments.length - 1) {
    switchSegment(index + 1);
    return;
  }
  if (lesson.finishedAt) {
    home();
    return;
  }
  const previous = index,
    generation = epoch;
  lock(true);
  el('reader-note').textContent = '正在准备下一段…';
  try {
    const data = await request(lesson.complete ? '/finish' : '/next', {
      lessonId: lesson.id,
      afterSegmentId: lesson.segments[index].id,
    });
    if (generation === epoch) {
      showLesson(data, Math.min(previous + 1, data.segments.length - 1));
      el('segment-title').focus();
    }
  } catch (err) {
    if (generation === epoch) el('reader-note').textContent = err.message;
  } finally {
    if (generation === epoch) lock(false);
  }
};
el('tutor-form').onsubmit = async (e) => {
  e.preventDefault();
  if (pending || !quote) return;
  const question = el('tutor-question').value.trim() || '请用更简单的话解释这段原文。';
  lock(true);
  const generation = epoch;
  el('tutor-note').textContent = '正在准备解释…';
  try {
    const data = await request('/tutor', {
      lessonId: lesson.id,
      segmentId: lesson.segments[index].id,
      quote,
      question,
      ...(branch ? { branchId: branch.id } : {}),
    });
    if (epoch !== generation) return;
    lesson = data;
    branch = branch
      ? data.branches.find((b) => b.id === branch.id)
      : [...data.branches]
          .reverse()
          .find((b) => b.quote === quote && b.segmentId === data.segments[index].id);
    renderTutor();
    el('tutor-chat').lastElementChild?.scrollIntoView({ block: 'nearest' });
  } catch (err) {
    if (epoch === generation) el('tutor-note').textContent = err.message;
  } finally {
    if (epoch === generation) lock(false);
  }
};
el('review-later').onclick = () => {
  document.querySelector('.study-open').click();
  if (!el('create').hidden) {
    el('goal').value = ('复习' + lesson.title).slice(0, 200);
    el('material').value = lesson.segments[index].text;
    el('wake').focus();
  }
};
el('home-nav').onclick = home;
el('reader-back').onclick = home;
el('new-lesson').onclick = () => showSetup();
el('dismiss-course').onclick = () => (setupLocation ? switchView('projects') : home());
el('course-form').onsubmit = (e) => {
  e.preventDefault();
  create(
    el('course-topic').value.trim(),
    el('course-source').value.trim(),
    e.submitter || el('course-form').querySelector('[type=submit]'),
    el('course-error'),
  );
};
el('demo-lesson').onclick = () => {
  const existing = summaries.find((s) => s.demo);
  if (existing) openLesson(existing.id);
  else create(demo, '', el('demo-lesson'), el('desk-note'), true);
};
window.addEventListener('kanshan:study-lesson', (e) => showSetup(e.detail.topic, e.detail.source));
el('desk-date').textContent = new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'long',
}).format(new Date());
document.addEventListener('kanshan:open-projects', () => switchView('projects'));
document.addEventListener('kanshan:open-resource', (e) => {
  if (e.detail.type === 'lesson') openLesson(e.detail.id);
});
document.addEventListener('kanshan:new-project-resource', (e) => {
  const { type, projectId, folderId } = e.detail;
  if (type === 'lesson') showSetup('', '', { projectId, folderId });
});
el('file-resource').onclick = () => {
  const kind = view === 'notebook' ? 'notebook' : view === 'reader' ? 'lesson' : 'chat';
  const id =
    kind === 'notebook'
      ? new URLSearchParams(location.hash.slice(1)).get('notebook')
      : kind === 'lesson'
        ? lesson?.id
        : el('file-resource').dataset.chat;
  if (id)
    document.dispatchEvent(new CustomEvent('kanshan:file-resource', { detail: { kind, id } }));
};
function restoreRoute() {
  const hash = location.hash.slice(1);
  const params = new URLSearchParams(hash);
  if (!hash) {
    history.replaceState(history.state, '', location.pathname + location.search + '#chat');
    switchView('chat');
  } else if (hash === 'documents' || params.has('document')) {
    document.dispatchEvent(new Event('kanshan:open-documents'));
  } else if (params.has('agreement')) {
    switchView('study', '#' + hash);
  } else if (params.has('hub') || params.has('notebook')) {
    document.dispatchEvent(new Event('kanshan:restore-hub'));
  } else if (params.get('lesson')) {
    openLesson(params.get('lesson'), Math.max(0, Number(params.get('part') || 1) - 1) || 0);
  } else if (params.get('chat')) {
    document.dispatchEvent(
      new CustomEvent('kanshan:open-resource', {
        detail: { type: 'chat', id: params.get('chat') },
      }),
    );
  } else if (hash === 'setup') {
    showSetup();
  } else if (['projects', 'skills', 'time', 'study', 'chat', 'memory'].includes(hash)) {
    switchView(hash);
  } else home();
}
document.addEventListener('DOMContentLoaded', restoreRoute, { once: true });
window.addEventListener('hashchange', restoreRoute);
refreshList();
