import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { modelConfigured, outputLimit } from './coach.js';
import { supportsDeepThinking } from './tool-harness.js';

// Credentials entered in the UI are only ever sent to these provider endpoints.
const providers = new Map([
  ['openai', { label: 'OpenAI', url: 'https://api.openai.com/v1', example: 'gpt-4.1-mini' }],
  [
    'anthropic',
    { label: 'Anthropic', url: 'https://api.anthropic.com/v1', example: 'claude-sonnet-4-6' },
  ],
  ['hunyuan', { label: '腾讯混元', url: 'https://tokenhub.tencentmaas.com/v1', example: 'hy3' }],
  ['deepseek', { label: 'DeepSeek', url: 'https://api.deepseek.com', example: 'deepseek-flash' }],
]);
const fail = (status, message) => Object.assign(new Error(message), { status });

function defaultLabel(env) {
  if (!modelConfigured(env)) return '本地工具';
  const host = URL.canParse(env.MODEL_BASE_URL) && new URL(env.MODEL_BASE_URL).hostname;
  for (const provider of providers.values()) {
    if (new URL(provider.url).hostname === host) return provider.label;
  }
  if (host === 'api.hunyuan.cloud.tencent.com' || host === 'tokenhub-intl.tencentmaas.com')
    return '腾讯混元';
  return '自定义服务';
}

export function describeModel(env, active = 'default') {
  const configured = modelConfigured(env);
  const deepThinkingAvailable = supportsDeepThinking(env);
  const alias =
    deepThinkingAvailable && ['deepseek-chat', 'deepseek-reasoner'].includes(env.MODEL_NAME);
  return {
    active,
    configured,
    company: active === 'default' ? defaultLabel(env) : providers.get(active).label,
    modelName: configured ? (alias ? 'deepseek-flash' : env.MODEL_NAME) : '',
    deepThinkingAvailable,
    webSearchAvailable: deepThinkingAvailable,
  };
}

async function verify(provider, model, key) {
  let response;
  try {
    response = await fetch(provider.url + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Reply OK.' }],
        ...outputLimit({ MODEL_BASE_URL: provider.url }, 32),
      }),
    });
    if (response.ok && (await response.json()).choices?.[0]?.message?.role === 'assistant') return;
  } catch {}
  if ([401, 403].includes(response?.status))
    throw fail(422, '密钥无效，或没有使用这个模型的权限。');
  if (response?.status === 429) throw fail(429, '服务商暂时限流或额度不足，请检查额度后再试。');
  throw fail(422, '验证未通过，请核对模型 ID、密钥或稍后重试。');
}

export async function openModelProfiles(dir, deployment) {
  const file = path.join(dir, 'model-profiles.json');
  let saved = { active: 'default', profiles: {} };
  try {
    saved = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let changing = false;
  function environment() {
    if (saved.active === 'default') return deployment;
    const { model, key } = saved.profiles[saved.active];
    return {
      ...deployment,
      MODEL_BASE_URL: providers.get(saved.active).url,
      MODEL_NAME: model,
      MODEL_API_KEY: key,
    };
  }
  function status() {
    return describeModel(environment(), saved.active);
  }
  function list() {
    return {
      ...status(),
      defaultName: modelConfigured(deployment)
        ? defaultLabel(deployment) + ' · ' + deployment.MODEL_NAME
        : '本地工具',
      providers: Array.from(providers, ([id, p]) => ({
        id,
        label: p.label,
        example: p.example,
        model: saved.profiles[id]?.model || '',
      })),
    };
  }
  async function change(input) {
    if (changing) throw fail(409, '正在保存模型设置，请稍后再试。');
    const { action, provider: id } = input || {};
    const provider = providers.get(id);
    if (!provider && id !== 'default') throw fail(400, '请选择服务商。');
    const next = structuredClone(saved);
    changing = true;
    try {
      if (action === 'select' && (id === 'default' || next.profiles[id])) {
        next.active = id;
      } else if (action === 'remove' && provider) {
        delete next.profiles[id];
        if (next.active === id) next.active = 'default';
      } else if (action === 'configure' && provider) {
        const model = typeof input.model === 'string' && input.model.trim();
        const key = input.key === undefined ? next.profiles[id]?.key : input.key;
        if (!model || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model))
          throw fail(400, '请输入有效的模型 ID。');
        if (typeof key !== 'string' || !/^[!-~]{1,2048}$/.test(key))
          throw fail(400, '请输入该服务商的 API 密钥。');
        await verify(provider, model, key);
        next.profiles[id] = { model, key };
        next.active = id;
      } else throw fail(400, '请先配置这个模型。');
      await writeFile(file + '.writing', JSON.stringify(next), { mode: 0o600 });
      await rename(file + '.writing', file);
      saved = next;
      return list();
    } finally {
      changing = false;
    }
  }
  return { environment, status, list, change };
}
