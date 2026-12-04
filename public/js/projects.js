import { makeResourceDraggable, makeResourceDropTarget } from './project-drag.js';
import { renameButton, setupRenameDialog } from './resource-rename.js';

const sidebar = document.getElementById('project-sidebar');
const page = document.getElementById('projects-view');
const dispatch = (event, detail) =>
  document.dispatchEvent(new CustomEvent('kanshan:' + event, { detail }));

const data = { projects: [], folders: [], items: [] };
const expanded = new Set();
const unfiledKey = 'unfiled';
const resourceNames = { chat: '对话', lesson: '课堂', notebook: '笔记本' };
let scope = 'all';
let projectId = null;
let folderId = null;
let editor = null;
let loaded = false;
let saving = false;
let revision = 0;
let message = '';
let isError = false;
const locationKey = 'kanshan.project.location';

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}
function button(label, fn, className = '', title = '') {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) b.setAttribute('aria-label', title);
  b.addEventListener('click', fn);
  return b;
}
function icon(type, isOpen = false) {
  const n = el('span', 'proj-icon proj-i-' + type);
  n.setAttribute('aria-hidden', 'true');
  if (type === 'tray' || type === 'folder' || type === 'project') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('focusable', 'false');
    const outline = document.createElementNS(ns, 'path');
    if (type === 'tray') {
      outline.setAttribute(
        'd',
        isOpen
          ? 'M6 8V3.5h8V8 M8.5 6h3 M4.5 8l-2 4v3.3c0 .7.6 1.2 1.2 1.2h12.6c.6 0 1.2-.5 1.2-1.2V12l-2-4 M2.5 12h4.2l1.4 2h3.8l1.4-2h4.2'
          : 'M2.5 11.5 5.3 5h9.4l2.8 6.5v3.8c0 .7-.5 1.2-1.2 1.2H3.7c-.7 0-1.2-.5-1.2-1.2z M2.5 11.5h4.2l1.4 2h3.8l1.4-2h4.2',
      );
    } else {
      outline.setAttribute(
        'd',
        isOpen
          ? 'M2.3 14.8V5.4c0-.8.6-1.4 1.4-1.4h3.8l1.9 2H15c.8 0 1.4.6 1.4 1.4v.4 M2.6 15.2l2.2-5.4c.2-.5.7-.8 1.2-.8h11.3c.6 0 1 .6.8 1.1l-2.2 5.4c-.2.5-.7.8-1.2.8H3.9c-.8 0-1.3-.4-1.6-1.1'
          : 'M2.5 5.4c0-.8.6-1.4 1.4-1.4h3.6l2 2h6.6c.8 0 1.4.6 1.4 1.4V15c0 .8-.6 1.4-1.4 1.4H3.9c-.8 0-1.4-.6-1.4-1.4z',
      );
    }
    svg.append(outline);
    n.append(svg);
  }
  return n;
}
function byId(rows, id) {
  return rows.find((row) => row.id === id);
}
function folderPath(id) {
  const list = [];
  for (
    let folder = byId(data.folders, id);
    folder && !list.includes(folder);
    folder = byId(data.folders, folder.parentId)
  )
    list.unshift(folder);
  return list;
}
function pathText(pid, fid) {
  return [byId(data.projects, pid)?.name || '未归档', ...folderPath(fid).map((f) => f.name)].join(
    ' / ',
  );
}
function resetLocation(nextProject, nextFolder, unfiled) {
  projectId = nextProject;
  folderId = nextFolder;
  scope = nextProject ? 'project' : unfiled ? 'unfiled' : 'all';
  for (const id of [projectId, ...folderPath(folderId).map((f) => f.id)]) if (id) expanded.add(id);
  if (unfiled) expanded.add(unfiledKey);
  try {
    sessionStorage.setItem(
      locationKey,
      JSON.stringify({ projectId, folderId, unfiled: scope === 'unfiled' }),
    );
  } catch {
    // Browsers can disable session storage; navigation still works in memory.
  }
}
function open(nextProject = null, nextFolder = null, unfiled = false, operation = null) {
  if (saving) return;
  resetLocation(nextProject, nextFolder, unfiled);
  editor = operation;
  message = '';
  isError = false;
  dispatch('open-projects');
  draw();
  if (operation) focusEditor();
}
function focusEditor() {
  page
    .querySelector(
      '.proj-editor input:not([type=hidden]), .proj-editor select, .proj-editor button',
    )
    ?.focus();
}
function edit(action, record = null) {
  editor = { action, record };
  message = '';
  isError = false;
  drawPage();
  focusEditor();
}
function cancelEditor() {
  editor = null;
  message = '';
  isError = false;
  drawPage();
  page.querySelector('.proj-title')?.focus();
}
async function request(body) {
  const response = await fetch(
    '/api/companion/projects',
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' },
  );
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || '项目暂时无法读取。');
  return json;
}
function setData(next) {
  Object.assign(data, next);
  let saved = { projectId, folderId, unfiled: scope === 'unfiled' };
  if (!loaded) {
    try {
      saved = JSON.parse(sessionStorage.getItem(locationKey)) || saved;
    } catch {}
  }
  const project = byId(data.projects, saved.projectId);
  const folder = byId(data.folders, saved.folderId);
  resetLocation(
    project?.id || null,
    project && folder?.projectId === project.id ? folder.id : null,
    !saved.projectId && saved.unfiled === true,
  );
  revealItem(activeResource());
  loaded = true;
}
async function refresh() {
  if (saving) return;
  const version = ++revision;
  try {
    const next = await request();
    if (version !== revision) return;
    if (!loaded || JSON.stringify(next) !== JSON.stringify(data) || isError) {
      setData(next);
      if (isError && !editor) {
        message = '';
        isError = false;
      }
      draw();
    }
  } catch (error) {
    if (version === revision) {
      message = error.message;
      isError = true;
      draw();
    }
  }
}
async function save(body) {
  if (saving) return;
  const prev = body.action === 'createProject' ? data.projects : data.folders;
  const parent = folderId ? byId(data.folders, folderId)?.parentId : null;
  saving = true;
  ++revision;
  page.querySelectorAll('input,select,button').forEach((control) => (control.disabled = true));
  try {
    const next = await request(body);
    setData(next);
    if (body.action === 'createProject' || body.action === 'createFolder') {
      const list = body.action === 'createProject' ? data.projects : data.folders;
      const created = list.find(
        (r) =>
          r.name === body.name &&
          !byId(prev, r.id) &&
          (body.action === 'createProject' ||
            (r.projectId === body.projectId && r.parentId === body.parentId)),
      );
      if (created)
        resetLocation(
          created.projectId || created.id,
          created.projectId ? created.id : null,
          false,
        );
    } else if (body.action === 'moveItem') {
      resetLocation(body.projectId, body.folderId, !body.projectId);
      if (page.hidden) dispatch('open-projects');
    } else if (body.action === 'moveFolder') resetLocation(body.projectId, body.folderId, false);
    else if (body.action === 'deleteFolder') resetLocation(projectId, parent, false);
    editor = null;
    isError = false;
    message =
      body.action === 'moveItem' ? '已移至「' + pathText(projectId, folderId) + '」' : '已保存';
    dispatch('project-organized', { action: body.action });
  } catch (error) {
    if (page.hidden) dispatch('open-projects');
    message = error.message;
    isError = true;
  } finally {
    saving = false;
    draw();
    if (isError) focusEditor();
    else if (!page.hidden) page.querySelector('.proj-title')?.focus();
  }
}

