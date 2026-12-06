function readText(value, label, limit, required = false) {
  if (typeof value !== 'string') throw new Error(`${label}须为文字。`);
  const text = value.trim();
  if (required && !text) throw new Error(`请填写${label}。`);
  if (text.length > limit) throw new Error(`${label}最多支持 ${limit} 个字符。`);
  return text;
}

function readWakeAt(value, now) {
  const withOffset =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
  let wakeAt = value;
  if (typeof value === 'string') {
    wakeAt = withOffset.test(value) ? Date.parse(value) : NaN;
  }
  if (
    !Number.isSafeInteger(wakeAt) ||
    !Number.isFinite(new Date(wakeAt).getTime()) ||
    wakeAt <= now
  ) {
    throw new Error('请选择一个未来的提醒时间。');
  }
  return wakeAt;
}

export function createAgreement(input, now = Date.now()) {
  if (!input || typeof input !== 'object') throw new Error('请填写学习约定。');
  const goal = readText(input.goal, '学习目标', 200, true);
  const material = readText(input.material ?? '', '学习材料', 20000);
  const tone = input.tone ?? 'gentle';
  if (!['gentle', 'firm'].includes(tone)) throw new Error('请选择温和或直接的语气。');
  const timeZone = input.timeZone ?? 'Asia/Singapore';
  try {
    if (typeof timeZone !== 'string' || !timeZone.trim()) throw new Error();
    new Intl.DateTimeFormat('zh-CN', { timeZone });
  } catch {
    throw new Error('请选择有效的时区。');
  }
  const wakeAt = readWakeAt(input.wakeAt, now);
  const maxFollowUps = input.maxFollowUps ?? 0;
  if (![0, 1].includes(maxFollowUps)) throw new Error('每次约定可以再问零次或一次。');
  const followUpMinutes = input.followUpMinutes ?? 10;
  if (!Number.isInteger(followUpMinutes) || followUpMinutes < 1 || followUpMinutes > 1440) {
    throw new Error('跟进间隔应为 1 到 1440 分钟。');
  }
  return { goal, material, tone, timeZone, wakeAt, maxFollowUps, followUpMinutes };
}

const firstSteps = [
  [/演讲|汇报|写作|作文|提纲|写稿|报告|论文/, '写一句你希望读者或听众记住的话。'],
  [/数学|高数|函数|积分|导数|方程|几何|例题/, '选一道手边的题，写下它要求的那个量。'],
  [/编程|代码|算法|程序|python|javascript/i, '挑一个能手算的输入，写下你预期的输出。'],
  [/单词|词汇|英语|英文|外语/, '选一个你想用的词，试着用它写一句话。'],
];

function firstStep(goal) {
  return (
    firstSteps.find(([pattern]) => pattern.test(goal))?.[1] ??
    '围绕这个目标，写一句你现在最想弄清的问题。'
  );
}

export function prepareDraft(agreement, lastStop = '') {
  const lines = [`学习目标 · ${agreement.goal}`];
  if (lastStop) lines.push(`上次你说的停点\n${lastStop}`);
  if (agreement.annotation) lines.push('上次划的原句\n' + agreement.annotation.quote);
  if (agreement.annotation?.stuck) lines.push('当时的疑问\n' + agreement.annotation.stuck);
  if (agreement.material) lines.push(`你提供的材料\n${agreement.material}`);
  lines.push(
    `可以先试一步\n${lastStop ? '沿着上次的停点写下一句。' : firstStep(agreement.goal)}`,
    '我的草稿\n',
  );
  return { title: `${agreement.goal} · 学习草稿`, body: lines.join('\n\n') };
}

