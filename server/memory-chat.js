import { createHash, randomUUID } from 'node:crypto';

const remember =
  /^(?:请(?:你)?|帮我)?(?:记住|记一下|记下|记到长期记忆里|\/remember\b)[，,：:\s]*(.*)$/isu;
const forget = /^(?:请(?:你)?|帮我)?(?:忘记|忘掉|删除(?:这条)?记忆|\/forget\b)[，,：:\s]*(.*)$/isu;
const list =
  /^(?:\/memory|(?:请)?(?:查看|列出|看看)(?:我的|你保存的|所有|全部)?(?:学习|长期)?记忆|你(?:都)?记(?:得|住了)(?:我(?:的)?)?(?:哪(?:些|几条)(?:事|记忆)?|什么))$/iu;
const preferenceQuestion =
  /^(?:你(?:还)?记得)?我(?:的学习(?:方式|偏好|习惯)(?:是|有)?(?:什么|哪些)|(?:喜欢|习惯|偏好)(?:用)?(?:怎样|怎么|什么方式)(?:来)?学(?:习)?)(?:吗)?$/u;
const progressQuestion =
  /^(?:你(?:还)?记得)?(?:我)?[^？?。！!]{0,80}?(?:学到|复习到|读到|停在|学完)(?:了)?(?:哪[里儿]?|哪(?:一)?[章课节页步])(?:了|吗)?$/u;
const progressWords = /(?:学习|复习|学|读|看到|停)(?:到|完|在)|看到/u;
const progressFact =
  /^(?:我(?:的)?(?:在)?|课程[：:])?(.{1,80}?)(?:这门课)?[，,：:\s]*(?:我)?(?:目前|已经|现在|上次|刚刚|刚|已)?(?:学到|学完|复习到|读到|看到|停在)(.+)$/u;
const uncertain =
  /[？?]|(?:吗|么)[。！!]*$|^(?:如果|假如|假设|比如|例如|能不能|可不可以)|(?:是什么意思|这句话怎么说|该怎么说)[。！!]*$/u;

function withoutPunctuation(text) {
  return text
    .trim()
    .replace(/[。！？.!?]+$/u, '')
    .trim();
}

function unquote(text) {
  return text
    .trim()
    .replace(/^[“「"](.*)[”」"]$/su, '$1')
    .trim();
}

