import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createAgreement, decideReply, prepareDraft } from './study-policy.js';
import { chooseInvitation } from './study-planner.js';
import { interpretMessage } from './study-dialogue.js';
import { modelConfigured } from './coach.js';
import { openModelProfiles } from './model-profiles.js';
import { supportsDeepThinking } from './tool-harness.js';
import { chatAnswer, editSkills, listSkills } from './skills.js';
import { createLessonService } from './lesson.js';
import { editNotebook, getNotebook, listNotebooks } from './notebooks.js';
import { createNotebookCoach } from './notebook-coach.js';
import { anchorForAgreement, createChatAnnotations } from './chat-annotations.js';
import { openObsidianSync } from './obsidian-sync.js';
import { openCourseDocuments } from './course-documents.js';
import { openMemoryStore } from './memory.js';
import { currentReferences } from './memory-chat.js';
import { visibleAssistantText } from './model-output.js';
import { commitChatReminder, confirmationReply } from './chat-agreement.js';
import { listProjects, editProjects, placeItem } from './projects.js';
import { changeTime, emptyTime } from './study-time.js';

const initial = () => ({
  format: 1,
  agreement: null,
  draft: null,
  messages: [],
  events: [],
  history: [],
  pending: [],
  nextWake: null,
  round: 0,
  lastStop: '',
  telegramOffset: 0,
  lastInbound: null,
});
const fail = (status, message) => Object.assign(new Error(message), { status });
const copy = (value) => structuredClone(value);
const event = (s, at, label, wake) =>
  s.events.push({ id: randomUUID(), at, label, ...(wake ? { wake } : {}) });
const message = (s, at, role, text) => s.messages.push({ id: randomUUID(), at, role, text });

function chatForDisplay(thread) {
  const view = copy(thread);
  for (const entry of view.messages) {
    if (entry.role === 'assistant') entry.text = visibleAssistantText(entry.text);
  }
  return view;
}

async function replaceFile(file, data) {
  const temp = file + '.writing';
  await writeFile(temp, data, { mode: 0o600 });
  await rename(temp, file);
}

