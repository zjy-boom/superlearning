import { createHash, randomUUID } from 'node:crypto';
import { placeItem } from './projects.js';
import { modelConfigured } from './coach.js';
import { explain, teach } from './lesson-model.js';
import { createLessonMemory } from './lesson-memory.js';
import { readingNote, readingPassages, sampleSegment, sampleTopic } from './lesson-reading.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
function text(value, max, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw fail(400, name + '需要 1 至 ' + max + ' 个字符。');
  return value.trim();
}
function visible(lesson) {
  const { receipts, kind, ...data } = lesson;
  return { ...structuredClone(data), demo: kind === 'demo' };
}
function lookup(state, id) {
  const found = state.lessons?.find((lesson) => lesson.id === id);
  if (!found) throw fail(404, '这堂课不存在。');
  return found;
}

async function segmentFor(lesson, env, memory) {
  const position = lesson.segments.length;
  if (lesson.kind === 'demo') return sampleSegment(position);
  const passages = readingPassages(lesson.source);
  const passage = passages[position];
  if (lesson.kind === 'reading')
    return {
      title: '原文选读 · 第 ' + (position + 1) + ' 段',
      text: passage,
      mode: 'reading',
      done: position + 1 >= passages.length,
    };
  if (!modelConfigured(env)) throw fail(503, '主讲暂未连接模型，你仍可阅读已保存的讲义。');
  // Tutor messages and selected terms never enter the teacher's prompt.
  const history = lesson.segments.filter(memory.usable);
  const last = lesson.segments.at(-1);
  const { facts, attribution } = memory.prompt(lesson.title, history);
  const result = await teach(env, {
    ...facts,
    topic: lesson.title,
    passage,
    number: position + 1,
    previousHeadings: history.map((s) => s.title),
    lastSegment: memory.usable(last) ? last?.text : undefined,
    scope: passage ? '这一段只解释当前原文。' : '把主题控制在至多六个小节内，讲清目标即可结束。',
  });
  if (passages.length) result.done = position + 1 >= passages.length;
  else if (position >= 5) result.done = true;
  return { ...result, ...attribution };
}
function append(lesson, { done, ...segment }) {
  lesson.segments.push({ id: randomUUID(), ...segment });
  lesson.complete = done;
}

