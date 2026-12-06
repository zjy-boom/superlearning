import { switchView } from './workspace.js';
import { revealPanel } from './panel-motion.js';
import { selectedSkillId, clearSkill, appendSkillTrace } from './skill-library.js';
import { makeResourceDraggable } from './project-drag.js';
import { renameButton } from './resource-rename.js';
import { showInitialModel } from './model-settings.js';
import { appendToolsAndSources, documentHash, uploadCourseFile } from './course-documents.js';
import { pendingReply, phaseLabel, sendChat, thinkingDetails } from './chat-feedback.js';
import { renderMarkdown } from './chat-markdown.js';
import { createChatMarginNotes } from './chat-margin-notes.js';
const el = (id) => document.getElementById(id);
let chatLocation = location.hash === '#chat' ? (history.state?.chatLocation ?? null) : null;
let chatGeneration = 0;
let loadingThreads;
const input = el('ask');
const welcomePlaceholder = input.placeholder;
const toolMenu = el('chat-tool-menu');
const toolbar = el('ask-form').querySelector('.ask-tools');
const studyAction = el('chat-study-action');
const marginNotes = createChatMarginNotes();
const thinkingToggle = el('chat-thinking');
const webToggle = el('chat-web-search');
const searchEnabled = () => !webToggle.hidden && webToggle.getAttribute('aria-pressed') === 'true';
webToggle.onclick = () => webToggle.setAttribute('aria-pressed', String(!searchEnabled()));
const thinkingKey = 'kanshan.chat.deepThinking';
let deepThinking = false;
try {
  deepThinking = localStorage.getItem(thinkingKey) === '1';
} catch {
  // The mode still works when device storage is unavailable.
}
thinkingToggle.setAttribute('aria-pressed', String(deepThinking));
thinkingToggle.onclick = () => {
  deepThinking = !deepThinking;
  thinkingToggle.setAttribute('aria-pressed', String(deepThinking));
  try {
    localStorage.setItem(thinkingKey, deepThinking ? '1' : '0');
  } catch {
    // Keep the preference for this page.
  }
};
let threads = [];
let selected = null;
let openingChat = null;
let busy = false;
let draftKey = crypto.randomUUID();
const pendingTurns = new Map();
let attachments = [];
let contextFiles = [];
let contextEdited = false;
const deletedDocuments = new Set();
document.addEventListener('kanshan:deleted-document', ({ detail }) => {
  deletedDocuments.add(detail.id);
  attachments = attachments.filter((file) => file.id !== detail.id);
  contextFiles = contextFiles.filter((file) => file.id !== detail.id);
  updateAttachments();
});
let uploadBatch = null;
function pendingUploads() {
  return uploadBatch?.generation === chatGeneration ? uploadBatch.files.length : 0;
}
function showFileChips(holder, files, removeFile) {
  holder.replaceChildren();
  holder.hidden = files.length === 0;
  for (const file of files) {
    const chip = document.createElement('span');
    const name = document.createElement('a');
    name.href = documentHash(file.id);
    name.textContent = file.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', '移除 ' + file.name);
    remove.onclick = () => removeFile(file.id);
    chip.append(name, remove);
    holder.append(chip);
  }
}
function updateAttachments() {
  showFileChips(el('chat-attachments'), attachments, (id) => {
    attachments = attachments.filter((file) => file.id !== id);
    updateAttachments();
  });
  const context = el('chat-context');
  context.hidden = !contextFiles.length;
  context.querySelector('summary').textContent = '本对话资料 · ' + contextFiles.length;
  showFileChips(el('chat-context-files'), contextFiles, (id) => {
    contextFiles = contextFiles.filter((file) => file.id !== id);
    contextEdited = true;
    updateAttachments();
  });
  const uploading = pendingUploads() > 0;
  el('chat-upload').disabled = uploading || attachments.length + contextFiles.length >= 4;
  el('ask-send').disabled = busy || uploading;
  const continuation = el('chat-continue');
  if (continuation) continuation.disabled = busy || uploading;
}
function savedContext(thread) {
  const files = new Map();
  let ids = [];
  for (const message of thread?.messages || []) {
    if (message.role !== 'user') continue;
    for (const file of message.attachments || []) files.set(file.id, file);
    if (Array.isArray(message.documentIds)) ids = message.documentIds;
  }
  return ids.filter((id) => files.has(id) && !deletedDocuments.has(id)).map((id) => files.get(id));
}
function setToolMenu(open) {
  if (open) {
    const form = el('ask-form').getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = Math.max(
      document.querySelector('.agent-bar').getBoundingClientRect().bottom,
      viewport?.offsetTop || 0,
    );
    const above = form.top - top - 12;
    const below =
      (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight) - form.bottom - 12;
    const downward = above < 235 && below > above;
    toolMenu.dataset.placement = downward ? 'below' : 'above';
    toolMenu.style.setProperty('--menu-space', Math.max(52, downward ? below : above) + 'px');
    el('chat-more-actions').open = false;
  }
  revealPanel(toolMenu, open);
  el('chat-tools').setAttribute('aria-expanded', String(open));
}
function configureComposer(hasChat) {
  if (hasChat === (el('chat-upload').parentNode === toolbar)) return;
  if (hasChat) {
    toolbar.insertBefore(el('chat-upload'), el('chat-tools'));
    toolbar.insertBefore(studyAction, el('ask-send'));
  } else {
    webToggle.after(el('chat-upload'));
    el('chat-more-actions').before(studyAction);
  }
  input.rows = hasChat ? 2 : 1;
  input.placeholder = hasChat ? '聊聊你正学到哪儿，也可以问我别的事…' : welcomePlaceholder;
}
el('chat-tools').onclick = (event) => {
  const open = el('chat-tools').getAttribute('aria-expanded') !== 'true';
  setToolMenu(open);
  if (open && event.detail === 0)
    toolMenu.querySelector(':is(a,button):not([hidden],:disabled)')?.focus({ preventScroll: true });
};
document.addEventListener('pointerdown', (event) => {
  if (!toolMenu.hidden && !event.target.closest('#chat-tool-menu, #chat-tools')) setToolMenu(false);
});
el('chat-tool-menu').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  setToolMenu(false);
  el('chat-tools').focus({ preventScroll: true });
});
toolMenu.addEventListener('click', (event) => {
  const action = event.target.closest('a, button');
  if (!action || action.hasAttribute('aria-pressed')) return;
  setToolMenu(false);
});
el('tool-study-reminder').onclick = () => {
  clearSkill();
  if (!input.value.trim()) input.value = '提醒我';
  input.focus();
};
el('tool-review-plan').onclick = () => {
  const date = new Date();
  const local = new Date(date.valueOf() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  input.value = '/review-plan ' + local + ' 1 3 7';
  input.focus();
};
el('chat-upload').onclick = () => el('chat-file').click();
el('chat-file').onchange = () => {
  const files = Array.from(el('chat-file').files);
  el('chat-file').value = '';
  attachFiles(files);
};

async function attachFiles(files) {
  if (!files.length) return;
  if (contextFiles.length + attachments.length + pendingUploads() + files.length > 4) {
    const message = '每次对话最多选 4 份课件，请减少所选文件。';
    el('ask-error').textContent = message;
    if (pendingUploads()) uploadBatch.errors.push(message);
    return;
  }
  if (pendingUploads()) {
    uploadBatch.files.push(...files);
    return;
  }
  const batch = { generation: chatGeneration, files: [...files], errors: [] };
  uploadBatch = batch;
  updateAttachments();
  while (batch.files.length && batch.generation === chatGeneration) {
    const file = batch.files[0];
    el('ask-error').textContent = '正在上传并提取「' + file.name + '」…';
    try {
      const saved = await uploadCourseFile(file);
      deletedDocuments.delete(saved.id);
      if (
        batch.generation === chatGeneration &&
        ![...attachments, ...contextFiles].some((a) => a.id === saved.id)
      ) {
        attachments.push(saved);
        updateAttachments();
      }
    } catch (err) {
      batch.errors.push(file.name + '：' + err.message);
    }
    batch.files.shift();
  }
  if (batch.generation === chatGeneration) el('ask-error').textContent = batch.errors.join(' ');
  if (uploadBatch === batch) uploadBatch = null;
  updateAttachments();
}

const hubInput = el('hub-chat-input');
function handlePaste(event) {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const atHome = event.currentTarget === hubInput;
  let files = Array.from(clipboard.files || []);
  if (!files.length) {
    files = Array.from(clipboard.items || [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter(Boolean);
  }
  const plainText = clipboard.getData('text/plain');
  // Copying a selection in Office may also put a preview image on the clipboard.
  if (plainText && files.length && files.every((file) => file.type.startsWith('image/'))) return;
  if (!files.length) {
    const pathOnly = /^"?(?:[a-z]:[\\/]|\\\\|file:\/\/|\/)[^\r\n]+\.(?:pdf|docx?|pptx?)"?$/i;
    const clipboardPath = plainText.trim() || clipboard.getData('text/uri-list').trim();
    if (pathOnly.test(clipboardPath) || Array.from(clipboard.types || []).includes('Files')) {
      const status = el(atHome ? 'hub-paste-status' : 'ask-error');
      status.hidden = false;
      status.textContent = atHome
        ? '浏览器未提供文件内容。可点「＋」打开对话，再点「上传文件」选择原文件。'
        : '浏览器未提供文件内容。请点「上传文件」选择原文件。';
    }
    return;
  }

  event.preventDefault();
  if (atHome) {
    const question = hubInput.value;
    hubInput.value = '';
    el('hub-paste-status').hidden = true;
    newChat();
    input.value = question;
    input.focus();
  }
  attachFiles(files);
}
input.addEventListener('paste', handlePaste);
hubInput.addEventListener('paste', handlePaste);
function study() {
  switchView('study');
}
document.querySelectorAll('.study-open').forEach((b) => b.addEventListener('click', study));
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.openStudy) study();
});
el('list-starter').onclick = () => {
  input.value = '整理成清单：';
  input.focus();
};
el('word-starter').onclick = () => {
  input.value = '统计字数：';
  input.focus();
};
function newChat(location = null) {
  openingChat = null;
  chatLocation = location;
  chatGeneration++;
  switchView('chat');
  history.replaceState({ chatLocation }, '');
  clearSkill();
  setToolMenu(false);
  draftKey = crypto.randomUUID();
  attachments = [];
  contextFiles = [];
  contextEdited = false;
  el('chat-context').open = false;
  updateAttachments();
  selected = null;
  input.value = '';
  el('ask-error').textContent = '';
  draw();
  if (window.matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });
}
window.addEventListener('hashchange', (event) => {
  if (location.hash !== '#chat') return;
  const from = new URL(event.oldURL).hash.slice(1);
  if (!selected && (from === 'documents' || new URLSearchParams(from).has('document'))) return;
  newChat(history.state?.chatLocation ?? null);
});
el('new-chat').onclick = () => newChat();
document.addEventListener('kanshan:hub-chat', (event) => {
  if (busy || !event.detail?.text?.trim()) {
    event.preventDefault();
    return;
  }
  newChat();
  input.value = event.detail.text;
  el('ask-form').requestSubmit();
});
document.addEventListener('kanshan:new-project-resource', (e) => {
  const { type, projectId, folderId } = e.detail;
  if (type === 'chat') newChat({ projectId, folderId });
});
function selectThread(id, hash = '#chat=' + encodeURIComponent(id)) {
  openingChat = null;
  const different = selected !== id;
  if (selected !== id) clearSkill();
  chatLocation = null;
  selected = id;
  chatGeneration++;
  if (different) {
    attachments = [];
    contextFiles =
      pendingTurns.get(id)?.contextFiles ||
      savedContext(threads.find((thread) => thread.id === id));
    contextEdited = false;
    el('chat-context').open = false;
    input.value = '';
    el('ask-error').textContent = '';
  }
  setToolMenu(false);
  updateAttachments();
  switchView('chat', hash);
  const pending = pendingTurns.get(id);
  if (pending?.body)
    history.replaceState({ ...history.state, pendingRequest: pending.body.requestId }, '');
  draw();
}
document.addEventListener('kanshan:open-resource', async (e) => {
  if (e.detail.type !== 'chat') return;
  const id = e.detail.id;
  const annotation = e.detail.annotation;
  const before = '#' + new URLSearchParams(annotation ? { chat: id, annotation } : { chat: id });
  if (!threads.some((t) => t.id === id)) {
    const generation = ++chatGeneration;
    const skeleton = document.createElement('div');
    skeleton.className = 'chat-history-placeholder';
    skeleton.setAttribute('aria-hidden', 'true');
    const lines = document.createElement('span');
    lines.className = 'chat-response-placeholder';
    skeleton.append(lines);
    openingChat = { hash: before, skeleton };
    switchView('chat', before);
    draw();
    try {
      await loadThreads();
    } catch (err) {
      if (generation !== chatGeneration || location.hash !== before) return;
      newChat();
      el('ask-error').textContent = err.message;
      return;
    }
    if (generation !== chatGeneration || location.hash !== before) return;
  }
  if (threads.some((t) => t.id === id)) {
    selectThread(id, before);
    if (annotation) await marginNotes.showLinked(id, annotation, before);
  } else {
    newChat();
    el('ask-error').textContent = '对话未找到。';
  }
});
el('desk-chat').onclick = () => el('new-chat').click();
document.addEventListener('kanshan:return-chat', () => {
  switchView('chat', selected ? '#chat=' + encodeURIComponent(selected) : '#chat');
  if (!selected) history.replaceState({ chatLocation }, '');
});
document.addEventListener('kanshan:view-changed', ({ detail }) => {
  if (openingChat && detail.view !== 'chat') {
    openingChat = null;
    chatGeneration++;
    draw({ keepScroll: true });
  }
});
document.addEventListener('kanshan:attach-document', ({ detail }) => {
  if (detail.reuse) document.dispatchEvent(new Event('kanshan:return-chat'));
  else {
    newChat();
    if (detail.fromDesk) input.value = el('hub-chat-input').value;
  }
  if (![...attachments, ...contextFiles].some((file) => file.id === detail.file.id)) {
    if (contextFiles.length + attachments.length + pendingUploads() >= 4) {
      el('ask-error').textContent = '每次最多使用 4 份课件，请先移除一份。';
      return;
    }
    attachments.push(detail.file);
    deletedDocuments.delete(detail.file.id);
    updateAttachments();
  }
  input.focus();
});
document.addEventListener('kanshan:skill-picked', () => {
  switchView('chat', selected ? '#chat=' + encodeURIComponent(selected) : '#chat');
  if (!selected) history.replaceState({ chatLocation }, '');
  input.focus();
});
// Leave matching rows in place, including focus, text selections and open disclosures.
function syncRows(container, rows) {
  let next = container.firstElementChild;
  for (const row of rows) {
    if (row !== next) container.insertBefore(row, next);
    else next = next.nextElementSibling;
  }
  while (next) {
    const sibling = next.nextElementSibling;
    next.remove();
    next = sibling;
  }
}

