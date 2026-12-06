import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openCourseDocuments } from '../server/course-documents.js';

const fixture = (name) => readFile(new URL('./fixtures/course-documents/' + name, import.meta.url));
async function workspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-ocr-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, docs: await openCourseDocuments({ dir }) };
}
test('a scanned page gets one stable, searchable transcription in its own workspace', async (t) => {
  const { dir, docs } = await workspace(t);
  const other = (await workspace(t)).docs;
  const bytes = await fixture('scanned-lesson.pdf');
  const { id } = await docs.add('学习.pdf', bytes);
  const isolated = await other.add('学习.pdf', bytes);
  assert.equal(id, isolated.id);
  assert.equal(docs.read(id, 1).text, '');
  const [a, b] = await Promise.all([docs.recognize(id, 1), docs.recognize(id, 1)]);
  assert.deepEqual(a, b);
  assert.match(a.text, /每次解决一个问题/);
  assert.match(a.text, /Practice makes progress/);
  for (const word of a.ocr.words) {
    assert.ok(a.text.slice(word.start, word.end).trim());
    assert.ok(
      word.x >= 0 &&
        word.y >= 0 &&
        word.x + word.w <= a.ocr.width &&
        word.y + word.h <= a.ocr.height,
    );
  }
  assert.equal(docs.search('解决', id)[0].index, 1);
  assert.equal(docs.read(id, 1).ocr, undefined, 'tool callers only receive text');
  assert.deepEqual(await (await openCourseDocuments({ dir })).recognize(id, 1), a);
  assert.equal(other.read(id, 1).text, '');
  docs.remove(id);
  await docs.add('学习.pdf', bytes);
  const inflight = docs.recognize(id, 1);
  docs.remove(id);
  await docs.add('学习.pdf', bytes);
  await assert.rejects(inflight, { status: 404 });
  assert.equal(docs.read(id, 1, { includeOcr: true }).ocr, undefined);
});
test('existing text, unknown pages and a scan without words are handled separately', async (t) => {
  const { docs } = await workspace(t);
  const native = await docs.add('课件.pdf', await fixture('recursion.pdf'));
  assert.deepEqual(await docs.recognize(native.id, 2), docs.read(native.id, 2));
  await assert.rejects(docs.recognize(native.id, 300), { status: 404 });
  const word = await docs.add('讲义.docx', await fixture('recursion.docx'));
  await assert.rejects(docs.recognize(word.id, 1), { status: 400 });
  const scan = await docs.add('图片.pdf', await fixture('image-only.pdf'));
  const blank = await docs.recognize(scan.id, 1);
  assert.equal(blank.text, '');
  assert.deepEqual(blank.ocr.words, []);
  assert.deepEqual(docs.read(scan.id, 1, { includeOcr: true }), blank);
});
