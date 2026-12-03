import { switchView } from './workspace.js';

const byId = (id) => document.getElementById(id);
const page = byId('skills-view');
page.innerHTML = `
  <div id="skill-library" class="sl-page">
    <header class="sl-head">
      <div class="sl-heading"><h1>我的技能</h1><span id="sl-overview"></span></div>
      <button type="button" class="sl-import" id="sl-import" disabled>＋ 导入技能</button>
      <input type="file" id="sl-file" accept=".md,text/markdown" hidden />
    </header>
    <div class="sl-layout">
      <label class="sl-search"><span aria-hidden="true">⌕</span><input type="search" id="sl-search" placeholder="搜索名称、用途或来源" aria-label="搜索技能" /></label>
      <div class="sl-filter-line">
        <nav class="sl-folders" id="sl-folders" aria-label="筛选技能文件夹"></nav>
        <button type="button" class="sl-link" id="sl-add" disabled>＋ 文件夹</button>
      </div>
      <form id="sl-editor" class="sl-editor" hidden></form>
      <p class="sl-status" id="sl-status" role="status"></p>
      <div class="sl-results-head"><span id="sl-location"></span><div id="sl-manage"></div></div>
      <ul id="sl-list" class="sl-list" aria-label="技能列表"></ul>
    </div>
  </div>`;
const library = byId('skill-library');
const ALL = '*';
let catalog = null;
let activeFolder = ALL;
let chosen = null;
let pending = false;
let expanded = null;
let filterFrame = 0;
let readVersion = 0;
let refreshing = false;
const rows = new Map();

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(text, className, click, label) {
  const node = element('button', className, text);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  node.addEventListener('click', click);
  return node;
}

function folderName(id) {
  if (id === ALL) return '全部技能';
  if (id === null) return '未归档';
  return catalog?.folders.find((f) => f.id === id)?.name || '未归档';
}

export function selectedSkillId() {
  return chosen?.id;
}
export function clearSkill() {
  chosen = null;
  showChoice();
}
function showChoice() {
  const holder = byId('skill-choice');
  if (!holder) return;
  holder.replaceChildren();
  holder.hidden = !chosen;
  if (!chosen) return;
  holder.append(
    element('span', '', '本次使用 · ' + chosen.name),
    button(
      '×',
      'sl-choice-clear',
      () => {
        clearSkill();
        byId('ask')?.focus();
      },
      '移除本次选择的技能',
    ),
  );
}

export function appendSkillTrace(holder, message) {
  if (message?.role !== 'assistant' || !message.skillCalls?.length) return;
  const trace = element('span', 'sl-trace');
  trace.append(element('span', 'sl-trace-label', '已调用'));
  for (const skill of message.skillCalls) {
    const name = element('span', 'sl-trace-name', skill.name);
    if (skill.source) name.title = skill.source;
    trace.append(name);
  }
  holder.append(trace);
}

function showMessage(text) {
  byId('sl-status').textContent = text || '';
}

async function request(change) {
  const response = await fetch(
    '/api/companion/skills',
    change
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(change),
        }
      : { cache: 'no-store' },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || '读取技能仓库失败，请重试。');
  }
  return response.json();
}

function setPending(value) {
  pending = value;
  library.setAttribute('aria-busy', String(value));
  page.querySelector('.sl-layout').inert = value;
  byId('sl-add').disabled = !catalog || value;
  byId('sl-import').disabled = !catalog || value;
}

async function mutate(change, message) {
  if (pending) return false;
  const oldIds = new Set(catalog.folders.map((f) => f.id));
  const previous = catalog;
  ++readVersion;
  refreshing = false;
  setPending(true);
  if (change.action === 'moveSkill') {
    catalog = {
      ...catalog,
      skills: catalog.skills.map((skill) =>
        skill.id === change.skillId ? { ...skill, folderId: change.folderId } : skill,
      ),
    };
    render(true);
  }
  showMessage('正在保存…');
  try {
    catalog = await request(change);
    if (change.action === 'createFolder') {
      activeFolder =
        catalog.folders.find((f) => !oldIds.has(f.id) && f.name === change.name)?.id ?? ALL;
      byId('sl-search').value = '';
    }
    if (change.action === 'deleteFolder') activeFolder = null;
    closeEditor();
    render(true);
    showMessage(message);
    return true;
  } catch (e) {
    if (catalog !== previous) {
      catalog = previous;
      render(true);
    }
    showMessage(e.message);
    return false;
  } finally {
    setPending(false);
  }
}

function closeEditor() {
  const form = byId('sl-editor');
  form.hidden = true;
  form.replaceChildren();
  form.onsubmit = null;
}

