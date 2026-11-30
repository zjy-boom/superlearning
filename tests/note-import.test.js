import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdownNote, isObsidianNoteLink } from '../public/js/note-import.js';

test('Markdown import removes private front matter and preserves headings inside fenced code', () => {
  const note = parseMarkdownNote(
    '\uFEFF---\r\nprivate: diary\r\n---\r\n# 笔记\n## 甲\nA\n~~~\n# code\n~~~\n## 乙\nB',
    '课程.md',
  );
  assert.equal(note.title, '课程');
  assert.deepEqual(
    note.sections.map((s) => s.title),
    ['甲', '乙'],
  );
  assert.equal(note.sections[0].text, 'A\n~~~\n# code\n~~~');
  assert.equal(note.sections[1].sourceHeading, '乙');
  assert.ok(!JSON.stringify(note).includes('diary'));
});
test('outline-only headings, plain text, blank input, and Setext documents can be previewed', () => {
  assert.deepEqual(
    parseMarkdownNote('## A\n## B').sections.map((s) => s.text),
    ['A', 'B'],
  );
  assert.deepEqual(
    parseMarkdownNote('# A\n# B').sections.map((s) => s.title),
    ['A', 'B'],
  );
  assert.equal(parseMarkdownNote(' plain text ').sections[0].text, 'plain text');
  assert.equal(parseMarkdownNote(' \n ').sections.length, 0);
  assert.equal(parseMarkdownNote('Doc\n=====\nSection\n-----\nbody').sections[0].title, 'Section');
});
test('source handoff only allows opening a note in a named vault', () => {
  assert.ok(isObsidianNoteLink('obsidian://open?vault=学习&file=网络%2FDNS%23缓存'));
  for (const url of [
    'obsidian://new?vault=x&file=y',
    'https://example.com/',
    'obsidian://open?path=secret',
    'obsidian://open?vault=a&file=b&x-success=other',
    'obsidian://open/path?vault=a&file=b',
  ])
    assert.equal(isObsidianNoteLink(url), false);
});
