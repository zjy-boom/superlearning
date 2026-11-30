import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { openStudyHost } from '../server/study-host.js';
import { chatAnswer } from '../server/skills.js';

const model = {
  MODEL_NAME: 'demo',
  MODEL_BASE_URL: 'https://example.invalid',
  MODEL_API_KEY: 'demo',
};
test('folder edits, private imports and real skill calls survive reopening one workspace', async (t) => {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'skill-library-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const one = { dir: path.join(dir, 'one') };
  let first = await openStudyHost(one);
  const second = await openStudyHost({ dir: path.join(dir, 'two') });
  t.after(() => second.stop());
  t.after(() => first.stop());
  const shelf = first.skills();
  assert.equal(shelf.skills.filter((s) => s.source === 'Helson Stack 1.0.0').length, 8);
  const created = await first.changeSkills({ action: 'createFolder', name: '本周' });
  const folder = created.folders.find((f) => f.name === '本周');
  await first.changeSkills({ action: 'moveSkill', folderId: folder.id, skillId: 'checklist' });
  const imported = await first.changeSkills({
    action: 'importSkill',
    folderId: folder.id,
    markdown: '---\nname: 练习\ndescription: >\n  自己的练习\n---\n给我一题。',
  });
  const entry = imported.skills.find((s) => s.name === '练习');
  assert.equal(entry.description, '自己的练习');
  assert.equal(entry.body, undefined);
  await assert.rejects(first.chat({ skillId: entry.id, text: '开始' }), { status: 409 });
  assert.equal(first.chats().length, 0);
  assert.equal(
    second.skills().skills.some((s) => s.id === entry.id),
    false,
  );
  await assert.rejects(second.chat({ skillId: entry.id, text: '开始' }), { status: 404 });
  const selected = await first.chat({ skillId: 'checklist', text: '读书；复习' });
  assert.equal(selected.messages[1].text, '• 读书\n• 复习');
  assert.deepEqual(
    selected.messages[1].skillCalls.map((s) => s.id),
    ['checklist'],
  );
  const legacy = await first.chat({ id: selected.id, text: '统计字数：你好' });
  assert.equal(legacy.messages.at(-1).skillCalls[0].id, 'word-count');
  const plain = await first.chat({ id: selected.id, text: '你好' });
  assert.equal(plain.messages.at(-1).skillCalls, undefined);
  const guide = await first.chat({ skillId: 'hs', text: '想练习面试' });
  assert.match(guide.messages.at(-1).text, /hs-grill/);
  await first.changeSkills({ action: 'renameFolder', folderId: folder.id, name: '复习' });
  await first.stop();
  first = await openStudyHost(one);
  assert.ok(first.skills().folders.some((f) => f.id === folder.id && f.name === '复习'));
  assert.deepEqual(
    first.chats().find((c) => c.id === plain.id),
    plain,
  );
  const deleted = await first.changeSkills({ action: 'deleteFolder', folderId: folder.id });
  assert.equal(deleted.skills.find((s) => s.id === entry.id).folderId, null);
  assert.equal(deleted.skills.find((s) => s.id === 'checklist').folderId, null);
});

test('prompt skills use installed instructions and failed attempts never produce a provenance record', async (t) => {
  let messages;
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    messages = JSON.parse(options.body).messages;
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '你做的哪项改动最难验证？' } }] }),
    };
  });
  const request = {
    text: '给我提个面试问题',
    history: [],
    state: {},
    env: model,
    skillId: 'hs-grill',
  };
  const answer = await chatAnswer(request);
  assert.equal(answer.skillCalls[0].id, 'hs-grill');
  assert.match(messages[1].content, /每轮只问 1 题/);
  assert.equal(messages.at(-1).content, request.text);
  mock.mock.mockImplementation(async () => ({ ok: false }));
  await assert.rejects(chatAnswer(request), { status: 503 });
  await assert.rejects(chatAnswer({ ...request, skillId: 'hs-update' }), { status: 409 });
});
