import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { runToolTurn, supportsDeepThinking } from '../server/tool-harness.js';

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

const deepSeek = {
  ...model,
  MODEL_BASE_URL: 'https://api.deepseek.com/v1',
  MODEL_NAME: 'deepseek-flash',
};

test('DeepSeek thinking follows the requested mode and preserves the defaults of existing clients', async (t) => {
  const requests = [];
  const stages = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return modelResponse({ content: '按定义分两步说明。', reasoning_content: '先确认定义。' });
  });
  for (const mode of [true, false, undefined]) {
    const answer = await runToolTurn({
      input: '解释一下',
      env: deepSeek,
      deepThinking: mode,
      onProgress: (stage) => stages.push(stage),
    });
    assert.equal(answer.thinking?.text, mode ? '先确认定义。' : undefined);
    if (mode) assert.ok(answer.thinking.elapsedMs >= 0);
  }
  assert.deepEqual(
    requests.map((r) => r.thinking?.type),
    ['enabled', 'disabled', undefined],
  );
  assert.equal(requests[0].reasoning_effort, 'high');
  assert.ok(requests[0].max_tokens > requests[1].max_tokens);
  assert.equal(stages.filter((stage) => stage === 'thinking').length, 1);
  assert.equal(supportsDeepThinking(deepSeek), true);
  assert.equal(supportsDeepThinking({ ...deepSeek, MODEL_API_KEY: '' }), false);
  assert.equal(
    supportsDeepThinking({ ...deepSeek, MODEL_BASE_URL: 'https://api.deepseek.com.example.com' }),
    false,
  );
  await runToolTurn({ input: '解释', env: model, deepThinking: true });
  assert.equal(requests.at(-1).thinking, undefined);
  assert.equal(requests.at(-1).reasoning_effort, undefined);
  await runToolTurn({
    input: '解释',
    env: { ...deepSeek, MODEL_NAME: 'deepseek-reasoner' },
    deepThinking: false,
  });
  assert.equal(requests.at(-1).model, 'deepseek-flash');
  assert.equal(requests.at(-1).thinking.type, 'disabled');
});

test('deep attachment follow-ups retain tool-turn reasoning within the request and show only reasoning for accepted prose', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1)
      return modelResponse({
        reasoning_content: 'tool-routing-private',
        tool_calls: [fnCall('source', 'document_read', { documentId: 'allowed', index: 2 })],
      });
    if (requests.length === 2)
      return Response.json({
        choices: [
          {
            finish_reason: 'length',
            message: { content: '握手', reasoning_content: '核对原文。' },
          },
        ],
      });
    return modelResponse({ content: '三次。', reasoning_content: '补充次数。' });
  });
  const answer = await runToolTurn({
    input: '再讲讲',
    env: deepSeek,
    deepThinking: true,
    ...attached,
    history: [
      { role: 'user', text: '之前的问题' },
      { role: 'assistant', text: '上次的解释', thinking: { text: 'previous-private' } },
    ],
  });
  assert.equal(answer.text, '握手三次。');
  assert.equal(answer.thinking.text, '核对原文。\n\n补充次数。');
  assert.equal(answer.sources[0].index, 2);
  assert.ok(requests.every((r) => r.thinking.type === 'enabled' && r.max_tokens >= 8192));
  assert.match(JSON.stringify(requests[0].messages), /上次的解释/);
  assert.ok(requests[0].messages.every((m) => m.role !== 'assistant'));
  assert.match(JSON.stringify(requests[1].messages), /tool-routing-private/);
  assert.equal(requests[2].tools, undefined);
  assert.doesNotMatch(JSON.stringify(requests), /previous-private/);
  assert.doesNotMatch(JSON.stringify(answer), /tool-routing-private|previous-private/);
});

test('deep thinking has a bounded Unicode-safe display and ignores missing or malformed provider reasoning', async (t) => {
  let reason = '🦊'.repeat(10000);
  t.mock.method(globalThis, 'fetch', async () =>
    modelResponse({ content: '答复。', reasoning_content: reason }),
  );
  const ask = () => runToolTurn({ input: '解释', env: deepSeek, deepThinking: true });
  const answer = await ask();
  assert.ok(answer.thinking.text.length < reason.length);
  assert.ok(reason.startsWith(answer.thinking.text));
  assert.equal(answer.thinking.text.isWellFormed(), true);
  assert.equal(answer.thinking.truncated, true);
  for (reason of [undefined, '<tool_calls>discard</tool_calls>']) {
    const reply = await ask();
    assert.equal(reply.thinking?.text, undefined);
    assert.ok(reply.thinking.elapsedMs >= 0);
  }
  const local = await runToolTurn({ input: '/stats 1 2', env: deepSeek, deepThinking: true });
  assert.equal(local.thinking, undefined);
});

