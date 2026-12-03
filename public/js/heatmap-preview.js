const weeks = 12;
const dayMs = 86_400_000;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// The server already bins each record by its local calendar date. Walk date
// labels in UTC so daylight-saving transitions never repeat or skip a cell.
function datesEndingThisWeek(today) {
  const end = Date.parse(today + 'T00:00:00Z');
  const weekday = (new Date(end).getUTCDay() + 6) % 7;
  const start = end - ((weeks - 1) * 7 + weekday) * dayMs;
  return Array.from({ length: weeks * 7 }, (_, i) =>
    new Date(start + i * dayMs).toISOString().slice(0, 10),
  );
}

export function createHeatPreview(root, { open, retry, duration, level }) {
  const header = element('header', '', 'hp-header');
  const title = element('h2', '学习热力图');
  const all = element('button', '查看完整记录 →', 'hp-open');
  all.type = 'button';
  all.onclick = () => open();
  header.append(title, all);
  const body = element('div', '', 'hp-body');
  const status = element('p', '正在读取学习记录…', 'hp-status');
  status.setAttribute('role', 'status');
  const again = element('button', '重试', 'hp-retry');
  again.type = 'button';
  again.onclick = retry;
  again.hidden = true;
  root.replaceChildren(header, body, status, again);

  let lastLog;
  let lastToday;
  return function update(log, today, error) {
    root.toggleAttribute('data-loading', !log && !error);
    body.hidden = !log && error;
    body.inert = !log;
    body.setAttribute('aria-hidden', String(!log));
    again.hidden = !error;
    status.hidden = !!log && !error;
    status.textContent = error
      ? log
        ? '未能更新，显示上次读取的记录。'
        : '暂时无法读取学习记录。'
      : log
        ? ''
        : '正在读取学习记录…';
    if (lastLog === log && lastToday === today) return;
    lastLog = log;
    lastToday = today;
    const total = (date) => (log?.timedMs[date] || 0) + (log?.manualMinutes[date] || 0) * 60_000;
    const dates = datesEndingThisWeek(today);
    const stats = element('div', '', 'hp-stats');
    const sum = dates.reduce((ms, date) => ms + (date <= today ? total(date) : 0), 0);
    stats.append(
      element('span', log?.active ? '今日已记录 · 计时中' : '今日已记录', 'hp-caption'),
      element('strong', duration(total(today)), 'hp-value'),
      element('span', '近 12 周共 ' + duration(sum), 'hp-period'),
    );

    const chart = element('div', '', 'hp-chart');
    const range = element('div', '', 'hp-range');
    range.setAttribute('aria-hidden', 'true');
    const shortDate = (date) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
    range.append(element('span', shortDate(dates[0])), element('span', '今天'));
    const map = element('div', '', 'hp-map');
    const axis = element('span', '', 'hp-axis');
    axis.setAttribute('aria-hidden', 'true');
    for (const label of ['一', '', '', '四', '', '', '日']) axis.append(element('span', label));
    const grid = element('div', '', 'hp-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', '近 12 周的每日学习时长，方向键可选择日期，回车可查看详情');
    const detail = element('span', '', 'hp-detail');
    detail.textContent = sum > 0 ? '每格一天' : '这段时间还没有已记录的学时';
    const defaultDetail = detail.textContent;
    const current = dates.indexOf(today);
    const buttons = [];
    for (const [i, date] of dates.entries()) {
      if (date > today) {
        grid.append(element('span', '', 'hp-future'));
        continue;
      }
      const ms = total(date);
      const cell = element('button', '', 'hp-cell');
      cell.type = 'button';
      cell.dataset.level = level(ms);
      cell.dataset.date = date;
      cell.tabIndex = i === current ? 0 : -1;
      cell.title = date + ' · ' + duration(ms);
      cell.setAttribute('aria-label', cell.title);
      if (date === today) cell.setAttribute('aria-current', 'date');
      cell.onclick = () => open(date);
      buttons.push(cell);
      grid.append(cell);
    }
    function showDay(event) {
      if (event.target.matches('.hp-cell')) detail.textContent = event.target.title;
    }
    grid.onpointerover = showDay;
    grid.onpointerleave = () =>
      (detail.textContent = grid.contains(document.activeElement)
        ? document.activeElement.title
        : defaultDetail);
    grid.addEventListener('focusin', (event) => {
      showDay(event);
      const previous = grid.querySelector('[tabindex="0"]');
      if (previous) previous.tabIndex = -1;
      event.target.tabIndex = 0;
    });
    grid.addEventListener('focusout', (event) => {
      if (!grid.contains(event.relatedTarget)) detail.textContent = defaultDetail;
    });
    grid.onkeydown = (event) => {
      const jump = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!jump) return;
      event.preventDefault();
      const index = buttons.indexOf(event.target);
      buttons[Math.max(0, Math.min(current, index + jump))].focus();
    };
    map.append(axis, grid);
    chart.append(range, map, detail);
    body.replaceChildren(stats, chart);
  };
}
