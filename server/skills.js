import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { modelConfigured } from './coach.js';
import { answerQuestion } from './assistant.js';
import { memoryCommand } from './memory-chat.js';
import { runToolTurn } from './tool-harness.js';

const assets = new URL('./vendor/skill-library/', import.meta.url);
const read = (file) => readFileSync(new URL(file, assets), 'utf8');
const helson = JSON.parse(read('helson-stack/skills.registry.json'));
const fail = (status, message) => Object.assign(new Error(message), { status });
const baseFolders = [
  { id: 'tools', name: '文字工具' },
  { id: 'helson', name: 'Helson Stack' },
  { id: 'product', name: '产品设计' },
];
const builtins = [
  ['checklist', '整理成清单', '把一段文字按分号、句号或换行拆成逐项清单。'],
  ['word-count', '统计字数', '统计一段文字里的非空白字符数。'],
  ['first-sentence', '提取首句', '提取所选文字的第一句话。'],
].map(([id, name, description]) => ({
  id,
  name,
  description,
  source: '看山内置',
  folderId: 'tools',
  available: true,
  requiresModel: false,
  command: '/' + id,
}));
const grill = read('helson-stack/hs-grill/SKILL.md');
const product = read('product-management/SKILL.md');
const installed = [
  ...builtins,
  ...helson.skills.map((s) => ({
    id: s.name,
    name: s.title,
    source: 'Helson Stack ' + helson.version,
    folderId: 'helson',
    description:
      s.name === 'hs'
        ? '根据目标从八项 Helson 技能里找到合适的下一步。'
        : s.name === 'hs-grill'
          ? '就项目或知识点逐轮提问，在聊天里完成压力面试与复盘。'
          : s.summary,
    available: ['hs', 'hs-grill'].includes(s.name),
    requiresModel: s.name === 'hs-grill',
    command: '/' + s.name,
  })),
  {
    id: 'product-management',
    name: '产品经理',
    source: 'Product Management',
    folderId: 'product',
    description: '从点子、产品需求或用户反馈出发，梳理用户、功能和优先级。',
    available: true,
    requiresModel: true,
    command: '/product-management',
  },
];
const freshLibrary = () => ({ folders: structuredClone(baseFolders), placements: {}, imports: [] });
const allSkills = (lib) => [...installed, ...lib.imports];

export function listSkills(state, env) {
  const lib = state.skillLibrary ?? freshLibrary();
  return {
    folders: structuredClone(lib.folders),
    model: modelConfigured(env),
    skills: allSkills(lib).map(({ body, ...skill }) => ({
      ...skill,
      folderId: Object.hasOwn(lib.placements, skill.id) ? lib.placements[skill.id] : skill.folderId,
    })),
  };
}

