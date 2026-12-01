import { switchView } from './workspace.js';
import { selectedSkillId, clearSkill, appendSkillTrace } from './skill-library.js';
import { makeResourceDraggable } from './project-drag.js';
import { appendToolsAndSources, documentHash, uploadCourseFile } from './course-documents.js';
const el = (id) => document.getElementById(id);
let chatLocation = location.hash === '#chat' ? (history.state?.chatLocation ?? null) : null;
let chatGeneration = 0;
let loadingThreads;
const input = el('ask');
let threads = [];
let selected = null;
let busy = false;
let lastSubmission = null;
let attachments = [];
let attachmentChange = 0;
let acknowledgedChange = 0;
const deletedDocuments = new Set();
document.addEventListener('kanshan:deleted-document', ({ detail }) => {
  deletedDocuments.add(detail.id);
  attachments = attachments.filter((file) => file.id !== detail.id);
  attachmentChange++;
  updateAttachments();
});
let uploadGeneration = null;
function updateAttachments() {
  const holder = el('chat-attachments');
  holder.replaceChildren();
  holder.hidden = attachments.length === 0;
  for (const file of attachments) {
    const chip = document.createElement('span');
    const name = document.createElement('a');
    name.href = documentHash(file.id);
    name.textContent = file.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', '移除对话附件 ' + file.name);
    remove.onclick = () => {
      attachments = attachments.filter((item) => item.id !== file.id);
      attachmentChange++;
      updateAttachments();
    };
    chip.append(name, remove);
    holder.append(chip);
  }
  const uploading = uploadGeneration === chatGeneration;
  el('chat-upload').disabled = uploading || attachments.length >= 4;
  el('ask-send').disabled = busy || uploading;
}
function setToolMenu(open) {
  el('chat-tool-menu').hidden = !open;
  el('chat-tools').setAttribute('aria-expanded', String(open));
}
el('chat-tools').onclick = () => setToolMenu(el('chat-tool-menu').hidden);
el('chat-tool-menu').addEventListener('click', () => setToolMenu(false));
el('tool-stats').onclick = () => {
  input.value = '/stats 12 15 18';
  input.focus();
};
el('tool-mcp').onclick = () => {
  input.value = '/mcp';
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
el('chat-file').onchange = async () => {
  const files = Array.from(el('chat-file').files);
  el('chat-file').value = '';
  if (!files.length) return;
  if (files.length + attachments.length > 4) {
    el('ask-error').textContent = '每次对话最多选 4 份课件，请减少所选文件。';
    return;
  }
  const epoch = chatGeneration;
  uploadGeneration = epoch;
  updateAttachments();
  const errors = [];
  for (const file of files) {
    if (epoch !== chatGeneration) break;
    el('ask-error').textContent = '正在上传并提取「' + file.name + '」…';
    try {
      const saved = await uploadCourseFile(file);
      deletedDocuments.delete(saved.id);
      if (epoch === chatGeneration && !attachments.some((a) => a.id === saved.id)) {
        attachments.push(saved);
        attachmentChange++;
        updateAttachments();
      }
    } catch (err) {
      errors.push(file.name + '：' + err.message);
    }
  }
  if (epoch === chatGeneration) el('ask-error').textContent = errors.join(' ');
  if (uploadGeneration === epoch) uploadGeneration = null;
  updateAttachments();
};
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
  chatLocation = location;
  chatGeneration++;
  switchView('chat');
  history.replaceState({ chatLocation }, '');
  clearSkill();
  setToolMenu(false);
  attachments = [];
  acknowledgedChange = ++attachmentChange;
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
function selectThread(id) {
  const different = selected !== id;
  if (selected !== id) clearSkill();
  chatLocation = null;
  selected = id;
  chatGeneration++;
  if (different) {
    const last = threads
      .find((thread) => thread.id === id)
      ?.messages.findLast((m) => m.role === 'user');
    attachments = (last?.attachments || []).filter((file) => !deletedDocuments.has(file.id));
    acknowledgedChange = ++attachmentChange;
    input.value = '';
    el('ask-error').textContent = '';
  }
  setToolMenu(false);
  updateAttachments();
  switchView('chat', '#chat=' + encodeURIComponent(id));
  draw();
}
document.addEventListener('kanshan:open-resource', async (e) => {
  if (e.detail.type !== 'chat') return;
  const id = e.detail.id;
  if (!threads.some((t) => t.id === id)) {
    const before = location.hash;
    const generation = ++chatGeneration;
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
  if (threads.some((t) => t.id === id)) selectThread(id);
  else {
    newChat();
    el('ask-error').textContent = '对话未找到。';
  }
});
el('desk-chat').onclick = () => el('new-chat').click();
document.addEventListener('kanshan:return-chat', () => {
  switchView('chat', selected ? '#chat=' + encodeURIComponent(selected) : '#chat');
  if (!selected) history.replaceState({ chatLocation }, '');
});
document.addEventListener('kanshan:attach-document', ({ detail }) => {
  if (detail.reuse) document.dispatchEvent(new Event('kanshan:return-chat'));
  else {
    newChat();
    if (detail.fromDesk) input.value = el('hub-chat-input').value;
  }
  if (!attachments.some((file) => file.id === detail.file.id)) {
    if (attachments.length >= 4) {
      el('ask-error').textContent = '每次最多使用 4 份课件，请先移除一份。';
      return;
    }
    attachments.push(detail.file);
    deletedDocuments.delete(detail.file.id);
    attachmentChange++;
    updateAttachments();
  }
  input.focus();
});
document.addEventListener('kanshan:skill-picked', () => {
  switchView('chat', selected ? '#chat=' + encodeURIComponent(selected) : '#chat');
  if (!selected) history.replaceState({ chatLocation }, '');
  input.focus();
});
function draw() {
  const thread = threads.find((t) => t.id === selected);
  document.body.classList.toggle('has-chat', !!thread);
  el('file-resource').dataset.chat = thread?.id || '';
  if (document.body.dataset.view === 'chat') el('file-resource').hidden = !thread;
  el('welcome').hidden = !!thread;
  el('quick-prompts').hidden = !!thread;
  el('transcript').replaceChildren();
  el('threads').replaceChildren();
  for (const t of threads) {
    const b = document.createElement('button');
    b.textContent = t.title;
    b.className = t.id === selected ? 'selected' : '';
    b.onclick = () => selectThread(t.id);
    makeResourceDraggable(b, 'chat', t.id);
    el('threads').append(b);
  }
  for (const m of thread?.messages || []) {
    const p = document.createElement('div');
    p.className = 'turn ' + m.role;
    p.textContent = m.text;
    if (m.role === 'assistant') {
      appendSkillTrace(p, m);
      if (m.memoryRefs?.length) {
        const reference = document.createElement('a');
        reference.href = '#memory';
        reference.className = 'memory-reference';
        reference.textContent = '参考了学习记忆';
        p.append(reference);
      }
    }
    appendToolsAndSources(p, m);
    el('transcript').append(p);
  }
  el('transcript').scrollTop = el('transcript').scrollHeight;
}
async function api(body) {
  const r = await fetch(
    '/api/companion/chats',
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' },
  );
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || '未能连接');
  return data;
}
function loadThreads() {
  if (loadingThreads) return loadingThreads;
  const before = new Map(threads.map((thread) => [thread.id, thread]));
  loadingThreads = api()
    .then((data) => {
      // Keep replies that finished while this snapshot was in flight.
      const changed = threads.filter((thread) => before.get(thread.id) !== thread);
      const changedIds = new Set(changed.map((thread) => thread.id));
      threads = [...changed, ...data.threads.filter((thread) => !changedIds.has(thread.id))];
      el('model-status').textContent = data.model ? '模型已配置' : '本地工具模式';
    })
    .finally(() => {
      loadingThreads = null;
    });
  return loadingThreads;
}
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    el('ask-form').requestSubmit();
  }
};
el('ask-form').onsubmit = async (e) => {
  e.preventDefault();
  if (busy || uploadGeneration === chatGeneration || !input.value.trim()) return;
  const text = input.value.trim();
  const skillId = selectedSkillId();
  if (
    !skillId &&
    attachments.length === 0 &&
    (/^(?:请|麻烦|帮我)?(?:建一个学习约定|提醒我|叫我学习)/.test(text) ||
      /(?:分钟后|小时后|点钟?|明天|今晚|周[一二三四五六日]).{0,18}(?:提醒我|叫我)/.test(text))
  ) {
    study();
    if (!el('create').hidden) {
      el('goal').value = text.replace(/^.*?提醒我/, '').slice(0, 200) || text.slice(0, 200);
      const time = text.match(/(\d+|一)\s*分钟后/);
      if (time) {
        const d = new Date(Date.now() + Number(time[1] === '一' ? 1 : time[1]) * 60000);
        if (Number.isFinite(d.getTime()))
          el('wake').value = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 19);
      }
    }
    return;
  }
  busy = true;
  el('ask-send').disabled = true;
  el('ask-error').textContent = '正在回复…';
  const id = selected;
  const generation = chatGeneration;
  const sentChange = attachmentChange;
  try {
    const body = {
      id,
      text,
      ...(!id || sentChange !== acknowledgedChange
        ? { documentIds: attachments.map((file) => file.id) }
        : {}),
      ...(!id && chatLocation ? { location: chatLocation } : {}),
      ...(skillId ? { skillId } : {}),
    };
    const key = JSON.stringify([generation, body]);
    if (lastSubmission?.key !== key) lastSubmission = { key, requestId: crypto.randomUUID() };
    const t = await api({ ...body, requestId: lastSubmission.requestId });
    lastSubmission = null;
    threads = [t, ...threads.filter((x) => x.id !== t.id)];
    if (selected === id && chatGeneration === generation) {
      selected = t.id;
      if (sentChange === attachmentChange) {
        const last = t.messages.findLast((m) => m.role === 'user');
        attachments = [...(last?.attachments || [])];
        acknowledgedChange = sentChange;
        updateAttachments();
      }
      chatLocation = null;
      if (document.body.dataset.view === 'chat')
        history.replaceState(null, '', '#chat=' + encodeURIComponent(t.id));
      if (input.value.trim() === text) input.value = '';
      if (selectedSkillId() === skillId) clearSkill();
    }
    el('ask-error').textContent = '';
    document.dispatchEvent(new Event('kanshan:resources-changed'));
    draw();
  } catch (err) {
    el('ask-error').textContent = err.message;
  } finally {
    busy = false;
    updateAttachments();
    if (document.body.dataset.view === 'chat') input.focus();
  }
};
loadThreads()
  .then(draw)
  .catch((err) => {
    el('ask-error').textContent = err.message;
  });
