import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { renderMarkdown } from '../public/js/chat-markdown.js';
import { modelConfigured } from './coach.js';
import { explainAnnotation } from './lesson-model.js';
import { visibleAssistantText } from './model-output.js';

const { document } = parseHTML('<html></html>');
const fail = (status, message) => Object.assign(new Error(message), { status });
const busy = () => fail(409, '这条批注正在回答，请稍后再问。');
const keyConflict = () => fail(409, '这个问题编号已经用于另一条请求。');

function findChat(state, id) {
  const chat = state.chats?.find((item) => item.id === id);
  if (!chat) throw fail(404, '当前工作区没有这段对话。');
  return chat;
}

function visibleText(message) {
  // Browser offsets count UTF-16 units in the rendered text nodes. Using the same
  // renderer keeps repeated phrases, emphasis, entities and code aligned.
  const body = document.createElement('div');
  body.append(renderMarkdown(visibleAssistantText(message.text), document));
  return body.textContent;
}

function scopeFor(state, request, documents) {
  const all = state.chatAnnotations || [];
  if (request.documentId !== undefined) {
    if (request.chatId !== undefined || request.messageIndex !== undefined)
      throw fail(400, '一次只能选择一处原文。');
    const part = documents.read(request.documentId, request.unit);
    const notes = all.filter((item) => item.documentId === part.documentId);
    return { part, notes };
  }
  const chat = findChat(state, request.chatId);
  return { chat, notes: all.filter((item) => item.chatId === chat.id) };
}

function locate(state, request, documents) {
  const { chat, part, notes } = scopeFor(state, request, documents);
  let anchor = request;
  if (request.annotationId !== undefined) {
    anchor = notes.find(
      (item) => item.id === request.annotationId && (!part || item.unit === part.index),
    );
    if (!anchor) throw fail(404, '这处原文中没有这条批注。');
    for (const field of ['start', 'end', 'quote']) {
      if (request[field] !== undefined && request[field] !== anchor[field])
        throw fail(409, '批注与所选文字不一致，请重新划线。');
    }
  }
  const { messageIndex, start, end, quote } = anchor;
  const message = chat?.messages[messageIndex];
  if (chat && (!Number.isSafeInteger(messageIndex) || message?.role !== 'assistant'))
    throw fail(400, '请选择同桌回复中的原句。');
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    typeof quote !== 'string' ||
    !quote.trim() ||
    quote.length > 1200 ||
    end - start !== quote.length
  )
    throw fail(400, '请选择 1 至 1200 字的原文。');
  const text = part ? part.text : visibleText(message);
  if (end > text.length || text.slice(start, end) !== quote)
    throw fail(409, '所选文字与原文不一致，请重新划线。');
  const location = part
    ? { documentId: part.documentId, unit: part.index }
    : { chatId: chat.id, messageIndex };
  const note = notes.find(
    (n) =>
      (part ? n.unit === part.index : n.messageIndex === messageIndex) &&
      n.start === start &&
      n.end === end &&
      n.quote === quote,
  );
  return { chat, message, location, start, end, quote, text, notes, note };
}

function validateCapacity(state, { notes, note }) {
  if (!note && notes.length >= 64) throw fail(409, '当前内容已保存 64 条批注。');
  if ((note?.turns.length || 0) >= 20) throw fail(409, '这处批注已达到 20 次问答上限。');
  const total = (state.chatAnnotations || []).reduce((count, item) => count + item.turns.length, 0);
  if (total >= 1600) throw fail(409, '当前工作区的批注问答已满。');
}

export function anchorForAgreement(state, request, documents) {
  const { location, note, notes, start, end, quote } = locate(state, request, documents);
  if (!note && notes.length >= 64) throw fail(409, '当前内容已保存 64 条旁批。');
  const stuck = request.stuck ?? note?.turns.at(-1)?.question ?? '';
  if (typeof stuck !== 'string' || stuck.length > 1200) throw fail(400, '卡点最多写 1200 字。');
  const saved = note || {
    id: randomUUID(),
    ...location,
    start,
    end,
    quote,
    turns: [],
  };
  if (!note) (state.chatAnnotations ||= []).push(saved);
  const source = location.chatId ? { chatId: location.chatId } : location;
  return { ...source, annotationId: saved.id, quote, stuck: stuck.trim() };
}

function continuation(state, note) {
  if (!note?.agreementId) return null;
  const round =
    state.agreement?.id === note.agreementId
      ? state
      : state.history?.findLast((round) => round.agreement.id === note.agreementId);
  if (!round) return null;
  const wakeIndex = round.messages.findIndex((message) => message.origin === 'annotation-wake');
  const wake = round.messages[wakeIndex];
  return {
    agreementId: note.agreementId,
    wakeAt: round.agreement.wakeAt,
    status: round.agreement.status,
    stuck: round.agreement.annotation.stuck,
    // Keep the original exchange readable. ask() only reuses the student's
    // words; tomorrow's explanation gets the current preference independently.
    invitation: wake?.text || '',
    firstReply: wake
      ? round.messages.slice(wakeIndex + 1).find((message) => message.role === 'student')?.text ||
        ''
      : '',
  };
}