function parseImport(markdown) {
  if (typeof markdown !== 'string' || Buffer.byteLength(markdown) > 32 * 1024)
    throw fail(400, 'SKILL.md 最大为 32 KB。');
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n([\s\S]+)$/.exec(normalized);
  if (!match || !match[2].trim()) throw fail(400, '文件需要包含带 name 的 YAML 信息头和技能正文。');
  const fields = {};
  for (const key of ['name', 'description']) {
    const line = match[1].match(
      new RegExp('^' + key + ':[ \\t]*([^\\n]*(?:\\n[ \\t]+[^\\n]*)*)', 'm'),
    );
    fields[key] =
      line?.[1]
        .trim()
        .replace(/^[>|][-+]?\s*/, '')
        .replace(/\s*\n\s*/g, ' ')
        .replace(/^(['"])(.*)\1$/, '$2')
        .trim() || '';
  }
  if (!fields.name || fields.name.length > 80 || /[\x00-\x1f]/.test(fields.name))
    throw fail(400, 'name 需要是 1 至 80 字的名称。');
  return {
    name: fields.name,
    description: (fields.description || '从 SKILL.md 导入的对话技能。').slice(0, 300),
    body: match[2].trim(),
  };
}

export function editSkills(state, data) {
  const lib = (state.skillLibrary ??= freshLibrary());
  const folder = lib.folders.find((f) => f.id === data.folderId);
  const requireFolder = () => {
    if (!folder) throw fail(404, '文件夹不存在。');
  };
  const checkDestination = () => {
    if (data.folderId !== null) requireFolder();
  };
  switch (data.action) {
    case 'createFolder':
    case 'renameFolder': {
      const name = typeof data.name === 'string' ? data.name.trim() : '';
      if (!name || name.length > 40) throw fail(400, '文件夹名称需要 1 至 40 个字符。');
      if (data.action === 'renameFolder') requireFolder();
      if (
        lib.folders.some(
          (f) => f.name === name && (data.action === 'createFolder' || f.id !== folder.id),
        )
      )
        throw fail(409, '已有同名文件夹。');
      if (data.action === 'renameFolder') folder.name = name;
      else {
        if (lib.folders.length >= 64) throw fail(409, '文件夹已达到 64 个。');
        lib.folders.push({ id: randomUUID(), name });
      }
      break;
    }
    case 'deleteFolder':
      requireFolder();
      for (const skill of allSkills(lib)) {
        const current = Object.hasOwn(lib.placements, skill.id)
          ? lib.placements[skill.id]
          : skill.folderId;
        if (current === folder.id) lib.placements[skill.id] = null;
      }
      lib.folders = lib.folders.filter((f) => f.id !== folder.id);
      break;
    case 'moveSkill':
      checkDestination();
      if (!allSkills(lib).some((s) => s.id === data.skillId)) throw fail(404, '技能不存在。');
      lib.placements[data.skillId] = data.folderId;
      break;
    case 'importSkill': {
      checkDestination();
      const skill = parseImport(data.markdown);
      if (lib.imports.some((s) => s.name === skill.name)) throw fail(409, '已导入同名技能。');
      if (lib.imports.length >= 64) throw fail(409, '已达到 64 个个人导入技能。');
      lib.imports.push({
        ...skill,
        id: randomUUID(),
        source: '个人导入',
        folderId: data.folderId,
        available: true,
        requiresModel: true,
        command: null,
      });
      break;
    }
    default:
      throw fail(400, '无法识别技能库操作。');
  }
}

const productReferences = [
  [/画像|persona|目标用户/i, 'persona'],
  [/优先|路线图|排序|roadmap/i, 'prioritisation-roadmap'],
  [/用户故事|验收|user stor/i, 'user-stories'],
  [/prd|需求文档/i, 'prd'],
];
function instructionsFor(skill, text) {
  if (skill.id === 'hs-grill') {
    const ref = /复盘|复练|评分/.test(text)
      ? 'grill-and-scoring-contract'
      : /业务/.test(text)
        ? 'biz-5-questions'
        : 'tech-9-questions';
    return grill + '\n' + read('helson-stack/hs-grill/references/' + ref + '.md');
  }
  if (skill.id === 'product-management') {
    const ref =
      productReferences.find(([pattern]) => pattern.test(text))?.[1] || 'feature-breakdown';
    return product + '\n' + read('product-management/references/' + ref + '.md');
  }
  return skill.body;
}

export async function chatAnswer({
  text,
  history,
  skillId,
  state,
  env,
  documents,
  documentIds,
  memory,
  requestId,
  sourceChatId,
  pauseForThisWake,
  reminder,
  deepThinking,
  webSearch,
  onProgress,
}) {
  const catalog = allSkills(state.skillLibrary ?? freshLibrary());
  const [command] = text.split(/\s/, 1);
  const legacy = /^(?:请|帮我)?(统计字数|整理成清单|提取首句)[：:\n]\s*([\s\S]+)$/.exec(text);
  const skill =
    skillId != null
      ? catalog.find((s) => s.id === skillId)
      : catalog.find((s) => s.command === command) || builtins.find((s) => s.name === legacy?.[1]);
  if (!skill) {
    if (skillId != null) throw fail(404, '技能不存在。');
    const managed = await memoryCommand({
      text,
      memory,
      requestId,
      sourceChatId,
      pauseForThisWake,
    });
    return (
      managed ??
      runToolTurn({
        input: text,
        history,
        env,
        documents,
        documentIds,
        memory,
        reminder,
        deepThinking,
        webSearch,
        onProgress,
      })
    );
  }
  if (!skill.available) throw fail(409, '这个技能需要本机开发工具。');
  if (skill.requiresModel && !modelConfigured(env)) throw fail(409, '此技能需要连接模型后调用。');
  const body =
    skill.command === command
      ? text.slice(command.length).trim()
      : legacy?.[1] === skill.name
        ? legacy[2]
        : text;
  let result;
  if (skill.requiresModel) {
    const reply = await runToolTurn({
      input: body || '请开始这项技能。',
      history,
      env,
      skillInstructions: instructionsFor(skill, body),
      documents,
      documentIds,
      memory,
      deepThinking,
      webSearch,
      onProgress,
    });
    return { ...reply, skillCalls: [{ id: skill.id, name: skill.name, source: skill.source }] };
  } else if (skill.id === 'hs') {
    const routes = [
      [/面试|拷打|追问|复练/, 'hs-grill'],
      [/简历|求职信|JD/i, 'hs-resume'],
      [/状态机|不变量|死锁/, 'hs-state'],
      [/贡献|面经|讲项目/, 'hs-story'],
      [/源码|仓库|架构/, 'hs-xray'],
      [/提PR|提 PR|issue/i, 'hs-pr'],
      [/更新|升级/, 'hs-update'],
    ];
    const target = helson.skills.find(
      (s) => s.name === routes.find(([pattern]) => pattern.test(body))?.[1],
    );
    result = target
      ? '可以从 ' + target.triggers[0] + '「' + target.title + '」开始。\n' + target.summary
      : helson.skills
          .filter((s) => s.name !== 'hs')
          .map((s) => s.triggers[0] + '　' + s.title)
          .join('\n');
  } else {
    if (!body) throw fail(400, '请写下要处理的文字。');
    result = await answerQuestion(skill.name + '：' + body, [], {});
  }
  return {
    role: 'assistant',
    text: result,
    skillCalls: [{ id: skill.id, name: skill.name, source: skill.source }],
  };
}
