export function createLessonMemory({ memoryContext, memoryIsCurrent }) {
  function current(refs) {
    return !refs?.length || memoryIsCurrent?.(refs) === true;
  }
  return {
    usable(record) {
      return current(record?.memoryRefs);
    },
    prompt(query, history = []) {
      const { facts = {}, refs = [] } = memoryContext?.(query) ?? {};
      // Generated text may paraphrase any memory used by an earlier answer.
      // Carry those versions forward even when today's search returns different results.
      const versions = new Map();
      for (const ref of [...refs, ...history.flatMap((record) => record.memoryRefs ?? [])]) {
        versions.set(ref.id + '/' + ref.revision, { id: ref.id, revision: ref.revision });
      }
      const memoryRefs = [...versions.values()];
      return { facts, attribution: memoryRefs.length ? { memoryRefs } : {} };
    },
    check(refs) {
      if (!current(refs))
        throw Object.assign(new Error('学习记忆刚刚有变动，请重试以使用最新记录。'), {
          status: 409,
        });
    },
  };
}