function drawThreads() {
  const list = el('threads');
  const existing = new Map([...list.children].map((row) => [row.dataset.key, row]));
  const rows = [];
  function entry(key, title, current, onClick) {
    let row = existing.get(key);
    if (!row) {
      row = document.createElement('div');
      row.className = 'recent-chat-row';
      row.dataset.key = key;
      const button = document.createElement('button');
      button.dataset.key = key;
      button.onclick = onClick;
      row.append(button);
      if (key.startsWith('chat:')) makeResourceDraggable(button, 'chat', key.slice(5));
    }
    const button = row.firstElementChild;
    if (button.title !== title || !button.textContent) {
      button.textContent = button.title = title;
      if (key.startsWith('chat:')) {
        const edit = renameButton('chat', key.slice(5), title);
        if (button.nextElementSibling) button.nextElementSibling.replaceWith(edit);
        else row.append(edit);
      }
    }
    button.classList.toggle('selected', current);
    rows.push(row);
  }
  for (const turn of pendingTurns.values()) {
    if (!turn.body || turn.body.id) continue;
    entry(
      'draft:' + turn.key,
      turn.body.text.slice(0, 28),
      turn.key === (selected ?? draftKey),
      () => {
        if (selected !== null || draftKey !== turn.key) {
          newChat(turn.body.location);
          draftKey = turn.key;
          contextFiles = [...turn.contextFiles];
          updateAttachments();
        } else switchView('chat');
        history.replaceState({ chatLocation, pendingRequest: turn.body.requestId }, '');
        draw();
      },
    );
  }
  for (const t of threads)
    entry('chat:' + t.id, t.title, t.id === selected, () => selectThread(t.id));
  syncRows(list, rows);
}

