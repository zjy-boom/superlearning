const subjectSteps = [
  [
    /英语|单词|词汇|英文|背词/,
    '挑出 5 个最不熟的词，遮住释义试着回忆，再用其中一个写句子',
    '只挑一个词。你是想不起它的意思，还是知道意思却写不出句子？',
  ],
  [
    /数学|高数|导数|积分|函数|方程|几何|例题/,
    '挑一道例题，圈出已知条件和待求量，只写推导的第一行',
    '先只看题目的最后一句。它要你求的是一个数、一个式子，还是证明一个结论？把那句话贴给我。',
  ],
  [
    /编程|代码|算法|程序|python|javascript/i,
    '选一个最小输入，在纸上写出预期输出，再用代码验证它',
    '找一个能手算的输入。你预期程序输出什么，实际输出了什么？',
  ],
  [
    /论文|阅读|文章|读书|教材/,
    '读一个小节，合上材料，用自己的话写一句它回答了什么问题',
    '找到第一句读不通的话。哪个词或哪一步推理让你停下来了？',
  ],
  [
    /写作|作文|报告|写一篇/,
    '写下读者最关心的一个问题，再用三句话列出回答提纲',
    '先口头回答一个问题：你希望读完的人记住哪一句话？把草稿发给我就好。',
  ],
];

export function localReply({ input, goal, history, lastNote }) {
  const previous = [...history]
    .reverse()
    .find((item) => item.role === 'user' && !/卡住|走神|帮我|继续/.test(item.text));
  const topic = (goal || previous?.text || '这次学习').slice(0, 90);
  const stepFor = (text) =>
    subjectSteps.find(([pattern]) => pattern.test(text))?.[1] ||
    '选出材料里最小的一个知识点，合上资料，用两句话讲给我听';
  if (/走神|分心|累了|学不动|拖延|不想学/.test(input)) {
    return {
      text:
        '我们把「' +
        topic +
        '」缩小一点。先把无关页面放到一边，只花两分钟做一个动作：' +
        stepFor(topic) +
        '。做完就可以决定要不要继续。',
    };
  }
  if (/卡住|不会|不懂|太难|没思路/.test(input)) {
    const hint =
      subjectSteps.find(([pattern]) => pattern.test(input + topic))?.[2] ||
      '告诉我你已经试过什么，以及从哪一步开始没把握。我们先看那一步。';
    return { text: '我们先停在「' + topic + '」。' + hint };
  }
  if (/顺利|还行|在做|进展不错/.test(input))
    return { text: '收到，我会安静陪你。趁思路清楚，记下一句刚弄懂的地方，收尾时我们再回来看看。' };
  if (/上次|接着|继续/.test(input) && lastNote)
    return {
      text:
        '上次你给自己留了这句话：「' + lastNote + '」。现在读一遍，选出今天能验证的一个小问题。',
    };
  const target = /拆|第一步|计划/.test(input) && goal ? goal : input;
  const proposal = stepFor(target);
  return {
    text:
      '关于「' +
      target.slice(0, 70) +
      '」，我们先做一个能检查结果的小任务：' +
      proposal +
      '。给它五分钟，完成后再决定下一步。',
    proposal,
  };
}

export function modelConfigured(env = process.env) {
  return Boolean(env.MODEL_BASE_URL && env.MODEL_NAME && env.MODEL_API_KEY);
}
export function outputLimit(env, tokens) {
  return /^https:\/\/api\.openai\.com(?:\/|$)/i.test(env.MODEL_BASE_URL)
    ? { max_completion_tokens: tokens }
    : { max_tokens: tokens };
}

export async function reply(context, env = process.env) {
  if (!modelConfigured(env)) return { ...localReply(context), mode: 'local' };
  try {
    const response = await fetch(env.MODEL_BASE_URL.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.MODEL_API_KEY },
      body: JSON.stringify({
        model: env.MODEL_NAME,
        ...outputLimit(env, 400),
        messages: [
          {
            role: 'system',
            content:
              '你是看山同桌，一位耐心的中文学习伙伴。围绕学生当前任务、进度和上次复盘提供帮助。遇到卡点时先问一个诊断问题，避免施压和代做。不要声称看到了屏幕。只返回 JSON 对象，text 是简短自然的中文回复。仅在学生需要拆解学习目标时，增加 proposal 字段，写一个五分钟可验证的具体子任务，不超过 100 字。',
          },
          {
            role: 'user',
            content:
              '当前任务：' +
              (context.goal || '尚未设置') +
              '\n上次复盘：' +
              (context.lastNote || '无'),
          },
          ...context.history.map((m) => ({ role: m.role, content: m.text })),
          { role: 'user', content: context.input },
        ],
      }),
    });
    if (!response.ok) throw new Error('provider unavailable');
    const output = (await response.json()).choices?.[0]?.message?.content;
    if (typeof output !== 'string' || !output.trim()) throw new Error('empty reply');
    const trimmed = output.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      /* Some compatible providers reply in plain text. */
    }
    if (typeof parsed?.text === 'string' && parsed.text.trim()) {
      return {
        text: parsed.text.trim().slice(0, 4000),
        mode: 'model',
        ...(typeof parsed.proposal === 'string' && parsed.proposal.trim()
          ? { proposal: parsed.proposal.trim().slice(0, 100) }
          : {}),
      };
    }
    return { text: trimmed.slice(0, 4000), mode: 'model' };
  } catch {
    return { ...localReply(context), mode: 'fallback' };
  }
}
