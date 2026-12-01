import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chooseInvitation } from '../server/study-planner.js';

const source = { documentId: 'a'.repeat(64), index: 3, label: '第 3 张', name: '递归.pptx' };
const agreement = { goal: '复习递归', material: '', timeZone: 'Asia/Shanghai', source };

test('the local invitation points to the agreed unit without claiming to have interpreted it', async () => {
  const decision = await chooseInvitation(agreement, { due: Date.now() });
  assert.equal(decision.action, 'invite');
  assert.ok(decision.text.includes(source.name) && decision.text.includes(source.label));
});

test('OpenDot executes the bound course reader and receives its result on the next model turn', async (t) => {
  const requests = [];
  const endpoint = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    requests.push(JSON.parse(raw));
    const first = requests.length === 1;
    const chunks = first
      ? [
          {
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_bound_source',
                  type: 'function',
                  function: { name: 'read_agreed_source', arguments: '{}' },
                },
              ],
            },
            finish_reason: null,
          },
          { delta: {}, finish_reason: 'tool_calls' },
        ]
      : [
          {
            delta: {
              role: 'assistant',
              content: '{"action":"invite","text":"先写出递归的终止条件，好吗？"}',
            },
            finish_reason: null,
          },
          { delta: {}, finish_reason: 'stop' },
        ];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const chunk of chunks)
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'source-test',
            object: 'chat.completion.chunk',
            model: 'test',
            choices: [{ index: 0, ...chunk }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        endpoint.close(resolve);
        endpoint.closeAllConnections();
      }),
  );
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'bound-document-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reads = [];
  const text = '每次调用都要更接近终止条件。';
  const decision = await chooseInvitation(
    agreement,
    {
      due: Date.now(),
      recentMessages: [],
      databasePath: path.join(dir, 'wake.sqlite'),
      documents: {
        async read(documentId, index) {
          reads.push({ documentId, index });
          return { ...source, text };
        },
      },
    },
    {
      MODEL_BASE_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
      MODEL_API_KEY: 'test',
      MODEL_NAME: 'test',
    },
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests[0].tools.map((tool) => tool.function.name),
    ['read_agreed_source'],
  );
  assert.deepEqual(reads, [{ documentId: source.documentId, index: source.index }]);
  assert.ok(!JSON.stringify(requests[0].messages).includes(text));
  assert.ok(
    requests[1].messages.some(
      (message) => message.role === 'tool' && JSON.stringify(message).includes(text),
    ),
  );
  assert.deepEqual(decision, {
    action: 'invite',
    mode: 'model',
    text: '先写出递归的终止条件，好吗？',
  });
  // On this wake the simulated model jumps straight to the same final answer.
  const unchecked = await chooseInvitation(
    agreement,
    {
      due: Date.now(),
      databasePath: path.join(dir, 'without-reading.sqlite'),
      documents: { read: () => assert.fail('the model skipped its tool') },
    },
    {
      MODEL_BASE_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
      MODEL_API_KEY: 'test',
      MODEL_NAME: 'test',
    },
  );
  assert.equal(unchecked.mode, 'local');
  assert.ok(unchecked.text.includes(source.label));
  assert.ok(!unchecked.text.includes('终止条件'));
});
