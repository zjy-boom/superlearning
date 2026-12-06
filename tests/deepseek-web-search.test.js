import assert from 'node:assert/strict';
import test from 'node:test';
import { runToolTurn } from '../server/tool-harness.js';

const env = {
  MODEL_BASE_URL: 'https://api.deepseek.com',
  MODEL_API_KEY: 'test',
  MODEL_NAME: 'deepseek-flash',
};
const source = { url: 'https://example.org/course', title: '课程公告' };
const answer = (message) => Response.json({ choices: [{ message, finish_reason: 'stop' }] });

test('DeepSeek searches on request and returns distinct, safe citations with the reply', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.tools?.some((tool) => tool.type === 'deepseek_web_search')) {
      assert.equal(body.thinking.type, 'enabled');
      assert.ok(body.tools.every((tool) => tool.type !== 'function'));
      return answer({
        content: '公告在周五发布。',
        annotations: [source, source, { url: 'javascript:void(0)' }].map((url_citation) => ({
          type: 'url_citation',
          url_citation,
        })),
      });
    }
    if (body.messages.at(-1).role === 'tool') return answer({ content: '周五发布。' });
    return answer({
      tool_calls: [
        {
          id: 'search',
          type: 'function',
          function: { name: 'search_web', arguments: JSON.stringify({ query: '课程最新公告' }) },
        },
      ],
    });
  });
  const stages = [];
  const reply = await runToolTurn({
    env,
    input: '帮我联网查最新课程公告',
    deepThinking: true,
    webSearch: true,
    onProgress: (stage) => stages.push(stage),
  });
  assert.deepEqual(reply.webSources, [source]);
  assert.ok(stages.includes('searching'));
  assert.ok(calls[0].tools.some((tool) => tool.function?.name === 'search_web'));
});

test('normal chats and other providers do not advertise DeepSeek web search', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.ok(
      payload.tools.every(
        (tool) => !/web_search|search_web/.test(tool.function?.name || tool.type),
      ),
    );
    return answer({ content: '你好。' });
  });
  for (const settings of [
    { env },
    { env: { ...env, MODEL_BASE_URL: 'https://example.org' }, webSearch: true },
  ]) {
    const reply = await runToolTurn({ input: '你好', ...settings });
    assert.equal(reply.text, '你好。');
    assert.equal(reply.webSources, undefined);
  }
});

test('an uncited web result never becomes a verified source or a successful search', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.tools?.some((tool) => tool.type === 'deepseek_web_search'))
      return answer({ content: '没有查到来源。' });
    if (body.messages.at(-1).role === 'tool') return answer({ content: '已经确认。' });
    return answer({
      tool_calls: [
        {
          type: 'function',
          id: 'w',
          function: { name: 'search_web', arguments: '{"query":"发布日"}' },
        },
      ],
    });
  });
  const reply = await runToolTurn({ env, input: '联网查发布日', webSearch: true });
  assert.match(reply.text, /没有取得可核实/);
  assert.equal(reply.webSources, undefined);
  assert.equal(reply.toolCalls[0].status, 'error');
});