export function createChatAnnotations({
  read,
  update,
  documents,
  env,
  getEnv = () => env,
  memoryIsCurrent,
  memoryContext,
}) {
  const pending = new Map();
  return {
    discardDocumentRequests(documentId) {
      for (const [key, job] of pending) {
        if (job.documentId === documentId) pending.delete(key);
      }
    },
    documentUnits(documentId) {
      documents.stat(documentId);
      const counts = new Map();
      for (const note of read().chatAnnotations || []) {
        if (note.documentId === documentId) counts.set(note.unit, (counts.get(note.unit) || 0) + 1);
      }
      return Array.from(counts, ([unit, count]) => ({ unit, count })).sort(
        (a, b) => a.unit - b.unit,
      );
    },
    list(target) {
      const state = read();
      const { notes, part } = scopeFor(
        state,
        typeof target === 'string' ? { chatId: target } : target,
        documents,
      );
      return structuredClone(
        notes
          .filter((n) => !part || n.unit === part.index)
          .map((n) => (n.agreementId ? { ...n, continuation: continuation(state, n) } : n)),
      );
    },
    async ask(request) {
      const env = getEnv();
      const { requestId } = request;
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId))
        throw fail(400, '旁批的问题编号无效。');
      const question = typeof request.question === 'string' && request.question.trim();
      if (!question || question.length > 1200) throw fail(400, '请输入 1 至 1200 字的问题。');
      const state = read();
      const source = locate(state, request, documents);
      const { note, notes, chat, message, location, text, start, end, quote } = source;
      const existing = notes.find((n) => n.turns.some((turn) => turn.requestId === requestId));
      if (existing) {
        if (
          existing !== note ||
          !existing.turns.some((t) => t.requestId === requestId && t.question === question)
        )
          throw keyConflict();
        return structuredClone(existing);
      }
      const anchorKey = JSON.stringify([location, start, end]);
      const requestKey = JSON.stringify([location.chatId, location.documentId, requestId]);
      const active = pending.get(requestKey);
      if (active) {
        if (active.anchorKey !== anchorKey || active.question !== question) throw keyConflict();
        return active.response;
      }
      if (Array.from(pending.values()).some((job) => job.anchorKey === anchorKey)) throw busy();
      if (pending.size >= 3) throw fail(429, '助教正在回答其他批注，请稍后再试。');
      if (!modelConfigured(env)) throw fail(503, '工作区尚未连接助教模型。连接后可继续提问。');
      validateCapacity(state, source);
      const canUseContext = !message?.memoryRefs?.length || memoryIsCurrent(message.memoryRefs);
      const memory = memoryContext(quote + ' ' + question);
      const resumed = continuation(state, note);
      const history = (canUseContext ? note?.turns || [] : [])
        .filter((turn) => !turn.memoryRefs?.length || memoryIsCurrent(turn.memoryRefs))
        .slice(-4);
      const usedRefs = [
        ...new Map(
          [
            ...memory.refs,
            ...history.flatMap((turn) => turn.memoryRefs || []),
            ...(canUseContext ? message?.memoryRefs || [] : []),
          ].map((ref) => [ref.id, ref]),
        ).values(),
      ];
      const precedingMessage = chat?.messages[location.messageIndex - 1];
      const prompt = {
        ...memory.facts,
        ...(resumed ? { lastStudy: { stuck: resumed.stuck, firstReply: resumed.firstReply } } : {}),
        ...(canUseContext
          ? {
              ...(chat
                ? {
                    mainQuestion:
                      precedingMessage?.role === 'user' ? precedingMessage.text.slice(0, 1200) : '',
                  }
                : {}),
              before: text.slice(Math.max(0, start - 600), start),
              after: text.slice(end, end + 600),
            }
          : {}),
        quote,
        question,
        previousQuestions: history.map(({ question, answer }) => ({ question, answer })),
      };
      const job = { anchorKey, question, documentId: location.documentId };
      job.response = (async () => {
        const answer = await explainAnnotation(env, prompt);
        let saved;
        await update((next) => {
          if (pending.get(requestKey) !== job)
            throw fail(409, '生成回答时原课件已删除，请重新选择原文。');
          const current = locate(next, request, documents);
          validateCapacity(next, current);
          if (usedRefs.length && !memoryIsCurrent(usedRefs))
            throw fail(409, '相关学习记忆刚刚变更，请重试这条批注。');
          saved = current.note;
          if (!saved) {
            saved = { id: randomUUID(), ...location, start, end, quote, turns: [] };
            (next.chatAnnotations ||= []).push(saved);
          }
          saved.turns.push({
            requestId,
            question,
            answer,
            ...(usedRefs.length ? { memoryRefs: usedRefs } : {}),
          });
        });
        return structuredClone(saved);
      })();
      pending.set(requestKey, job);
      try {
        return await job.response;
      } finally {
        if (pending.get(requestKey) === job) pending.delete(requestKey);
      }
    },
  };
}
