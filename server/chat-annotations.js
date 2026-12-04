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

function locate(state, request) {
  const chat = findChat(state, request.chatId);
  const notes = (state.chatAnnotations || []).filter((item) => item.chatId === chat.id);
  let anchor = request;
  if (request.annotationId !== undefined) {
    anchor = notes.find((item) => item.id === request.annotationId);
    if (!anchor) throw fail(404, '这条批注不在当前对话中。');
  }
  const { messageIndex, start, end, quote } = anchor;
  if (!Number.isSafeInteger(messageIndex) || chat.messages[messageIndex]?.role !== 'assistant')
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
  const message = chat.messages[messageIndex];
  const text = visibleText(message);
  if (end > text.length || text.slice(start, end) !== quote)
    throw fail(409, '所选文字与这条回复不一致，请重新划线。');
  const note = notes.find(
    (n) =>
      n.messageIndex === messageIndex && n.start === start && n.end === end && n.quote === quote,
  );
  return { chat, message, messageIndex, start, end, quote, text, notes, note };
}

function validateCapacity(state, { notes, note }) {
  if (!note && notes.length >= 64) throw fail(409, '这段对话已保存 64 条批注。');
  if ((note?.turns.length || 0) >= 20) throw fail(409, '这处批注已达到 20 次问答上限。');
  const total = (state.chatAnnotations || []).reduce((count, item) => count + item.turns.length, 0);
  if (total >= 1600) throw fail(409, '当前工作区的批注问答已满。');
}

export function createChatAnnotations({ read, update, env, getEnv = () => env, memoryIsCurrent }) {
  const pending = new Map();
  return {
    list(chatId) {
      const state = read();
      findChat(state, chatId);
      return structuredClone((state.chatAnnotations || []).filter((n) => n.chatId === chatId));
    },
    async ask(request) {
      const env = getEnv();
      const { requestId, chatId } = request;
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId))
        throw fail(400, '旁批的问题编号无效。');
      const question = typeof request.question === 'string' && request.question.trim();
      if (!question || question.length > 1200) throw fail(400, '请输入 1 至 1200 字的问题。');
      const state = read();
      const source = locate(state, request);
      const { note, notes, chat, message, messageIndex, text, start, end, quote } = source;
      const existing = notes.find((n) => n.turns.some((turn) => turn.requestId === requestId));
      if (existing) {
        if (
          existing !== note ||
          !existing.turns.some((t) => t.requestId === requestId && t.question === question)
        )
          throw keyConflict();
        return structuredClone(existing);
      }
      const anchorKey = JSON.stringify([chatId, messageIndex, start, end]);
      const requestKey = JSON.stringify([chatId, requestId]);
      const active = pending.get(requestKey);
      if (active) {
        if (active.anchorKey !== anchorKey || active.question !== question) throw keyConflict();
        return active.response;
      }
      if (Array.from(pending.values()).some((job) => job.anchorKey === anchorKey)) throw busy();
      if (pending.size >= 3) throw fail(429, '助教正在回答其他批注，请稍后再试。');
      if (!modelConfigured(env)) throw fail(503, '工作区尚未连接助教模型。连接后可继续提问。');
      validateCapacity(state, source);
      const canUseContext = !message.memoryRefs?.length || memoryIsCurrent(message.memoryRefs);
      const prompt = {
        ...(canUseContext
          ? {
              mainQuestion:
                chat.messages[messageIndex - 1]?.role === 'user'
                  ? chat.messages[messageIndex - 1].text.slice(0, 1200)
                  : '',
              before: text.slice(Math.max(0, start - 600), start),
              after: text.slice(end, end + 600),
            }
          : {}),
        quote,
        question,
        previousQuestions: (canUseContext ? note?.turns || [] : [])
          .slice(-4)
          .map(({ question, answer }) => ({ question, answer })),
      };
      const response = (async () => {
        const answer = await explainAnnotation(env, prompt);
        let saved;
        await update((next) => {
          const current = locate(next, request);
          validateCapacity(next, current);
          if (canUseContext && message.memoryRefs?.length && !memoryIsCurrent(message.memoryRefs))
            throw fail(409, '相关学习记忆刚刚变更，请重试这条批注。');
          saved = current.note;
          if (!saved) {
            saved = { id: randomUUID(), chatId, messageIndex, start, end, quote, turns: [] };
            (next.chatAnnotations ||= []).push(saved);
          }
          saved.turns.push({ requestId, question, answer });
        });
        return structuredClone(saved);
      })();
      pending.set(requestKey, { anchorKey, question, response });
      try {
        return await response;
      } finally {
        pending.delete(requestKey);
      }
    },
  };
}
