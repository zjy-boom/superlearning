import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { runToolTurn } from '../server/tool-harness.js';

const model = {
  MODEL_NAME: 'test',
  MODEL_BASE_URL: 'https://model.invalid',
  MODEL_API_KEY: 'test-key',
};
const name = '网络讲义.pptx';
const page = {
  documentId: 'allowed',
  name,
  kind: 'pptx',
  index: 2,
  label: '第 2 张',
  text: '握手需要三次。',
};
const documents = {
  get(id) {
    assert.equal(id, 'allowed');
    return { id, name, kind: page.kind, units: [{ index: 2, label: page.label }] };
  },
  read(id, index) {
    assert.equal(id, 'allowed');
    assert.equal(index, 2);
    return page;
  },
  search(query, id) {
    assert.equal(id, 'allowed');
    return query === '握手' ? [{ ...page, snippet: page.text }] : [];
  },
};
const attached = { documents, documentIds: ['allowed'] };
const fnCall = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const modelResponse = (message) => Response.json({ choices: [{ message }] });

test('numbered requests select the right kind of attachment and clarify ambiguous files', async () => {
  const docs = [
    { id: 'w', kind: 'docx', name: '讲义.docx' },
    { id: 'p', kind: 'pdf', name: '练习.pdf' },
    { id: 's', kind: 'pptx', name: '课堂.pptx' },
    { id: 'p2', kind: 'pdf', name: '习题二.pdf' },
  ];
  const service = {
    stat: (id) => docs.find((doc) => doc.id === id),
    read: (id, index) => ({
      documentId: id,
      index,
      name: service.stat(id).name,
      label: String(index),
      text: '正文',
    }),
  };
  const ask = (input, documentIds = ['w', 's', 'p']) =>
    runToolTurn({ input, documents: service, documentIds });
  for (const [input, expected] of [
    ['读第 2 页', 'p'],
    ['page #2', 'p'],
    ['slide 2', 's'],
    ['读第 2 段', 'w'],
    ['paragraph 2', 'w'],
  ]) {
    assert.equal((await ask(input)).sources[0].documentId, expected);
  }
  assert.match((await ask('读第2页', ['w', 's'])).text, /PDF/);
  const ambiguous = await ask('读第2页', ['p', 'p2']);
  assert.equal(ambiguous.sources, undefined);
  assert.match(ambiguous.text, /习题二\.pdf/);
  assert.equal((await ask('读习题二.pdf 第2页', ['p', 'p2'])).sources[0].documentId, 'p2');
});