document.addEventListener('kanshan:chat-renamed', ({ detail: { id, title } }) => {
  const thread = threads.find((item) => item.id === id);
  if (thread) thread.title = title;
  const pending = pendingTurns.get(id);
  if (pending) pending.renamedTitle = title;
  titlesDuringLoad?.set(id, title);
  drawThreads();
});

let renderedThread = null;
let renderedMessages = [];
let optimisticUser;
function draw({ keepScroll = false, reveal = false } = {}) {
  const opening = openingChat?.hash === location.hash;
  const thread = !opening && threads.find((t) => t.id === selected);
  const pending = !opening && pendingTurns.get(selected ?? draftKey);
  const hasChat = !!(opening || thread || pending);
  const transcript = el('transcript');
  const scrollTop = keepScroll ? transcript.scrollTop : 0;
  transcript.setAttribute('aria-busy', String(opening));
  el('ask-form').inert = opening;
  document.body.classList.toggle('has-chat', hasChat);
  configureComposer(hasChat);
  el('file-resource').dataset.chat = thread?.id || '';
  if (document.body.dataset.view === 'chat') el('file-resource').hidden = !thread;
  el('welcome').hidden = hasChat;
  if (document.body.dataset.view === 'chat')
    el('view-title').textContent = hasChat ? '自由对话' : '看山同桌';
  drawThreads();
  const rows = opening ? [openingChat.skeleton] : [];
  const nextMessages = [];
  const sameThread = renderedThread === (thread?.id ?? null);
  let lastFiles = new Set();
  let turnThinking, turnWebSearch;
  for (const [index, m] of (thread?.messages || []).entries()) {
    const canContinue =
      m.role === 'assistant' && m.incomplete === true && m === thread.messages.at(-1) && !pending;
    const attached = m.attachments?.filter((f) => !lastFiles.has(f.id)) || [];
    if (m.role === 'user') {
      turnThinking = m.deepThinking;
      turnWebSearch = m.webSearch;
      if (Array.isArray(m.documentIds)) lastFiles = new Set(m.documentIds);
    }
    const cached = sameThread && renderedMessages[index];
    if (
      cached &&
      cached.canContinue === canContinue &&
      (cached.message === m || JSON.stringify(cached.message) === JSON.stringify(m))
    ) {
      rows.push(cached.row);
      nextMessages.push({ message: m, row: cached.row, canContinue });
      continue;
    }
    const useSentRow =
      m.role === 'user' &&
      m.requestId &&
      optimisticUser?.requestId === m.requestId &&
      optimisticUser.row.firstChild?.textContent === m.text &&
      optimisticUser.files === JSON.stringify(attached.map((f) => [f.id, f.name]));
    const p = useSentRow ? optimisticUser.row : document.createElement('div');
    if (!useSentRow) p.className = 'turn ' + m.role;
    if (m.role === 'assistant') {
      const details = thinkingDetails(m.thinking);
      if (details) {
        details.dataset.turn = thread.id + ':' + index;
        details.open = !!cached?.row?.querySelector('.chat-thinking-details[open]');
        p.append(details);
      }
      const body = document.createElement('div');
      body.className = 'chat-markdown';
      body.dataset.messageIndex = index;
      body.append(renderMarkdown(m.text));
      p.append(body);
      if (reveal && m === thread.messages.at(-1)) p.classList.add('chat-answer-arrived');
      appendSkillTrace(p, m);
      if (m.memoryRefs?.length) {
        const reference = document.createElement('a');
        reference.href = '#memory';
        reference.className = 'memory-reference';
        reference.textContent = '参考了学习记忆';
        p.append(reference);
      }
    } else if (!useSentRow) p.textContent = m.text;
    if (m.role === 'user') {
      // Older saved replies repeated the full inherited attachment list on every turn.
      if (!useSentRow) appendToolsAndSources(p, { ...m, attachments: attached });
    } else appendToolsAndSources(p, m);
    if (m.role === 'assistant' && m.reminderReceipt?.agreementId) {
      const links = document.createElement('div');
      links.className = 'course-refs';
      const link = document.createElement('a');
      link.href = '#' + new URLSearchParams({ agreement: m.reminderReceipt.agreementId });
      link.textContent = '查看这次学习约定';
      links.append(link);
      p.append(links);
    }
    if (canContinue) {
      const status = document.createElement('div');
      status.className = 'chat-incomplete';
      const note = document.createElement('span');
      const reasons = {
        length: '模型这次达到输出上限，已保留写好的部分。',
        size: '这条回复已达到单条消息的长度上限。',
        interrupted: '续写中断，已保留写好的部分。',
      };
      note.textContent = reasons[m.incompleteReason] || '这条回复还没写完。';
      const button = document.createElement('button');
      button.id = 'chat-continue';
      button.type = 'button';
      button.textContent = '继续回答';
      button.disabled = busy || pendingUploads() > 0;
      button.onclick = () =>
        submitTurn({
          key: thread.id,
          body: {
            id: thread.id,
            text: '继续刚才未完成的回答，从中断处接着说。',
            requestId: crypto.randomUUID(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            ...(!thinkingToggle.hidden
              ? { deepThinking: turnThinking ?? (m.thinking ? true : deepThinking) }
              : {}),
            ...(!webToggle.hidden && turnWebSearch ? { webSearch: true } : {}),
          },
          files: [],
          contextFiles: savedContext(thread),
        });
      status.append(note, button);
      p.append(status);
    }
    rows.push(p);
    nextMessages.push({ message: m, row: p, canContinue });
  }
  renderedThread = thread?.id ?? null;
  renderedMessages = nextMessages;
  if (pending) {
    if (pending.body && !thread?.messages.some((m) => m.requestId === pending.body.requestId)) {
      if (optimisticUser?.requestId !== pending.body.requestId) {
        const user = document.createElement('div');
        user.className = 'turn user chat-user-arrived';
        user.textContent = pending.body.text;
        appendToolsAndSources(user, { attachments: pending.files });
        optimisticUser = {
          row: user,
          requestId: pending.body.requestId,
          files: JSON.stringify(pending.files.map((f) => [f.id, f.name])),
        };
      }
      rows.push(optimisticUser.row);
    }
    if (!pending.row || pending.rowError !== pending.error) {
      pending.row = pendingReply(pending, () => submitTurn(pending));
      pending.rowError = pending.error;
    } else paintPhase(pending);
    rows.push(pending.row);
  } else optimisticUser = null;
  syncRows(transcript, rows);
  if (!keepScroll) transcript.scrollTop = transcript.scrollHeight;
  else if (transcript.scrollTop !== scrollTop) transcript.scrollTop = scrollTop;
  marginNotes.showThread(thread?.id ?? null);
}
async function api() {
  const r = await fetch('/api/companion/chats', { cache: 'no-store' });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || '未能连接');
  return data;
}
let titlesDuringLoad;
function loadThreads() {
  if (loadingThreads) return loadingThreads;
  const before = new Map(threads.map((thread) => [thread.id, thread]));
  titlesDuringLoad = new Map();
  loadingThreads = api()
    .then((data) => {
      // Keep replies that finished while this snapshot was in flight.
      const changed = threads.filter((thread) => before.get(thread.id) !== thread);
      const changedIds = new Set(changed.map((thread) => thread.id));
      const fetched = data.threads.filter((thread) => !changedIds.has(thread.id));
      for (const thread of fetched) {
        if (titlesDuringLoad.has(thread.id)) thread.title = titlesDuringLoad.get(thread.id);
      }
      threads = [...changed, ...fetched];
      showInitialModel(data);
    })
    .finally(() => {
      loadingThreads = null;
      titlesDuringLoad = null;
    });
  return loadingThreads;
}
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    el('ask-form').requestSubmit();
  }
};
el('ask-form').onsubmit = (e) => {
  e.preventDefault();
  if (busy || openingChat?.hash === location.hash || pendingUploads() || !input.value.trim())
    return;
  const skillId = selectedSkillId();
  const files = [...attachments];
  const changed = contextEdited || files.length > 0;
  contextFiles = [...contextFiles, ...files];
  const turn = {
    key: selected ?? draftKey,
    body: {
      id: selected,
      text: input.value.trim(),
      requestId: crypto.randomUUID(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      ...(!thinkingToggle.hidden ? { deepThinking } : {}),
      ...(searchEnabled() ? { webSearch: true } : {}),
      ...(changed ? { documentIds: contextFiles.map((f) => f.id) } : {}),
      ...(!selected && chatLocation ? { location: chatLocation } : {}),
      ...(skillId ? { skillId } : {}),
    },
    files,
    contextFiles: [...contextFiles],
  };
  input.value = '';
  attachments = [];
  contextEdited = false;
  clearSkill();
  el('ask-error').textContent = '';
  submitTurn(turn);
};
function finishTurn(turn, t) {
  pendingTurns.delete(turn.key);
  if (turn.renamedTitle) t = { ...t, title: turn.renamedTitle };
  threads = [t, ...threads.filter((existing) => existing.id !== t.id)];
  if (t.messages.at(-1)?.reminderReceipt)
    document.dispatchEvent(new Event('kanshan:agreement-saved'));
  const current = (selected ?? draftKey) === turn.key;
  if (current) {
    selected = t.id;
    chatLocation = null;
    if (!contextEdited) contextFiles = savedContext(t);
    if (document.body.dataset.view === 'chat')
      history.replaceState(null, '', '#chat=' + encodeURIComponent(t.id));
    el('chat-announcement').textContent = '看山已回复。';
  }
  document.dispatchEvent(new Event('kanshan:resources-changed'));
  draw({ keepScroll: true, reveal: current && document.body.dataset.view === 'chat' });
}
async function submitTurn(turn) {
  if (busy) return;
  const retrying = Boolean(turn.error);
  busy = true;
  turn.error = '';
  turn.stage = 'sending';
  pendingTurns.set(turn.key, turn);
  history.replaceState({ ...history.state, pendingRequest: turn.body.requestId }, '');
  updateAttachments();
  draw({ keepScroll: retrying });
  try {
    const t = await sendChat(turn.body, (stage) => {
      turn.stage = stage;
      if (!turn.phaseFrame)
        turn.phaseFrame = requestAnimationFrame(() => {
          turn.phaseFrame = 0;
          paintPhase(turn);
        });
    });
    finishTurn(turn, t);
  } catch (err) {
    turn.error = err instanceof TypeError ? '连接中断，原消息和附件已保留。' : err.message;
    if ((selected ?? draftKey) === turn.key) {
      if (turn.body.documentIds) contextEdited = true;
      el('chat-announcement').textContent = turn.error;
      draw({ keepScroll: true });
    }
  } finally {
    cancelAnimationFrame(turn.phaseFrame);
    turn.phaseFrame = 0;
    busy = false;
    updateAttachments();
  }
}
function paintPhase(turn) {
  const label = turn.row?.querySelector('[data-phase]');
  const text = phaseLabel(turn.stage);
  if (label && label.textContent !== text) label.textContent = text;
}
const restoringRequest = history.state?.pendingRequest;
async function restoreTurn() {
  if (!restoringRequest || history.state?.pendingRequest !== restoringRequest) return draw();
  const route = location.hash;
  const key = new URLSearchParams(route.slice(1)).get('chat') || draftKey;
  const turn = { key, stage: 'recovering' };
  // Only the opaque request ID survives a reload. Always recover private content from the authenticated workspace.
  pendingTurns.set(key, turn);
  busy = true;
  try {
    // A deep answer may spend two minutes on its first pass and 90 seconds continuing.
    const deadline = Date.now() + 240_000;
    for (let i = 0; ; i++) {
      if (location.hash !== route || history.state?.pendingRequest !== restoringRequest) break;
      const t = threads.find((item) => item.messages.some((m) => m.requestId === restoringRequest));
      if (t) return finishTurn(turn, t);
      if (Date.now() >= deadline) break;
      if (!i) draw();
      await new Promise((resolve) => setTimeout(resolve, i < 10 ? 1500 : 4000));
      await loadThreads();
    }
    if (history.state?.pendingRequest === restoringRequest) {
      history.replaceState({ ...history.state, pendingRequest: null }, '');
      el('ask-error').textContent = '还没有找到这条回复。可以从最近对话查看，或再次提问。';
    }
  } finally {
    pendingTurns.delete(key);
    busy = false;
    updateAttachments();
    draw({ keepScroll: true });
  }
}
loadThreads()
  .then(restoreTurn)
  .catch((err) => {
    el('ask-error').textContent = err.message;
  });