function editFolder(action) {
  const form = byId('sl-editor');
  form.replaceChildren();
  form.hidden = false;
  showMessage('');
  const deleting = action === 'deleteFolder';
  const renaming = action === 'renameFolder';
  let input;
  if (deleting) {
    form.append(
      element('p', '', '删除「' + folderName(activeFolder) + '」？其中的技能会移入未归档。'),
    );
  } else {
    const label = element('label', '', renaming ? '新的文件夹名称' : '文件夹名称');
    input = element('input');
    input.required = true;
    input.maxLength = 40;
    input.value = renaming ? folderName(activeFolder) : '';
    label.append(input);
    form.append(label);
  }
  const actions = element('div', 'sl-editor-actions');
  const submit = element(
    'button',
    deleting ? 'sl-danger' : 'sl-primary',
    deleting ? '删除文件夹' : renaming ? '保存名称' : '创建',
  );
  submit.type = 'submit';
  const cancel = button('取消', 'sl-plain', () => {
    closeEditor();
    byId('sl-add').focus();
  });
  actions.append(cancel, submit);
  form.append(actions);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const name = input?.value.trim();
    if (!deleting && !name) {
      input.setCustomValidity('请输入文件夹名称');
      input.reportValidity();
      input.setCustomValidity('');
      return;
    }
    const change = { action };
    if (renaming || deleting) change.folderId = activeFolder;
    if (!deleting) change.name = name;
    if (
      await mutate(
        change,
        deleting ? '文件夹已删除。' : renaming ? '名称已保存。' : '文件夹已创建。',
      )
    ) {
      page.querySelector('.sl-folders [aria-current="true"]')?.focus();
    }
  };
  (input || cancel).focus();
  input?.select();
}

function selectSkill(skill) {
  chosen = skill;
  document.dispatchEvent(new CustomEvent('kanshan:skill-picked', { detail: { id: skill.id } }));
  showChoice();
  byId('ask')?.focus();
}

function renderSkill(skill) {
  const item = element('li', 'sl-item');
  const enabled = skill.available && (!skill.requiresModel || catalog.model);
  const details = element('div', 'sl-detail');
  details.id = 'sl-detail-' + skill.id;
  details.hidden = true;
  const header = element('div', 'sl-row');
  const summary = button('', 'sl-summary', () => {
    const old = expanded;
    expanded = old === skill.id ? null : skill.id;
    if (old) updateDetail(old);
    if (expanded) updateDetail(expanded);
  });
  summary.id = 'sl-toggle-' + skill.id;
  summary.setAttribute('aria-expanded', 'false');
  summary.setAttribute('aria-controls', details.id);
  const caret = element('span', 'sl-caret', '›');
  caret.setAttribute('aria-hidden', 'true');
  summary.append(caret, element('span', 'sl-name', skill.name));
  if (skill.command) summary.append(element('code', 'sl-command', skill.command));
  header.append(summary);
  if (enabled) {
    header.append(button('使用', 'sl-use', () => selectSkill(skill), '使用技能 ' + skill.name));
  } else {
    header.append(element('span', 'sl-unavailable', skill.available ? '需模型' : '仅收录'));
  }
  item.append(header, details);
  return item;
}

function updateDetail(id) {
  const record = rows.get(id);
  if (!record) return;
  const { skill, item } = record;
  const details = item.querySelector('.sl-detail');
  const open = expanded === id;
  const summary = item.querySelector('.sl-summary');
  if (summary.getAttribute('aria-expanded') === String(open)) return;
  details.getAnimations().forEach((animation) => animation.cancel());
  summary.setAttribute('aria-expanded', String(open));
  details.inert = !open;
  if (!open && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    details.classList.add('sl-detail-leaving');
    const exit = details.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px)' }], {
      duration: 250,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards',
    });
    exit.onfinish = () => {
      if (expanded !== id) {
        details.hidden = true;
        details.classList.remove('sl-detail-leaving');
      }
      exit.cancel();
    };
    return;
  }
  details.classList.remove('sl-detail-leaving');
  details.hidden = !open;
  if (!open || details.childElementCount) return;
  details.append(element('p', 'sl-description', skill.description));
  const meta = element('div', 'sl-meta');
  meta.append(element('span', 'sl-source', '来源 · ' + skill.source));
  const label = element('label', 'sl-move');
  label.append(element('span', 'sr-only', '移动 ' + skill.name + ' 到文件夹'));
  const select = element('select');
  for (const folder of [{ id: null, name: '未归档' }, ...catalog.folders]) {
    const option = element('option', '', folder.name);
    option.value = folder.id ?? '';
    select.append(option);
  }
  select.value = skill.folderId ?? '';
  select.title = '所在文件夹 · ' + folderName(skill.folderId);
  select.addEventListener('change', async () => {
    const ok = await mutate(
      { action: 'moveSkill', skillId: skill.id, folderId: select.value || null },
      skill.name + ' 已移入' + folderName(select.value || null) + '。',
    );
    if (!ok) select.value = skill.folderId ?? '';
  });
  label.append(select);
  meta.append(label);
  details.append(meta);
}

