import { createHash, randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseMarkdownNote } from '../public/js/note-import.js';

const minute = 60_000;
const day = 24 * 60 * minute;
const digest = (text) => createHash('sha256').update(text).digest('hex');
const error = (status, message) => Object.assign(new Error(message), { status });
const invalidConnection = () => error(401, '文件夹连接无效，请在看山重新配对。');

// Report a section only for one unambiguous text edit within an unchanged outline.
function changedHeading(before, after) {
  if (!before) return null;
  const oldSections = parseMarkdownNote(before).sections;
  const newSections = parseMarkdownNote(after).sections;
  if (newSections.length !== oldSections.length) return null;
  let heading = null;
  for (const [i, section] of newSections.entries()) {
    if (oldSections[i].sourceHeading !== section.sourceHeading) return null;
    if (oldSections[i].text === section.text) continue;
    if (heading || !section.sourceHeading || section.sourceHeading.length > 80) return null;
    heading = section.sourceHeading;
  }
  return heading && newSections.filter((section) => section.sourceHeading === heading).length === 1
    ? heading
    : null;
}

function validPath(value) {
  return (
    typeof value === 'string' &&
    value.length <= 1024 &&
    !/[\\:\u0000-\u001f\u007f]/u.test(value) &&
    /\.(md|markdown)$/iu.test(value) &&
    value.split('/').every((segment) => segment && !segment.startsWith('.'))
  );
}

function mutation(data) {
  if (!Number.isSafeInteger(data.seq) || data.seq < 1 || !validPath(data.path))
    throw error(400, '请同步所选文件夹中的 Markdown 文件，并提供正确的顺序号。');
  if (data.op === 'delete') return { seq: data.seq, op: data.op, path: data.path };
  if (
    data.op !== 'upsert' ||
    typeof data.markdown !== 'string' ||
    typeof data.baseline !== 'boolean' ||
    !Number.isSafeInteger(data.mtime) ||
    data.mtime < 0
  )
    throw error(400, '笔记内容或修改时间无效。');
  if (Buffer.byteLength(data.markdown) > 128 * 1024) throw error(413, '每篇笔记最多 128 KiB。');
  return {
    seq: data.seq,
    op: data.op,
    path: data.path,
    mtime: data.mtime,
    baseline: data.baseline,
    markdown: data.markdown,
  };
}

