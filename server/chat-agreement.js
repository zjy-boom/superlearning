const trace = (status) => [
  { name: 'schedule_study_reminder', label: '建立学习约定', kind: 'agreement', status },
];
const reply = (text) => ({ role: 'assistant', text });

export function displayTime({ wakeAt, timeZone }) {
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone,
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(wakeAt);
  return date + '（' + timeZone + '）';
}

// Only the server-issued proposal on the immediately preceding turn can be confirmed.
export function confirmationReply(text, previous) {
  if (previous?.role !== 'assistant') return null;
  const input = text.trim().replace(/[。！!]+$/u, '');
  if (previous.reminderProposal) {
    if (/^(?:确认预约|确认建立约定|好的?|可以|就这样约)$/u.test(input))
      return { ...reply(''), reminderRequest: previous.reminderProposal };
    if (/^(?:取消|不用了|先不约|不约了)$/u.test(input)) return reply('好，这次没有新建学习约定。');
  }
  const proposal = previous.reminderReplacement;
  if (!proposal) return null;
  if (/^(?:确认替换|替换(?:原|旧)?约定|换成新的(?:约定)?|确认更换)$/u.test(input))
    return { ...reply(''), reminderRequest: proposal.request, replaceTarget: proposal.target };
  if (/^(?:取消|不用了|保留原约定|不(?:替换|换了))$/u.test(input))
    return reply('已保留原来的学习约定。');
  return null;
}

export function commitChatReminder(s, request, target, { now, install, channel }) {
  const at = now();
  if (!Number.isSafeInteger(request.wakeAt) || request.wakeAt <= at)
    return {
      ...reply('这个时间已经过了。请告诉我新的学习时间和内容。'),
      toolCalls: trace('error'),
    };
  const current = s.agreement;
  if (
    target &&
    (!current ||
      current.id !== target.id ||
      current.version !== target.version ||
      current.status !== target.status)
  )
    return {
      ...reply('原约定刚有变动。请查看「学习约定」，再告诉我还想约哪个时间。'),
      toolCalls: trace('error'),
    };

  const when = displayTime(request);
  if (current && current.status !== 'closed' && !target) {
    if (
      current.status === 'scheduled' &&
      current.wakeAt === request.wakeAt &&
      current.goal === request.goal
    ) {
      const { id: agreementId, goal, wakeAt, timeZone } = current;
      return {
        ...reply('这次已约好在' + displayTime(current) + '，内容是「' + goal + '」。'),
        reminderReceipt: { agreementId, goal, wakeAt, timeZone },
        toolCalls: trace('ok'),
      };
    }
    return {
      ...reply(
        '你还有一个「' +
          current.goal +
          '」的约定。要换成' +
          when +
          '，内容是「' +
          request.goal +
          '」吗？回复「确认替换」或「保留原约定」。',
      ),
      reminderReplacement: {
        target: { id: current.id, version: current.version, status: current.status },
        request,
      },
    };
  }
  if (target) {
    current.status = 'closed';
    current.version++;
  }
  install(s, request);
  const { id: agreementId, goal, wakeAt, timeZone } = s.agreement;
  const delivery = channel
    ? '需要提醒时，会通过已连接的手机渠道发给你。'
    : '提醒会留在学习桌。想在锁屏上收到，请先关联手机通知。';
  return {
    ...reply(
      '约好了，' +
        when +
        '，内容是「' +
        goal +
        '」。到点我会根据你的学习进度判断是否提醒。' +
        delivery,
    ),
    reminderReceipt: { agreementId, goal, wakeAt, timeZone },
    toolCalls: trace('ok'),
  };
}
