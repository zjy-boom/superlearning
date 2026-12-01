import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewDates } from './mcp-client.js';

const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const badInput = (message) => Object.assign(new Error(message), { publicToolError: true });
const sourceOf = ({ documentId, index, name, label }) => ({ documentId, index, name, label });

async function statistics({ values }) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 200 ||
    !values.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e12)
  )
    throw badInput('请提供 1 至 200 个数字，每个数的绝对值至多为一万亿。');
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-stats-'));
  try {
    const script = fileURLToPath(new URL('./stats-cli.js', import.meta.url));
    const output = await new Promise((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [script],
        {
          shell: false,
          cwd: dir,
          env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
          windowsHide: true,
          timeout: 3500,
          maxBuffer: 8192,
          encoding: 'utf8',
        },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify(values));
    });
    const r = JSON.parse(output);
    return {
      text: `共 ${r.count} 个数，平均数 ${r.mean}，中位数 ${r.median}，最小值 ${r.min}，最大值 ${r.max}。`,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export function createChatTools(documents, documentIds = []) {
  const tools = [
    {
      name: 'cli_statistics',
      kind: 'cli',
      label: '描述统计',
      description: '用本地数值程序求平均数、中位数、最小值和最大值。',
      parameters: object({
        values: {
          type: 'array',
          items: { type: 'number', minimum: -1e12, maximum: 1e12 },
          minItems: 1,
          maxItems: 200,
        },
      }),
      run: statistics,
    },
    {
      name: 'mcp_review_schedule',
      kind: 'mcp',
      label: '计算复习日期',
      description: '由学习 MCP 服务计算从起始日开始每个指定天数后的日期。只计算，不发送提醒。',
      parameters: object({
        start: { type: 'string', format: 'date' },
        intervals: {
          type: 'array',
          items: { type: 'integer', minimum: 0, maximum: 366 },
          minItems: 1,
          maxItems: 20,
        },
      }),
      run: reviewDates,
    },
  ];
  if (!documents || !documentIds.length) return tools;
  const idSchema = { type: 'string', enum: documentIds };
  function checkId(id) {
    if (!documentIds.includes(id)) throw badInput('请先在这段对话中选择需要查阅的课件。');
  }
  tools.push(
    {
      name: 'document_outline',
      kind: 'document',
      label: '查看课件目录',
      description: '列出选中课件的页、段落或幻灯片目录。start 从 1 开始，可翻页。',
      parameters: object({ documentId: idSchema, start: { type: 'integer', minimum: 1 } }, [
        'documentId',
      ]),
      run: ({ documentId, start = 1 }) => {
        checkId(documentId);
        if (!Number.isSafeInteger(start) || start < 1) throw badInput('目录起点必须是正整数。');
        const doc = documents.get(documentId);
        return {
          text: JSON.stringify({
            name: doc.name,
            count: doc.units.length,
            units: doc.units.slice(start - 1, start + 49),
          }),
        };
      },
    },
    {
      name: 'document_search',
      kind: 'document',
      label: '检索课件原文',
      description: '用课件里的简短关键词查找出处。可限定一份已选课件。',
      parameters: object(
        { query: { type: 'string', minLength: 1, maxLength: 160 }, documentId: idSchema },
        ['query'],
      ),
      run: ({ documentId, query }) => {
        if (typeof query !== 'string' || !query.trim() || query.length > 160)
          throw badInput('请提供 1 至 160 字的检索关键词。');
        if (documentId !== undefined) checkId(documentId);
        const hits = (documentId ? [documentId] : documentIds)
          .flatMap((id) => documents.search(query.trim(), id, 4))
          .slice(0, 8);
        return {
          text: hits.length
            ? hits.map((h) => h.name + ' · ' + h.label + '\n' + h.snippet).join('\n\n')
            : '所选课件未找到匹配的原文。',
          sources: hits.map(sourceOf),
        };
      },
    },
    {
      name: 'document_read',
      kind: 'document',
      label: '读取课件原文',
      description: '按 1 起算的页码、幻灯片或段落编号读取选中课件。offset 用于分段续读。',
      parameters: object(
        {
          documentId: idSchema,
          index: { type: 'integer', minimum: 1 },
          offset: { type: 'integer', minimum: 0 },
        },
        ['documentId', 'index'],
      ),
      run: ({ documentId, index, offset = 0 }) => {
        checkId(documentId);
        if (
          !Number.isSafeInteger(index) ||
          index < 1 ||
          !Number.isSafeInteger(offset) ||
          offset < 0
        )
          throw badInput('请输入从 1 开始的页、段落或幻灯片编号。');
        let part;
        try {
          part = documents.read(documentId, index);
        } catch (err) {
          if (err.status === 400 || err.status === 404) throw badInput('课件中找不到指定位置。');
          throw err;
        }
        if (!part.text?.trim())
          return { text: part.name + ' · ' + part.label + ' 没有可提取的文字。' };
        const chunk = part.text.slice(offset, offset + 3800);
        if (!chunk) throw badInput('文字偏移量超出了这段原文。');
        return {
          text:
            part.name +
            ' · ' +
            part.label +
            '\n' +
            chunk +
            (offset + chunk.length < part.text.length
              ? '\n（可从偏移量 ' + (offset + chunk.length) + ' 续读）'
              : ''),
          sources: [sourceOf(part)],
        };
      },
    },
  );
  return tools;
}