test('invalid model replies and changed memory cannot leave thinking attached to a fallback', async (t) => {
  const secret = 'discard-this-reasoning';
  let text = '<tool_calls>incorrect</tool_calls>',
    revision = 1;
  t.mock.method(globalThis, 'fetch', async () => {
    revision++;
    return modelResponse({ content: text, reasoning_content: secret });
  });
  const ask = (memory) =>
    runToolTurn({ input: '讲一下', env: deepSeek, deepThinking: true, memory });
  assert.doesNotMatch(JSON.stringify(await ask()), new RegExp(secret));
  text = '答复。';
  const makeRef = () => ({ id: 'r', revision, text: '背景' });
  const result = await ask({ recall: () => [makeRef()], list: () => [makeRef()] });
  assert.equal(result.memoryAction, 'changed');
  assert.equal(result.thinking, undefined);
});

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
test('a whole-document opinion reaches the model with the body and ending on its first request', async (t) => {
  const paragraphs = ['立项书', '学生在手机上先写一句', '桌面接力是下一步'];
  const doc = { id: 'a', name: '项目.docx', kind: 'docx' };
  const units = paragraphs.map((_, i) => ({ index: i + 1, label: '第 ' + (i + 1) + ' 段' }));
  const service = {
    get: () => ({ ...doc, units }),
    read: (_id, index) => ({
      documentId: doc.id,
      name: doc.name,
      ...units[index - 1],
      text: paragraphs[index - 1],
    }),
  };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return modelResponse({ content: '手机起笔很具体。桌面接力还应交代草稿打开的位置。' });
  });
  const answer = await runToolTurn({
    input: '你觉得这个文档怎么样？',
    env: model,
    documents: service,
    documentIds: [doc.id],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools, undefined);
  const evidence = requests[0].messages
    .filter((m) => m.role !== 'system')
    .map((m) => m.content)
    .join('\n');
  assert.match(evidence, /学生在手机上先写一句/);
  assert.match(evidence, /桌面接力是下一步/);
  assert.deepEqual(
    answer.sources.map((s) => s.index),
    [1, 2, 3],
  );
  assert.match(answer.text, /草稿打开的位置/);
});
test('an oversized follow-up batch gets a final answer using successful reads', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    if (!body.tools) return modelResponse({ content: '讲义中说握手需要三次（第 2 张）。' });
    const count = requests.length === 1 ? 3 : 4;
    return modelResponse({
      tool_calls: Array.from({ length: count }, (_, i) =>
        fnCall('read-' + i, 'document_read', { documentId: 'allowed', index: 2 }),
      ),
    });
  });
  const answer = await runToolTurn({ input: '握手需要几次？', env: model, ...attached });
  assert.equal(requests.length, 3);
  assert.equal(requests.at(-1).tools, undefined);
  assert.equal(requests.at(-1).messages.filter((m) => m.role === 'tool').length, 3);
  assert.equal(answer.toolCalls.length, 3);
  assert.match(answer.text, /讲义中说握手需要三次/);
});
test('a repeated length cutoff keeps the exact visible prefix once and marks it for continuation', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        { finish_reason: 'length', message: { content: '三次握手的例子清楚。建议补充的地方是，' } },
      ],
    }),
  );
  const answer = await runToolTurn({ input: '总结这个文档', env: model, ...attached });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(answer.text, '三次握手的例子清楚。建议补充的地方是，');
  assert.equal(answer.incomplete, true);
  assert.equal(answer.incompleteReason, 'length');
});
test('an indirect follow-up continues a cut-off tool-grounded answer, without repeating tools or private fields', async (t) => {
  const requests = [];
  const initial = '目前能证明的是系统能运行，还不能证明它';
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    const body = JSON.parse(opts.body);
    requests.push(body);
    if (requests.length === 1)
      return modelResponse({
        reasoning_content: 'private-provider-state',
        tool_calls: [fnCall('source', 'document_read', { documentId: 'allowed', index: 2 })],
      });
    if (requests.length === 2)
      return Response.json({
        choices: [
          {
            finish_reason: 'length',
            message: { content: initial, reasoning_content: 'hidden-final-state' },
          },
        ],
      });
    return Response.json({
      choices: [
        { finish_reason: 'stop', message: { content: '还不能证明它能帮助学生开始学习。' } },
      ],
    });
  });
  const answer = await runToolTurn({ input: '那你再来一次', env: model, ...attached });
  assert.equal(answer.text, initial + '能帮助学生开始学习。');
  assert.deepEqual(answer.generation, { finishReasons: ['length', 'stop'] });
  assert.equal(answer.incomplete, undefined);
  assert.equal(answer.toolCalls.length, 1);
  assert.equal(answer.sources[0].index, 2);
  assert.equal(
    requests[1].messages.find((m) => m.role === 'assistant').reasoning_content,
    'private-provider-state',
  );
  assert.equal(requests[2].tools, undefined);
  assert.match(JSON.stringify(requests[2].messages), /握手需要三次/);
  assert.doesNotMatch(
    JSON.stringify(requests[2].messages),
    /private-provider-state|hidden-final-state|tool_calls/,
  );
  assert.doesNotMatch(JSON.stringify(answer), /private-provider-state|hidden-final-state/);
});
test('manual continuation of a legacy partial uses saved prose and selected sources without repeating the old answer', async (t) => {
  let request;
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    request = JSON.parse(opts.body);
    return modelResponse({ content: '还不能证明它能改善学习。' });
  });
  const answer = await runToolTurn({
    input: '继续刚才未完成的回答，从中断处接着说。',
    history: [
      { role: 'user', text: '评价项目' },
      { role: 'assistant', text: '当前证据还不能证明它' },
    ],
    ...attached,
    env: model,
  });
  assert.equal(request.tools, undefined);
  assert.match(JSON.stringify(request.messages), /当前证据还不能证明它/);
  assert.match(JSON.stringify(request.messages), /握手需要三次/);
  assert.equal(answer.text, '能改善学习。');
});
test('a clean stop is never guessed from punctuation, while hard cutoffs are visible', async (t) => {
  let reason = 'stop',
    content = '正文'.repeat(6001);
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        {
          finish_reason: reason,
          message: { content },
        },
      ],
    }),
  );
  let answer = await runToolTurn({ input: '写文章', env: model });
  assert.deepEqual(answer.generation, { finishReasons: ['stop'] });
  assert.equal(answer.text, content);
  assert.equal(answer.incomplete, undefined);
  content = '不知道它';
  reason = 'insufficient_system_resource';
  answer = await runToolTurn({ input: '为什么', env: model });
  assert.equal(answer.text, content);
  assert.equal(answer.incompleteReason, 'interrupted');
  content = '正常结尾可以没有句号';
  reason = 'stop';
  answer = await runToolTurn({ input: '为什么', env: model });
  assert.equal(answer.incomplete, undefined);
  reason = 'content_filter';
  content = '';
  answer = await runToolTurn({ input: '为什么', env: model });
  assert.equal(answer.incomplete, undefined);
  assert.equal(fetch.mock.callCount(), 4);
  for (reason of [undefined, 'unknown-private-provider-value']) {
    content = '回答。';
    answer = await runToolTurn({ input: '再说一遍', env: model });
    assert.equal(answer.generation, undefined);
  }
});
test('host text bounds report only actual cuts and keep valid Unicode', async (t) => {
  let content = 'a'.repeat(32000);
  t.mock.method(globalThis, 'fetch', async () => modelResponse({ content }));
  const atLimit = await runToolTurn({ input: '列出记录', env: model });
  assert.equal(atLimit.text, content);
  assert.equal(atLimit.incomplete, undefined);
  content = 'a'.repeat(31999) + '🌳结尾';
  const clipped = await runToolTurn({ input: '列出记录', env: model });
  assert.equal(clipped.text, content.slice(0, 31999));
  assert.equal(clipped.incompleteReason, 'size');
});
test('a reasoning-only length cutoff or truncated tool request can recover without executing any inferred action', async (t) => {
  let mode = 'thinking',
    calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    if (++calls % 2)
      return Response.json({
        choices: [
          {
            finish_reason: 'length',
            message:
              mode === 'thinking'
                ? { reasoning_content: 'private', content: '' }
                : { content: null, tool_calls: [fnCall('x', 'schedule_study_reminder', {})] },
          },
        ],
      });
    const payload = JSON.parse(opts.body);
    assert.equal(payload.tools, undefined);
    assert.doesNotMatch(JSON.stringify(payload), /private|schedule_study_reminder/);
    return modelResponse({ content: '这里是一句完整的说明。' });
  });
  for (mode of ['thinking', 'tool']) {
    const reply = await runToolTurn({ input: '再说一遍', env: model });
    assert.equal(reply.text, '这里是一句完整的说明。');
    assert.equal(reply.toolCalls, undefined);
  }
  assert.equal(calls, 4);
});
test('a failed automatic continuation preserves partial Markdown without exposing internal output', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () =>
    ++calls === 1
      ? Response.json({
          choices: [
            { finish_reason: 'length', message: { content: '## 第一部分\n\n**还不能证明它' } },
          ],
        })
      : modelResponse({ content: '<｜｜DSML｜｜calls>private</｜｜DSML｜｜calls>' }),
  );
  const answer = await runToolTurn({ input: '详细说一说', env: model });
  assert.equal(answer.text, '## 第一部分\n\n**还不能证明它');
  assert.equal(answer.incomplete, true);
  assert.equal(calls, 2);
});
test('an attached project opinion gets real excerpts and a clean prose-only request', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return modelResponse({ content: '项目用三次握手说明了步骤。建议补上验证方法。' });
  });
  const answer = await runToolTurn({ input: '你觉得这个项目怎么样？', env: model, ...attached });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tools, undefined);
  assert.doesNotMatch(requests[0].messages[0].content, /document_read|documentId/);
  assert.match(requests[0].messages.map((m) => m.content).join('\n'), /握手需要三次/);
  assert.deepEqual(
    answer.toolCalls.map((tool) => tool.name),
    ['document_read'],
  );
  assert.match(answer.text, /验证方法/);
});
const rawInvocation =
  '<｜｜DSML｜｜calls>\n<｜｜DSML｜｜invoke name="schedule_study_reminder">\n<｜｜DSML｜｜parameter name="goal" string="true">内部标记</｜｜DSML｜｜parameter>\n</｜｜DSML｜｜invoke>\n</｜｜DSML｜｜calls>';