test('MCP stdio and CLI execute real numeric tools without a model', async () => {
  const stats = await runToolTurn({ input: '/stats 10 -2 16 4' });
  assert.match(stats.text, /平均数 7，中位数 7/);
  assert.deepEqual(
    stats.toolCalls.map((t) => [t.kind, t.status]),
    [['cli', 'ok']],
  );
  const schedule = await runToolTurn({ input: '/review-plan 2028-02-28 1 2' });
  assert.match(schedule.text, /2028-02-29、2028-03-01/);
  assert.equal(schedule.toolCalls[0].kind, 'mcp');
  const invalid = await runToolTurn({ input: '/stats 1 ; echo test' });
  assert.equal(invalid.toolCalls[0].status, 'error');
  assert.equal((await runToolTurn({ input: '/review-plan 2027-02-29 2' })).toolCalls, undefined);
});
test('a provider can chain tools and only successful source lookups create citations', async (t) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const payload = JSON.parse(options.body);
    bodies.push(payload);
    if (bodies.length === 1)
      return modelResponse({
        tool_calls: [
          fnCall('a', 'document_read', { documentId: 'private', index: 2 }),
          fnCall('b', 'document_search', { query: '握手' }),
        ],
      });
    if (bodies.length === 2)
      return modelResponse({
        tool_calls: [fnCall('c', 'document_read', { documentId: 'allowed', index: 2 })],
      });
    return modelResponse({ content: '第 2 张讲握手需要三次。' });
  });
  const result = await runToolTurn({ input: '讲讲握手', env: model, ...attached });
  assert.deepEqual(bodies[0].tools.map((t) => t.function.name).sort(), [
    'cli_statistics',
    'document_outline',
    'document_read',
    'document_search',
    'mcp_review_schedule',
  ]);
  const replies = bodies[1].messages.filter((m) => m.role === 'tool');
  assert.deepEqual(
    replies.map((m) => m.tool_call_id),
    ['a', 'b'],
  );
  assert.match(replies[0].content, /请先/);
  assert.match(replies[1].content, /握手需要三次/);
  assert.equal(bodies[2].messages.at(-1).tool_call_id, 'c');
  assert.deepEqual(
    result.toolCalls.map((t) => t.status),
    ['error', 'ok', 'ok'],
  );
  assert.deepEqual(result.sources, [{ documentId: 'allowed', index: 2, name, label: '第 2 张' }]);
});
test('a selected attachment remains readable with no model or a tool-blind provider', async (t) => {
  const options = { input: '请读第 2 张', ...attached };
  const output = await runToolTurn(options);
  assert.match(output.text, /握手需要三次/);
  assert.equal(output.sources[0].index, 2);
  t.mock.method(globalThis, 'fetch', async () =>
    modelResponse({ content: '模型未检查原文的猜测' }),
  );
  const grounded = await runToolTurn({ ...options, env: model });
  assert.equal(grounded.text, output.text);
  const noHit = await runToolTurn({ ...options, input: '检索 测试', env: {} });
  assert.equal(noHit.sources, undefined);
  assert.match(noHit.text, /未找到/);
});
test('an unbounded model tool loop is stopped, and unknown functions cannot execute', async (t) => {
  let turns = 0;
  t.mock.method(globalThis, 'fetch', async () =>
    modelResponse({ tool_calls: [fnCall('call' + ++turns, 'run_shell', {})] }),
  );
  const response = await runToolTurn({ input: '处理一下', env: model });
  assert.match(response.text, /上限/);
  assert.equal(response.toolCalls, undefined);
  assert.ok(turns <= 5);
});
test('empty search hits cannot substantiate a claim; a separate CLI result survives an attachment', async (t) => {
  let mode = 'miss',
    round = 0;
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    if (round++ % 2)
      return modelResponse({
        content: mode === 'miss' ? '编造的课件内容。' : '这组数的平均数为 4。',
      });
    const call =
      mode === 'miss'
        ? fnCall('s', 'document_search', { query: '未出现' })
        : fnCall('c', 'cli_statistics', { values: [3, 5] });
    return modelResponse({ tool_calls: [call] });
  });
  const miss = await runToolTurn({ input: '查找不存在的内容', env: model, ...attached });
  assert.equal(miss.sources, undefined);
  assert.doesNotMatch(miss.text, /编造/);
  mode = 'cli';
  const stats = await runToolTurn({ input: '帮我计算 3 和 5 的均值', env: model, ...attached });
  assert.equal(stats.text, '这组数的平均数为 4。');
  assert.equal(stats.toolCalls.length, 1);
  let retries = 0;
  mock.mock.mockImplementation(async (_url, init) => {
    const payload = JSON.parse(init.body);
    if (!retries++) return new Response('tool calling unsupported', { status: 400 });
    assert.equal(payload.tools, undefined);
    assert.match(payload.messages.at(-1).content, /握手需要三次/);
    return modelResponse({ content: '第 2 张提到了三次握手。' });
  });
  const fallback = await runToolTurn({ input: '读第 2 张', env: model, ...attached });
  assert.equal(fallback.sources[0].index, 2);
  assert.equal(fallback.toolCalls.length, 1);
});
test('explicit remote MCP negotiates, lists and calls only approved read-only scalar tools', async (t) => {
  const calls = [];
  const property = {
    type: 'object',
    properties: { value: { type: 'integer', minimum: 1, maximum: 6 } },
    required: ['value'],
  };
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    assert.equal(req.headers.authorization, 'Bearer configured-token');
    const input = [];
    for await (const chunk of req) input.push(chunk);
    const data = JSON.parse(Buffer.concat(input));
    calls.push(data);
    if (!('id' in data)) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result;
    if (data.method === 'initialize')
      result = {
        protocolVersion: data.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'math', version: '1' },
      };
    if (data.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'double_number',
            description: 'Double a small number',
            annotations: { readOnlyHint: true },
            inputSchema: property,
          },
          { name: 'write_number', annotations: { readOnlyHint: false }, inputSchema: property },
          {
            name: 'send_text',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          },
        ],
      };
    if (data.method === 'tools/call')
      result = { content: [{ type: 'text', text: String(data.params.arguments.value * 2) }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: data.id, result }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const env = {
    KANSHAN_MCP_URL: 'http://127.0.0.1:' + server.address().port + '/mcp',
    KANSHAN_MCP_TOKEN: 'configured-token',
    KANSHAN_MCP_TOOLS: 'double_number,write_number,send_text',
  };
  const list = await runToolTurn({ input: '/mcp', env });
  assert.match(list.text, /double_number/);
  assert.doesNotMatch(list.text, /write_number|send_text/);
  const ok = await runToolTurn({ input: '/mcp double_number {"value":4}', env });
  assert.equal(ok.text, '8');
  assert.equal(ok.toolCalls[0].kind, 'mcp');
  const denied = await runToolTurn({ input: '/mcp double_number {"value":99}', env });
  assert.equal(denied.toolCalls[0].status, 'error');
  const toolCalls = calls.filter((c) => c.method === 'tools/call');
  assert.deepEqual(
    toolCalls.map((c) => c.params),
    [{ name: 'double_number', arguments: { value: 4 } }],
  );
  assert.ok(calls.some((c) => c.method === 'notifications/initialized'));
  const n = calls.length;
  await runToolTurn({ input: '/stats 2 6', env });
  assert.equal(calls.length, n);
  const original = globalThis.fetch;
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('https://model.invalid')) {
      const b = JSON.parse(init.body);
      seen.push(b);
      return modelResponse(
        seen.length === 1
          ? { tool_calls: [fnCall('external', 'mcp_remote_double_number', { value: 3 })] }
          : { content: '结果是 6。' },
      );
    }
    return original(url, init);
  });
  const asked = await runToolTurn({
    input: '/mcp 请把 3 翻倍',
    history: [{ role: 'user', text: 'private prior message' }],
    env: { ...env, ...model },
    ...attached,
  });
  assert.equal(asked.toolCalls[0].status, 'ok');
  assert.deepEqual(
    seen[0].tools.map((t) => t.function.name),
    ['mcp_remote_double_number'],
  );
  assert.doesNotMatch(JSON.stringify(seen[0].messages), /private prior message|网络讲义/);
});
