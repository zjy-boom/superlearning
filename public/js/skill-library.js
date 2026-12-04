import { switchView } from './workspace.js';

const byId = (id) => document.getElementById(id);
const page = byId('skills-view');
page.innerHTML = `
  <div id="skill-library" class="sl-page">
    <header class="sl-head">
      <h1>学习工具</h1>
      <button type="button" class="sl-plain" id="sl-back" hidden>返回对话</button>
    </header>
    <div class="sl-layout">
      <div class="sl-switcher" role="group" aria-label="工具类型">
        <button type="button" data-kind="usable" aria-pressed="true">对话工具</button>
        <button type="button" data-kind="reference" aria-pressed="false">参考目录</button>
      </div>
      <div class="sl-toolbar">
        <label class="sl-search"><i aria-hidden="true"></i><input type="search" id="sl-search" placeholder="搜索工具" aria-label="搜索工具或用途" /></label>
        <label class="sl-folder-select"><select id="sl-folders" aria-label="按文件夹筛选"><option value="*">全部文件夹</option></select></label>
        <button type="button" class="sl-plain" id="sl-organize" aria-expanded="false" aria-controls="sl-organizer">管理</button>
      </div>
      <div id="sl-organizer" hidden>
        <button type="button" class="sl-link" id="sl-import" disabled>导入 SKILL.md</button>
        <button type="button" class="sl-link" id="sl-add" disabled>新建文件夹</button>
        <span id="sl-manage"></span>
        <input type="file" id="sl-file" accept=".md,text/markdown" hidden />
      </div>
      <form id="sl-editor" class="sl-editor" hidden></form>
      <p class="sl-status" id="sl-status" role="status"></p>
      <p id="sl-guide" hidden>这些工具需要本机开发环境，可在这里查阅用途和来源。</p>
      <ul id="sl-list" class="sl-list" aria-label="学习工具"></ul>
    </div>
  </div>`;
const library = byId('skill-library');
const ALL = '*';
let catalog = null;
let activeFolder = ALL;
let kind = 'usable';
let chatReturn = null;
let chosen = null;
let pending = false;
let expanded = null;
let filterFrame = 0;
let readVersion = 0;
let refreshing = false;
const rows = new Map();

// Display the task first. The original registry name, command and source stay in the detail.
const taskLabels = {
  checklist: ['整理成清单', '把一段复习计划拆成逐项清单。'],
  'word-count': ['统计字数', '数一数草稿里有多少个非空白字符。'],
  'first-sentence': ['提取首句', '从粘贴的段落中取出第一句话。'],
  hs: ['规划求职准备', '说说想练什么，找到适合的求职工具。'],
  'hs-grill': ['练一轮模拟面试', '围绕自己的项目练习回答和追问。'],
  'product-management': ['梳理产品需求', '把一个点子拆成用户、功能和优先级。'],
  'hs-xray': ['读懂开源项目', '梳理代码结构和模块之间的关系。'],
  'hs-state': ['梳理程序状态', '追踪状态变化，理解改动会影响哪里。'],
  'hs-story': ['讲清我的项目贡献', '从项目经历中挑出能讲清楚的细节。'],
  'hs-resume': ['打磨求职简历', '对照岗位需求调整简历中的经历。'],
  'hs-pr': ['准备开源贡献', '从挑选问题到整理一次代码提交。'],
  'hs-update': ['检查本机工具环境', '查看 Helson Stack 的版本与更新。'],
};
const taskName = (skill) => taskLabels[skill.id]?.[0] || skill.name;
const purpose = (skill) => taskLabels[skill.id]?.[1] || skill.description;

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
  if (id === ALL) return '全部文件夹';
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
    element('span', '', '本次使用 · ' + taskName(chosen)),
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
    const name = element('span', 'sl-trace-name', taskName(skill));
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
    throw new Error(error.error || '未能读取学习工具，请重试。');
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
      byId('sl-folders').focus();
    }
  };
  (input || cancel).focus();
  input?.select();
}

function setOrganizing(open) {
  byId('sl-organize').setAttribute('aria-expanded', String(open));
  byId('sl-organizer').hidden = !open;
  if (!open) closeEditor();
}