function openItem(item) {
  dispatch('open-resource', { type: item.kind, id: item.id });
}
setupRenameDialog(async (body) => {
  if (saving) throw new Error('正在保存上一项更改，请稍后再试。');
  saving = true;
  ++revision;
  try {
    const next = await request(body);
    setData(next);
    draw();
    if (body.action === 'renameChat') dispatch('chat-renamed', { id: body.id, title: body.name });
  } finally {
    saving = false;
    // A chat may have finished or a notebook may have changed during the save.
    refresh();
  }
});
function activeResource() {
  const params = new URLSearchParams(location.hash.slice(1));
  for (const kind of Object.keys(resourceNames)) {
    const id = params.get(kind);
    if (id) return data.items.find((item) => item.kind === kind && item.id === id);
  }
}
function revealItem(item) {
  if (!item) return;
  expanded.add(item.projectId || unfiledKey);
  for (const folder of folderPath(item.folderId)) expanded.add(folder.id);
}
function treeLeaf(item, tier, active) {
  const row = el('div', 'proj-tree-row proj-leaf');
  row.style.setProperty('--depth', Math.min(tier, 5));
  const launch = button('', () => openItem(item), 'proj-tree-item');
  launch.title = item.title;
  launch.append(icon(item.kind), el('span', 'proj-cut', item.title));
  if (active?.kind === item.kind && active.id === item.id)
    launch.setAttribute('aria-current', 'page');
  makeResourceDraggable(launch, item.kind, item.id);
  row.append(launch);
  if (item.kind === 'chat') row.append(renameButton('chat', item.id, item.title));
  return row;
}
function dropInto(element, targetProject, targetFolder) {
  makeResourceDropTarget(element, ({ kind, id }) => {
    if (saving) return;
    const source = data.items.find((item) => item.kind === kind && item.id === id);
    if (source && source.projectId === targetProject && source.folderId === targetFolder) {
      open(targetProject, targetFolder, !targetProject);
      return;
    }
    save({ action: 'moveItem', kind, id, projectId: targetProject, folderId: targetFolder });
  });
}
function treeRow(record, tier, kind, active) {
  const isUnfiled = kind === 'tray';
  const pid = isUnfiled ? null : kind === 'project' ? record.id : record.projectId;
  const fid = kind === 'folder' ? record.id : null;
  const container = el('div', 'proj-tree-node');
  const row = el('div', 'proj-tree-row');
  row.style.setProperty('--depth', Math.min(tier, 5));
  const children = data.folders.filter((f) => f.projectId === pid && f.parentId === fid);
  const items = data.items.filter((item) => item.projectId === pid && item.folderId === fid);
  const hasChildren = children.length > 0 || items.length > 0;
  const openNow = hasChildren && expanded.has(record.id);
  const contents = el('div', 'proj-tree-children');
  contents.id = 'proj-children-' + record.id;
  if (hasChildren) {
    const expand = button(
      '',
      () => {
        if (openNow) expanded.delete(record.id);
        else expanded.add(record.id);
        const next = treeRow(record, tier, kind, activeResource());
        container.replaceWith(next);
        next.querySelector('.proj-disclose').focus({ preventScroll: true });
      },
      'proj-disclose',
      (openNow ? '收起' : '展开') + ' ' + record.name,
    );
    expand.dataset.expander = record.id;
    expand.title = expand.getAttribute('aria-label');
    expand.setAttribute('aria-expanded', String(openNow));
    expand.setAttribute('aria-controls', contents.id);
    expand.append(icon(kind, openNow));
    row.append(expand);
  }
  const select = button('', () => open(pid, fid, isUnfiled), 'proj-tree-item');
  select.title = record.name;
  if (!hasChildren) select.append(icon(kind));
  select.append(el('span', 'proj-cut', record.name));
  if (isUnfiled && loaded) {
    const count = el('small', 'proj-side-count', String(items.length));
    count.setAttribute('aria-hidden', 'true');
    select.title = '未归档 · ' + items.length + ' 项';
    select.append(count);
  }
  if (
    !page.hidden &&
    scope === (isUnfiled ? 'unfiled' : 'project') &&
    projectId === pid &&
    folderId === fid
  )
    select.setAttribute('aria-current', 'page');
  row.append(select);
  if (!isUnfiled) row.append(renameButton(kind, record.id, record.name));
  dropInto(row, pid, fid);
  container.append(row);
  if (hasChildren) {
    contents.hidden = !openNow;
    if (openNow) {
      for (const f of children) contents.append(treeRow(f, tier + 1, 'folder', active));
      for (const item of items) contents.append(treeLeaf(item, tier + 1, active));
    }
    container.append(contents);
  }
  return container;
}
function drawSidebar() {
  const scrollTop = sidebar.querySelector('.proj-tree')?.scrollTop || 0;
  const header = el('div', 'proj-side-head');
  const title = button('项目', () => open(), 'proj-side-title', '查看全部项目');
  const add = button(
    '＋',
    () => open(null, null, false, { action: 'createProject' }),
    'proj-side-add',
    '新建项目',
  );
  header.append(title, add);
  const tree = el('div', 'proj-tree');
  const active = activeResource();
  for (const p of data.projects) tree.append(treeRow(p, 0, 'project', active));
  tree.append(treeRow({ id: unfiledKey, name: '未归档' }, 0, 'tray', active));
  sidebar.replaceChildren(header, tree);
  tree.scrollTop = scrollTop;
}

