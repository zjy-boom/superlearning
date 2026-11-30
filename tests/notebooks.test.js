import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';
import { createServer } from '../server/index.js';

async function workspace(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'notebooks-'));
  const hosts = [];
  t.after(async () => {
    await Promise.all(hosts.map((host) => host.stop()));
    await rm(dir, { recursive: true, force: true });
  });
  return async (user = 'one') => {
    const host = await openStudyHost({ dir: path.join(dir, user) });
    hosts.push(host);
    return host;
  };
}

const input = {
  action: 'create',
  requestId: 'import-one',
  title: '面试基础',
  sourceUrl: 'obsidian://open?vault=school&file=net%2FDNS',
  sections: [
    { title: '解析', text: '**DNS** 负责将域名转换为 IP 地址。浏览器缓存可以复用之前的结果。' },
    { title: '缓存', text: 'TTL 是资源记录可以被缓存的时间。' },
  ],
};

test('imports only submitted sections, derives practice from their actual source, and files the notebook', async (t) => {
  const open = await workspace(t);
  const host = await open();
  const project = (await host.changeProjects({ action: 'createProject', name: '实习准备' }))
    .projects[0].id;
  const body = { ...input, location: { projectId: project, folderId: null } };
  const [first, duplicate] = await Promise.all([
    host.changeNotebook(body),
    host.changeNotebook(body),
  ]);
  assert.equal(first.id, duplicate.id);
  assert.equal(first.sections[0].quiz.answer, 'DNS');
  assert.match(first.sections[0].quiz.prompt, /____ 负责将域名/);
  assert.ok(first.sections[0].cards.length >= 2);
  assert.equal(first.sections[1].quiz.answer, 'TTL');
  assert.equal(first.sourceUrl, input.sourceUrl);
  assert.ok(!Object.hasOwn(first, 'receipts'));
  assert.equal(host.notebooks().notebooks.length, 1);
  assert.ok(!Object.hasOwn(host.notebooks().notebooks[0], 'sections'));
  assert.equal(host.projects().items.find((i) => i.kind === 'notebook').projectId, project);
  await assert.rejects(host.changeNotebook({ ...body, title: 'different' }), { status: 409 });
  const unrelated = await open('two');
  assert.equal(unrelated.notebooks().notebooks.length, 0);
  assert.throws(() => unrelated.notebook(first.id), { status: 404 });
  await assert.rejects(unrelated.changeNotebook({ ...body, requestId: 'new' }), { status: 404 });
  assert.equal(unrelated.notebooks().notebooks.length, 0);
  await host.changeProjects({ action: 'deleteProject', projectId: project });
  assert.equal(host.projects().items.find((i) => i.kind === 'notebook').projectId, null);
  assert.equal(host.notebook(first.id).title, input.title);
});

test('persists the precise reading activity, answers, skips and self-ratings without scoring a visit', async (t) => {
  const open = await workspace(t);
  const host = await open();
  const book = await host.changeNotebook(input);
  const section = book.sections[0];
  const change = (action, requestId, extra = {}) =>
    host.changeNotebook({ action, requestId, id: book.id, sectionId: section.id, ...extra });
  await change('visit', 'read', { activity: 'read' });
  assert.equal(host.notebook(book.id).sections[0].attempts.length, 0);
  const wrong = await change('answer', 'wrong', { answer: 'IP' });
  assert.equal(wrong.sections[0].attempts[0].outcome, 'retry');
  await Promise.all([
    change('answer', 'answer-1', { answer: 'dNs' }),
    change('answer', 'answer-1', { answer: 'dNs' }),
  ]);
  await assert.rejects(change('answer', 'answer-1', { answer: 'other' }), { status: 409 });
  await change('skip', 'later');
  await change('rate', 'review', { cardId: section.cards[0].id, rating: 'again' });
  await change('rate', 'known', { cardId: section.cards[1].id, rating: 'known' });
  await assert.rejects(change('rate', 'bad', { cardId: '__proto__', rating: 'again' }), {
    status: 400,
  });
  const restored = (await open()).notebook(book.id);
  assert.deepEqual(
    restored.sections[0].attempts.map((x) => x.outcome),
    ['retry', 'correct', 'skipped'],
  );
  assert.deepEqual(restored.cursor, { sectionId: section.id, activity: 'cards' });
  assert.equal(restored.sections[0].ratings[section.cards[0].id], 'again');
  assert.equal(restored.sections[0].ratings[section.cards[1].id], 'known');
  assert.deepEqual(restored.sections[1].attempts, []);
});

test('notebook endpoint enforces local origin and restricts Obsidian links and material size', async (t) => {
  const host = await (await workspace(t))();
  const server = createServer({}, host);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const url = base + '/api/companion/notebooks';
  const post = (data, origin = base) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify(data),
    });
  assert.equal((await post(input, 'https://elsewhere.example')).status, 403);
  for (const sourceUrl of [
    'javascript:alert(1)',
    'obsidian://new?vault=X&file=doc&overwrite=true',
    'obsidian://open?path=C:/local/path',
    'obsidian://open?vault=X&file=X&x-success=https://external.example',
  ]) {
    assert.equal((await post({ ...input, sourceUrl })).status, 400);
  }
  assert.equal((await post({ ...input, sections: [] })).status, 400);
  assert.deepEqual(await (await fetch(url)).json(), { notebooks: [] });
  const created = await post({ ...input, sections: [{ title: '上', text: '甲'.repeat(54000) }] });
  assert.equal(created.status, 201);
  const book = await created.json();
  assert.equal((await (await fetch(url + '?id=' + book.id)).json()).id, book.id);
  const tooLong = await post({
    ...input,
    requestId: 'oversize',
    sections: [
      { title: '一', text: '甲'.repeat(55000) },
      { title: '二', text: '乙'.repeat(6000) },
    ],
  });
  assert.equal(tooLong.status, 413);
  assert.equal((await (await fetch(url)).json()).notebooks.length, 1);
});
