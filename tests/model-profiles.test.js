import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';

test('provider settings route actual chat calls, survive restart and stay private to a workspace', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-models-'));
  const defaults = {
    MODEL_BASE_URL: 'https://api.deepseek.com',
    MODEL_API_KEY: 'deployment-secret',
    MODEL_NAME: 'deepseek-flash',
  };
  const open = (id) => openStudyHost({ dir: path.join(dir, id), env: defaults });
  let host = await open('first');
  const other = await open('second');
  t.after(async () => {
    await host.stop();
    await other.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, key: options.headers.Authorization, body });
    if (options.headers.Authorization === 'Bearer rejected')
      return new Response('', { status: 401 });
    return Response.json({
      choices: [{ message: { role: 'assistant', content: '收到。' }, finish_reason: 'stop' }],
    });
  });
  assert.equal(host.models.status().company, 'DeepSeek');
  for (const [id, company, url, model] of [
    ['openai', 'OpenAI', 'https://api.openai.com/v1', 'gpt-4.1-mini'],
    ['anthropic', 'Anthropic', 'https://api.anthropic.com/v1', 'claude-sonnet-4-6'],
    ['hunyuan', '腾讯混元', 'https://tokenhub.tencentmaas.com/v1', 'hy3'],
    ['deepseek', 'DeepSeek', 'https://api.deepseek.com', 'deepseek-flash'],
  ]) {
    const key = id + '-secret';
    const info = await host.models.change({ action: 'configure', provider: id, model, key });
    assert.equal(info.company, company);
    assert.equal(info.modelName, model);
    assert.equal(info.deepThinkingAvailable, id === 'deepseek');
    assert.doesNotMatch(JSON.stringify(info), /-secret/);
    const answer = await host.chat({ text: '我们一起讨论一下这段文字好吗？' });
    assert.equal(answer.messages.at(-1).text, '收到。');
    const call = calls.at(-1);
    assert.equal(call.url, url + '/chat/completions');
    assert.equal(call.key, 'Bearer ' + key);
    assert.equal(call.body.model, model);
    assert.ok(call.body.tools?.length);
    assert.ok(call.body[id === 'openai' ? 'max_completion_tokens' : 'max_tokens'] > 0);
  }
  await assert.rejects(
    host.models.change({ action: 'configure', provider: 'openai', model: 'new', key: 'rejected' }),
    { status: 422 },
  );
  assert.equal(host.models.list().active, 'deepseek');
  await host.models.change({ action: 'select', provider: 'openai' });
  await host.stop();
  host = await open('first');
  assert.equal(host.models.status().company, 'OpenAI');
  assert.equal(host.models.environment().MODEL_API_KEY, 'openai-secret');
  assert.equal(other.models.list().active, 'default');
  assert.ok(other.models.list().providers.every((p) => p.model === ''));
  await host.models.change({ action: 'remove', provider: 'openai' });
  assert.equal(host.models.environment().MODEL_API_KEY, 'deployment-secret');
  await assert.rejects(host.models.change({ action: 'select', provider: 'openai' }), {
    status: 400,
  });
  assert.doesNotMatch(JSON.stringify(host.snapshot()), /-secret/);
});
