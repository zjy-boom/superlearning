import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = (text) => createHash('sha256').update(text).digest('hex');
const columns = 'id,revision,kind,topic,text,source,sourceChatId,createdAt,updatedAt';
const maxItems = 200;
const maxReceipts = 50_000;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const reminderWords = /提醒|督促|催|开工|通知|叫我|联系我|打扰|安静|remind|nudge/iu;
const teachingWords =
  /讲|解释|用图|画图|例子|举例|例题|概念|推导|步骤|学习方式|学习方法|学习时|学习偏好|teach|explain|example|diagram|step.by.step/iu;
const learningQuestion =
  /学|复习|理解|解题|教|讲|解释|概念|原理|举例|证明|推导|什么是|为什么|怎么|如何|teach|explain|learn|study|what is|how to/iu;
const preferenceQuestion =
  /我的偏好|我的习惯|我.{0,6}(?:喜欢|偏好|习惯)|怎样.{0,4}学|怎么.{0,4}学|my preference|how (?:i|do i) (?:like|prefer)/iu;

function normal(text) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function subject(text) {
  return normal(text)
    .replace(/线代|linear algebra/giu, '线性代数')
    .replace(/高数/gu, '高等数学');
}
function hasSubject(query, topic) {
  if (!topic) return false;
  if (/^[a-z0-9 ]+$/u.test(topic))
    return new RegExp('(?<![a-z0-9])' + topic + '(?![a-z0-9])', 'u').test(query);
  return query.includes(topic);
}
const stopTerms = new Set([
  '喜欢',
  '一个',
  '学习',
  '今天',
  '自己',
  '时候',
  '可以',
  '什么',
  '我的',
  '怎么',
  '如何',
  'the',
  'this',
  'what',
  'that',
  'with',
  'like',
  'prefer',
]);
function terms(text) {
  return new Set(
    [...segmenter.segment(text)]
      .filter((word) => word.isWordLike && word.segment.length >= 2 && !stopTerms.has(word.segment))
      .map((word) => word.segment),
  );
}
function clean(value, max, label, empty = false) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) ||
    (!empty && !value.trim())
  )
    throw fail(400, label + '无效，最多 ' + max + ' 个字符。');
  return value.trim();
}
function parse(input) {
  if (!input || !['add', 'update', 'forget'].includes(input.action))
    throw fail(400, '请选择有效的记忆操作。');
  if (typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(input.requestId))
    throw fail(400, '记忆操作缺少有效的请求编号。');
  const { action } = input;
  const intent = { action };
  if (action !== 'add') {
    if (
      typeof input.id !== 'string' ||
      !/^[a-f0-9-]{36}$/u.test(input.id) ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 1
    )
      throw fail(400, '请指定记忆和当前版本。');
    intent.id = input.id;
    intent.revision = input.revision;
  }
  if (action !== 'forget') {
    intent.text = clean(input.text, 500, '记忆内容');
    if (input.kind !== undefined || action === 'add') {
      intent.kind = input.kind === undefined ? 'preference' : input.kind;
      if (!['preference', 'progress'].includes(intent.kind)) throw fail(400, '记忆类型无效。');
    }
    if (input.topic !== undefined || action === 'add')
      intent.topic = clean(input.topic === undefined ? '' : input.topic, 80, '课程或主题', true);
    intent.source = input.source === undefined ? 'manual' : input.source;
    if (!['chat', 'manual', 'reflection'].includes(intent.source))
      throw fail(400, '记忆来源无效。');
    if (intent.source === 'reflection' && (intent.kind !== 'preference' || intent.topic))
      throw fail(400, '复盘讲法只能保存为学习偏好。');
    if (input.sourceChatId != null) {
      if (
        intent.source !== 'chat' ||
        typeof input.sourceChatId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/u.test(input.sourceChatId)
      )
        throw fail(400, '来源对话无效。');
      intent.sourceChatId = input.sourceChatId;
    }
  }
  return intent;
}