export async function openObsidianSync({ dir, now = Date.now }) {
  const file = path.join(dir, 'obsidian-sync.sqlite');
  await (await open(file, 'a', 0o600)).close();
  function access(fn, write = false) {
    const db = new DatabaseSync(file);
    try {
      if (write) {
        db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
      }
      const result = fn(db);
      if (write) db.exec('COMMIT');
      return result;
    } finally {
      // Closing with an uncommitted transaction rolls it back, including its sequence number.
      db.close();
    }
  }
  const workspace = access((db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS connection (
      id INTEGER PRIMARY KEY CHECK(id = 1), workspace TEXT NOT NULL, codeHash TEXT,
      expiresAt INTEGER, tokenHash TEXT, folder TEXT, seq INTEGER NOT NULL DEFAULT 0,
      lastMutation TEXT, lastSyncAt INTEGER);
      CREATE TABLE IF NOT EXISTS notes (
        path TEXT PRIMARY KEY, title TEXT NOT NULL, mtime INTEGER NOT NULL,
        markdown TEXT NOT NULL, bytes INTEGER NOT NULL, modifiedAt INTEGER, heading TEXT);`);
    if (
      !db
        .prepare('PRAGMA table_info(notes)')
        .all()
        .some((column) => column.name === 'heading')
    )
      db.exec('ALTER TABLE notes ADD COLUMN heading TEXT');
    db.prepare('INSERT OR IGNORE INTO connection (id,workspace) VALUES (1,?)').run(
      randomBytes(12).toString('hex'),
    );
    return db.prepare('SELECT workspace FROM connection').get().workspace;
  }, true);
  const makeSecret = () => workspace + '.' + randomBytes(24).toString('base64url');
  function owns(credential) {
    return (
      typeof credential === 'string' &&
      credential.length === 57 &&
      credential.startsWith(workspace + '.')
    );
  }
  const connection = (db) => db.prepare('SELECT * FROM connection WHERE id=1').get();
  function authenticate(db, credential) {
    const row = connection(db);
    if (!owns(credential) || row.tokenHash !== digest(credential)) throw invalidConnection();
    return row;
  }
  function status(db) {
    const row = connection(db);
    return {
      connected: !!row.tokenHash,
      folder: row.folder,
      lastSyncAt: row.lastSyncAt,
      pairingExpiresAt: row.expiresAt > now() ? row.expiresAt : null,
      files: db.prepare('SELECT path,title,mtime FROM notes ORDER BY mtime DESC,path').all(),
    };
  }
  return {
    owns,
    status: () => access(status),
    read(relativePath) {
      return access((db) => {
        const row = db
          .prepare('SELECT path,title,mtime,markdown FROM notes WHERE path=?')
          .get(relativePath);
        if (!row) throw error(404, '这篇笔记已移出同步文件夹。');
        return { ...row };
      });
    },
    manage({ action }) {
      return access((db) => {
        if (action === 'pair') {
          const code = makeSecret(),
            expiresAt = now() + 15 * minute;
          db.prepare('UPDATE connection SET codeHash=?, expiresAt=?').run(digest(code), expiresAt);
          return { code, expiresAt };
        }
        if (action !== 'revoke') throw error(400, '未知的文件夹操作。');
        db.exec(`DELETE FROM notes; UPDATE connection SET codeHash=NULL, expiresAt=NULL,
          tokenHash=NULL, folder=NULL, seq=0, lastMutation=NULL, lastSyncAt=NULL`);
        return status(db);
      }, true);
    },
    pair({ code, folder }) {
      return access((db) => {
        const row = connection(db);
        if (!owns(code) || row.codeHash !== digest(code) || row.expiresAt <= now())
          throw invalidConnection();
        if (
          typeof folder !== 'string' ||
          !folder.trim() ||
          folder.length > 255 ||
          /[\u0000-\u001f\u007f]/u.test(folder)
        )
          throw error(400, '请选择文件夹。');
        const token = makeSecret();
        db.exec('DELETE FROM notes');
        db.prepare(
          `UPDATE connection SET codeHash=NULL, expiresAt=NULL, tokenHash=?, folder=?,
          seq=0,lastMutation=NULL,lastSyncAt=NULL`,
        ).run(digest(token), folder.trim());
        return { token, nextSeq: 1 };
      }, true);
    },
    cursor: (token) => access((db) => ({ nextSeq: authenticate(db, token).seq + 1 })),
    sync(token, data) {
      return access((db) => {
        const row = authenticate(db, token);
        const item = mutation(data);
        const fingerprint = digest(JSON.stringify(item));
        if (item.seq === row.seq && fingerprint === row.lastMutation)
          return { nextSeq: row.seq + 1 };
        if (item.seq !== row.seq + 1) throw error(409, '请核对连接的 nextSeq 后重试。');
        const time = now();
        if (item.op === 'delete') {
          db.prepare('DELETE FROM notes WHERE path=?').run(item.path);
        } else {
          const previous = db
            .prepare('SELECT markdown,bytes,modifiedAt,heading FROM notes WHERE path=?')
            .get(item.path);
          const usage = db
            .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(bytes),0) AS bytes FROM notes')
            .get();
          const bytes = Buffer.byteLength(item.markdown);
          if (
            (!previous && usage.count >= 500) ||
            usage.bytes - (previous?.bytes || 0) + bytes > 8 * 1024 * 1024
          )
            throw error(413, '每个文件夹最多可同步 500 篇、共 8 MiB 正文。');
          const title = path.posix.basename(item.path).replace(/\.[^.]+$/u, '');
          const recentEdit =
            !item.baseline &&
            previous?.markdown !== item.markdown &&
            item.mtime <= time &&
            item.mtime >= time - day;
          const modifiedAt = recentEdit ? item.mtime : (previous?.modifiedAt ?? null);
          const heading = recentEdit
            ? changedHeading(previous?.markdown, item.markdown)
            : previous?.markdown === item.markdown
              ? previous.heading
              : null;
          db.prepare(
            `INSERT OR REPLACE INTO notes (path,title,mtime,markdown,bytes,modifiedAt,heading)
            VALUES (?,?,?,?,?,?,?)`,
          ).run(item.path, title, item.mtime, item.markdown, bytes, modifiedAt, heading);
        }
        db.prepare('UPDATE connection SET seq=?,lastMutation=?,lastSyncAt=?').run(
          item.seq,
          fingerprint,
          time,
        );
        return { nextSeq: item.seq + 1 };
      }, true);
    },
    recent(at = now()) {
      return access((db) =>
        db
          .prepare(
            `SELECT title, modifiedAt, heading FROM notes
        WHERE modifiedAt BETWEEN ? AND ? ORDER BY modifiedAt DESC,path LIMIT 3`,
          )
          .all(at - day, at)
          .map(({ title, modifiedAt, heading }) => ({
            title,
            modifiedAt,
            ...(heading ? { heading } : {}),
          })),
      );
    },
  };
}
