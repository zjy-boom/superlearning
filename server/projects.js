import { randomUUID } from 'node:crypto';

const fail = (status, message) => Object.assign(new Error(message), { status });
const emptyTree = () => ({ projects: [], folders: [], placements: {} });

function find(entries, id, label) {
  const found = entries.find((entry) => entry.id === id);
  if (!found) throw fail(404, label + '不存在。');
  return found;
}

function nameFor(value) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 80 ||
    /[\x00-\x1f]/.test(value)
  )
    throw fail(400, '名称须为 1 至 80 字的单行文字。');
  return value.trim();
}

function uniqueName(peers, name, self) {
  if (peers.some((p) => p.id !== self && p.name === name))
    throw fail(409, '这个位置已有相同的名称。');
}

function siblings(tree, projectId, parentId) {
  return tree.folders.filter((f) => f.projectId === projectId && f.parentId === parentId);
}

function projectDestination(tree, projectId, folderId) {
  find(tree.projects, projectId, '项目');
  if (folderId == null) return projectId;
  const folder = find(tree.folders, folderId, '文件夹');
  if (folder.projectId !== projectId) throw fail(400, '请选择当前项目中的文件夹。');
  return folderId;
}

// Placements reference the immediate container. Moving a folder retains the
// contents' identities and never copies chat messages or lesson branches.
export function placeItem(state, kind, id, location) {
  if (
    !location ||
    typeof location !== 'object' ||
    Array.isArray(location) ||
    !Object.hasOwn(location, 'projectId')
  )
    throw fail(400, '请选择项目或未归档。');
  const tree = (state.projectTree ??= emptyTree());
  const key = kind + ':' + id;
  if (location.projectId === null && location.folderId == null) {
    delete tree.placements[key];
    return;
  }
  tree.placements[key] = projectDestination(tree, location.projectId, location.folderId);
}

export function listProjects(state) {
  const tree = state.projectTree ?? emptyTree();
  const folders = new Map(tree.folders.map((f) => [f.id, f]));
  function summary(kind, row) {
    const container = tree.placements[kind + ':' + row.id] ?? null;
    const folder = folders.get(container);
    return {
      id: row.id,
      kind,
      title: row.title,
      updatedAt: row.updatedAt ?? null,
      projectId: folder?.projectId ?? container,
      folderId: folder?.id ?? null,
    };
  }
  const items = [
    ...(state.chats || []).map((row) => summary('chat', row)),
    ...(state.lessons || []).map((row) => summary('lesson', row)),
    ...(state.notebooks || []).map((row) => summary('notebook', row)),
  ];
  items.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return {
    projects: structuredClone(tree.projects),
    folders: structuredClone(tree.folders),
    items,
  };
}

export function editProjects(state, data) {
  const tree = (state.projectTree ??= emptyTree());
  switch (data.action) {
    case 'createProject': {
      const name = nameFor(data.name);
      uniqueName(tree.projects, name);
      tree.projects.push({ id: randomUUID(), name });
      return;
    }
    case 'renameProject': {
      const project = find(tree.projects, data.projectId, '项目');
      const name = nameFor(data.name);
      uniqueName(tree.projects, name, project.id);
      project.name = name;
      return;
    }
    case 'renameChat': {
      const chat = find(state.chats || [], data.id, '对话');
      chat.title = nameFor(data.name);
      return;
    }
    case 'deleteProject': {
      const project = find(tree.projects, data.projectId, '项目');
      const containers = new Set([
        project.id,
        ...tree.folders.filter((f) => f.projectId === project.id).map((f) => f.id),
      ]);
      for (const [key, container] of Object.entries(tree.placements))
        if (containers.has(container)) delete tree.placements[key];
      tree.projects = tree.projects.filter((p) => p.id !== project.id);
      tree.folders = tree.folders.filter((f) => f.projectId !== project.id);
      return;
    }
    case 'createFolder': {
      const parentId = data.parentId ?? null;
      projectDestination(tree, data.projectId, parentId);
      const name = nameFor(data.name);
      uniqueName(siblings(tree, data.projectId, parentId), name);
      tree.folders.push({ id: randomUUID(), name, projectId: data.projectId, parentId });
      return;
    }
    case 'renameFolder': {
      const folder = find(tree.folders, data.folderId, '文件夹');
      const name = nameFor(data.name);
      uniqueName(siblings(tree, folder.projectId, folder.parentId), name, folder.id);
      folder.name = name;
      return;
    }
    case 'deleteFolder': {
      const folder = find(tree.folders, data.folderId, '文件夹');
      const parent = folder.parentId ?? folder.projectId;
      // Reject a conflicting lift instead of silently renaming either sibling.
      const peers = siblings(tree, folder.projectId, folder.parentId).filter(
        (f) => f.id !== folder.id,
      );
      for (const child of tree.folders.filter((f) => f.parentId === folder.id)) {
        if (peers.some((f) => f.name === child.name))
          throw fail(409, '上一级已有同名子文件夹，请先重命名再移除。');
        child.parentId = folder.parentId;
      }
      for (const [key, container] of Object.entries(tree.placements))
        if (container === folder.id) tree.placements[key] = parent;
      tree.folders = tree.folders.filter((f) => f.id !== folder.id);
      return;
    }
    case 'moveFolder': {
      const folder = find(tree.folders, data.folderId, '文件夹');
      const parentId = data.parentId ?? null;
      projectDestination(tree, data.projectId, parentId);
      const byId = new Map(tree.folders.map((f) => [f.id, f]));
      for (let ancestor = byId.get(parentId); ancestor; ancestor = byId.get(ancestor.parentId))
        if (ancestor.id === folder.id) throw fail(409, '不能移入文件夹自身或它的子文件夹。');
      uniqueName(siblings(tree, data.projectId, parentId), folder.name, folder.id);
      folder.parentId = parentId;
      if (folder.projectId !== data.projectId) {
        const queue = [folder];
        for (const entry of queue) {
          entry.projectId = data.projectId;
          queue.push(...tree.folders.filter((f) => f.parentId === entry.id));
        }
      }
      return;
    }
    case 'moveItem': {
      if (!['chat', 'lesson', 'notebook'].includes(data.kind))
        throw fail(400, '请选择工作区内容。');
      const resources = { chat: state.chats, lesson: state.lessons, notebook: state.notebooks };
      find(resources[data.kind] || [], data.id, '内容');
      placeItem(state, data.kind, data.id, data);
      return;
    }
    default:
      throw fail(400, '未知的项目操作。');
  }
}