export function makeInvitation(
  agreement,
  {
    followUp = false,
    lastStop = '',
    prepared = false,
    recentNotes = [],
    learningMemories = [],
  } = {},
) {
  const opening = followUp
    ? '按咱们的约定，我再来问这一回。'
    : `到咱们约好学「${agreement.goal}」的时间了。`;
  if (agreement.annotation) {
    const { quote, stuck } = agreement.annotation;
    return stuck
      ? '上次你留了个问题：“' + stuck.slice(0, 180) + '” 回到那句话，先写一点你现在的想法？'
      : '上次划到“' + quote.slice(0, 120) + '”。咱们从这句接，你想先弄清哪个词？';
  }
  if (agreement.exercisePrompt) {
    return (
      opening +
      '回到这道题试一步：' +
      agreement.exercisePrompt.slice(0, 200) +
      ' 如果已经在别处学过，可以告诉我。'
    );
  }
  if (agreement.source) {
    return (
      opening +
      '打开《' +
      agreement.source.name +
      '》的' +
      agreement.source.label +
      '，试着用一句话讲清这部分的要点。已经复习过的话，告诉我你停在哪里就好。'
    );
  }
  if (recentNotes.length && !lastStop) {
    const latest = recentNotes[0];
    const topic = (latest.heading || latest.title).replace(/\s+/g, ' ').slice(0, 80);
    return `${opening}最近同步的笔记里有「${topic}」。如果正好相关，想从这里接着学吗？也可以直接做这一步：${firstStep(agreement.goal)}`;
  }
  const progress = learningMemories.find((item) => item.kind === 'progress');
  if (!lastStop && progress)
    return (
      opening +
      '上次你记下了「' +
      progress.text.slice(0, 90) +
      '」。想从那里接着学吗？如果已经学到后面，就按你现在的位置来。'
    );
  const action = lastStop
    ? `上次你说要从「${lastStop}」接。想继续的话，可以顺着手上的内容往下写一句。`
    : firstStep(agreement.goal);
  return `${opening}手头正顺就继续，不用回我。想一起起个头的话，${action}${prepared ? '学习桌上的草稿也备好了。' : ''}`;
}

const genericReply = {
  kind: 'message',
  reply: '收到。想接着学、改时间或让我安静一会儿，直接告诉我就好。',
};
const pauseRequest =
  /^(?:暂停|停止提醒|(?:别|不要|不用)再?(?:催|提醒)|不提醒|不催|别来叫我|不学了|停一下|停了?$)/;
const rescheduleRequest =
  /^(?:改(?:约|期|到|成|个时间|一下时间|时间)|推迟|延后|换个时间|晚一?点(?:儿)?(?:再|来|提醒|叫我|吧|$)|等会儿?再(?:叫|来|提醒)|明天再(?:叫我|来找我|提醒|学吧))/;
const resumeRequest =
  /^(?:恢复(?:提醒|约定|督学)?|重新(?:开启|打开)提醒|继续提醒我)(?:一下|了|吧|啦)?$/;
const finished = /^(?:学完|写完|做完|背完|完成|读完|复习完|搞定)(?:了|啦|了呀|了啊)?$/;
const started =
  /^(?:正在(?:自己)?(?:学|写|读|做|背|练|复习)|在(?:学|做|写|读|背|练)(?:了|啦|着|呢|题|书|稿|习|字|单词|作业|代码|$)|开始(?:学|写|读|做|复习)?(?:了|啦))/;
const progress = /^(?:学|写|做|读|背|练|看|刷|复习|完成)(?:过|了|完了?|到)/;
const partialAmount =
  /^(?:学|写|做|读|背|练|看|刷|复习)(?:一点点?|一些|半[页章篇段题]|[一二两三四五六七八九十\d]+(?:页|行|段|句|道题|题|个词))(?:了|啦)?$/;
const difficulty = /^(?:实在|有点|有点儿|有些|真的)?(?:学不动|写不动|看不进|读不下去)/;
const procrastination =
  /^(?:想(?:再|往后)?拖|正在拖|在拖|拖延|拖着|拖到现在|没(?:有)?(?:开始|动(?:笔)?|(?:怎么)?(?:学|写|做)(?:呢|$))|不想(?:学|动笔|开始))/;