export async function openStudyHost({
  dir,
  now = Date.now,
  env: deployment = {},
  plan = chooseInvitation,
}) {
  await mkdir(path.join(dir, 'drafts'), { recursive: true });
  const models = await openModelProfiles(dir, deployment);
  const obsidian = await openObsidianSync({ dir, now });
  const documents = await openCourseDocuments({ dir, now });
  const memory = await openMemoryStore({ dir, now }).catch(() => {
    console.error('学习记忆暂不可用，本工作区的其他功能可继续使用。');
    const unavailable = () => {
      throw fail(503, '学习记忆暂不可用，请稍后再试。');
    };
    return { list: unavailable, apply: unavailable, recall: () => [] };
  });
  function recall(query, purpose) {
    try {
      return memory.recall(query, { purpose, limit: 3 });
    } catch {
      return [];
    }
  }
  const memoryContext = (query) => {
    const items = recall(query, 'lesson');
    return {
      facts: items.length
        ? { learningMemories: items.map(({ kind, topic, text }) => ({ kind, topic, text })) }
        : {},
      refs: items.map(({ id, revision }) => ({ id, revision })),
    };
  };
  const memoryIsCurrent = (refs) => currentReferences(memory, refs);
  const file = path.join(dir, 'state.json');
  let state;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
    if (state.format !== 1 || !Array.isArray(state.pending))
      throw new Error('学习工作区格式不正确');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = initial();
  }
  let queue = Promise.resolve();
  let channel = null;
  let answering;
  let ticking = false;
  let delivering = false;
  const improving = new Set();
  let stopped = false;
  let timer;
  function update(fn) {
    const work = queue.then(async () => {
      const next = copy(state);
      const changed = await fn(next);
      if (changed === false) return;
      await replaceFile(file, JSON.stringify(next));
      state = next;
    });
    queue = work.catch(() => {});
    return work;
  }
  // Keep nextWake intact. A decision using the old source fails its version check.
  function detachDocument(s, id) {
    const hasNotes = s.chatAnnotations?.some((note) => note.documentId === id);
    if (hasNotes) s.chatAnnotations = s.chatAnnotations.filter((note) => note.documentId !== id);
    const annotated = s.agreement?.annotation?.documentId === id;
    if ((!annotated && s.agreement?.source?.documentId !== id) || s.agreement.status === 'closed')
      return Boolean(hasNotes);
    const oldVersion = s.agreement.version;
    if (annotated) {
      delete s.agreement.annotation;
      delete s.agreement.annotationRequestId;
      s.agreement.goal = '继续上次的学习';
      s.draft = null;
    } else delete s.agreement.source;
    s.agreement.version++;
    for (const item of s.pending) {
      if (item.goalId !== s.agreement.id) continue;
      if (annotated && item.annotationAgreementId === s.agreement.id)
        delete item.annotationAgreementId;
      else if (item.source?.documentId === id) delete item.source;
      else continue;
      if (item.version === oldVersion) item.version = s.agreement.version;
    }
    return true;
  }
  // A stop between removing the SQLite document and replacing state.json can
  // leave anchors behind. Discard them before the same file can be re-uploaded.
  const anchoredDocuments = new Set(
    (state.chatAnnotations || []).map((note) => note.documentId).filter(Boolean),
  );
  if (state.agreement?.source?.documentId) anchoredDocuments.add(state.agreement.source.documentId);
  if (state.agreement?.annotation?.documentId)
    anchoredDocuments.add(state.agreement.annotation.documentId);
  if (anchoredDocuments.size) {
    const available = new Set(documents.list().map((doc) => doc.id));
    for (const id of anchoredDocuments)
      if (!available.has(id)) await update((s) => detachDocument(s, id));
  }
  function snapshot() {
    return copy({
      agreement: state.agreement,
      draft: state.draft,
      events: state.events.slice(-60),
      wakeModelConfigured: modelConfigured(models.environment()),
      messages: state.messages.slice(-60),
      channel: { type: channel ? channel.type || 'telegram' : 'desk' },
    });
  }
  function current(s) {
    if (!s.agreement || s.agreement.status === 'closed') throw fail(409, '请先建立一个学习约定。');
    return s.agreement;
  }
  function revise(s) {
    s.agreement.version++;
    s.nextWake = null;
    s.pending = s.pending.filter((item) => item.status === 'sending');
  }
  function tell(s, at, text, notify, phoneText = text) {
    message(s, at, 'companion', text);
    if (notify && channel)
      s.pending.push({
        id: randomUUID(),
        version: s.agreement.version,
        goalId: s.agreement.id,
        ...(s.agreement.annotation ? { annotationAgreementId: s.agreement.id } : {}),
        ...(s.agreement.exercise ? { exercise: s.agreement.exercise } : {}),
        ...(s.agreement.source
          ? {
              source: {
                documentId: s.agreement.source.documentId,
                index: s.agreement.source.index,
              },
            }
          : {}),
        text: phoneText,
        status: 'queued',
        expiresAt: at + 15 * 60_000,
      });
  }
  function schedule(s, when) {
    revise(s);
    s.agreement.status = 'scheduled';
    s.agreement.wakeAt = when;
    s.nextWake = when;
    s.round = 0;
    s.draft = null;
  }
  function pause(s, at) {
    revise(s);
    s.agreement.status = 'paused';
    event(s, at, '已暂停，本轮待发邀请已取消');
  }
  async function pauseFromChat(requestId, digest, active, { todayOnly } = {}) {
    let applied = false;
    await update((s) => {
      const receipts = (s.pendingChatPauses ??= []);
      const previous = receipts.find((r) => r.requestId === requestId);
      if (previous) {
        if (previous.digest !== digest) throw fail(409, '这条消息编号已用于其他内容。');
        applied = previous.applied;
        return false;
      }
      const a = s.agreement;
      if (
        active &&
        a?.id === active.id &&
        a.version === active.version &&
        ['scheduled', 'invited'].includes(a.status) &&
        s.nextWake != null
      ) {
        const date = new Intl.DateTimeFormat('en-CA', { timeZone: a.timeZone });
        if (!todayOnly || date.format(now()) === date.format(s.nextWake)) {
          pause(s, now());
          applied = true;
        }
      }
      // Commit the receipt with the pause so a crash cannot pause a later agreement.
      receipts.push({ requestId, digest, applied });
    });
    return applied;
  }
  function installAgreement(s, input) {
    if (s.agreement && s.agreement.status !== 'closed')
      throw fail(409, '已有进行中的约定，可以改约或结束。');
    const at = now();
    let agreement;
    try {
      agreement = createAgreement(input, at);
    } catch (error) {
      throw fail(400, error.message);
    }
    if (input.source != null) {
      if (input.exercise != null) throw fail(400, '一次约定只能关联一处课件或一道练习。');
      const { documentId, index, label, name } = documents.read(
        input.source.documentId,
        input.source.index,
      );
      agreement.source = { documentId, index, label, name };
    }
    if (input.exercise != null) {
      const book = s.notebooks?.find((n) => n.id === input.exercise.notebookId);
      const section = book?.sections.find((s) => s.id === input.exercise.sectionId);
      if (!section) throw fail(404, '这道练习不在当前工作区。');
      agreement.exercise = { notebookId: book.id, sectionId: section.id };
      agreement.exercisePrompt = section.quiz.prompt;
    }
    if (s.agreement)
      (s.history ||= []).push({
        agreement: s.agreement,
        messages: s.messages,
        events: s.events,
        draft: s.draft,
      });
    s.agreement = {
      ...agreement,
      id: randomUUID(),
      version: 1,
      status: 'scheduled',
      writing: '',
      writingRevision: 0,
    };
    s.events = [];
    s.messages = [];
    s.lastStop = '';
    s.round = 0;
    s.draft = null;
    s.pending = [];
    s.nextWake = agreement.wakeAt;
    event(s, at, '已记下目标和本次联系约定');
  }
  async function create(input) {
    await update((s) => {
      if (!input?.annotation) return installAgreement(s, input);
      if (input.source || input.exercise) throw fail(400, '一次只能约一处原文。');
      const anchor = anchorForAgreement(s, input.annotation, documents);
      const active = s.agreement;
      if (typeof input.requestId !== 'string' || !/^[\w-]{1,128}$/.test(input.requestId))
        throw fail(400, '这次旁批约定缺少请求编号。');
      const prior =
        active?.annotationRequestId === input.requestId
          ? active
          : s.history?.findLast((round) => round.agreement.annotationRequestId === input.requestId)
              ?.agreement;
      if (prior) {
        if (prior !== active || prior.status === 'closed') throw fail(409, '这次约定已经结束。');
        if (
          prior.annotation.annotationId !== anchor.annotationId ||
          prior.wakeAt !== input.wakeAt ||
          prior.annotation.stuck !== anchor.stuck
        )
          throw fail(409, '这次约定已被修改，请重新选择时间。');
        return false;
      }
      if (active && active.status !== 'closed') {
        if (
          active.annotation?.annotationId === anchor.annotationId &&
          active.wakeAt === input.wakeAt &&
          active.annotation.stuck === anchor.stuck
        )
          return false;
        if (input.replace?.id !== active.id || input.replace.version !== active.version)
          throw fail(409, '还有一个学习约定。请确认是否替换。');
        active.status = 'closed';
        active.version++;
      } else if (input.replace) throw fail(409, '约定刚刚变了，请重新确认时间。');
      installAgreement(s, { ...input, goal: '接着看「' + anchor.quote.slice(0, 64) + '」' });
      s.agreement.annotation = anchor;
      s.agreement.annotationRequestId = input.requestId;
      s.chatAnnotations.find((note) => note.id === anchor.annotationId).agreementId =
        s.agreement.id;
    });
    return snapshot();
  }
  async function reschedule(when) {
    await update((s) => {
      const a = current(s);
      let next;
      try {
        next = createAgreement({ ...a, wakeAt: when }, now());
      } catch (error) {
        throw fail(400, error.message);
      }
      schedule(s, next.wakeAt);
      event(s, now(), '已改约，旧提醒作废');
    });
    return snapshot();
  }
  async function write({ text, agreementId, writingRevision }) {
    if (typeof text !== 'string' || !text.trim() || text.length > 2000)
      throw fail(400, '请写下 1 至 2000 字。');
    await update(async (s) => {
      const a = current(s);
      if (a.id !== agreementId || (a.writingRevision || 0) !== writingRevision)
        throw fail(409, '这份草稿已有更新，请核对后再次保存。');
      const revision = writingRevision + 1;
      await replaceFile(path.join(dir, 'drafts', a.id + '-student-' + revision + '.md'), text);
      revise(s);
      a.writingRevision = revision;
      a.writing = text;
      if (a.status !== 'paused') a.status = 'engaged';
      event(s, now(), '学生保存了自己的文字，本轮开工提醒已收住');
    });
    return snapshot();
  }
  async function receive(text, inboundId = null) {
    const env = models.environment();
    if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
      if (inboundId) return snapshot();
      throw fail(400, '请输入 1 至 2000 字。');
    }
    let dialogue;
    await update((s) => {
      if (inboundId && s.lastInbound === inboundId) return false;
      if (inboundId) s.lastInbound = inboundId;
      if (inboundId && (!s.agreement || s.agreement.status === 'closed')) return;
      const a = current(s);
      const at = now();
      const value = text.trim();
      message(s, at, 'student', value);
      const result = decideReply(a, value);
      let reply = result.reply;
      if (result.kind === 'pause') pause(s, at);
      else if (result.kind === 'finished') {
        revise(s);
        a.status = 'closed';
        event(s, at, '学生确认完成，已结束约定');
      } else if (result.kind === 'reschedule' || result.kind === 'resume') {
        const minutes = value.match(/(\d{1,3})\s*分钟(?:之后|以后|后|再来)/);
        if (minutes && Number(minutes[1]) > 0) {
          schedule(s, at + Number(minutes[1]) * 60_000);
          event(s, at, '学生确认新的联系时间');
          reply = '记好了，我会在 ' + Number(minutes[1]) + ' 分钟后来找你。';
        } else {
          pause(s, at);
          reply = '原来的提醒已经停了。想接着约，可以回“改到10分钟后”，或在学习桌选时间。';
        }
      } else {
        const wasPaused = a.status === 'paused';
        revise(s);
        if (result.stopPoint) s.lastStop = result.stopPoint;
        a.status = wasPaused
          ? 'paused'
          : ['started', 'progress'].includes(result.kind)
            ? 'engaged'
            : 'quiet';
        if (result.progress) event(s, at, '学生自述进展 · ' + result.progress);
        if (result.stopPoint) event(s, at, '学生留下停点 · ' + result.stopPoint);
        if (!result.progress && !result.stopPoint)
          event(s, at, '已收到学生回复，本轮开工提醒已收住');
      }
      tell(
        s,
        at,
        reply,
        Boolean(inboundId),
        a.source || a.annotation ? '同桌已在学习桌回复你，打开可以继续。' : reply,
      );
      if (result.kind === 'message' && modelConfigured(env)) {
        dialogue = {
          id: a.id,
          version: a.version,
          messageId: s.messages.at(-1).id,
          outId: inboundId ? s.pending.at(-1)?.id : null,
          context: {
            agreement: copy(a),
            ...memoryContext(a.goal + ' ' + value),
            text: value,
            lastStop: s.lastStop,
            history: s.messages
              .slice(0, -2)
              .filter((m) => !m.memoryRefs)
              .slice(-8),
          },
        };
        if (dialogue.outId) improving.add(dialogue.outId);
      }
    });
    if (dialogue) {
      try {
        const interpreted = await interpretMessage(dialogue.context, env);
        if (interpreted)
          await update((s) => {
            if (
              stopped ||
              s.agreement.id !== dialogue.id ||
              s.agreement.version !== dialogue.version
            )
              return false;
            const out = s.pending.find((item) => item.id === dialogue.outId);
            if (dialogue.outId && out?.status !== 'queued') return false;
            const last = s.messages.find((item) => item.id === dialogue.messageId);
            if (!last) return false;
            if (dialogue.context.refs.length && !memoryIsCurrent(dialogue.context.refs))
              return false;
            last.text = interpreted.reply;
            if (dialogue.context.refs.length) last.memoryRefs = dialogue.context.refs;
            if (out && !out.source && !out.annotationAgreementId && !dialogue.context.refs.length)
              out.text = interpreted.reply;
            if (interpreted.progress && ['started', 'progress'].includes(interpreted.kind)) {
              if (s.agreement.status !== 'paused') s.agreement.status = 'engaged';
              event(s, now(), '学生自述进展 · ' + interpreted.progress);
            }
            if (interpreted.stopPoint) {
              s.lastStop = interpreted.stopPoint;
              event(s, now(), '学生留下停点 · ' + interpreted.stopPoint);
            }
          });
      } finally {
        improving.delete(dialogue.outId);
      }
    }
    await flush();
    return snapshot();
  }
  async function flush() {
    if (delivering || !channel || stopped || !state.pending.some((x) => x.status === 'queued'))
      return;
    delivering = true;
    try {
      while (!stopped) {
        let out;
        await update((s) => {
          const item = s.pending.find((x) => x.status === 'queued' && !improving.has(x.id));
          if (!item) return false;
          if (
            item.goalId !== s.agreement?.id ||
            item.version !== s.agreement.version ||
            item.expiresAt < now()
          ) {
            s.pending = s.pending.filter((x) => x.id !== item.id);
            return;
          }
          item.status = 'sending';
          out = { ...item };
        });
        if (!out) break;
        let accepted = false;
        try {
          accepted =
            (await channel.send(out.text, out.exercise, out.source, out.annotationAgreementId))
              .accepted === true;
        } catch {
          /* status unknown */
        }
        if (stopped) return;
        await update((s) => {
          s.pending = s.pending.filter((x) => x.id !== out.id);
          if (s.agreement?.id !== out.goalId) return;
          event(
            s,
            now(),
            accepted ? '手机渠道已受理消息，送达状态未知' : '手机投递结果未知，消息已留在学习桌',
          );
          if (!accepted && s.agreement.version === out.version) {
            s.nextWake = null;
            if (s.agreement.status === 'invited') s.agreement.status = 'quiet';
          }
        });
      }
    } finally {
      delivering = false;
    }
  }
  // The planner can take seconds. Replies and pauses stay writable while it runs.
  async function tick() {
    if (ticking || stopped) return;
    ticking = true;
    try {
      await queue;
      const a = state.agreement;
      const due = state.nextWake;
      if (!a || due === null || !['scheduled', 'invited'].includes(a.status)) return;
      const same = (s) =>
        !stopped &&
        s.agreement?.id === a.id &&
        s.agreement.version === a.version &&
        s.nextWake === due;
      if (due + 15 * 60_000 < now()) {
        await update((s) => {
          if (!same(s)) return false;
          revise(s);
          s.agreement.status = 'quiet';
          event(s, now(), '服务恢复时已错过约定，请重新选择联系时间');
        });
        return;
      }
      if (!state.draft && now() >= due - 5 * 60_000) {
        await update(async (s) => {
          if (!same(s)) return false;
          const draft = prepareDraft(a, s.lastStop);
          const filename = a.id + '-' + a.version + '.md';
          await replaceFile(path.join(dir, 'drafts', filename), draft.body);
          s.draft = { ...draft, filename, createdAt: now() };
          event(s, now(), '已在工作区保存本次学习草稿');
        });
      }
      if (due > now() || !same(state)) return;
      const followUp = state.round > 0;
      const recentNotes = obsidian.recent(now());
      const notesVersion = JSON.stringify(recentNotes);
      const book = a.exercise && state.notebooks?.find((b) => b.id === a.exercise.notebookId);
      const section = book?.sections.find((entry) => entry.id === a.exercise.sectionId);
      const wakeQuery = [a.goal, a.annotation?.stuck, a.source?.name, book?.title, section?.title]
        .filter(Boolean)
        .join(' ');
      const learningMemories = recall(wakeQuery, 'wake');
      const versionOf = (items) => JSON.stringify(items.map(({ id, revision }) => [id, revision]));
      const memoryVersion = versionOf(learningMemories);
      // A resumed OpenDot decision must receive exactly the input it started with.
      const wakeKey = [a.id, a.version, due];
      if (recentNotes.length) wakeKey.push(createHash('sha256').update(notesVersion).digest('hex'));
      if (learningMemories.length)
        wakeKey.push(createHash('sha256').update(memoryVersion).digest('hex'));
      const checkpoint = wakeKey.join('-');
      let databasePath = path.join(dir, 'opendot', checkpoint + '.sqlite');
      // SQLite also appends an ownership database and journal suffix on Windows.
      if (
        process.platform === 'win32' &&
        databasePath.length + '.owner.sqlite-journal'.length >= 260 &&
        !existsSync(databasePath)
      ) {
        databasePath = path.join(
          dir,
          'opendot',
          createHash('sha256').update(checkpoint).digest('hex') + '.sqlite',
        );
      }
      const decision = await plan(
        a,
        {
          documents,
          followUp,
          due,
          recentNotes,
          learningMemories,
          lastInvitationAt: followUp ? due - a.followUpMinutes * 60_000 : null,
          lastStop: state.lastStop,
          prepared: !!state.draft,
          draft: state.draft?.body,
          recentMessages: state.messages
            .filter((m) => !m.memoryRefs)
            .slice(-8)
            .map(({ role, text, at }) => ({ role, text: text.slice(0, 500), at })),
          databasePath,
        },
        models.environment(),
      );
      await update((s) => {
        // A new edit or disconnect while the model was thinking invalidates this
        // decision. Leave the wake pending so the next tick uses current evidence.
        if (
          !same(s) ||
          JSON.stringify(obsidian.recent(now())) !== notesVersion ||
          versionOf(recall(wakeQuery, 'wake')) !== memoryVersion
        )
          return false;
        s.nextWake = null;
        const wake = {
          version: a.version,
          action: decision.action,
          mode: decision.mode,
          ...(decision.mode === 'model'
            ? { memories: learningMemories.length, noteEdits: recentNotes.length }
            : {}),
        };
        if (decision.action === 'wait') {
          s.agreement.status = 'quiet';
          const reasons = {
            'recent-note': '上次邀请后同步了新的笔记改动，本轮不再跟进',
            unavailable: 'OpenDot 模型调用失败，本轮未发送',
            model: '同桌决定安静，已结束本轮跟进 · OpenDot 模型判断',
          };
          event(s, now(), reasons[decision.mode] || '同桌决定安静，已结束本轮跟进', wake);
          return;
        }
        // Titles and headings from a private folder belong on the signed-in desk.
        const phoneText =
          recentNotes.length || a.source || a.annotation || learningMemories.length
            ? followUp
              ? '按我们的约定，再来问这一回。手头正顺就继续，想一起学可以打开学习桌。'
              : '到约好的学习时间了。手头正顺就继续，想一起开始可以打开学习桌。'
            : decision.text;
        tell(s, now(), decision.text, true, phoneText);
        if (a.annotation) s.messages.at(-1).origin = 'annotation-wake';
        if (learningMemories.length)
          s.messages.at(-1).memoryRefs = learningMemories.map(({ id, revision }) => ({
            id,
            revision,
          }));
        s.round++;
        s.agreement.status = 'invited';
        event(
          s,
          now(),
          (followUp ? '本轮跟进' : '到约邀请') +
            '已写入学习桌 · ' +
            ({ local: '本地策略', model: 'OpenDot 模型判断', fallback: '模型暂不可用，本地接续' }[
              decision.mode
            ] || '督学策略'),
          wake,
        );
        if (!followUp && a.maxFollowUps > 0) s.nextWake = now() + a.followUpMinutes * 60_000;
      });
    } finally {
      ticking = false;
      await flush();
    }
  }
  if (state.pending.some((x) => x.status === 'sending')) {
    await update((s) => {
      const affectsCurrent = s.pending.some(
        (x) =>
          x.status === 'sending' &&
          x.goalId === s.agreement?.id &&
          x.version === s.agreement.version,
      );
      s.pending = s.pending.filter((x) => x.status !== 'sending');
      if (affectsCurrent) {
        s.nextWake = null;
        if (s.agreement.status === 'invited') s.agreement.status = 'quiet';
        event(s, now(), '重启前的手机投递结果未知，本轮不再推送');
      }
    });
  }
  const annotations = createChatAnnotations({
    read: () => state,
    documents,
    update: (change) =>
      stopped ? Promise.reject(fail(503, '工作区已关闭，请重新打开。')) : update(change),
    getEnv: models.environment,
    memoryIsCurrent,
    memoryContext,
  });
  return {
    models,
    obsidian,
    documents,
    memory,
    annotations,
    async removeDocument(id) {
      await update((s) => {
        documents.remove(id);
        annotations.discardDocumentRequests(id);
        return detachDocument(s, id);
      });
      return { deleted: true };
    },
    studyTime: () => copy(state.studyTime || emptyTime()),
    async changeStudyTime(data) {
      await update((s) => {
        s.studyTime ||= emptyTime();
        changeTime(s.studyTime, data, now());
      });
      return copy(state.studyTime);
    },
    lessons: createLessonService({
      read: () => state,
      update,
      getEnv: models.environment,
      now,
      memoryContext,
      memoryIsCurrent,
    }),
    notebooks: () => ({ notebooks: listNotebooks(state) }),
    notebook: (id) => ({
      ...getNotebook(state, id),
      coachAvailable: modelConfigured(models.environment()),
    }),
    coachNotebook: createNotebookCoach({
      read: () => state,
      memoryContext,
      memoryIsCurrent,
      update: (change) =>
        stopped ? Promise.reject(fail(503, '工作区已关闭，请重新打开。')) : update(change),
      getEnv: models.environment,
    }),
    async changeNotebook(data) {
      let id;
      await update((next) => {
        const result = editNotebook(next, data, now());
        id = result.id;
        const a = next.agreement;
        if (
          result.changed &&
          data.action === 'answer' &&
          a?.exercise?.notebookId === id &&
          a.exercise.sectionId === data.sectionId &&
          ['scheduled', 'invited', 'quiet'].includes(a.status)
        ) {
          revise(next);
          a.status = 'engaged';
          event(next, now(), '学生已写下本节练习的回答，本轮提醒已收住');
        }
        return result.changed;
      });
      return { ...getNotebook(state, id), coachAvailable: modelConfigured(models.environment()) };
    },
    projects: () => listProjects(state),
    async changeProjects(data) {
      await update((state) => editProjects(state, data));
      return listProjects(state);
    },
    skills: () => listSkills(state, models.environment()),
    async changeSkills(data) {
      await update((s) => editSkills(s, data));
      return listSkills(state, models.environment());
    },
    chats: () => (state.chats || []).map(chatForDisplay),
    async chat(
      {
        id,
        text,
        skillId,
        location,
        documentIds,
        timeZone,
        deepThinking,
        webSearch,
        requestId = randomUUID(),
      },
      onProgress,
    ) {
      const env = models.environment();
      if (typeof text !== 'string' || !text.trim() || text.length > 4000)
        throw fail(400, '请输入 1 至 4000 字。');
      if (deepThinking !== undefined && typeof deepThinking !== 'boolean')
        throw fail(400, '深度思考选项无效。');
      if (webSearch !== undefined && typeof webSearch !== 'boolean')
        throw fail(400, '联网搜索选项无效。');
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(requestId))
        throw fail(400, '无效的消息编号。');
      const value = text.trim();
      const digest = createHash('sha256')
        .update(
          JSON.stringify([
            id ?? null,
            value,
            skillId ?? null,
            location?.projectId ?? null,
            location?.folderId ?? null,
            documentIds ?? null,
            ...(timeZone !== undefined ? [timeZone] : []),
            ...(deepThinking !== undefined ? [{ deepThinking }] : []),
            ...(webSearch !== undefined ? [{ webSearch }] : []),
          ]),
        )
        .digest('hex');
      for (const chat of state.chats || []) {
        const previous = chat.messages.find((m) => m.role === 'user' && m.requestId === requestId);
        if (!previous) continue;
        if (previous.requestDigest !== digest) throw fail(409, '这条消息编号已用于其他内容。');
        return chatForDisplay(chat);
      }
      if (answering) {
        if (answering.requestId !== requestId) throw fail(429, '还有一条消息正在处理。');
        if (answering.digest !== digest) throw fail(409, '这条消息编号已用于其他内容。');
        onProgress?.('accepted');
        return answering.response;
      }
      const thread = id && state.chats?.find((c) => c.id === id);
      if (id && !thread) throw fail(404, '这段对话不存在。');
      if (deepThinking && !supportsDeepThinking(env))
        throw fail(409, '当前模型无法启用深度思考，请关闭开关后重试。');
      if (webSearch && !supportsDeepThinking(env))
        throw fail(409, '联网搜索需要使用支持此功能的 DeepSeek 官方模型。');
      const previousIds =
        thread?.messages.findLast((m) => m.role === 'user' && Array.isArray(m.documentIds))
          ?.documentIds || [];
      let selected = documentIds === undefined ? previousIds : documentIds;
      if (
        !Array.isArray(selected) ||
        selected.length > 4 ||
        new Set(selected).size !== selected.length
      )
        throw fail(400, '每次最多选择四份不同的课件。');
      const attachments = [];
      for (const id of selected) {
        try {
          const { name, kind } = documents.stat(id);
          attachments.push({ id, name, kind });
        } catch (error) {
          if (documentIds !== undefined || error.status !== 404) throw error;
        }
      }
      selected = attachments.map((item) => item.id);
      const added = attachments.filter((item) => !previousIds.includes(item.id));
      if (!thread && (state.chats?.length || 0) >= 100)
        throw fail(409, '工作区已达到 100 段对话上限。');
      if ((thread?.messages.length || 0) >= 200) throw fail(409, '请新建对话继续。');
      // Recover the same attribution if the first write succeeded but the process
      // stopped before the conversation itself could be saved.
      const key =
        thread?.id ||
        createHash('sha256')
          .update('chat:' + requestId)
          .digest('hex')
          .slice(0, 32);
      if (!thread && location !== undefined)
        placeItem({ projectTree: copy(state.projectTree) }, 'chat', key, location);
      const active = state.agreement;
      const zone = timeZone ?? active?.timeZone ?? 'Asia/Singapore';
      try {
        if (typeof zone !== 'string' || !zone || zone.length > 100) throw Error();
        new Intl.DateTimeFormat('zh-CN', { timeZone: zone });
      } catch {
        throw fail(400, '请选择有效的时区。');
      }
      async function answer() {
        let result =
          (skillId == null && confirmationReply(value, thread?.messages.at(-1))) ||
          (await chatAnswer({
            text: value,
            reminder: {
              timeZone: zone,
              now: now(),
              channel: channel?.type || (channel ? 'telegram' : 'desk'),
            },
            memory,
            requestId,
            sourceChatId: key,
            pauseForThisWake: (scope) => pauseFromChat(requestId, digest, active, scope),
            documents,
            documentIds: selected,
            history: thread?.messages || [],
            env,
            skillId,
            state,
            deepThinking,
            webSearch,
            onProgress,
          }));
        await update((s) => {
          if (result.reminderRequest) {
            result = commitChatReminder(s, result.reminderRequest, result.replaceTarget, {
              now,
              install: installAgreement,
              channel,
            });
          }
          if (result.memoryRefs?.length && !memoryIsCurrent(result.memoryRefs)) {
            result = {
              role: 'assistant',
              text: '这条学习记忆刚刚有变动。请再问一次，我会按最新记录回答。',
              memoryAction: 'changed',
            };
          }
          s.chats ||= [];
          let target = s.chats.find((c) => c.id === key);
          if (!target) {
            target = { id: key, title: value.slice(0, 28), messages: [] };
            if (location !== undefined) placeItem(s, 'chat', key, location);
            s.chats.unshift(target);
          }
          target.messages.push(
            {
              role: 'user',
              text: value,
              requestId,
              requestDigest: digest,
              ...(deepThinking !== undefined ? { deepThinking } : {}),
              ...(webSearch !== undefined ? { webSearch } : {}),
              ...(documentIds !== undefined || selected.length || previousIds.length
                ? { documentIds: selected }
                : {}),
              ...(added.length ? { attachments: added } : {}),
            },
            result,
          );
          target.updatedAt = now();
          if (s.pendingChatPauses?.length) {
            s.pendingChatPauses = s.pendingChatPauses.filter((r) => r.requestId !== requestId);
            if (!s.pendingChatPauses.length) delete s.pendingChatPauses;
          }
        });
        return chatForDisplay(state.chats.find((c) => c.id === key));
      }
      onProgress?.('accepted');
      const response = answer();
      answering = { requestId, digest, response };
      try {
        return await response;
      } finally {
        answering = undefined;
      }
    },
    snapshot,
    create,
    tick,
    receive,
    reschedule,
    write,
    async pause() {
      await update((s) => {
        current(s);
        pause(s, now());
      });
      return snapshot();
    },
    setChannel(adapter) {
      channel = adapter;
    },
    readOffset: () => state.telegramOffset,
    saveOffset: (value) =>
      update((s) => {
        s.telegramOffset = value;
      }),
    start() {
      if (timer || stopped) return;
      const run = () => tick().catch(() => console.error('督学服务本轮执行失败，请检查工作区。'));
      timer = setInterval(run, 1000);
      timer.unref();
      run();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await queue;
    },
  };
}
