export const sampleTopic = '什么是间隔复习';

// Authored examples keep the learning interaction usable without model credentials.
const sample = [
  {
    title: '明天再想一次',
    text: '今晚你记住了一个生词。把书合上，明天再试着说出它的意思。隔一段时间再回来回想，这就叫间隔复习。\n\n把十分钟分成今天五分钟、明天五分钟，你就多了一次从记忆里找答案的机会。',
    note: '把两次练习分开，中间做别的事。比如今晚学会 apple，明早看到苹果，先自己说英文，再翻书核对。间隔可以短，也可以长。',
    reason:
      '连续看两遍时，刚才看见的答案可能还留在脑子里。隔一晚合上书再问自己一遍，才容易发现哪些词能想起来、哪些还得练。',
    examples: [
      '今晚看地图，找一遍杭州的位置。明天拿一张没有地名的地图，用手指出杭州。两次找同一个地方，中间隔开了一晚。',
      '学完三角形面积公式，今天先拿一道题试试。明天换一道题，先凭记忆写出公式，再用书核对。',
    ],
  },
  {
    title: '先回想，再核对',
    reason:
      '看见答案时，会觉得“我知道”。考试时往往只有问题。先盖住答案试着回答，练的正是只靠问题想起答案这一环。',
    examples: [
      '朋友问你的电话号码，你没看通讯录就报出来，这是提取。如果朋友念出一串号码，你说“对，就是这个”，这是认出来。',
      '写字时把字帖盖住，自己写一遍，再与字帖核对。遮住字帖后想起笔画的过程，就是在提取。',
    ],
    text: '明早翻开单词表，你一眼就认出了那个词。这说明它看起来熟悉。\n\n换一种练法。先盖住中文，只看英文，自己说出意思，再核对答案。脑子里重新找到答案的这个动作，叫作提取。',
    note: '“提取”就是不给自己看答案，先把答案从记忆里找出来。听到问题“你昨天吃了什么”，你停一下再说出菜名，就是一次提取。',
  },
  {
    title: '给下次复习定个时间',
    reason:
      '下次安排多远，可以看这次回答有多费劲。刚忘掉时早点回来，还有机会抓住容易混的地方；已经答得熟练，就能把时间留给更生的内容。',
    examples: [
      '明天早餐后问自己“光合作用需要哪些原料”。如果漏了水，翻书补上，当晚再试；若一下答全，可以几天后再问。',
      '在纸上写“圆的周长怎么算”，把公式写在背面。午休时先作答，再翻面，按答得是否顺利安排下一次。',
    ],
    text: '选一件你今天刚学会的小事，写成一个能用一句话回答的问题。把答案放在另一面，明天自己先答一次。\n\n如果答得顺，下次可以隔久一点。如果忘了，看看答案，再找一个近一点的时间试一次。',
    note: '比如今天记住了“水的化学式是什么”，先约明天午饭后回答。到时若直接答出 H₂O，可以过几天再试；若卡住，就核对后早点回来。具体间隔可按自己的回忆情况调整。',
  },
];

export function sampleSegment(index) {
  const { title, text } = sample[index];
  return { title, text, mode: 'demo', done: index === sample.length - 1 };
}

export function readingPassages(source) {
  const passages = [];
  // Preserve paragraph boundaries where possible. Long single sentences still
  // have a bounded reading length and astral Unicode characters stay intact.
  for (const paragraph of source
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    let current = '';
    for (const sentence of paragraph.match(/[^。！？.!?]+[。！？.!?]*|[。！？.!?]+/gu) || []) {
      if (current && current.length + sentence.length > 450) {
        passages.push(current);
        current = '';
      }
      for (const char of sentence) {
        if (current.length + char.length > 450) {
          passages.push(current);
          current = '';
        }
        current += char;
      }
    }
    if (current.trim()) passages.push(current.trim());
  }
  if (passages.length <= 80) return passages;
  const grouped = [];
  for (const passage of passages) {
    const last = grouped.at(-1);
    if (last && last.length + passage.length + 1 <= 450)
      grouped[grouped.length - 1] += '\n' + passage;
    else grouped.push(passage);
  }
  return grouped;
}

export function readingNote(segment, quote, index, question, history = []) {
  if (segment.mode === 'demo') {
    const terms = [
      /间隔复习|隔天|隔一晚|明天再学/,
      /提取|盖住|盖上|认出|回想|核对/,
      /下次复习|下次.*时间|间隔多[久长]/,
    ];
    const explicit = terms.findIndex((re) => re.test(question));
    const intent = question
      .replace(/[？?。！!，,、\s]/gu, '')
      .replace(/^(?:请问|请|可以|能不能|能否|能|帮我|给我|我想|再)+/u, '')
      .replace(/(?:吗|呢|呀|吧)$/u, '');
    const generic =
      /^(?:用(?:更)?(?:简单|通俗)的话)?(?:解释|讲讲|说明)(?:一下)?(?:这段原文|这[段句]话|这个词|它)?$|^(?:另|再)?(?:换|举|来|给)(?:一|另)?个(?:生活中?的?|具体的?)?例子$|^(?:为什么|为啥)(?:要这样|这么说)?$|^(?:还)?(?:没懂|不明白|怎么理解|什么意思|啥意思|换个说法|举例)$/u.test(
        intent,
      );
    if (explicit >= 0 || generic) {
      const anchored = terms.findIndex((re) => re.test(quote));
      const concept =
        sample[explicit >= 0 ? explicit : anchored >= 0 && quote.length < 35 ? anchored : index];
      const examples = concept.examples;
      const example =
        examples.find((t) => !history.some((m) => m.role === 'assistant' && m.text === t)) ||
        examples[0];
      if (/举|例子|比如/.test(question)) return { text: example, mode: 'demo' };
      if (/为什么|为啥|原因/.test(question)) return { text: concept.reason, mode: 'demo' };
      return {
        text: history.some((m) => m.role === 'assistant' && m.text === concept.note)
          ? example
          : concept.note,
        mode: 'demo',
      };
    }
  }
  const at = segment.text.indexOf(quote);
  const excerpt = segment.text.slice(Math.max(0, at - 45), at + quote.length + 45).trim();
  return {
    text:
      '当前可以对照讲义原文读这一处。\n\n「' +
      excerpt +
      '」\n\n针对你这个问题的进一步讲解，需要连接语言模型。',
    mode: 'reading',
  };
}