// Normalize first-person qualifiers only. Keeping prefixes such as “他”, “想” and “没”
// prevents a third-party report, an intention or a negation from becoming a learning fact.
const reportQualifier =
  /^(?:我自己|我|今天|今晚|这次|现在|这会儿|下午|上午|刚才|刚刚|刚|其实|目前|已经|已|确实|的确|真的|一直|就是|又|还|也|先|自己|提前|早就|就|在纸上|在本子上|在别处|在别的设备上|这个目标|这项目标|这项任务|全部|全都|都|作业|任务)/;
const requestQualifier =
  /^(?:我想|我要|我|我们|咱们|你|麻烦|请|帮我|今天|今晚|现在|暂时|还是|那就|先)/;

function withoutQualifiers(clause, qualifier) {
  let remaining = clause;
  let match;
  while ((match = qualifier.exec(remaining)))
    remaining = remaining.slice(match[0].length).trimStart();
  return remaining;
}

export function decideReply(agreement, text) {
  const input = readText(text, '回复', 4000, true);
  // Questions, conditionals and reported speech are not first-person progress updates.
  if (
    /[?？]/.test(input) ||
    /(?:吗|么)[。！!\s]*$|如果|假如|假设|要是|比如|[他她]说|[“「"]/.test(input)
  )
    return { ...genericReply };
  const clauses = input
    .split(/[，,。.!！；;、\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const requests = clauses.map((part) => withoutQualifiers(part, requestQualifier));
  if (requests.some((part) => pauseRequest.test(part)))
    return { kind: 'pause', reply: '好，我把提醒停下来。想再约时，告诉我就好。' };
  if (requests.some((part) => rescheduleRequest.test(part)))
    return {
      kind: 'reschedule',
      reply: '可以改。请在约定里选好新的日期和时间，我按你确认的安排来。',
    };
  if (requests.some((part) => resumeRequest.test(part)))
    return { kind: 'resume', reply: '好，我们重新约个合适的时间。' };
  const stop = input.match(
    /(?:下次|下回|明天)(?:想|可以|就)?从([^，,。.!！；;\n]{1,100}?)(?:接着|接起|接|继续|开始|往下)(?:写|做|看|学|读)?(?:[，,。.!！；;\s]|$)/,
  );
  if (stop)
    return {
      kind: 'stop_point',
      stopPoint: stop[1].trim(),
      reply: `记下了。下次咱们从「${stop[1].trim()}」接。`,
    };
  const reports = clauses.map((part) => withoutQualifiers(part, reportQualifier));
  if (reports.some((part) => finished.test(part)))
    return { kind: 'finished', progress: input, reply: '收到，这个目标就收尾了。' };
  if (reports.some((part) => started.test(part)))
    return { kind: 'started', progress: input, reply: '好，你按自己的节奏继续。有需要再叫我。' };
  const hasProgress = reports.some((part, index) => {
    if (progress.test(part)) return true;
    const qualifiers = clauses[index].slice(0, clauses[index].length - part.length);
    return /已|提前|刚|早就/.test(qualifiers) && partialAmount.test(part);
  });
  if (hasProgress)
    return {
      kind: 'progress',
      progress: input,
      reply: '记下你说的这段进展了。顺着手头的位置继续就好。',
    };
  if (reports.some((part) => difficulty.test(part)))
    return {
      kind: 'message',
      reply: `那就先把这一步缩小。${firstStep(agreement.goal)}如果今天累了，也可以先歇会儿。`,
    };
  if (reports.some((part) => procrastination.test(part))) {
    const action = firstStep(agreement.goal);
    const wantsPush = /在拖|想拖|拖延|拖着|拖到现在|推我|督促我|催我一下/.test(input);
    return {
      kind: 'procrastinating',
      reply:
        agreement.tone === 'firm' && wantsPush
          ? `那就现在动手，先做这一步。${action}写得粗也行。`
          : `咱们先做一个小动作。${action}做完这一步再决定要不要继续。`,
    };
  }
  return { ...genericReply };
}
