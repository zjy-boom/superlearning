import { switchView } from './workspace.js';
import { selectedSkillId, clearSkill, appendSkillTrace } from './skill-library.js';
import { makeResourceDraggable } from './project-drag.js';
const el = (id) => document.getElementById(id);
let chatLocation = location.hash === '#chat' ? (history.state?.chatLocation ?? null) : null;
let chatGeneration = 0;
let loadingThreads;
const input = el('ask');
let threads = [];
let selected = null;
let busy = false;
function study() {
  switchView('study');
}
document.querySelectorAll('.study-open').forEach((b) => b.addEventListener('click', study));
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.openStudy) study();
});
el('toggle-side').onclick = () =>
  el('toggle-side').setAttribute(
    'aria-expanded',
    String(document.body.classList.toggle('show-sidebar')),
  );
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
  selected = null;
  input.value = '';
  el('ask-error').textContent = '';
  draw();
  input.focus();
}
window.addEventListener('hashchange', () => {
  if (location.hash === '#chat') newChat(history.state?.chatLocation ?? null);
});
el('new-chat').onclick = () => newChat();
document.addEventListener('kanshan:hub-chat', (event) => {
  if (busy || !event.detail?.text?.trim()) {event.preventDefault();return;}
  newChat();
  input.value = event.detail.text;
  el('ask-form').requestSubmit();
});
document.addEventListener('kanshan:new-project-resource', (e) => {
  const { type, projectId, folderId } = e.detail;
  if (type === 'chat') newChat({ projectId, folderId });
});
function selectThread(id) {
  if (selected !== id) clearSkill();
  chatLocation = null;
  selected = id;
  chatGeneration++;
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
    const p = document.createElement('p');
    p.className = 'turn ' + m.role;
    p.textContent = m.text;
    if (m.role === 'assistant') appendSkillTrace(p, m);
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
  if (busy || !input.value.trim()) return;
  const text = input.value.trim();
  const skillId = selectedSkillId();
  if (
    !skillId &&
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
  try {
    const t = await api({
      id,
      text,
      ...(!id && chatLocation ? { location: chatLocation } : {}),
      ...(skillId ? { skillId } : {}),
    });
    threads = [t, ...threads.filter((x) => x.id !== t.id)];
    if (selected === id && chatGeneration === generation) {
      selected = t.id;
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
    el('ask-send').disabled = false;
    if (document.body.dataset.view === 'chat') input.focus();
  }
};
loadThreads()
  .then(draw)
  .catch((err) => {
    el('ask-error').textContent = err.message;
  });