test('an inline provider invocation and a historical leak never reach the final answer or the next prompt', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return modelResponse({
      content: requests.length === 1 ? rawInvocation : '补充握手失败的例子，读者会更容易理解。',
    });
  });
  const answer = await runToolTurn({
    input: '那还能怎么改？',
    env: model,
    ...attached,
    history: [
      { role: 'user', text: '评价一下项目' },
      { role: 'assistant', text: rawInvocation },
    ],
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].tools, undefined);
  assert.doesNotMatch(JSON.stringify(requests), /DSML|内部标记/);
  assert.match(requests[1].messages.map((m) => m.content).join('\n'), /握手需要三次/);
  assert.deepEqual(
    answer.toolCalls.map((tool) => tool.name),
    ['document_read'],
  );
  assert.equal(answer.reminderProposal, undefined);
  assert.match(answer.text, /握手失败/);
});
test('a provider repeating inline invocations gets one retry and a readable failure', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return modelResponse({ content: rawInvocation });
  });
  const answer = await runToolTurn({ input: '帮我想想', env: model });
  assert.equal(calls, 2);
  assert.doesNotMatch(answer.text, /DSML|schedule_study_reminder/);
  assert.match(answer.text, /重试|再发/);
  assert.equal(answer.toolCalls, undefined);
});
test('even a provider emitting formal tool calls during a review-only answer cannot schedule anything', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    return modelResponse(
      attempts === 1
        ? {
            tool_calls: [fnCall('ignored', 'schedule_study_reminder', {})],
          }
        : { content: '可以补充说明握手的验证步骤。' },
    );
  });
  const answer = await runToolTurn({ input: '评价这个项目', env: model, ...attached });
  assert.equal(attempts, 2);
  assert.deepEqual(
    answer.toolCalls.map((t) => t.name),
    ['document_read'],
  );
  assert.match(answer.text, /验证步骤/);
});
test('a follow-up critique is grounded even when the model tries to answer without reading inherited files', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return modelResponse({
      content: body.tools ? '原文肯定有十一处问题。' : '先为三次握手补一张时序图。',
    });
  });
  const answer = await runToolTurn({
    input: '那我先改哪两处？',
    env: model,
    ...attached,
    history: [
      { role: 'user', text: '你觉得这个项目怎么样？', documentIds: ['allowed'] },
      { role: 'assistant', text: '可以加强解释。' },
    ],
  });
  assert.match(answer.text, /补一张时序图/);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)), /十一处/);
  assert.match(JSON.stringify(calls.at(-1).messages), /握手需要三次/);
  assert.equal(answer.toolCalls.length, 1);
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