function chooseKind(next) {
  kind = next;
  if (expanded) {
    const old = expanded;
    expanded = null;
    updateDetail(old);
  }
  for (const tab of page.querySelectorAll('[data-kind]')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.kind === kind));
  }
  showMessage('');
  renderSkills();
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
  const name = taskName(skill);
  const header = element('div', 'sl-row');
  header.append(element('h2', 'sl-name', name), element('p', 'sl-purpose', purpose(skill)));
  const actions = element('div', 'sl-actions');
  if (enabled) {
    const use = button('在对话中用', 'sl-use', () => selectSkill(skill), '在对话中使用' + name);
    const arrow = element('span', '', '↗');
    arrow.setAttribute('aria-hidden', 'true');
    use.append(arrow);
    actions.append(use);
  } else if (skill.available) {
    actions.append(element('span', 'sl-unavailable', '需连接模型'));
  }
  const details = element('div', 'sl-detail');
  details.id = 'sl-detail-' + skill.id;
  details.hidden = true;
  const summary = button('查看说明', 'sl-summary', () => {
    const old = expanded;
    expanded = old === skill.id ? null : skill.id;
    if (old) updateDetail(old);
    if (expanded) updateDetail(expanded);
  });
  summary.id = 'sl-toggle-' + skill.id;
  summary.setAttribute('aria-expanded', 'false');
  summary.setAttribute('aria-controls', details.id);
  summary.setAttribute('aria-label', '查看' + name + '的说明');
  actions.append(summary);
  item.append(header, actions, details);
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
  summary.textContent = open ? '收起说明' : '查看说明';
  summary.setAttribute('aria-label', (open ? '收起' : '查看') + taskName(skill) + '的说明');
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
  if (skill.name !== taskName(skill)) details.append(element('strong', 'sl-original', skill.name));
  if (skill.description !== purpose(skill))
    details.append(element('p', 'sl-description', skill.description));
  const meta = element('div', 'sl-meta');
  const source = element('small', 'sl-source', skill.source);
  if (skill.command) source.append(' · ', element('code', 'sl-command', skill.command));
  meta.append(source);
  const label = element('label', 'sl-move');
  label.append(element('span', '', '归档到'));
  const select = element('select');
  select.setAttribute('aria-label', '移动 ' + taskName(skill) + ' 到文件夹');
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
  const inFolder = catalog.skills.filter(
    (skill) =>
      (activeFolder === ALL || (skill.folderId ?? null) === activeFolder) &&
      [
        taskName(skill),
        purpose(skill),
        skill.name,
        skill.id,
        skill.command,
        skill.description,
        skill.source,
      ].some((v) => v && v.toLocaleLowerCase().includes(query)),
  );
  const isCurrentKind = (skill) => Boolean(skill.available) === (kind === 'usable');
  const filtered = inFolder.filter(isCurrentKind);
  const list = byId('sl-list');
  byId('sl-guide').hidden = kind !== 'reference' || !filtered.length;
  const matches = new Set(filtered.map((skill) => skill.id));
  for (const [id, { item }] of rows) {
    const hidden = !matches.has(id);
    if (item.hidden !== hidden) item.hidden = hidden;
  }
  list.querySelector('.sl-empty')?.remove();
  if (!rows.size) {
    const entries = document.createDocumentFragment();
    const ordered = [...catalog.skills].sort(
      (a, b) =>
        Number(Boolean(a.requiresModel && !catalog.model)) -
        Number(Boolean(b.requiresModel && !catalog.model)),
    );
    for (const skill of ordered) {
      const item = renderSkill(skill);
      item.hidden = !matches.has(skill.id);
      rows.set(skill.id, { item, skill });
      entries.append(item);
    }
    list.append(entries);
  }
  if (expanded) updateDetail(expanded);
  if (!filtered.length) {
    const empty = element('li', 'sl-empty', query ? '没有找到匹配的工具。' : '这里还没有工具。');
    if (inFolder.length) {
      const other = kind === 'usable' ? 'reference' : 'usable';
      empty.append(
        button(other === 'usable' ? '查看对话工具' : '查看参考目录', 'sl-link', () =>
          chooseKind(other),
        ),
      );
    }
    list.append(empty);
  }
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
  const manage = byId('sl-manage');
  manage.replaceChildren();
  if (activeFolder !== ALL && activeFolder !== null)
    manage.append(
      button('重命名文件夹', 'sl-link', () => editFolder('renameFolder')),
      button('删除文件夹', 'sl-link', () => editFolder('deleteFolder')),
    );
  const nav = byId('sl-folders');
  nav.replaceChildren();
  for (const id of [ALL, null, ...catalog.folders.map((f) => f.id)]) {
    const option = element('option', '', folderName(id));
    option.value = id ?? '';
    nav.append(option);
  }
  nav.value = activeFolder ?? '';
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

function openLibrary(event) {
  chatReturn = event.currentTarget.id === 'pick-skill' ? location.hash || '#chat' : null;
  byId('sl-back').hidden = !chatReturn;
  if (chatReturn) {
    activeFolder = ALL;
    byId('sl-search').value = '';
    setOrganizing(false);
    chooseKind('usable');
    byId('sl-folders').value = ALL;
    if (catalog) render();
  }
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
document.addEventListener('kanshan:model-changed', refresh);
byId('sl-back').onclick = () => {
  switchView('chat', chatReturn || '#chat');
  byId('ask')?.focus();
};
byId('sl-organize').onclick = () => setOrganizing(byId('sl-organizer').hidden);
for (const tab of page.querySelectorAll('[data-kind]')) {
  tab.onclick = () => chooseKind(tab.dataset.kind);
}
byId('sl-folders').onchange = (event) => {
  activeFolder = event.target.value || null;
  expanded = null;
  closeEditor();
  showMessage('');
  render();
};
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
      chooseKind('usable');
      showMessage('工具已导入。');
    }
  } catch {
    showMessage('无法读取文件，请重新选择。');
  }
};