function pauseScope(text) {
  const command = withoutPunctuation(text);
  if (/[“”「」"'《》？?]/u.test(command) || uncertain.test(text)) return null;
  const parts = command.split(/[，,。；;]/u).map((part) => part.trim());
  const stop =
    /^(?:请)?(今晚|今(?:天|晚)(?:晚上)?|本次|这次)?(?:就|先)?(?:不要|不用|不必|别)(?:再)?(?:催(?:促)?|叫|提醒|打扰)我(?:去学习|学习|了|啦|吧)*$/u;
  if (parts.length > 2) return null;
  const match = parts.map((part) => stop.exec(part)).find(Boolean);
  if (!match) return null;
  const other = parts.find((part) => !stop.test(part));
  if (
    other &&
    !/^(?:我|今天|今晚|这次|本次)[^“”「」？?]*?(?:学完|已经学|已学|刚学|做完|写完|完成|休息)/u.test(
      other,
    )
  )
    return null;
  const scope = match[1] || other?.match(/今天|今晚|这次|本次/u)?.[0];
  return scope ? { todayOnly: /今/u.test(scope) } : null;
}

function references(items) {
  return items.map(({ id, revision }) => ({ id, revision }));
}

function reply(memoryAction, text, items = []) {
  return {
    role: 'assistant',
    text,
    memoryAction,
    ...(items.length ? { memoryRefs: references(items) } : {}),
  };
}

function describe(items) {
  return items
    .map((item) => '• ' + (item.topic ? '〔' + item.topic + '〕' : '') + item.text)
    .join('\n');
}

function targets(memory, selector) {
  const key = unquote(withoutPunctuation(selector).replace(/(?:的)?这条记忆$/u, ''));
  if (!key) return [];
  const items = memory.list();
  const exact = items.filter((item) => item.id === key || withoutPunctuation(item.text) === key);
  if (exact.length) return exact;
  if (/^(?:我的)?(?:学习)?偏好$/u.test(key))
    return items.filter((item) => item.kind === 'preference');
  return items.filter((item) => item.text.includes(key) || item.topic === key);
}

function entry(text, existing) {
  const fact = progressFact.exec(text);
  if (fact && !/^(?:我|我上次|上次|这门课|这章|目前|已经|现在|今天)$/u.test(fact[1])) {
    return { kind: 'progress', topic: fact[1].trim(), text };
  }
  if (existing) return { kind: existing.kind, topic: existing.topic, text };
  if (progressWords.test(text)) return null;
  return { kind: 'preference', topic: '', text };
}

function acknowledge(action, { item, replayed }) {
  if (action === 'forget') return reply(action, '已忘记这条学习记忆。');
  if (!item) return reply(action, '这条记忆后来已经被遗忘。');
  const prefix = replayed
    ? '这条请求已处理。当前记录是：'
    : action === 'update'
      ? '已更正：'
      : '已记住：';
  return reply(action, prefix + item.text, [item]);
}

export async function memoryCommand({ text, memory, requestId, sourceChatId, pauseForThisWake }) {
  const input = text.trim();
  if (input.startsWith('/') && !/^\/(?:remember|forget|memory)\b/iu.test(input)) return null;
  const question = withoutPunctuation(input);
  const save = remember.exec(input);
  const body = save ? save[1].trim() : input;
  const pause = pauseScope(body);
  if (pause && pauseForThisWake) {
    const paused = await pauseForThisWake(pause);
    return reply(
      'pause',
      paused ? '好，这次学习约定的后续提醒已暂停。' : '当前没有符合时间的学习约定需要暂停。',
    );
  }
  if (!memory) return null;
  if (list.test(question)) {
    const items = memory.list();
    return reply(
      'list',
      items.length ? '你保存的学习记忆有这些。\n' + describe(items) : '还没有保存学习记忆。',
      items,
    );
  }
  const kind = preferenceQuestion.test(question)
    ? 'preference'
    : progressQuestion.test(question)
      ? 'progress'
      : null;
  if (kind) {
    const items = memory.recall(question, { purpose: 'chat' }).filter((item) => item.kind === kind);
    return reply(
      'recall',
      items.length
        ? '你之前告诉我：\n' + describe(items)
        : kind === 'progress'
          ? '还没找到对应的学习停点。下次可以说「记住」，再写上课程名和学到的位置。'
          : '你还没告诉我想保留的学习偏好。',
      items,
    );
  }
  if (uncertain.test(input) || uncertain.test(body)) return null;
  const edit =
    /^(?:更正|修改|更新)记忆[：:\s]*(.+?)\s*(?:→|->|改成|改为)\s*(.+)$/su.exec(input) ||
    /^把(?:记忆[：:\s]*)?(.+?)(?:这条记忆|的记忆)改(?:为|成)(.+)$/su.exec(input) ||
    /^把((?:我的)?(?:学习)?偏好)改(?:为|成)(.+)$/su.exec(input);
  const removal = forget.exec(input);
  if (!save && !edit && !removal) return null;
  const action = save ? 'add' : edit ? 'update' : 'forget';
  const chatCommandHash = createHash('sha256')
    .update(JSON.stringify([sourceChatId ?? null, action, input]))
    .digest('hex');
  const submission = {
    action,
    requestId: requestId ?? randomUUID(),
    source: 'chat',
    sourceChatId,
    chatCommandHash,
  };
  const previous = memory.replayChat?.(submission.requestId, chatCommandHash);
  if (previous) return acknowledge(action, previous);
  let existing;
  if (action !== 'add') {
    const items = targets(memory, (edit || removal)[1]);
    if (items.length !== 1)
      return reply(
        action,
        items.length
          ? '有几条记忆都符合，请复制要更改的那一条原文。\n' + describe(items)
          : '没有找到对应的记忆，可以先说「查看我的记忆」核对原文。',
        items,
      );
    [existing] = items;
  }
  const value = edit ? unquote(withoutPunctuation(edit[2])) : body;
  // A request for a single appointment must never become a durable preference.
  if (
    action !== 'forget' &&
    (pause ||
      pauseScope(value) ||
      /(?:今晚|今天|本次|这次).{0,8}(?:别|不要|不用|不必).{0,4}(?:催|叫|提醒|打扰)/u.test(value))
  )
    return reply(action, '这是一次性的提醒要求。可以直接说「今晚别催我」来暂停当次学习约定。');
  const details = action === 'forget' ? {} : entry(value, existing);
  if (!details || (save && !value))
    return reply(
      action,
      details
        ? '想让我记住什么？可以说「记住：讲新概念时先举例」。'
        : '这条学习停点属于哪门课？例如「记住：线代学到第三章」。',
    );
  const receipt = memory.apply({
    ...submission,
    ...(existing ? { id: existing.id, revision: existing.revision } : {}),
    ...details,
  });
  return acknowledge(action, receipt);
}

// Memory-bearing pairs are re-grounded from the live store for each question.
// Omitting both sides prevents old commands or paraphrases from reviving forgotten facts.
export function memorySafeHistory(history) {
  return history.filter((message, index) => {
    const reply = message.role === 'user' ? history[index + 1] : message;
    return (
      !reply?.memoryAction &&
      !reply?.memoryRefs?.length &&
      !message.memoryAction &&
      !message.memoryRefs?.length
    );
  });
}

export function currentReferences(memory, items) {
  if (!items.length) return true;
  try {
    const active = new Map(memory.list().map(({ id, revision }) => [id, revision]));
    return items.every(({ id, revision }) => active.get(id) === revision);
  } catch {
    return false;
  }
}
