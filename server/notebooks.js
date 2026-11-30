import { createHash, randomUUID } from 'node:crypto';
import { placeItem } from './projects.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const activities = new Set(['read', 'quiz', 'cards', 'explore']);
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stopWords = new Set(
  '为了 因此 因为 所以 可以 例如 这个 一个 那个 我们 它们 进行 在于 需要 通常 使用 怎么 以及 this that with from into the and are was is in of to for a an'.split(
    ' ',
  ),
);

function requiredText(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw fail(400, label + '需要填写，最多 ' + max + ' 个字符。');
  return value.trim();
}

function noteUrl(input) {
  if (input == null || input === '') return '';
  try {
    const url = new URL(requiredText(input, 2000, '原笔记链接'));
    if (
      url.protocol === 'obsidian:' &&
      url.host === 'open' &&
      !url.username &&
      !url.password &&
      !url.pathname &&
      !url.hash &&
      url.searchParams.get('vault')?.trim() &&
      url.searchParams.get('file')?.trim() &&
      [...url.searchParams.keys()].every((key) => key === 'vault' || key === 'file')
    ) {
      return url.href;
    }
  } catch {}
  throw fail(400, '请粘贴 Obsidian 中「复制 Obsidian URL」生成的 vault/file 笔记链接。');
}