function renderSkills() {
  if (!catalog) return;
  const query = byId('sl-search').value.trim().toLocaleLowerCase();
  const filtered = catalog.skills.filter(
    (skill) =>
      (activeFolder === ALL || (skill.folderId ?? null) === activeFolder) &&
      [skill.name, skill.id, skill.command, skill.description, skill.source].some(
        (v) => v && v.toLocaleLowerCase().includes(query),
      ),
  );
  const list = byId('sl-list');
  byId('sl-location').textContent = query
    ? '找到 ' + filtered.length + ' 项技能'
    : folderName(activeFolder);
  page.querySelector('.sl-results-head').hidden =
    !query && (activeFolder === ALL || activeFolder === null);
  const matches = new Set(filtered.map((skill) => skill.id));
  for (const [id, { item }] of rows) {
    const hidden = !matches.has(id);
    if (item.hidden !== hidden) item.hidden = hidden;
  }
  list.querySelector('.sl-empty')?.remove();
  if (!rows.size) {
    const entries = document.createDocumentFragment();
    for (const skill of catalog.skills) {
      const item = renderSkill(skill);
      item.hidden = !matches.has(skill.id);
      rows.set(skill.id, { item, skill });
      entries.append(item);
    }
    list.append(entries);
  }
  if (expanded) updateDetail(expanded);
  if (!filtered.length)
    list.append(
      element(
        'li',
        'sl-empty',
        query
          ? '此文件夹中没有匹配的技能。'
          : '这个文件夹还没有技能。你可以在「全部技能」中更改技能的所在文件夹。',
      ),
    );
}

function render(newCatalog = false) {
  if (!catalog) return;
  if (newCatalog) {
    rows.clear();
    byId('sl-list').replaceChildren();
  } else {
    for (const id of rows.keys()) {
      if (id !== expanded && !rows.get(id).item.querySelector('.sl-detail').hidden)
        updateDetail(id);
    }
  }
  if (
    activeFolder !== ALL &&
    activeFolder !== null &&
    !catalog.folders.some((f) => f.id === activeFolder)
  )
    activeFolder = ALL;
  byId('sl-overview').textContent = catalog.skills.length + ' 项';
  const manage = byId('sl-manage');
  manage.replaceChildren();
  if (activeFolder !== ALL && activeFolder !== null)
    manage.append(
      button('改名', 'sl-link', () => editFolder('renameFolder')),
      button('删除', 'sl-link', () => editFolder('deleteFolder')),
    );
  const nav = byId('sl-folders');
  nav.replaceChildren();
  for (const id of [ALL, null, ...catalog.folders.map((f) => f.id)]) {
    const count =
      id === ALL
        ? catalog.skills.length
        : catalog.skills.filter((s) => (s.folderId ?? null) === id).length;
    const tab = button('', 'sl-folder', () => {
      if (activeFolder === id) return;
      activeFolder = id;
      expanded = null;
      closeEditor();
      showMessage('');
      render();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        byId('sl-list').animate([{ opacity: 0.5 }, { opacity: 1 }], {
          duration: 180,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        });
      page.querySelector('.sl-folders [aria-current="true"]')?.focus();
    });
    tab.setAttribute('aria-current', String(id === activeFolder));
    tab.append(
      element('span', 'sl-folder-label', folderName(id)),
      element('span', 'sl-folder-count', String(count)),
    );
    nav.append(tab);
  }
  renderSkills();
}
async function refresh() {
  if (pending || refreshing) return;
  const version = ++readVersion;
  refreshing = true;
  if (!catalog) {
    byId('sl-list').classList.add('workspace-skeleton');
    showMessage('正在读取技能…');
  }
  try {
    const fresh = await request();
    if (version !== readVersion) return;
    if (JSON.stringify(catalog) !== JSON.stringify(fresh)) {
      catalog = fresh;
      render(true);
    }
    showMessage('');
  } catch (e) {
    if (version !== readVersion) return;
    showMessage(e.message);
    const retry = button('重试', 'sl-link', refresh);
    byId('sl-status').append(retry);
  } finally {
    if (version === readVersion) {
      refreshing = false;
      byId('sl-list').classList.remove('workspace-skeleton');
      setPending(false);
    }
  }
}

function openLibrary() {
  switchView('skills');
}
for (const id of ['open-skills', 'pick-skill']) byId(id)?.addEventListener('click', openLibrary);
// Refresh when reaching this view from either the sidebar or a restored route.
function onShown() {
  if (page.hidden) return;
  closeEditor();
  refresh();
}
document.addEventListener('kanshan:view-changed', (event) => {
  if (event.detail?.view === 'skills') onShown();
});
onShown();
byId('sl-add').onclick = () => editFolder('createFolder');
byId('sl-search').oninput = () => {
  showMessage('');
  if (!filterFrame)
    filterFrame = requestAnimationFrame(() => {
      filterFrame = 0;
      renderSkills();
    });
};
byId('sl-import').onclick = () => byId('sl-file').click();
byId('sl-file').onchange = async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 32 * 1024) {
    showMessage('文件超过 32 KB，请选择更小的 SKILL.md。');
    return;
  }
  try {
    const markdown = await file.text();
    if (
      await mutate(
        { action: 'importSkill', markdown, folderId: activeFolder === ALL ? null : activeFolder },
        '技能已导入。',
      )
    ) {
      byId('sl-search').value = '';
      renderSkills();
    }
  } catch {
    showMessage('无法读取文件，请重新选择。');
  }
};
