import { switchView } from './workspace.js';
import { createHeatPreview } from './heatmap-preview.js';
const el = (id) => document.getElementById(id);
const page = el('time-view');
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const dayFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const today = () => dayFormat.format(Date.now());
let selected = today();
let month = selected.slice(0, 7);
let log;
let busy = false;
let clock;
let lastSync = 0;
let syncError = false;
let requestedDay;
let requestVersion = 0;
let refreshing = false;
let gridMonth = '';
let manualDate = '';
let lastManual = '';
const duration = (ms) => {
  const minutes = Math.floor(ms / 60000);
  if (!minutes) return ms > 0 ? '不足 1 分钟' : '0 分钟';
  if (minutes < 60) return minutes + ' 分钟';
  return Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + (minutes % 60) + ' 分钟' : '');
};
const total = (date) => (log.timedMs[date] || 0) + (log.manualMinutes[date] || 0) * 60000;
const level = (ms) =>
  ms === 0 ? 0 : ms < 30 * 60000 ? 1 : ms < 60 * 60000 ? 2 : ms < 120 * 60000 ? 3 : 4;
const previewRoots = [...document.querySelectorAll('[data-heat-preview]')];
const previews = previewRoots.map((root) =>
  createHeatPreview(root, {
    duration,
    level,
    open(date) {
      requestedDay = date;
      switchView('time');
      (date ? el('heat-days').querySelector('[aria-pressed="true"]') : el('toggle-time'))?.focus();
    },
    retry: () => sync(),
  }),
);
function updatePreviews() {
  const date = today();
  previews.forEach((render) => render(log, date, syncError));
}
function tick() {
  const label = log?.active
    ? '计时中 · ' + duration(Math.max(0, Date.now() - log.active.at))
    : '未在计时';
  if (el('clock-readout').textContent !== label) el('clock-readout').textContent = label;
}
function drawMonth(grid) {
  const [y, m] = month.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  el('time-month').textContent = y + ' 年 ' + m + ' 月';
  const cells = document.createDocumentFragment();
  for (const name of '一二三四五六日') {
    const w = document.createElement('span');
    w.textContent = name;
    cells.append(w);
  }
  for (let i = 0; i < (start.getUTCDay() + 6) % 7; i++) cells.append(document.createElement('i'));
  for (let n = 1; n <= count; n++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n;
    b.dataset.date = month + '-' + String(n).padStart(2, '0');
    cells.append(b);
  }
  grid.replaceChildren(cells);
  gridMonth = month;
}
el('heat-days').addEventListener('click', (event) => {
  const day = event.target.closest('button[data-date]');
  if (!day || day.disabled || day.dataset.date === selected) return;
  selected = day.dataset.date;
  el('time-note').textContent = '';
  draw();
});
function draw() {
  const grid = el('heat-days');
  if (gridMonth !== month) drawMonth(grid);
  grid.toggleAttribute('data-loading', !log);
  const currentDay = today();
  let sum = 0,
    days = 0;
  for (const b of grid.querySelectorAll('button[data-date]')) {
    const date = b.dataset.date;
    const ms = log ? total(date) : 0;
    sum += ms;
    if (ms > 0) days++;
    const shade = String(level(ms));
    const pressed = String(date === selected);
    const description = date + ' · ' + (log ? duration(ms) : '正在读取');
    if (b.dataset.level !== shade) b.dataset.level = shade;
    const disabled = !log || date > currentDay || busy;
    if (b.disabled !== disabled) b.disabled = disabled;
    if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed);
    if (b.title !== description) {
      b.title = description;
      b.setAttribute('aria-label', description);
    }
  }
  if (!log) return;
  el('month-total').textContent = duration(sum);
  el('study-days').textContent = days + ' 天';
  el('next-month').disabled = busy || month >= today().slice(0, 7);
  el('prev-month').disabled = busy;
  const [year, monthNum, dayNum] = selected.split('-').map(Number);
  el('day-date').textContent = year + ' 年 ' + monthNum + ' 月 ' + dayNum + ' 日';
  el('day-total').textContent = duration(total(selected));
  el('day-details').textContent =
    '计时 ' +
    duration(log.timedMs[selected] || 0) +
    ' · 补记 ' +
    duration((log.manualMinutes[selected] || 0) * 60000);
  const field = el('manual-minutes');
  const manual = String(log.manualMinutes[selected] || 0);
  if (manualDate !== selected || field.value === lastManual) field.value = manual;
  manualDate = selected;
  lastManual = manual;
  el('toggle-time').textContent = log.active ? '结束并记入' : '开始计时';
  el('discard-time').hidden = !log.active;
  if (!log.active) el('discard-check').hidden = true;
  tick();
}
function move(delta) {
  const [y, m] = month.split('-').map(Number);
  month = new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
  selected = month === today().slice(0, 7) ? today() : month + '-01';
  draw();
}
async function sync(body) {
  if (busy || (!body && refreshing)) return;
  const version = ++requestVersion;
  refreshing = !body;
  busy = !!body;
  const previous = log;
  if (body && log) {
    if (body.kind === 'manual')
      log = { ...log, manualMinutes: { ...log.manualMinutes, [body.date]: body.minutes } };
    else log = { ...log, active: body.kind === 'start' ? { at: Date.now(), zone } : null };
    draw();
    updatePreviews();
  }
  if (body || !log) page.querySelectorAll('button,input').forEach((b) => (b.disabled = true));
  page.setAttribute('aria-busy', 'true');
  el('time-note').textContent = '';
  try {
    const res = await fetch(
      '/api/companion/time',
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : { cache: 'no-store' },
    );
    const data = await res.json();
    if (version !== requestVersion) return;
    if (!res.ok) {
      if (res.status === 409) {
        const fresh = await fetch('/api/companion/time', { cache: 'no-store' });
        if (fresh.ok) {
          log = await fresh.json();
          throw Object.assign(new Error(data.error || '记录已更新，请核对。'), {
            reconciled: true,
          });
        }
      }
      throw new Error(data.error || '读取失败。');
    }
    if (!log || JSON.stringify(log) !== JSON.stringify(data)) log = data;
    lastSync = Date.now();
    syncError = false;
    if (body)
      el('time-note').textContent =
        body.kind === 'start'
          ? '关页后继续计时，学完点「结束并记入」。'
          : body.kind === 'discard'
            ? '已放弃本次计时。'
            : '已保存。';
  } catch (err) {
    if (version !== requestVersion) return;
    if (!err.reconciled) log = previous;
    syncError = true;
    el('time-note').textContent = err.message || '连接失败。';
  } finally {
    if (version === requestVersion) {
      busy = false;
      refreshing = false;
      page.removeAttribute('aria-busy');
      page.querySelectorAll('button,input').forEach((b) => (b.disabled = !log));
      draw();
      if (body?.kind === 'manual' && syncError && selected === body.date)
        el('manual-minutes').value = body.minutes;
      updatePreviews();
    }
  }
}
el('open-time').onclick = () => switchView('time');
function onView(view) {
  clearInterval(clock);
  el('discard-check').hidden = true;
  if (previews.length && (view === 'desk' || view === 'chat')) {
    // The chat switches views before its transcript hides the empty state.
    queueMicrotask(() => {
      if (
        document.body.dataset.view !== view ||
        !previewRoots.some((root) => !root.closest('[hidden]'))
      )
        return;
      updatePreviews();
      if (Date.now() - lastSync > 15000) sync();
    });
  }
  if (view !== 'time') return;
  selected = requestedDay || today();
  requestedDay = undefined;
  month = selected.slice(0, 7);
  if (!log || syncError || Date.now() - lastSync > 15000) sync();
  draw();
  clock = setInterval(tick, 1000);
}
document.addEventListener('kanshan:view-changed', (e) => onView(e.detail.view));
if (!page.hidden) onView('time');
else if (document.body.dataset.view) onView(document.body.dataset.view);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && previews.length && ['desk', 'chat'].includes(document.body.dataset.view))
    onView(document.body.dataset.view);
});
el('prev-month').onclick = () => move(-1);
el('next-month').onclick = () => move(1);
el('manual-time').onsubmit = (e) => {
  e.preventDefault();
  if (log)
    sync({
      kind: 'manual',
      date: selected,
      zone,
      previous: log.manualMinutes[selected] || 0,
      minutes: Number(el('manual-minutes').value),
    });
};
el('toggle-time').onclick = () =>
  sync({ kind: log.active ? 'stop' : 'start', version: log.version, zone });
el('discard-time').onclick = () => {
  el('discard-check').hidden = false;
  el('keep-time').focus();
};
el('keep-time').onclick = () => {
  el('discard-check').hidden = true;
  el('discard-time').focus();
};
el('confirm-discard').onclick = () => {
  el('discard-check').hidden = true;
  if (log?.active) sync({ kind: 'discard', version: log.version });
};