export async function openMemoryStore({ dir, now = Date.now }) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'memory.sqlite');
  await (await open(file, 'a', 0o600)).close();
  function access(fn, write = false) {
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA busy_timeout=3000');
      if (write) db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
      const result = fn(db);
      if (write) db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }
  access(
    (db) =>
      db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, revision INTEGER NOT NULL, kind TEXT NOT NULL, topic TEXT NOT NULL,
      topicKey TEXT NOT NULL, text TEXT NOT NULL, fingerprint TEXT UNIQUE NOT NULL,
      source TEXT NOT NULL, sourceChatId TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS progress_topic ON items(topicKey) WHERE kind='progress';
    CREATE UNIQUE INDEX IF NOT EXISTS teaching_reflection ON items(source) WHERE source='reflection';
    CREATE TABLE IF NOT EXISTS receipts (
      requestHash TEXT PRIMARY KEY, intentHash TEXT NOT NULL, itemId TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_receipts (
      requestHash TEXT PRIMARY KEY REFERENCES receipts(requestHash), commandHash TEXT NOT NULL
    );`),
    true,
  );
  const get = (db, id) => {
    const row = db.prepare('SELECT ' + columns + ' FROM items WHERE id=?').get(id);
    return row ? { ...row } : null;
  };
  const list = () =>
    access((db) =>
      db
        .prepare('SELECT ' + columns + ' FROM items ORDER BY updatedAt DESC, rowid DESC')
        .all()
        .map((row) => ({ ...row })),
    );

  const receipt = (db, requestHash) =>
    db
      .prepare(
        'SELECT intentHash,itemId,commandHash FROM receipts LEFT JOIN chat_receipts USING(requestHash) WHERE requestHash=?',
      )
      .get(requestHash);

  // After the first commit a natural-language edit may no longer match its original selector.
  // Match the original submission before resolving that selector against current records.
  function replayChat(requestId, commandHash) {
    return access((db) => {
      const previous = receipt(db, hash(requestId));
      if (!previous?.commandHash) return null;
      if (previous.commandHash !== commandHash) throw fail(409, '同一请求的记忆内容已改变。');
      return { item: get(db, previous.itemId), replayed: true };
    });
  }
  function apply(input) {
    const intent = parse(input);
    const commandHash = input.chatCommandHash;
    if (commandHash != null && (input.source !== 'chat' || !/^[a-f0-9]{64}$/u.test(commandHash)))
      throw fail(400, '对话记忆请求无效。');
    const requestHash = hash(input.requestId),
      intentHash = hash(JSON.stringify(intent));
    return access((db) => {
      const previous = receipt(db, requestHash);
      if (previous) {
        const matches = previous.commandHash
          ? previous.commandHash === commandHash
          : previous.intentHash === intentHash;
        if (!matches) throw fail(409, '同一请求的记忆内容已改变。');
        return { item: get(db, previous.itemId), replayed: true };
      }
      let id = intent.id;
      let item = id ? get(db, id) : null;
      if (id && !item) throw fail(404, '这条记忆不在当前工作区。');
      if (item && item.revision !== intent.revision) throw fail(409, '记忆已更新，请刷新后再试。');
      if (intent.action === 'forget') {
        // Receipts keep opaque identities so old writes cannot resurrect forgotten facts.
        db.prepare('DELETE FROM items WHERE id=?').run(id);
      } else {
        if (db.prepare('SELECT count(*) AS n FROM receipts').get().n >= maxReceipts)
          throw fail(413, '本工作区记忆操作记录已满，仍可遗忘已有记忆。');
        const kind = intent.kind ?? item.kind,
          topic = intent.topic ?? item.topic;
        const source =
          item?.source === 'reflection' && kind === 'preference' && !topic
            ? 'reflection'
            : intent.source;
        if (!item && source === 'reflection')
          item = db.prepare("SELECT * FROM items WHERE source='reflection'").get();
        if (kind === 'progress' && !topic) throw fail(400, '请为学习停点填写课程或主题。');
        const topicKey = subject(topic);
        const fingerprint = hash(
          JSON.stringify([
            kind,
            topicKey,
            normal(intent.text).replace(/[。.!！]+$/u, ''),
            ...(source === 'reflection' ? [source] : []),
          ]),
        );
        const identical = db.prepare('SELECT id FROM items WHERE fingerprint=?').get(fingerprint);
        const course =
          kind === 'progress'
            ? db.prepare("SELECT id FROM items WHERE kind='progress' AND topicKey=?").get(topicKey)
            : null;
        if (id && ((identical && identical.id !== id) || (course && course.id !== id)))
          throw fail(409, '这个主题已有相同记忆或学习停点，请更正已有条目。');
        if (!item && (identical || course)) item = get(db, (identical || course).id);
        id = item?.id ?? randomUUID();
        if (!item && db.prepare('SELECT count(*) AS n FROM items').get().n >= maxItems)
          throw fail(413, '本工作区最多保存 ' + maxItems + ' 条记忆。');
        if (
          !identical ||
          (intent.action === 'update' && (item.text !== intent.text || item.topic !== topic))
        ) {
          const at = now();
          db.prepare(
            `INSERT INTO items (id,revision,kind,topic,topicKey,text,fingerprint,source,sourceChatId,createdAt,updatedAt)
            VALUES(?,1,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET revision=items.revision+1,kind=excluded.kind,topic=excluded.topic,
              topicKey=excluded.topicKey,text=excluded.text,fingerprint=excluded.fingerprint,source=excluded.source,
              sourceChatId=excluded.sourceChatId,updatedAt=excluded.updatedAt`,
          ).run(
            id,
            kind,
            topic,
            topicKey,
            intent.text,
            fingerprint,
            source,
            intent.sourceChatId ?? null,
            at,
            at,
          );
        }
      }
      db.prepare('INSERT INTO receipts(requestHash,intentHash,itemId) VALUES(?,?,?)').run(
        requestHash,
        intentHash,
        id,
      );
      if (commandHash)
        db.prepare('INSERT INTO chat_receipts(requestHash,commandHash) VALUES(?,?)').run(
          requestHash,
          commandHash,
        );
      return { item: get(db, id), replayed: false };
    }, true);
  }

  function recall(query, { purpose = 'chat', limit = 4 } = {}) {
    if (
      typeof query !== 'string' ||
      !query.trim() ||
      !['chat', 'wake', 'lesson'].includes(purpose) ||
      !Number.isInteger(limit) ||
      limit < 1
    )
      return [];
    const q = subject(query.slice(0, 4000)),
      keywords = terms(q);
    const ranked = [];
    for (const item of list()) {
      // The learner explicitly chose this field for the next explanation. A short
      // follow-up such as “再来一道” need not repeat keywords from the reflection.
      if (item.source === 'reflection') {
        ranked.push({ item, score: 30 });
        continue;
      }
      const topic = subject(item.topic);
      if (topic && !hasSubject(q, topic)) continue;
      const reminder = reminderWords.test(item.text);
      if (purpose === 'wake' && item.kind === 'preference' && !reminder && !topic) continue;
      let score = topic ? (item.kind === 'progress' ? 20 : 15) : 0;
      if (!topic && item.kind === 'preference') {
        if (preferenceQuestion.test(q)) score = 5;
        if (reminder && (purpose === 'wake' || reminderWords.test(q))) score += 6;
        if (teachingWords.test(item.text) && (purpose === 'lesson' || learningQuestion.test(q)))
          score += 4;
        for (const word of terms(subject(item.text))) if (keywords.has(word)) score++;
      }
      if (score) ranked.push({ item, score });
    }
    return ranked
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(limit, 6))
      .map(({ item }) => item);
  }
  return { list, apply, recall, replayChat };
}
