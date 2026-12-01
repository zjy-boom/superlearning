import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { openMemoryStore } from '../server/memory.js';

async function workspace(t) {
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'kanshan-memory-test-'));
  t.after(async () => {
    assert.equal(path.dirname(dir), root);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}
test('explicit facts survive restart with scoped recall and owner isolation', async (t) => {
  const dir = await workspace(t);
  let memory = await openMemoryStore({ dir });
  const pref = memory.apply({
    action: 'add',
    requestId: 'first',
    text: '讲新概念先举一个例子。',
    source: 'chat',
    sourceChatId: 'chat-1',
  }).item;
  const math = memory.apply({
    action: 'add',
    requestId: 'math',
    kind: 'progress',
    topic: '线代',
    text: '停在第三章的行列式',
  }).item;
  const tone = memory.apply({ action: 'add', requestId: 'tone', text: '提醒时只给一步。' }).item;
  memory = await openMemoryStore({ dir });
  assert.equal(memory.list().find((i) => i.id === pref.id).sourceChatId, 'chat-1');
  assert.deepEqual(
    memory.recall('讲讲物理力学', { purpose: 'lesson' }).map((i) => i.id),
    [pref.id],
  );
  assert.equal(memory.recall('线性代数学到哪里了')[0].id, math.id);
  assert.ok(memory.recall('我喜欢怎样学习').some((i) => i.id === pref.id));
  assert.deepEqual(
    memory.recall('新闻头条').map((i) => i.id),
    [],
  );
  assert.deepEqual(
    memory.recall('复习线性代数', { purpose: 'wake' }).map((i) => i.id),
    [math.id, tone.id],
  );
  assert.deepEqual(
    memory.recall('复习英语', { purpose: 'wake' }).map((i) => i.id),
    [tone.id],
  );
  const other = await openMemoryStore({ dir: await workspace(t) });
  assert.deepEqual(other.list(), []);
  assert.throws(
    () => other.apply({ action: 'forget', id: pref.id, revision: 1, requestId: 'try' }),
    { status: 404 },
  );
});
test('receipt replay preserves edits, forget and explicit relearning', async (t) => {
  const dir = await workspace(t);
  const m = await openMemoryStore({ dir });
  const add = {
    action: 'add',
    requestId: 'save-1',
    kind: 'preference',
    text: 'UniqueOriginalPreferenceForTest 慢一点讲',
  };
  const first = m.apply(add);
  assert.equal(first.item.revision, 1);
  assert.deepEqual(m.apply(add), { item: first.item, replayed: true });
  const duplicate = m.apply({ ...add, requestId: 'save-2', text: add.text + '。' });
  assert.equal(duplicate.item.id, first.item.id);
  assert.equal(m.list().length, 1);
  const edit = {
    action: 'update',
    requestId: 'edit-1',
    id: first.item.id,
    revision: 1,
    text: 'UniqueUpdatedPreferenceForTest 多举例子',
  };
  const edited = m.apply(edit).item;
  assert.equal(edited.revision, 2);
  assert.equal(m.apply(add).item.text, edited.text);
  assert.throws(() => m.apply({ ...edit, requestId: 'stale' }), { status: 409 });
  assert.throws(() => m.apply({ ...edit, text: '请求键对应了不同操作' }), { status: 409 });
  const forget = { action: 'forget', id: edited.id, revision: 2, requestId: 'forget-1' };
  assert.deepEqual(m.apply(forget), { item: null, replayed: false });
  const reopened = await openMemoryStore({ dir });
  for (const input of [add, edit, forget])
    assert.deepEqual(reopened.apply(input), { item: null, replayed: true });
  assert.deepEqual(reopened.list(), []);
  const raw = await readFile(path.join(dir, 'memory.sqlite'));
  assert.equal(raw.includes(Buffer.from('UniqueOriginalPreferenceForTest')), false);
  assert.equal(raw.includes(Buffer.from('UniqueUpdatedPreferenceForTest')), false);
  const restored = reopened.apply({ ...add, requestId: 'explicit-new-request' }).item;
  assert.notEqual(restored.id, edited.id);
  assert.equal(reopened.apply(forget).item, null);
  assert.equal(reopened.list().length, 1);
});
test('course progress replaces only its own topic and stale observers cannot overwrite it', async (t) => {
  const dir = await workspace(t);
  const a = await openMemoryStore({ dir }),
    b = await openMemoryStore({ dir });
  const input = {
    action: 'add',
    requestId: 'math',
    kind: 'progress',
    topic: '线代',
    text: '第三章',
  };
  const first = a.apply(input).item;
  b.apply({ ...input, requestId: 'bio', topic: '生物学' });
  const next = b.apply({
    ...input,
    requestId: 'math-next',
    topic: '线性代数',
    text: '第四章',
  }).item;
  assert.equal(next.id, first.id);
  assert.equal(next.revision, 2);
  assert.equal(a.list().length, 2);
  assert.equal(a.apply(input).item.text, '第四章');
  assert.throws(
    () =>
      a.apply({
        action: 'update',
        id: next.id,
        requestId: 'conflict',
        revision: first.revision,
        text: '旧页',
      }),
    { status: 409 },
  );
  assert.throws(() => a.apply({ ...input, requestId: 'missing', topic: '' }), { status: 400 });
  assert.throws(() => a.apply({ ...input, requestId: 'long', text: '字'.repeat(501) }), {
    status: 400,
  });
  assert.deepEqual(a.recall('讲解导数', { purpose: 'lesson' }), []);
  assert.deepEqual(a.recall('biology课', { limit: 0 }), []);
});