const actionNames = {
  createProject: '新建项目',
  createFolder: '新建文件夹',
  renameProject: '重命名项目',
  renameFolder: '重命名文件夹',
  deleteProject: '移除项目',
  deleteFolder: '移除文件夹',
  moveItem: '移动内容',
  moveFolder: '移动文件夹',
  collect: '收录已有内容',
};
function locationSelect(record, movingFolder) {
  const select = el('select');
  select.required = true;
  function option(label, pid, fid) {
    const op = el('option', '', label);
    op.value = JSON.stringify([pid, fid]);
    op.selected =
      record.projectId === pid && (movingFolder ? record.parentId : record.folderId) === fid;
    if (op.selected) op.textContent += '（当前位置）';
    select.append(op);
  }
  if (!movingFolder) option('未归档', null, null);
  for (const p of data.projects) {
    option(p.name, p.id, null);
    for (const f of data.folders.filter((f) => f.projectId === p.id)) {
      const path = folderPath(f.id);
      if (movingFolder && path.some((s) => s.id === record.id)) continue;
      option([p.name, ...path.map((s) => s.name)].join(' / '), p.id, f.id);
    }
  }
  return select;
}
function editorBox() {
  const { action, record } = editor;
  const form = el('form', 'proj-editor');
  const title = el('strong', '', actionNames[action]);
  form.append(title);
  let input, payload;
  const addInput = (labelText, field) => {
    const label = el('label', '', labelText);
    field.id = 'proj-edit-input';
    label.htmlFor = field.id;
    form.append(label, field);
    return field;
  };
  if (['createProject', 'createFolder', 'renameProject', 'renameFolder'].includes(action)) {
    input = addInput('名称', el('input'));
    input.required = true;
    input.maxLength = 80;
    input.placeholder = action.endsWith('Project') ? '例如，高等数学' : '例如，第一章';
    input.value = record?.name || '';
    payload = () => ({
      action,
      name: input.value.trim(),
      ...(action === 'createFolder' ? { projectId, parentId: folderId } : {}),
      ...(action === 'renameProject' ? { projectId: record.id } : {}),
      ...(action === 'renameFolder' ? { folderId: record.id } : {}),
    });
  } else if (action === 'collect') {
    input = addInput('选择要收录的内容', el('select'));
    input.required = true;
    for (const item of data.items) {
      if (item.projectId === projectId && item.folderId === folderId) continue;
      const opt = el(
        'option',
        '',
        resourceNames[item.kind] +
          ' · ' +
          item.title +
          '（' +
          pathText(item.projectId, item.folderId) +
          '）',
      );
      opt.value = JSON.stringify([item.kind, item.id]);
      input.append(opt);
    }
    if (!input.options.length) form.append(el('p', '', '没有其他可收录的内容。'));
    payload = () => {
      const [kind, id] = JSON.parse(input.value);
      return { action: 'moveItem', kind, id, projectId, folderId };
    };
  } else if (action === 'moveFolder' || action === 'moveItem') {
    input = addInput(
      '将「' + (record.title || record.name) + '」移到',
      locationSelect(record, action === 'moveFolder'),
    );
    payload = () => {
      const [pid, fid] = JSON.parse(input.value);
      return action === 'moveFolder'
        ? { action, folderId: record.id, projectId: pid, parentId: fid }
        : { action, kind: record.kind, id: record.id, projectId: pid, folderId: fid };
    };
  } else {
    form.append(
      el(
        'p',
        '',
        action === 'deleteProject'
          ? '移除「' + record.name + '」及其文件夹。课堂和对话将保存在未归档。'
          : '移除「' + record.name + '」。其中的文件夹和内容会移到上一级。',
      ),
    );
    payload = () =>
      action === 'deleteProject'
        ? { action, projectId: record.id }
        : { action, folderId: record.id };
  }
  const actions = el('div', 'proj-form-actions');
  const submit = el(
    'button',
    action.startsWith('delete') ? 'proj-danger' : 'proj-primary',
    action === 'collect' ? '收录' : action.startsWith('delete') ? '确认移除' : '保存',
  );
  submit.type = 'submit';
  if (action === 'moveItem' || action === 'moveFolder') {
    const original = JSON.stringify([
      record.projectId,
      action === 'moveFolder' ? record.parentId : record.folderId,
    ]);
    const update = () => {
      submit.disabled = !input.value || input.value === original;
    };
    input.addEventListener('change', update);
    update();
    if (action === 'moveItem' && data.projects.length === 0)
      form.append(el('p', '', '在左侧「项目」旁点 ＋，即可创建第一个项目。'));
  } else if (input?.tagName === 'SELECT' && !input.options.length) submit.disabled = true;
  actions.append(submit, button('取消', cancelEditor, 'proj-secondary'));
  form.append(actions);
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!submit.disabled) save(payload());
  };
  form.onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelEditor();
    }
  };
  return form;
}
function newResource(type) {
  dispatch('new-project-resource', { type, projectId, folderId });
}
function itemRow(record, kind) {
  const row = el('div', 'proj-row');
  const title = record.name || record.title;
  const launch = button(
    '',
    () =>
      kind === 'project'
        ? open(record.id)
        : kind === 'folder'
          ? open(projectId, record.id)
          : dispatch('open-resource', { type: kind, id: record.id }),
    'proj-launch',
    title,
  );
  launch.append(icon(kind), el('span', 'proj-cut', title));
  if (resourceNames[kind]) makeResourceDraggable(launch, kind, record.id);
  else
    dropInto(row, kind === 'project' ? record.id : projectId, kind === 'folder' ? record.id : null);
  row.append(launch);
  const label = resourceNames[kind] || (kind === 'folder' ? '文件夹' : '项目');
  row.append(el('small', 'proj-kind', label));
  if (['chat', 'project', 'folder'].includes(kind))
    row.append(renameButton(kind, record.id, title));
  if (resourceNames[kind])
    row.append(
      button('移动', () => edit('moveItem', record), 'proj-row-action', '移动「' + title + '」'),
    );
  else row.append(el('span', 'proj-arr', '›'));
  return row;
}
function drawPage() {
  const root = el('div', 'proj-page');
  const project = byId(data.projects, projectId),
    folder = byId(data.folders, folderId);
  if (scope !== 'all') {
    const crumb = el('nav', 'proj-crumb');
    crumb.setAttribute('aria-label', '项目位置');
    crumb.append(button('全部项目', () => open()));
    if (project) crumb.append(button(project.name, () => open(project.id)));
    for (const f of folderPath(folderId)) crumb.append(button(f.name, () => open(projectId, f.id)));
    root.append(crumb);
  }
  const name =
    scope === 'all' ? '项目' : scope === 'unfiled' ? '未归档' : folder?.name || project?.name || '';
  const head = el('div', 'proj-heading');
  const h = el('h1', 'proj-title', name);
  h.tabIndex = -1;
  head.append(h);
  if (scope === 'all')
    head.append(button('＋ 新建项目', () => edit('createProject'), 'proj-primary'));
  if (scope === 'project')
    head.append(button('＋ 新建文件夹', () => edit('createFolder'), 'proj-secondary'));
  root.append(head);
  if (scope === 'project') {
    const toolbar = el('div', 'proj-tools');
    toolbar.append(
      button('新对话', () => newResource('chat')),
      button('新课堂', () => newResource('lesson')),
      button('新笔记本', () => newResource('notebook')),
      button('收录内容', () => edit('collect')),
    );
    const options = el('details', 'proj-more'),
      summary = el('summary', '', '整理');
    options.append(summary);
    const target = folder || project;
    options.append(button('重命名', () => edit(folder ? 'renameFolder' : 'renameProject', target)));
    if (folder) options.append(button('移动文件夹', () => edit('moveFolder', folder)));
    options.append(button('移除', () => edit(folder ? 'deleteFolder' : 'deleteProject', target)));
    toolbar.append(options);
    root.append(toolbar);
  }
  if (editor) root.append(editorBox());
  const status = el('p', 'proj-status' + (isError ? ' proj-err' : ''), message);
  status.setAttribute('role', 'status');
  if (message) root.append(status);
  if (!loaded) {
    root.append(
      isError
        ? button('重新加载', refresh, 'proj-secondary')
        : el('p', 'proj-empty', '正在读取项目…'),
    );
    page.replaceChildren(root);
    return;
  }
  const list = el('div', 'proj-contents');
  if (scope === 'all') {
    for (const p of data.projects) list.append(itemRow(p, 'project'));
    if (!list.childElementCount)
      list.append(el('p', 'proj-empty', '新建项目后，可以把同一科目的课堂和对话放在一起。'));
    const unfiled = button('', () => open(null, null, true), 'proj-row proj-open-unfiled');
    unfiled.append(
      icon('tray'),
      el('span', '', '未归档'),
      el('small', 'proj-count', String(data.items.filter((i) => !i.projectId).length)),
    );
    list.append(unfiled);
  } else {
    if (scope === 'project')
      for (const f of data.folders.filter(
        (f) => f.projectId === projectId && f.parentId === folderId,
      ))
        list.append(itemRow(f, 'folder'));
    for (const i of data.items.filter((i) => i.projectId === projectId && i.folderId === folderId))
      list.append(itemRow(i, i.kind));
    if (!list.childElementCount)
      list.append(
        el(
          'p',
          'proj-empty',
          scope === 'unfiled'
            ? '暂时没有未归档的课堂或对话。'
            : '这里还没有内容。可以直接开课、开始对话，或收录已有内容。',
        ),
      );
  }
  root.append(list);
  page.replaceChildren(root);
}
function draw() {
  drawSidebar();
  drawPage();
}
document.addEventListener('kanshan:view-changed', (e) => {
  revealItem(activeResource());
  drawSidebar();
  if (e.detail?.view === 'projects') refresh();
});
document.addEventListener('kanshan:resources-changed', refresh);
document.addEventListener('kanshan:file-resource', async (e) => {
  const route = location.hash;
  await refresh();
  if (route !== location.hash) return;
  const record = data.items.find((i) => i.id === e.detail?.id && i.kind === e.detail?.kind);
  if (record)
    open(record.projectId, record.folderId, !record.projectId, { action: 'moveItem', record });
  else {
    const fault = isError ? message : '未能读取这条内容，请重新加载后再试。';
    open();
    message = fault;
    isError = true;
    drawPage();
  }
});
draw();
refresh();
