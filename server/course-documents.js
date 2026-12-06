import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { open } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { documentSizeError, maxDocumentBytes } from '../public/js/document-limits.js';
import { recognizePdfPage } from './pdf-ocr.js';

export { maxDocumentBytes };
const summary = 'id,name,kind,unitCount,createdAt';
const fail = (status, message) => Object.assign(new Error(message), { status });
const notFound = () => fail(404, '这份课件不在当前工作区。');

function parse(kind, bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./course-document-parser.js', import.meta.url), {
      workerData: { kind, bytes },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24 },
    });
    const timeout = setTimeout(() => {
      reject(fail(422, '课件解析超时，请按章节拆分后重试。'));
      worker.terminate().catch(() => {});
    }, 30000);
    worker.once('message', (result) => {
      clearTimeout(timeout);
      if (result.error) reject(fail(result.status, result.error));
      else resolve(result.units);
    });
    worker.once('error', () => reject(fail(422, '课件过大或格式异常，未能完成解析。')));
    worker.once('exit', () => {
      clearTimeout(timeout);
      reject(fail(422, '课件解析中断，请重新上传或拆分课件。'));
    });
  });
}

export async function openCourseDocuments({ dir, now = Date.now }) {
  const file = path.join(dir, 'course-documents.sqlite');
  const pendingOcr = new Map();
  await (await open(file, 'a', 0o600)).close();
  function access(fn) {
    const db = new DatabaseSync(file);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }
  access((db) =>
    db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, unitCount INTEGER NOT NULL,
      createdAt INTEGER NOT NULL, source BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS units (
      documentId TEXT NOT NULL, idx INTEGER NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY(documentId,idx)
    );
    CREATE TABLE IF NOT EXISTS pdf_ocr (
      documentId TEXT NOT NULL, idx INTEGER NOT NULL, layout TEXT NOT NULL,
      PRIMARY KEY(documentId,idx)
    );`),
  );
  function stat(db, id) {
    if (typeof id !== 'string') throw notFound();
    const row = db.prepare('SELECT ' + summary + ' FROM documents WHERE id=?').get(id);
    if (!row) throw notFound();
    return { ...row };
  }
  return {
    list: () =>
      access((db) =>
        db.prepare('SELECT ' + summary + ' FROM documents ORDER BY createdAt DESC,id').all(),
      ),
    stat: (id) => access((db) => stat(db, id)),
    get: (id, { includeText = false } = {}) =>
      access((db) => {
        const document = stat(db, id);
        const units = db
          .prepare(
            "SELECT idx AS [index], label, text != '' AS hasText" +
              (includeText ? ',text' : '') +
              ' FROM units WHERE documentId=? ORDER BY idx',
          )
          .all(id)
          .map((u) => ({ ...u, hasText: Boolean(u.hasText) }));
        return { ...document, units, firstReadableIndex: units.find((u) => u.hasText)?.index || 1 };
      }),
    read(id, index, { includeOcr = false } = {}) {
      return access((db) => {
        const { name, kind } = stat(db, id);
        if (!Number.isSafeInteger(index) || index < 1) throw fail(400, '请选择有效的原文位置。');
        const row = db
          .prepare(
            includeOcr
              ? 'SELECT u.label,u.text,o.layout FROM units u LEFT JOIN pdf_ocr o USING(documentId,idx) WHERE u.documentId=? AND u.idx=?'
              : 'SELECT label,text FROM units WHERE documentId=? AND idx=?',
          )
          .get(id, index);
        if (!row) throw fail(404, '课件中没有这个位置。');
        return {
          documentId: id,
          name,
          kind,
          index,
          label: row.label,
          text: row.text,
          ...(row.layout ? { ocr: JSON.parse(row.layout) } : {}),
        };
      });
    },
    async recognize(id, index) {
      const part = this.read(id, index, { includeOcr: true });
      if (part.kind !== 'pdf') throw fail(400, '文字识别仅适用于扫描 PDF。');
      if (part.ocr || part.text.trim()) return part;
      const key = id + ':' + index;
      if (pendingOcr.has(key)) return pendingOcr.get(key);
      const job = recognizePdfPage(() => this.download(id).bytes, index)
        .then(({ text, ocr }) => {
          if (pendingOcr.get(key) !== job) throw notFound();
          access((db) => {
            db.exec('BEGIN IMMEDIATE');
            stat(db, id);
            if (!db.prepare('SELECT 1 FROM pdf_ocr WHERE documentId=? AND idx=?').get(id, index)) {
              const size = db
                .prepare('SELECT sum(length(text)) AS n FROM units WHERE documentId=?')
                .get(id);
              if (size.n + text.length > 1_000_000)
                throw fail(413, '这份课件的文字量已达上限，请按章节拆分。');
              db.prepare('INSERT INTO pdf_ocr VALUES(?,?,?)').run(id, index, JSON.stringify(ocr));
              db.prepare('UPDATE units SET text=? WHERE documentId=? AND idx=?').run(
                text,
                id,
                index,
              );
            }
            db.exec('COMMIT');
          });
          return this.read(id, index, { includeOcr: true });
        })
        .finally(() => {
          if (pendingOcr.get(key) === job) pendingOcr.delete(key);
        });
      pendingOcr.set(key, job);
      return job;
    },
    download(id) {
      return access((db) => {
        const { name } = stat(db, id);
        const { source } = db.prepare('SELECT source FROM documents WHERE id=?').get(id);
        return {
          name,
          bytes: Buffer.from(source.buffer, source.byteOffset, source.byteLength),
        };
      });
    },
    remove(id) {
      return access((db) => {
        db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
        stat(db, id);
        db.prepare('DELETE FROM pdf_ocr WHERE documentId=?').run(id);
        db.prepare('DELETE FROM units WHERE documentId=?').run(id);
        db.prepare('DELETE FROM documents WHERE id=?').run(id);
        db.exec('COMMIT');
        for (const key of pendingOcr.keys()) if (key.startsWith(id + ':')) pendingOcr.delete(key);
        return { deleted: true };
      });
    },
    search(query, documentId, limit = 5) {
      if (typeof query !== 'string' || query.length > 300 || !query.trim())
        throw fail(400, '请提供简短的课件搜索词。');
      if (!Number.isInteger(limit) || limit < 1 || limit > 20)
        throw fail(400, '一次可返回 1 至 20 处原文。');
      const term = query.trim().toLowerCase();
      const words = [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(term)]
        .filter((s) => s.isWordLike)
        .map((s) => s.segment);
      const terms = [...new Set([term, ...words])].slice(0, 8);
      return access((db) => {
        if (documentId != null) stat(db, documentId);
        const score = terms
          .map(
            (_, i) =>
              '(CASE WHEN instr(lower(u.text), ?) > 0 THEN ' + (i === 0 ? 8 : 1) + ' ELSE 0 END)',
          )
          .join('+');
        const rows = db
          .prepare(
            `SELECT d.id AS documentId,d.name,d.kind,u.idx AS [index],u.label,u.text,
          (${score}) AS score FROM units u JOIN documents d ON d.id=u.documentId
          WHERE ${documentId != null ? 'd.id=? AND ' : ''} score>0
          ORDER BY score DESC,d.createdAt DESC,u.idx LIMIT ?`,
          )
          .all(...terms, ...(documentId != null ? [documentId] : []), limit);
        return rows.map(({ text, score, ...hit }) => {
          const lower = text.toLowerCase();
          const at = terms.map((t) => lower.indexOf(t)).find((n) => n >= 0) || 0;
          const start = Math.max(0, at - 65);
          return { ...hit, snippet: text.slice(start, start + 280) };
        });
      });
    },
    async add(name, bytes) {
      if (
        typeof name !== 'string' ||
        name.length > 200 ||
        !name.trim() ||
        /[\/\\\u0000-\u001f\u007f]/u.test(name)
      )
        throw fail(400, '请提供有效的课件文件名。');
      name = name.trim();
      const kind = path.extname(name).slice(1).toLowerCase();
      if (!['pdf', 'docx', 'pptx'].includes(kind)) throw fail(415, '支持 PDF、DOCX 和 PPTX 课件。');
      if (!bytes.length) throw fail(422, '课件为空。');
      if (bytes.length > maxDocumentBytes) throw fail(413, documentSizeError(bytes.length));
      const id = createHash('sha256').update(name).update('\0').update(bytes).digest('hex');
      const existing = access((db) =>
        db.prepare('SELECT ' + summary + ' FROM documents WHERE id=?').get(id),
      );
      if (existing) return { ...existing };
      const units = await parse(kind, bytes);
      return access((db) => {
        db.exec('BEGIN IMMEDIATE');
        const prior = db.prepare('SELECT ' + summary + ' FROM documents WHERE id=?').get(id);
        if (prior) return { ...prior };
        const usage = db
          .prepare(
            'SELECT count(*) AS count, coalesce(sum(length(source)),0) AS bytes FROM documents',
          )
          .get();
        if (usage.count >= 100 || usage.bytes + bytes.length > 100 * 1024 * 1024)
          throw fail(413, '本工作区课件已满，最多 100 份、共 100 MiB。');
        const createdAt = now(),
          unitCount = units.length;
        db.prepare(
          'INSERT INTO documents(id,name,kind,unitCount,createdAt,source) VALUES(?,?,?,?,?,?)',
        ).run(id, name, kind, unitCount, createdAt, bytes);
        const insert = db.prepare('INSERT INTO units(documentId,idx,label,text) VALUES(?,?,?,?)');
        for (const u of units) insert.run(id, u.index, u.label, u.text);
        db.exec('COMMIT');
        return { id, name, kind, unitCount, createdAt };
      });
    },
  };
}
