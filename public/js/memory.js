import { switchView } from './workspace.js';

const byId = (id) => document.getElementById(id);
const list = byId('memory-list');
const editor = byId('memory-editor');
const kind = byId('memory-kind');
const topic = byId('memory-topic');
const content = byId('memory-text');
const status = byId('memory-status');
const add = byId('add-memory');
const endpoint = '/api/companion/memory';
let items = [];
let editing = null;
let confirming = null;
let pending = false;
let retry = null;
let loadVersion = 0;
let loaded = false;
const rows = new Map();
const exits = new Map();
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
reduced.addEventListener('change', () => {
  if (reduced.matches)
    list.getAnimations({ subtree: true }).forEach((animation) => animation.finish());
});
const motion = { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
const empty = document.createElement('li');
empty.className = 'course-muted';
empty.textContent =
  '还没有学习记忆。可以在这里添加，也可以在对话里告诉同桌「请记住，讲概念时先举个例子」。';

function button(label, click) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'course-button';
  control.textContent = label;
  control.addEventListener('click', click);
  return control;
}

function updateRow(row, item) {
  const meta = document.createElement('small');
  meta.textContent = [
    item.kind === 'progress' ? '学习进度' : '学习偏好',
    item.topic,
    item.source === 'reflection'
      ? '来自学习复盘'
      : item.source === 'chat'
        ? '来自对话'
        : '手动记录',
  ]
    .filter(Boolean)
    .join(' · ');
  const text = document.createElement('p');
  text.textContent = item.text;
  const actions = document.createElement('div');
  actions.className = 'memory-actions';
  if (confirming === item.id) {
    const question = document.createElement('span');
    question.textContent = '忘记这条记忆？';
    actions.append(
      question,
      button('确认忘记', () =>
        mutate({
          action: 'forget',
          id: item.id,
          revision: item.revision,
        }),
      ),
      button('取消', () => {
        confirming = null;
        retry = null;
        render();
        rows.get(item.id)?.node.querySelector('button')?.focus();
      }),
    );
  } else {
    actions.append(
      button('编辑', () => openEditor(item)),
      button('忘记', () => {
        closeEditor();
        confirming = item.id;
        render();
        rows.get(item.id)?.node.querySelector('button')?.focus();
      }),
    );
  }
  row.replaceChildren(meta, text, actions);
}

function render() {
  const animate = loaded && !reduced.matches && !byId('memory-view').hidden;
  const desired = new Set(items.map((item) => item.id));
  // Batch reads on either side of the DOM update. The grid is laid out once;
  // surviving rows visually settle using a transform and keep their DOM/focus.
  const positions = animate
    ? new Map([...rows].map(([id, row]) => [id, row.node.offsetTop]))
    : new Map();
  if (items.length) empty.remove();
  for (const [id, { node }] of rows) {
    if (desired.has(id)) continue;
    rows.delete(id);
    if (!animate) {
      node.remove();
      continue;
    }
    node.inert = true;
    node.setAttribute('aria-hidden', 'true');
    node.classList.add('memory-leaving');
    node.style.top = positions.get(id) + 'px';
    list.append(node);
    const exit = node.animate(
      [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px)' }],
      motion,
    );
    exits.set(id, { node, exit });
    exit.onfinish = () => {
      node.remove();
      exits.delete(id);
    };
  }
  let cursor = list.firstElementChild;
  for (const item of items) {
    const leaving = exits.get(item.id);
    if (leaving) {
      leaving.exit.cancel();
      exits.delete(item.id);
      leaving.node.classList.remove('memory-leaving');
      leaving.node.style.removeProperty('top');
      leaving.node.removeAttribute('aria-hidden');
      leaving.node.inert = false;
      rows.set(item.id, { node: leaving.node });
    }
    const row = rows.get(item.id) || { node: document.createElement('li') };
    const stamp = JSON.stringify([item, confirming === item.id]);
    if (row.stamp !== stamp) {
      updateRow(row.node, item);
      row.stamp = stamp;
    }
    rows.set(item.id, row);
    if (cursor !== row.node) list.insertBefore(row.node, cursor);
    cursor = row.node.nextElementSibling;
  }
  if (!items.length && !empty.isConnected) list.prepend(empty);
  if (animate) {
    const next = [...rows].map(([id, row]) => [
      row.node,
      positions.has(id) ? positions.get(id) - row.node.offsetTop : null,
    ]);
    for (const [node, shift] of next) {
      if (shift === null)
        node.animate(
          [
            { opacity: 0, transform: 'translateY(3px)' },
            { opacity: 1, transform: 'none' },
          ],
          motion,
        );
      else if (shift)
        node.animate([{ transform: 'translateY(' + shift + 'px)' }, { transform: 'none' }], motion);
    }
  }
  lock(pending);
}

