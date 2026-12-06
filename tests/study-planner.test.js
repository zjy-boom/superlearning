import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { openStudyHost } from '../server/study-host.js';
import { chooseInvitation } from '../server/study-planner.js';
import { wakeReceipt } from '../public/js/study-wake-receipt.js';

test('wake receipts distinguish scheduled work, historical decisions and local rules', () => {
  const agreement = { wakeAt: 100, version: 2, status: 'invited' };
  const events = [{ at: 105, label: '到约邀请已写入学习桌 · OpenDot 模型判断' }];
  assert.deepEqual(wakeReceipt(agreement, { events }), { at: 105, label: 'OpenDot 邀你起笔' });
  assert.equal(wakeReceipt({ ...agreement, wakeAt: 200 }, { events }).label, '查看约定记录');
  assert.equal(
    wakeReceipt({ ...agreement, status: 'scheduled' }, { events }).label,
    '已安排本地规则提醒',
  );
  events.push({ at: 110, wake: { mode: 'local', action: 'invite', version: 2 } });
  assert.match(wakeReceipt(agreement, { events }).label, /本地规则/);
});

test('an edit long before an agreed follow-up is only context', async () => {
  const minute = 60_000;
  const due = 120 * minute;
  const context = {
    due,
    followUp: true,
    lastInvitationAt: 0,
    recentNotes: [{ title: '积分练习', modifiedAt: minute }],
  };
  const result = await chooseInvitation({ goal: '复习积分' }, context);
  assert.equal(result.action, 'invite');
  assert.match(result.text, /积分练习/);
});

test('OpenDot commits send and silence at the first wake and distinguishes a model failure', async (t) => {
  const replies = [
    '{"action":"invite","text":"先把题目里的已知条件写一行。"}',
    '{"action":"wait"}',
    'not-json',
  ];
  const calls = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    calls.push({ url: req.url, key: req.headers.authorization, body: JSON.parse(body) });
    const content = replies.shift();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'test',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'test',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((r) => {
        http.close(r);
        http.closeAllConnections();
      }),
  );
  const root = path.resolve('.runtime');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(path.join(root, 'opendot-planner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    MODEL_BASE_URL: 'http://127.0.0.1:' + http.address().port + '/v1',
    MODEL_API_KEY: 'test-key',
    MODEL_NAME: 'test',
  };
  let now = Date.now();
  const host = await openStudyHost({ dir, env, now: () => now });
  t.after(() => host.stop());
  const sent = [];
  host.setChannel({
    send: async (text) => {
      sent.push(text);
      return { accepted: true };
    },
  });
  for (const [index, label] of ['OpenDot 模型判断', '同桌决定安静', '模型调用失败'].entries()) {
    if (index) await host.receive('学完了');
    if (index === 1) {
      host.memory.apply({
        action: 'add',
        requestId: 'remember-wake',
        kind: 'progress',
        topic: '积分',
        text: '换元法做到练习五',
      });
      const { code } = await host.obsidian.manage({ action: 'pair' });
      const { token } = await host.obsidian.pair({ code, folder: '复习' });
      await host.obsidian.sync(token, {
        seq: 1,
        op: 'upsert',
        path: '第四章/积分换元.md',
        mtime: now,
        markdown: '# 积分换元\n\n私人演算草稿留在仓库。',
        baseline: false,
      });
    }
    await host.create({ goal: '复习积分', material: '分部积分', wakeAt: now + 1000 });
    now += 1000;
    await host.tick();
    await host.tick();
    const snapshot = host.snapshot();
    const receipt = snapshot.events.findLast((entry) => entry.wake);
    assert.equal(snapshot.wakeModelConfigured, true);
    assert.equal(receipt.wake.version, snapshot.agreement.version);
    assert.equal(receipt.wake.mode, index === 2 ? 'unavailable' : 'model');
    assert.equal(receipt.wake.action, index === 0 ? 'invite' : 'wait');
    if (index === 1) {
      assert.equal(receipt.wake.memories, 1);
      assert.equal(receipt.wake.noteEdits, 1);
    }
    assert.ok(
      host.snapshot().events.some((e) => e.label.includes(label)),
      JSON.stringify(host.snapshot().events.map((e) => e.label)),
    );
  }
  assert.deepEqual(sent, ['先把题目里的已知条件写一行。']);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/v1/chat/completions');
  assert.equal(calls[0].key, 'Bearer test-key');
  assert.match(JSON.stringify(calls[0].body.messages), /分部积分/);
  const evidence = JSON.stringify(calls[1].body.messages);
  assert.match(evidence, /recentNoteEdits/);
  assert.match(evidence, /积分换元/);
  assert.match(evidence, /learningMemories/);
  assert.match(evidence, /换元法做到练习五/);
  assert.doesNotMatch(JSON.stringify(calls[0].body.messages), /换元法做到练习五/);
  assert.doesNotMatch(evidence, /私人演算|第四章\//);
});
