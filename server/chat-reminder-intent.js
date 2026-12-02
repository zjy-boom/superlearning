const number = '[零〇一二两三四五六七八九十百\\d]+';
const relative = new RegExp(
  '(' + number + '|半)\\s*(?:个)?(分钟|小时|秒钟|秒|天)\\s*(?:之|以)?后',
  'gu',
);
const dayWord = /今天|明天|后天|今日|明日|今早|今晚|明早|明晚/gu;
const periodWord = /凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里/gu;
const clockWord = new RegExp(
  '(' + number + ')\\s*(?:(点|时)(?:钟)?\\s*(半|一刻|三刻|' + number + '(?:分)?)?|:(\\d{2}))',
  'gu',
);
const direct = /(?:提醒|叫|喊|找|催|督促|通知|联系)(?:一下)?我(?:一下)?/u;
const study =
  /^(?:去|来|一起|开始|继续|一下|一下子|要|先|去做)*\s*((?:学习|学|复习|预习|备考|背|刷题|练习|写作业|做题|做作业|自习|上课|读书|看书|读课件|看课件).*)$/u;
const ignore =
  /["“”「」『』]|如果|假如|假设|比如|例如|举例|造句|翻译|转述|怎么说|什么意思|是什么意思|这句话|这句|怎么(?:设置|实现|使用)|能否举|功能(?:吗|么|？)|(?:朋友|同学|老师|他|她)说|(?:不要|不用|别|不必|不想|停止|取消).{0,9}(?:提醒|叫我|找我|学习约定)|(?:每天|每日|每周|星期|周[一二三四五六日天]|每隔|工作日|周末)/u;
const filler =
  /^(?:(?:请你|请|麻烦你?|帮我|(?:你)?(?:可不可以|可以|能不能|能否|能)|你|到时候|到时|记得|然后|再|就|在|于|待会儿?|等会儿?|一会儿?|等下|到点|来|，|,|\s))+/u;
const tail =
  /(?:可以吗|行不行|行吗|好吗|好不好|好么|好嘛|怎么样|吧|呀|吗|啦|哦|了|呢|[?!。，,！？，\s])+$/u;

function asNumber(s) {
  if (/^\d+$/u.test(s)) return Number(s);
  if (s === '半') return 0.5;
  if (!/^[零〇一二两三四五六七八九十百]+$/u.test(s)) return NaN;
  let total = 0,
    digit = 0;
  for (const ch of s) {
    if (ch === '十' || ch === '百') {
      total += (digit || 1) * (ch === '十' ? 10 : 100);
      digit = 0;
    } else
      digit =
        digit * 10 + '零一二三四五六七八九'.indexOf(ch === '两' ? '二' : ch === '〇' ? '零' : ch);
  }
  return total + digit;
}

// Wall-clock labels can name zero or two instants across a daylight-saving transition.
function wallMinute(format, instant) {
  const p = Object.fromEntries(
    format.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
}
const dayMs = 86400000;
function clockFormat(timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

function readWhen(input, previous, now, format) {
  const delays = [...input.matchAll(relative)],
    clocks = [...input.matchAll(clockWord)];
  const days = [...input.matchAll(dayWord)],
    periods = [...input.matchAll(periodWord)];
  const found = delays.length + clocks.length + days.length + periods.length > 0;
  const rest = input
    .replace(relative, '')
    .replace(clockWord, '')
    .replace(dayWord, '')
    .replace(periodWord, '')
    .trim();
  if (!found) return { found, rest, when: previous };
  if (
    clocks.length + delays.length > 1 ||
    days.length > 1 ||
    periods.length > 1 ||
    (delays.length && (days.length || periods.length))
  )
    return { found, rest, issue: '请选一个具体的提醒时间。' };
  if (delays.length) {
    const [, count, unit] = delays[0];
    const scale = { 分钟: 60000, 小时: 3600000, 秒: 1000, 秒钟: 1000, 天: dayMs };
    const at = now + asNumber(count) * scale[unit];
    return Number.isSafeInteger(at) && at > now && at < 8.64e15
      ? { found, rest, when: { at } }
      : { found, rest, issue: '请给我一个未来的提醒时间。' };
  }
  const day = days[0]?.[0];
  const offset = day?.startsWith('明') ? 1 : day === '后天' ? 2 : 0;
  const date =
    !day && previous?.date != null
      ? previous.date
      : Math.floor(wallMinute(format, now) / dayMs) * dayMs + offset * dayMs;
  const period =
    periods[0]?.[0] || (day?.endsWith('晚') ? '晚上' : day?.endsWith('早') ? '早上' : '');
  const clock = clocks[0];
  if (!clock)
    return {
      found,
      rest,
      when: { ...previous, at: undefined, date, period: period || previous?.period },
    };
  const [, h, unit, m, colon] = clock;
  const hour = asNumber(h);
  const minute = colon
    ? Number(colon)
    : m === '半'
      ? 30
      : m === '一刻'
        ? 15
        : m === '三刻'
          ? 45
          : m
            ? asNumber(m.replace(/分$/u, ''))
            : 0;
  if (hour > 23 || minute > 59 || !Number.isInteger(hour + minute))
    return { found, rest, issue: '这个钟点无效，请重新告诉我具体时间。' };
  return {
    found,
    rest,
    when: {
      date,
      hour,
      minute,
      period: period || (previous?.hour == null ? previous?.period : undefined),
      explicit24: !!colon || (unit === '时' && /^0\d/u.test(h)),
      soon: /待会|等会|一会儿|一会|等下/u.test(input),
    },
  };
}

function resolveWhen(when, now, format) {
  if (when?.at > now) return { wakeAt: when.at };
  if (when?.at != null) return { issue: '刚才说的时间已经过了。你想改到什么时候？' };
  if (when?.hour == null)
    return { issue: '你想让我什么时候来找你？可以说「两分钟后」或「明天下午三点」。' };
  let hour = when.hour;
  const { period, minute } = when;
  if (!period && !when.explicit24 && hour >= 1 && hour <= 12) {
    if (when.soon) {
      const nearby = [hour % 12, (hour % 12) + 12]
        .map((h) => resolveWhen({ ...when, hour: h, explicit24: true }, now, format).wakeAt)
        .filter((at) => at > now && at - now <= 2 * 3600000);
      if (nearby.length === 1) return { wakeAt: nearby[0] };
    }
    return { issue: '你说的是上午还是下午？可以直接回「下午」或写成 24 小时制。' };
  }
  if (period) {
    if (/凌晨|清晨|早上|早晨|上午/u.test(period)) {
      if (hour > 12) return { issue: '时段和钟点对不上。请用 24 小时制告诉我时间。' };
      if (hour === 12 && period === '凌晨') hour = 0;
    } else if (period === '中午') {
      if (hour === 1 || hour === 2) hour += 12;
      else if (hour < 11 || hour > 14)
        return { issue: '你说的中午具体是几点？请用 24 小时制告诉我。' };
    } else if (hour >= 1 && hour < 12) hour += 12;
    else if (hour === 12 && /晚上|夜里/u.test(period))
      return { issue: '你想约哪一天的零点？请告诉我日期和 24 小时制时间。' };
  }
  const target = when.date + hour * 3600000 + minute * 60000;
  const candidates = new Set();
  for (const sample of [target - dayMs, target + dayMs]) {
    const instant = target - (wallMinute(format, sample) - sample);
    if (wallMinute(format, instant) === target) candidates.add(instant);
  }
  if (candidates.size !== 1)
    return { issue: '当地时钟在这个时段有调整。请换一个明确的时间，或告诉我多少分钟后提醒。' };
  const [wakeAt] = candidates;
  return wakeAt > now
    ? { wakeAt }
    : { issue: '这个时间已经过了。你想改到什么时候？可以说「明天下午三点」。' };
}

function cleanGoal(text) {
  return text.replace(filler, '').replace(tail, '').trim();
}

export function resolveReminderTime(text, now = Date.now(), timeZone = 'Asia/Singapore') {
  if (typeof text !== 'string' || !text.trim() || text.length > 100) return null;
  const format = clockFormat(timeZone);
  const result = readWhen(text.normalize('NFKC').trim(), undefined, now, format);
  if (
    !result.found ||
    result.issue ||
    !/^(?:(?:在|于|待会儿?|等会儿?|一会儿?|等下|吧)|[\s,，。.!！])*$/u.test(result.rest)
  )
    return null;
  return resolveWhen(result.when, now, format).wakeAt ?? null;
}
function parseRequest(rest) {
  const cleaned = cleanGoal(rest);
  const match = direct.exec(cleaned);
  if (match) {
    const before = cleanGoal(cleaned.slice(0, match.index)).replace(/^我(?:要|想|准备|打算)/u, '');
    const after = cleanGoal(cleaned.slice(match.index + match[0].length));
    // Require the whole request to be directed at the companion.
    if (before && after) return null;
    const activity = before || after;
    if (!activity) return { goal: '' };
    return study.test(activity) ? { goal: study.exec(activity)[1] } : null;
  }
  const book =
    /^(?:给我)?(?:设置?|安排|创建|添加|建立|定|订|约)(?:一个|个|一下|下)?(?:学习约定|学习提醒|提醒|约定)[,:，：\s]*(.*)$/u.exec(
      cleaned,
    ) ||
    /^(?:给我)?(?:设置?|安排|创建|添加|建立|定|订|约)(?:一个|个|一下|下)?(.+?)(?:的(?:学习)?提醒|的学习约定)$/u.exec(
      cleaned,
    ) ||
    /^约我(.+)$/u.exec(cleaned);
  if (book) {
    const goal = cleanGoal(book[1]).replace(/^一起/u, '');
    if (!goal || study.test(goal)) return { goal };
  }
  return null;
}

export function parseReminderTurn({
  text,
  history = [],
  now = Date.now(),
  timeZone = 'Asia/Singapore',
}) {
  if (typeof text !== 'string') return null;
  const input = text.normalize('NFKC').trim();
  if (!input || input.startsWith('/')) return null;
  const last = history.at(-1);
  const pending = last?.role === 'assistant' ? last.reminderDraft : null;
  if (
    pending &&
    /^(?:算了|取消(?:这个|这次)?(?:学习约定|提醒)?(?:吧|了)?|不用了|不约了|先不约|不要了|先不用)[。！!]?$/u.test(
      input,
    )
  )
    return { status: 'cancelled', text: '好，这次没有新建学习约定。' };
  if (ignore.test(input)) return null;
  if (!pending && !/(?:提醒|叫|喊|找|催|督促|通知|联系|约|设置)/u.test(input)) return null;
  const zone = pending?.timeZone || timeZone;
  const format = clockFormat(zone);
  const parsed = readWhen(input, pending?.when, now, format);
  const request = parseRequest(parsed.rest);
  let goal = request?.goal || pending?.goal;
  if (!request) {
    if (!pending) return null;
    const answer = cleanGoal(parsed.rest);
    if (answer) {
      if (pending.goal) return null;
      const lesson = study.exec(answer);
      if (lesson) goal = lesson[1];
      else if (
        /^[a-z0-9][a-z0-9 .+#-]{0,49}$/iu.test(answer) ||
        /^(?=.{1,40}$)(?:语文|数学|英语|线代|线性代数|微积分|编程|算法|物理|化学|生物|历史|地理|政治|经济学|计算机|机器学习|人工智能|高数|概率论|数据结构)(?:第.{1,12}[章节课])?$/u.test(
          answer,
        )
      )
        goal = '学习' + answer;
      else return null;
    } else if (!parsed.found) return null;
  }
  const draft = {
    originalText: pending?.originalText || input,
    goal: goal || '',
    timeZone: zone,
    when: parsed.when,
  };
  const { issue, wakeAt } = parsed.issue ? parsed : resolveWhen(parsed.when, now, format);
  if (issue || !goal)
    return { status: 'clarify', text: issue || '这次想学什么？比如「复习线代」。', draft };
  if (goal.length > 200)
    return {
      status: 'clarify',
      text: '请用 200 字以内告诉我这次想学什么。',
      draft: { ...draft, goal: '' },
    };
  return { status: 'ready', goal, wakeAt, timeZone: zone };
}