// Store the original Markdown separately. Practice material is only derived
// from visible prose; front matter and fenced code do not become questions.
function makeExercises(text, title) {
  const notes = text
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '')
    .replace(/^`{3}[^\n]*\n[\s\S]*?^`{3}[^\n]*(?:\n|$)/gmu, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_, file, alias) => alias || file)
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/^[ \t]*(?:#{1,6}\s+|[-*+]\s+|>\s?)/gmu, '')
    .split(/\r?\n+|(?<=[。！？!?；;])|(?<=\.)\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const cards = [];
  const seen = new Set();
  for (const raw of notes) {
    const sentence = raw.replace(/\*\*|__|`/gu, '').trim();
    if (sentence.length < 5 || sentence.length > 500 || seen.has(sentence)) continue;
    const marked = /\*\*([^*]{1,28})\*\*|`([^`]{1,28})`/u.exec(raw);
    const defined =
      /^(.{1,22}?)(?=\s*(?:[:：]|是指|指的是|是|用于|负责|是一种| means\b| refers to\b| is\b))/iu.exec(
        sentence,
      );
    const terms = [
      marked?.[1],
      marked?.[2],
      defined?.[1]?.trim(),
      title,
      /\b[A-Z][A-Z0-9-]{1,15}\b/u.exec(sentence)?.[0],
    ];
    let term = terms.find((t) => t && t !== sentence && sentence.includes(t));
    if (!term) {
      for (const part of segmenter.segment(sentence)) {
        if (
          part.isWordLike &&
          part.segment.length > 1 &&
          !stopWords.has(part.segment.toLowerCase()) &&
          part.segment !== sentence
        ) {
          term = part.segment;
          break;
        }
      }
    }
    if (!term) continue;
    const blank = sentence.split(term).join('____');
    seen.add(sentence);
    cards.push({ id: randomUUID(), front: '补全原文：' + blank, back: term, excerpt: sentence });
    if (cards.length === 6) break;
  }
  if (!cards.length) {
    const excerpt = notes[0]?.slice(0, 240) || text.slice(0, 240);
    cards.push({
      id: randomUUID(),
      front: '根据这段原文，写出它所属的小节名称：\n' + excerpt,
      back: title,
      excerpt,
    });
  }
  const first = cards[0];
  const length = [...first.back].length;
  return {
    cards,
    quiz: {
      prompt: first.front,
      answer: first.back,
      hint: '答案出自「' + title + '」，原文答案有 ' + length + ' 个字符。',
    },
  };
}

function findBook(state, id) {
  const book = state.notebooks?.find((n) => n.id === id);
  if (!book) throw fail(404, '没有找到这本学习笔记。');
  return book;
}

export function listNotebooks(state) {
  return (state.notebooks || [])
    .map((book) => ({
      id: book.id,
      title: book.title,
      updatedAt: book.updatedAt,
      createdAt: book.createdAt,
      sectionCount: book.sections.length,
      cursor: { ...book.cursor },
      sectionTitle: book.sections.find((s) => s.id === book.cursor.sectionId)?.title || '',
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getNotebook(state, id) {
  const { createKey, createHash: ignored, receipts, ...visible } = findBook(state, id);
  return structuredClone(visible);
}

function createBook(state, input, now, hash) {
  const books = (state.notebooks ??= []);
  const existing = books.find((book) => book.createKey === input.requestId);
  if (existing) {
    if (existing.createHash !== hash) throw fail(409, '操作编号已用于其他导入。');
    return { id: existing.id, changed: false };
  }
  if (books.length >= 100) throw fail(409, '工作区已达到 100 本学习笔记的上限。');
  const title = requiredText(input.title, 120, '笔记本名称');
  const sourceUrl = noteUrl(input.sourceUrl);
  const previousBook = input.previousNotebookId ? findBook(state, input.previousNotebookId) : null;
  if (!Array.isArray(input.sections) || !input.sections.length || input.sections.length > 64)
    throw fail(400, '请选择 1 至 64 个章节。');
  let size = 0;
  const sections = input.sections.map((section) => {
    const heading = requiredText(section?.title, 120, '章节名称');
    const text = requiredText(section?.text, 60000, '章节原文');
    size += text.length;
    if (size > 60000) throw fail(413, '一份笔记最多导入六万字符，请减少所选章节。');
    return {
      id: randomUUID(),
      title: heading,
      ...(section.sourceHeading
        ? { sourceHeading: requiredText(section.sourceHeading, 240, '原笔记标题') }
        : {}),
      text,
      ...makeExercises(text, heading),
      attempts: [],
      ratings: {},
    };
  });
  const book = {
    id: randomUUID(),
    title,
    sourceUrl,
    ...(previousBook ? { previousNotebookId: previousBook.id } : {}),
    sections,
    cursor: { sectionId: sections[0].id, activity: 'read' },
    createdAt: now,
    updatedAt: now,
    createKey: input.requestId,
    createHash: hash,
    receipts: [],
  };
  if (input.location !== undefined) placeItem(state, 'notebook', book.id, input.location);
  books.unshift(book);
  return { id: book.id, changed: true };
}

const normalize = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

export function editNotebook(state, input, now) {
  if (typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(input.requestId))
    throw fail(400, '请提供有效的操作编号。');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  if (input.action === 'create') return createBook(state, input, now, hash);
  const book = findBook(state, input.id);
  const previous = book.receipts.find((r) => r.id === input.requestId);
  if (previous) {
    if (previous.hash !== hash) throw fail(409, '操作编号已被使用。');
    return { id: book.id, changed: false };
  }
  const section = book.sections.find((s) => s.id === input.sectionId);
  if (!section) throw fail(404, '此笔记本里没有该章节。');
  let activity;
  switch (input.action) {
    case 'scene':
      if (
        !Number.isInteger(input.step) ||
        input.step < 0 ||
        input.step > 3 ||
        typeof input.cacheHit !== 'boolean' ||
        (input.cacheHit && input.step === 1)
      )
        throw fail(400, '请选择场景中的有效节点。');
      section.exploration = { step: input.step, cacheHit: input.cacheHit };
      activity = 'explore';
      break;
    case 'visit':
      activity = input.activity;
      if (!activities.has(activity)) throw fail(400, '未知的学习活动。');
      break;
    case 'rate': {
      if (
        !['again', 'known'].includes(input.rating) ||
        !section.cards.some((c) => c.id === input.cardId)
      )
        throw fail(400, '请选择本节卡片和复习状态。');
      section.ratings[input.cardId] = input.rating;
      activity = 'cards';
      break;
    }
    case 'answer':
    case 'skip': {
      const answer = input.action === 'skip' ? '' : requiredText(input.answer, 1000, '回答');
      const prior = book.sections.find((s) => s.attempts.some((a) => a.id === input.requestId));
      if (prior) {
        const record = prior.attempts.find((a) => a.id === input.requestId);
        if (prior !== section || record.answer !== answer) throw fail(409, '作答编号已被使用。');
        return { id: book.id, changed: false };
      }
      if (section.attempts.length >= 100) throw fail(409, '本节已保存 100 条练习记录。');
      const outcome = !answer
        ? 'skipped'
        : normalize(answer) === normalize(section.quiz.answer)
          ? 'correct'
          : 'retry';
      const feedback =
        outcome === 'correct'
          ? '对上了原文用词：' + section.quiz.answer + '。'
          : outcome === 'skipped'
            ? '已记为待练，下次可以再试。'
            : '这道题核对的是原文用词。再读一下填空前后的线索，或查看提示。';
      section.attempts.push({ id: input.requestId, answer, outcome, feedback, at: now });
      activity = 'quiz';
      break;
    }
    default:
      throw fail(400, '未知的笔记本操作。');
  }
  book.cursor = { sectionId: section.id, activity };
  book.updatedAt = now;
  book.receipts.push({ id: input.requestId, hash });
  if (book.receipts.length > 200) book.receipts.shift();
  return { id: book.id, changed: true };
}