export function createLessonService({
  read,
  update,
  env = {},
  getEnv = () => env,
  now = Date.now,
  memoryContext,
  memoryIsCurrent,
}) {
  const memory = createLessonMemory({ memoryContext, memoryIsCurrent });
  const pending = new Map();
  const locked = new Set();
  // Do model I/O outside the shared workspace update queue so reminders and
  // other conversations remain responsive. Commit only the specific addition.
  async function mutate(kind, input, resource, prepare) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw fail(400, '请求格式无效。');
    const id = text(input.requestId, 100, '操作编号');
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw fail(400, '操作编号格式无效。');
    const digest = createHash('sha256')
      .update(kind + JSON.stringify(Object.entries(input).sort(([a], [b]) => a.localeCompare(b))))
      .digest('hex');
    const collision = () => fail(409, '这次操作的内容已经改变，请刷新后重试。');
    for (const lesson of read().lessons || []) {
      const receipt = lesson.receipts?.find((r) => r.id === id);
      if (!receipt) continue;
      if (receipt.digest !== digest) throw collision();
      return visible(lesson);
    }
    const existing = pending.get(id);
    if (existing) {
      if (existing.digest !== digest) throw collision();
      return existing.work;
    }
    if (locked.has(resource) || pending.size >= 3)
      throw fail(409, '另一份讲解正在生成，请稍后重试。');
    locked.add(resource);
    const work = (async () => {
      const apply = await prepare();
      let lessonId;
      await update((state) => {
        const lesson = apply(state);
        lesson.updatedAt = now();
        lesson.receipts.push({ id, digest });
        lessonId = lesson.id;
      });
      return visible(lookup(read(), lessonId));
    })();
    pending.set(id, { digest, work });
    try {
      return await work;
    } finally {
      pending.delete(id);
      locked.delete(resource);
    }
  }
  return {
    list() {
      const lessons = (read().lessons || []).map(
        ({ id, title, updatedAt, segments, complete, kind, finishedAt }) => ({
          id,
          title,
          updatedAt,
          segmentCount: segments.length,
          complete,
          finishedAt: finishedAt ?? null,
          demo: kind === 'demo',
        }),
      );
      return {
        lessons: lessons.sort((a, b) => b.updatedAt - a.updatedAt),
        model: modelConfigured(getEnv()),
      };
    },
    get(id) {
      return visible(lookup(read(), id));
    },
    start(input) {
      const env = getEnv();
      return mutate('start', input, 'new', async () => {
        const topic = text(input.topic, 160, '学习主题');
        const source =
          input.source == null || input.source === '' ? '' : text(input.source, 16000, '阅读材料');
        if (input.demo === true && (topic !== sampleTopic || source))
          throw fail(400, '示范课使用内置标题和讲义。');
        if (input.demo === true) {
          const existing = read().lessons?.find((l) => l.kind === 'demo' && l.title === topic);
          if (existing) return (state) => lookup(state, existing.id);
        }
        if ((read().lessons?.length || 0) >= 60) throw fail(409, '课堂数量已达到上限。');
        const hasModel = modelConfigured(env);
        if (!hasModel && !source && ![sampleTopic, '间隔复习'].includes(topic))
          throw fail(
            422,
            '当前尚未连接模型。可以粘贴章节材料分段阅读，或打开「什么是间隔复习」示例课。',
          );
        const lesson = {
          id: randomUUID(),
          title: topic,
          source,
          kind: input.demo === true ? 'demo' : hasModel ? 'model' : source ? 'reading' : 'demo',
          segments: [],
          branches: [],
          receipts: [],
          complete: false,
          finishedAt: null,
        };
        const first = await segmentFor(lesson, env, memory);
        return (state) => {
          memory.check(first.memoryRefs);
          append(lesson, first);
          state.lessons ||= [];
          if (input.location !== undefined) placeItem(state, 'lesson', lesson.id, input.location);
          state.lessons.unshift(lesson);
          return lesson;
        };
      });
    },
    finish(input) {
      return mutate('finish', input, 'next/' + input?.lessonId, async () => {
        const lesson = lookup(read(), input.lessonId);
        if (!lesson.complete || lesson.segments.at(-1)?.id !== input.afterSegmentId)
          throw fail(409, '请先读到最后一段再完成本课。');
        return (state) => {
          const latest = lookup(state, lesson.id);
          latest.finishedAt ??= now();
          return latest;
        };
      });
    },
    next(input) {
      const env = getEnv();
      return mutate('next', input, 'next/' + input?.lessonId, async () => {
        const lesson = lookup(read(), input.lessonId);
        if (lesson.segments.at(-1)?.id !== input.afterSegmentId)
          throw fail(409, '这堂课已前进，请刷新阅读位置。');
        if (lesson.complete) throw fail(409, '本课已读完。');
        const piece = await segmentFor(lesson, env, memory);
        return (state) => {
          memory.check(piece.memoryRefs);
          const latest = lookup(state, lesson.id);
          append(latest, piece);
          return latest;
        };
      });
    },
    tutor(input) {
      const env = getEnv();
      const lock = ['tutor', input?.lessonId, input?.segmentId].join('/');
      return mutate('tutor', input, lock, async () => {
        const lesson = lookup(read(), input.lessonId);
        const index = lesson.segments.findIndex((s) => s.id === input.segmentId);
        const segment = lesson.segments[index];
        const quote = text(input.quote, 600, '所选原文');
        const question = text(input.question, 1000, '问题');
        if (!segment || !segment.text.includes(quote))
          throw fail(400, '请从这段已经显示的讲义中选取原文。');
        const branch = input.branchId
          ? lesson.branches.find((b) => b.id === input.branchId)
          : lesson.branches.find((b) => b.segmentId === segment.id && b.quote === quote);
        if (
          input.branchId &&
          (!branch || branch.segmentId !== segment.id || branch.quote !== quote)
        )
          throw fail(409, '这条助教对话对应的是另一处原文。');
        if (!branch && lesson.branches.length >= 60)
          throw fail(409, '这堂课的提问位置已达到上限。');
        if ((branch?.messages.length || 0) >= 40) throw fail(409, '这个问题的追问已达到上限。');
        const fullSegment = memory.usable(segment);
        const history = (branch?.messages || [])
          .slice(-6)
          .filter((msg, i, messages) => memory.usable(msg.role === 'user' ? messages[i + 1] : msg));
        let reply;
        if (modelConfigured(env)) {
          const { facts, attribution } = memory.prompt(
            lesson.title,
            fullSegment ? [segment, ...history] : history,
          );
          const answer = await explain(env, {
            ...facts,
            topic: lesson.title,
            ...(fullSegment ? { segment: segment.text } : {}),
            quote,
            question,
            history: history.map(({ role, text }) => ({ role, text })),
          });
          reply = { ...answer, ...attribution };
        } else {
          reply = readingNote(
            fullSegment ? segment : { ...segment, text: quote },
            quote,
            index,
            question,
            history,
          );
          if (fullSegment && segment.memoryRefs?.length) reply.memoryRefs = segment.memoryRefs;
        }
        return (state) => {
          memory.check(reply.memoryRefs);
          const latest = lookup(state, lesson.id);
          let target = branch && latest.branches.find((b) => b.id === branch.id);
          if (!target) {
            target = { id: randomUUID(), segmentId: segment.id, quote, messages: [] };
            latest.branches.push(target);
          }
          target.messages.push({ role: 'user', text: question }, { role: 'assistant', ...reply });
          return latest;
        };
      });
    },
  };
}
