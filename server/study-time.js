const invalid = (status, message) => Object.assign(new Error(message), { status });
function calendar(zone) {
  try {
    if (typeof zone !== 'string' || !zone) throw new Error();
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    throw invalid(400, '时区无效。');
  }
}

// A local date boundary need not be 24 hours from the previous one.
function recordInterval(days, from, to, zone) {
  const format = calendar(zone);
  while (from < to) {
    const date = format.format(from);
    let end = to;
    if (format.format(to - 1) !== date) {
      let low = from + 1;
      let high = to;
      while (low < high) {
        const mid = low + Math.floor((high - low) / 2);
        if (format.format(mid) === date) low = mid + 1;
        else high = mid;
      }
      end = low;
    }
    days[date] = (days[date] || 0) + end - from;
    from = end;
  }
}

export const emptyTime = () => ({ timedMs: {}, manualMinutes: {}, active: null, version: 0 });
export function changeTime(log, action, at) {
  if (action.kind === 'manual') {
    const { date, minutes, previous } = action;
    const day =
      typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? new Date(date + 'T00:00:00Z')
        : null;
    if (
      !day ||
      !Number.isFinite(day.getTime()) ||
      day.toISOString().slice(0, 10) !== date ||
      date > calendar(action.zone).format(at)
    )
      throw invalid(400, '请选择今天或过去的有效日期。');
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)
      throw invalid(400, '补记时长须为 0 至 1440 分钟。');
    const existing = log.manualMinutes[date] || 0;
    if (existing !== previous && existing !== minutes)
      throw invalid(409, '这一天的补记已更新，请核对后再保存。');
    if (minutes) log.manualMinutes[date] = minutes;
    else delete log.manualMinutes[date];
    return;
  }
  if (action.version !== log.version) throw invalid(409, '计时状态已变化，请查看最新记录。');
  if (action.kind === 'start' && !log.active) {
    calendar(action.zone);
    log.active = { at, zone: action.zone };
  } else if ((action.kind === 'stop' || action.kind === 'discard') && log.active) {
    if (action.kind === 'stop') recordInterval(log.timedMs, log.active.at, at, log.active.zone);
    log.active = null;
  } else throw invalid(400, '当前无法执行此计时操作。');
  log.version++;
}
