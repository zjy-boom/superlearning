const labels = {
  invite: 'OpenDot 邀你起笔',
  wait: 'OpenDot 决定这次先不打扰',
  unavailable: 'OpenDot 未能完成判断，本轮未发提醒',
  'recent-note': '已有笔记更新，本轮停止跟进',
  local: '本地规则已把邀请写进学习桌',
  fallback: '本地规则已把邀请写进学习桌',
};

// Older records carry the outcome in a fixed system label.
const previousLabels = new Map([
  ['到约邀请已写入学习桌 · OpenDot 模型判断', 'invite'],
  ['本轮跟进已写入学习桌 · OpenDot 模型判断', 'invite'],
  ['同桌决定安静，已结束本轮跟进 · OpenDot 模型判断', 'wait'],
  ['OpenDot 模型调用失败，本轮未发送', 'unavailable'],
]);

export function wakeReceipt(agreement, state) {
  if (agreement.status === 'scheduled') {
    return {
      label: state.wakeModelConfigured ? '到点由 OpenDot 判断是否提醒' : '已安排本地规则提醒',
    };
  }
  const due = new Date(agreement.wakeAt).getTime();
  for (const event of (state.events || []).slice().reverse()) {
    if (new Date(event.at).getTime() < due) break;
    const wake = event.wake;
    if (wake && wake.version !== agreement.version) continue;
    const outcome = wake
      ? wake.mode === 'model'
        ? wake.action
        : wake.mode
      : previousLabels.get(event.label);
    if (Object.hasOwn(labels, outcome)) return { label: labels[outcome], at: event.at };
  }
  return { label: '查看约定记录' };
}
