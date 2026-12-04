import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';

async function fixture(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'projects-'));
  const hosts = [];
  t.after(async () => {
    await Promise.all(hosts.map((h) => h.stop()));
    await rm(dir, { recursive: true, force: true });
  });
  async function open(name = 'one') {
    const host = await openStudyHost({ dir: path.join(dir, name) });
    hosts.push(host);
    return host;
  }
  return { dir, open };
}
async function project(host, name) {
  const data = await host.changeProjects({ action: 'createProject', name });
  return data.projects.find((p) => p.name === name).id;
}
async function folder(host, projectId, name, parentId = null) {
  const data = await host.changeProjects({ action: 'createFolder', name, projectId, parentId });
  return data.folders.find(
    (f) => f.name === name && f.projectId === projectId && f.parentId === parentId,
  ).id;
}

test('renaming a saved chat preserves history, filing and the title on the next turn', async (t) => {
  const f = await fixture(t);
  let host = await f.open();
  const projectId = await project(host, '实习准备');
  const folderId = await folder(host, projectId, '第一章');
  const chat = await host.chat({ text: '整理成清单：练习', location: { projectId, folderId } });
  const rename = { action: 'renameChat', id: chat.id, name: '  面试练习  ' };
  const other = await f.open('other');
  await assert.rejects(other.changeProjects(rename), { status: 404 });
  for (const name of ['  ', '甲\n乙', '甲'.repeat(81)]) {
    await assert.rejects(host.changeProjects({ ...rename, name }), { status: 400 });
  }
  const next = await host.changeProjects(rename);
  assert.deepEqual(next.items[0], { ...next.items[0], title: '面试练习', projectId, folderId });
  assert.deepEqual(host.chats()[0], { ...chat, title: '面试练习' });
  await host.stop();
  host = await f.open();
  assert.equal(host.chats()[0].title, '面试练习');
  const reply = await host.chat({ id: chat.id, text: '统计字数：面试' });
  assert.equal(reply.title, '面试练习');
  assert.deepEqual(reply.messages.slice(0, chat.messages.length), chat.messages);
});

test('nested folder moves, lifts and project removal preserve course/chat history', async (t) => {
  const f = await fixture(t);
  let host = await f.open();
  const study = await project(host, '本学期');
  const exam = await project(host, '期末');
  const math = await folder(host, study, '数学');
  const practice = await folder(host, study, '习题', math);
  const chat = await host.chat({
    text: '统计字数：积分',
    location: { projectId: study, folderId: practice },
  });
  const lesson = await host.lessons.start({
    requestId: 'start',
    topic: '笔记',
    source: '积分是一种累积。',
    location: { projectId: study, folderId: math },
  });
  const backup = host.projects();
  await assert.rejects(
    host.changeProjects({
      action: 'moveFolder',
      folderId: math,
      projectId: study,
      parentId: practice,
    }),
    { status: 409 },
  );
  await assert.rejects(
    host.changeProjects({
      action: 'moveItem',
      kind: 'chat',
      id: chat.id,
      projectId: exam,
      folderId: practice,
    }),
    { status: 400 },
  );
  assert.deepEqual(host.projects(), backup);
  await host.changeProjects({
    action: 'moveFolder',
    folderId: math,
    projectId: exam,
    parentId: null,
  });
  await host.stop();
  host = await f.open();
  assert.ok(host.projects().items.every((item) => item.projectId === exam));
  const lifted = await host.changeProjects({ action: 'deleteFolder', folderId: math });
  assert.equal(lifted.folders.find((f) => f.id === practice).parentId, null);
  assert.equal(lifted.items.find((i) => i.id === lesson.id).folderId, null);
  assert.equal(lifted.items.find((i) => i.id === chat.id).folderId, practice);
  await host.changeProjects({ action: 'renameProject', projectId: exam, name: '考试' });
  await host.changeProjects({ action: 'renameFolder', folderId: practice, name: '例题' });
  const removed = await host.changeProjects({ action: 'deleteProject', projectId: exam });
  assert.ok(removed.items.every((item) => item.projectId === null && item.folderId === null));
  assert.equal(removed.folders.length, 0);
  assert.deepEqual(host.lessons.get(lesson.id), lesson);
  assert.deepEqual(host.chats(), [chat]);
});

test('old chats are initially unfiled; references are private and simultaneous moves serialize', async (t) => {
  const f = await fixture(t);
  const saved = {
    format: 1,
    pending: [],
    chats: [{ id: 'before', title: '旧对话', messages: [] }],
  };
  await mkdir(path.join(f.dir, 'one'));
  await writeFile(path.join(f.dir, 'one', 'state.json'), JSON.stringify(saved));
  const one = await f.open(),
    two = await f.open('two');
  const a = await project(one, 'A'),
    b = await project(one, 'B');
  const location = { projectId: a, folderId: null };
  assert.deepEqual(one.projects().items[0], {
    kind: 'chat',
    id: 'before',
    title: '旧对话',
    updatedAt: null,
    projectId: null,
    folderId: null,
  });
  await assert.rejects(two.chat({ text: '整理成清单：先读书', location }), { status: 404 });
  await assert.rejects(
    two.lessons.start({ topic: '练习', source: '写一句话。', requestId: 'invalidloc', location }),
    { status: 404 },
  );
  const unfiled = {
    kind: 'chat',
    id: 'before',
    projectId: null,
    folderId: null,
    action: 'moveItem',
  };
  await assert.rejects(two.changeProjects(unfiled), { status: 404 });
  assert.deepEqual(two.projects(), { projects: [], folders: [], items: [] });
  await Promise.all([
    one.changeProjects({ ...unfiled, projectId: a }),
    one.changeProjects({ ...unfiled, projectId: b }),
  ]);
  assert.equal(one.projects().items[0].projectId, b);
  assert.equal((await one.changeProjects(unfiled)).items[0].projectId, null);
});