function lock(value) {
  add.disabled = value;
  for (const field of editor.elements) field.disabled = value;
  for (const control of list.querySelectorAll('button')) control.disabled = value;
}

function updateTopic() {
  topic.required = kind.value === 'progress';
  byId('memory-topic-label').textContent = topic.required ? '主题（必填）' : '主题（选填）';
}

function openEditor(item = null) {
  editing = item;
  confirming = null;
  retry = null;
  status.textContent = '';
  byId('memory-editor-heading').textContent = item ? '编辑记忆' : '添加记忆';
  kind.value = item?.kind ?? 'preference';
  topic.value = item?.topic ?? '';
  content.value = item?.text ?? '';
  updateTopic();
  editor.hidden = false;
  render();
  content.focus();
}

function closeEditor() {
  editing = null;
  retry = null;
  editor.reset();
  editor.hidden = true;
}

async function request(body) {
  const response = await fetch(
    endpoint,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' },
  );
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || '暂时无法读取学习记忆。');
    error.status = response.status;
    throw error;
  }
  return data.items;
}

async function refresh() {
  const version = ++loadVersion;
  if (!loaded) {
    list.setAttribute('aria-busy', 'true');
    status.textContent = '正在读取记忆…';
  }
  try {
    const fresh = await request();
    if (version !== loadVersion) return false;
    if (!loaded || JSON.stringify(items) !== JSON.stringify(fresh)) {
      items = fresh;
      render();
    }
    loaded = true;
    status.textContent = '';
    return true;
  } catch (error) {
    if (version === loadVersion) status.textContent = error.message;
    return false;
  } finally {
    if (version === loadVersion) list.removeAttribute('aria-busy');
  }
}

async function mutate(body) {
  if (pending) return;
  pending = true;
  ++loadVersion;
  list.removeAttribute('aria-busy');
  const key = JSON.stringify(body);
  const oldItems = items;
  if (retry?.key !== key) retry = { key, requestId: crypto.randomUUID() };
  if (body.action === 'forget') items = items.filter((item) => item.id !== body.id);
  else if (body.action === 'update')
    items = items.map((item) => (item.id === body.id ? { ...item, ...body } : item));
  else items = [{ ...body, id: retry.requestId, source: 'manual' }, ...items];
  render();
  status.textContent = '正在保存…';
  try {
    const saved = await request({ ...body, requestId: retry.requestId });
    if (body.action === 'add') {
      const confirmed = saved.find(
        (item) =>
          !oldItems.some((old) => old.id === item.id) &&
          item.text === body.text &&
          item.kind === body.kind &&
          (item.topic || '') === body.topic,
      );
      if (confirmed && rows.has(retry.requestId)) {
        rows.set(confirmed.id, rows.get(retry.requestId));
        rows.delete(retry.requestId);
      }
    }
    items = saved;
    loaded = true;
    confirming = null;
    closeEditor();
    render();
    status.textContent = body.action === 'forget' ? '已忘记这条记忆。' : '已保存记忆。';
  } catch (error) {
    items = oldItems;
    render();
    if (error.status === 409 || error.status === 404) {
      if (!(await refresh())) return;
      const current = items.find((item) => item.id === body.id);
      confirming = null;
      retry = null;
      if (current && body.action === 'update') {
        editing = current;
        status.textContent = '这条记忆已在别处更新。下面显示最新内容，请核对后再保存你的修改。';
      } else if (current) {
        status.textContent = '这条记忆已在别处更新。请核对最新内容，再决定是否忘记。';
      } else if (body.id) {
        closeEditor();
        status.textContent = '这条记忆已经被移除。';
      } else {
        status.textContent = error.message;
      }
      render();
    } else {
      status.textContent = error.message || '保存失败，请重试。';
    }
  } finally {
    pending = false;
    lock(false);
  }
}

byId('open-memory').addEventListener('click', () => switchView('memory'));
add.addEventListener('click', () => openEditor());
kind.addEventListener('change', updateTopic);
byId('cancel-memory').addEventListener('click', () => {
  closeEditor();
  status.textContent = '';
  add.focus();
});
editor.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!content.value.trim() || (topic.required && !topic.value.trim())) {
    status.textContent = '请填好内容和必填主题。';
    return;
  }
  mutate({
    ...(editing
      ? { action: 'update', id: editing.id, revision: editing.revision }
      : { action: 'add' }),
    kind: kind.value,
    topic: topic.value.trim(),
    text: content.value.trim(),
  });
});
document.addEventListener('kanshan:view-changed', ({ detail }) => {
  if (detail.view === 'memory' && !pending) {
    if (confirming) {
      confirming = null;
      render();
    }
    refresh();
  }
});
