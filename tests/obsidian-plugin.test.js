import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { inflateRawSync } from 'node:zlib';

const folder = 'kanshan-folder-sync';
const downloads = new URL('../public/downloads/', import.meta.url);
const source = readFileSync(new URL(folder + '/main.js', downloads), 'utf8');

class TFolder {
  constructor(path, children = []) {
    this.path = path;
    this.children = children;
  }
}

function file(path, text, mtime = 100) {
  return { path, text, stat: { mtime, size: Buffer.byteLength(text) } };
}

function harness() {
  const root = new TFolder('学习');
  const folders = new Map([
    [root.path, root],
    ['学习/配置', new TFolder('学习/配置')],
  ]);
  const lookup = new Map();
  const reads = [];
  const writes = [];
  const mirrors = new Map();
  let nextSeq = 1;
  let saved = null;
  let dropAck = false;
  let online = true;
  let revoked = false;
  const app = {
    vault: {
      configDir: '学习/配置',
      getFolderByPath: (p) => folders.get(p),
      getFileByPath: (p) => lookup.get(p),
      async read(value) {
        reads.push(value.path);
        return value.text;
      },
    },
    workspace: { onLayoutReady() {} },
    loadLocalStorage: () => structuredClone(saved),
    saveLocalStorage: (_, state) => {
      saved = structuredClone(state);
    },
  };
  async function requestUrl({ url, headers, body }) {
    if (!online) throw Error('offline');
    assert.equal(new URL(url).origin, 'https://study.example');
    const data = body ? JSON.parse(body) : null;
    if (url.endsWith('/pair')) {
      assert.deepEqual(data, { code: 'PAIR', folder: '学习' });
      return { status: 200, json: { token: 'dedicated-test-token', nextSeq: 1 } };
    }
    assert.equal(headers.Authorization, 'Bearer dedicated-test-token');
    if (revoked) return { status: 401 };
    if (data) {
      assert.equal(data.seq, nextSeq++);
      writes.push(data);
      if (data.op === 'delete') mirrors.delete(data.path);
      else mirrors.set(data.path, data.markdown);
      if (dropAck) {
        dropAck = false;
        throw Error('connection closed after commit');
      }
    }
    return { status: 200, json: { nextSeq } };
  }
  class Plugin {
    addSettingTab() {}
  }
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    require: () => ({ Plugin, PluginSettingTab: class {}, TFolder, requestUrl }),
    URL,
    crypto: webcrypto,
    TextEncoder,
    window: { clearTimeout() {} },
  });
  const start = () => {
    const plugin = new module.exports();
    plugin.app = app;
    plugin.onload();
    return plugin;
  };
  return {
    start,
    root,
    reads,
    writes,
    mirrors,
    lookup,
    folders,
    add(item, parent = root) {
      parent.children.push(item);
      lookup.set(item.path, item);
      return item;
    },
    dropNextAck() {
      dropAck = true;
    },
    offline() {
      online = false;
    },
    online() {
      online = true;
    },
    revoke() {
      revoked = true;
    },
    saved: () => saved,
  };
}

test('native plugin scopes reads, strips YAML, and distinguishes baseline from real edits', async () => {
  const h = harness();
  const plugin = h.start();
  const sub = new TFolder('学习/教材');
  h.root.children.push(sub, h.folders.get('学习/配置'));
  const a = h.add(
    file('学习/教材/第一课.md', '\uFEFF---\r\nsecret: never-send\r\n---\r\n正文'),
    sub,
  );
  h.add(file('学习/.private.md', 'hidden'));
  h.add(file('学习/配置/密码.md', 'settings'), h.folders.get('学习/配置'));
  h.add(file('学习/图片.png', 'binary'));
  h.add(file('学习之外/秘密.md', 'outside'));
  h.add(file('学习/临时.md', '---\nsecret: unclosed'));
  await assert.rejects(plugin.pair('https://study.example', 'PAIR', '/'));
  await plugin.pair('https://study.example', 'PAIR', '学习');
  await plugin.sync();
  assert.deepEqual(h.reads.sort(), ['学习/临时.md', '学习/教材/第一课.md']);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.writes[0], {
    seq: 1,
    op: 'upsert',
    path: '教材/第一课.md',
    markdown: '正文',
    mtime: 100,
    baseline: true,
  });
  await plugin.sync();
  assert.equal(h.writes.length, 1);
  a.text = '修订后正文';
  a.stat = { size: Buffer.byteLength(a.text), mtime: Date.now() + 100 };
  h.add(file('学习/练习.markdown', '新题', Date.now() + 100));
  await plugin.sync();
  assert.deepEqual(
    h.writes.slice(1).map((row) => row.baseline),
    [false, false],
  );
  assert.equal(h.mirrors.get('教材/第一课.md'), '修订后正文');
  assert.equal(h.mirrors.get('练习.markdown'), '新题');
  const count = h.writes.length;
  h.revoke();
  await plugin.sync();
  assert.equal(h.saved().paused, true);
  assert.equal(h.writes.length, count);
});

test('restart recovers a lost acknowledgement; a file moved out while offline is removed without reading it', async () => {
  const h = harness();
  const plugin = h.start();
  const a = h.add(file('学习/草稿.md', 'synthetic-marker'));
  await plugin.pair('https://study.example', 'PAIR', '学习');
  h.dropNextAck();
  await plugin.sync();
  assert.equal(h.mirrors.size, 1);
  assert.ok(h.saved().pending);
  assert.ok(!JSON.stringify(h.saved()).includes(a.text));
  h.offline();
  h.lookup.delete(a.path);
  a.path = '私人/草稿.md';
  h.root.children = [];
  plugin.onunload();
  const resumed = h.start();
  await resumed.sync();
  assert.ok(h.saved().pending);
  h.online();
  await resumed.sync();
  assert.equal(h.mirrors.size, 0);
  assert.deepEqual(
    h.writes.map((row) => row.op),
    ['upsert', 'delete'],
  );
  assert.deepEqual(h.reads, ['学习/草稿.md']);
  assert.equal(h.saved().pending, null);
});

test('a restart detects a replacement with identical file stats without repeatedly reading idle notes', async () => {
  const h = harness();
  const plugin = h.start();
  const a = h.add(file('学习/课程.md', 'old'));
  await plugin.pair('https://study.example', 'PAIR', '学习');
  await plugin.sync();
  await plugin.sync();
  assert.deepEqual(h.reads, ['学习/课程.md']);
  a.text = 'new';
  plugin.onunload();
  const resumed = h.start();
  await resumed.sync();
  await resumed.sync();
  assert.equal(h.reads.length, 2);
  assert.equal(h.mirrors.get('课程.md'), 'new');
});

test('the downloadable ZIP contains the current manifest and installable main.js', () => {
  const zip = readFileSync(new URL(folder + '.zip', downloads));
  const entries = [];
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const length = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameLength);
    assert.ok([folder + '/main.js', folder + '/manifest.json'].includes(name));
    const start = offset + 30 + nameLength + extraLength;
    const bytes = zip.subarray(start, start + length);
    const content = zip.readUInt16LE(offset + 8) === 8 ? inflateRawSync(bytes) : bytes;
    // Git clients can check the source files out with CRLF on Windows.
    const normalize = (value) => value.toString('utf8').replaceAll('\r\n', '\n');
    assert.equal(normalize(content), normalize(readFileSync(new URL(name, downloads))));
    entries.push(name);
    offset = start + length;
  }
  assert.deepEqual(entries.sort(), [folder + '/main.js', folder + '/manifest.json']);
});
