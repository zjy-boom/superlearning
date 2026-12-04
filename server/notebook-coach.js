import { modelConfigured } from './coach.js';
import { explainAttempt } from './lesson-model.js';
import { createLessonMemory } from './lesson-memory.js';

const fail = (status, message) => Object.assign(new Error(message), { status });

function locate(state, { id, sectionId, attemptId }) {
  const book = state.notebooks?.find((item) => item.id === id);
  const section = book?.sections.find((item) => item.id === sectionId);
  const attempt = section?.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw fail(404, '当前工作区里没有这次作答。');
  if (attempt.outcome === 'skipped') throw fail(409, '先写下自己的答案，再请助教讲解。');
  return { book, section, attempt };
}

export function createNotebookCoach({
  read,
  update,
  env,
  getEnv = () => env,
  memoryContext,
  memoryIsCurrent,
}) {
  const memory = createLessonMemory({ memoryContext, memoryIsCurrent });
  const inFlight = new Map();
  return async function coach(input) {
    const env = getEnv();
    const { book, section, attempt } = locate(read(), input);
    if (attempt.coaching) return { attemptId: attempt.id, text: attempt.coaching };
    if (!modelConfigured(env)) throw fail(503, '助教模型暂未连接。');
    const key = JSON.stringify([input.id, section.id, attempt.id]);
    if (inFlight.has(key)) return inFlight.get(key);
    if (inFlight.size >= 3) throw fail(409, '助教正在讲解其他题目，请稍后再试。');
    const work = (async () => {
      // Request only the passage used by this question, outside the state writer.
      const { facts, attribution } = memory.prompt(
        [book.title, section.title].filter(Boolean).join(' · '),
      );
      const text = await explainAttempt(env, {
        ...facts,
        sectionTitle: section.title,
        passage: section.cards[0]?.excerpt || section.text.slice(0, 800),
        question: section.quiz.prompt,
        reference: section.quiz.answer,
        studentAnswer: attempt.answer,
        outcome: attempt.outcome,
      });
      await update((state) => {
        const saved = locate(state, input).attempt;
        if (saved.coaching) return false;
        memory.check(attribution.memoryRefs);
        saved.coaching = text;
        if (attribution.memoryRefs) saved.coachingMemoryRefs = attribution.memoryRefs;
      });
      return { attemptId: attempt.id, text: locate(read(), input).attempt.coaching };
    })();
    inFlight.set(key, work);
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  };
}
