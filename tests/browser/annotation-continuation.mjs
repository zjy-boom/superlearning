import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const quote = '调小权重，再算一次误差。';
const stuck = '我怎么知道该往哪边调？';
const style = '先拿两个具体数字试一下';
const invitation = '把权重从 0.30 调到 0.35，误差变大了。你想往哪边调？';
const calls = [];
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function close(server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
const model = http.createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = JSON.parse(Buffer.concat(parts));
  calls.push(body);
  if (body.stream) {
    const chunk = (delta, finish_reason) =>
      'data: ' +
      JSON.stringify({
        id: 'demo',
        model: 'test',
        object: 'chat.completion.chunk',
        created: 1,
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      '\n\n';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      chunk(
        { role: 'assistant', content: JSON.stringify({ action: 'invite', text: invitation }) },
        null,
      ) +
        chunk({}, 'stop') +
        'data: [DONE]\n\n',
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  const content = JSON.stringify(body.messages).includes('currentStudentMessage')
    ? JSON.stringify({ kind: 'message', reply: '好，试试 0.25。' })
    : '取 0.30 和 0.35，比较两次的误差。';
  res.end(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    }),
  );
});
let host, server, browser;
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-next-day-'));
try {
  const env = { MODEL_BASE_URL: await listen(model), MODEL_API_KEY: 'test', MODEL_NAME: 'test' };
  const message = { role: 'assistant', text: quote + '\n\n' + quote };
  await writeFile(
    path.join(dir, 'state.json'),
    JSON.stringify({
      format: 1,
      pending: [],
      events: [],
      messages: [],
      chats: [
        { id: 'weights', title: '权重', messages: [{ role: 'user', text: '怎么调整？' }, message] },
      ],
      chatAnnotations: [
        {
          id: 'second-note',
          chatId: 'weights',
          messageIndex: 1,
          start: quote.length,
          end: 2 * quote.length,
          quote,
          turns: [{ requestId: 'q1', question: stuck, answer: '我们可以从一个数开始。' }],
        },
      ],
    }),
  );
  let now = Date.now();
  host = await openStudyHost({ dir, env, now: () => now });
  const delivered = [];
  host.setChannel({
    type: 'webpush',
    send: async (...args) => {
      delivered.push(args);
      return { accepted: true };
    },
  });
  server = createServer(env, host);
  const url = (await listen(server)) + '/companion.html';
  browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL });
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const errors = [];
  for (const page of [desktop, phone]) page.on('pageerror', (err) => errors.push(err.message));
  await desktop.goto(url + '#chat=weights');
  await desktop.locator('.margin-note-link').click();
  const card = desktop.locator('.margin-note-card');
  await card.getByText('复盘一下', { exact: true }).click();
  await card.getByLabel('哪种讲法对你有用？').fill(style);
  await card.getByRole('button', { name: '下次这样讲' }).click();
  await card.getByText('记下了。下次讲题就照这个来。').waitFor();
  await card.getByText('明天从这句继续', { exact: true }).click();
  assert.equal(await card.getByLabel('上次卡在哪儿？').inputValue(), stuck);
  const proposed = await card.getByLabel('什么时候来找你？').inputValue();
  assert.ok(
    await desktop.evaluate((start) => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      return new Date(start).toDateString() === tomorrow.toDateString();
    }, proposed),
  );
  await card.getByRole('button', { name: '约好时间' }).click();
  await card.getByRole('link', { name: /约在/ }).waitFor();
  const a = host.snapshot().agreement;
  now = a.wakeAt;
  await host.tick();
  const payload = JSON.stringify(calls.find((call) => call.stream)?.messages);
  assert.ok(payload.includes(stuck) && payload.includes(quote) && payload.includes(style));
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0][3], a.id);
  assert.ok(!delivered[0][0].includes(stuck));
  await phone.goto(url + '#agreement=' + a.id);
  await phone.locator('#study-guidance').getByText(invitation).waitFor();
  await phone.locator('#reply-text').fill('我想先试 0.25');
  await phone.locator('#reply button').click();
  await phone.getByText('好，试试 0.25。', { exact: true }).first().waitFor();
  await phone.getByRole('button', { name: '回到这句旁批' }).click();
  await phone
    .locator('.margin-note-card .continuation-reply')
    .getByText(/我想先试 0.25/)
    .waitFor();
  assert.equal(await phone.evaluate(() => document.activeElement.tagName === 'TEXTAREA'), false);
  await desktop.goto(phone.url());
  await desktop.reload();
  await card.getByText(invitation, { exact: true }).waitFor();
  assert.equal(await card.locator('.continuation-reply').textContent(), '你接着写　我想先试 0.25');
  await card.locator('.margin-note-form textarea').fill('换一道类似的');
  await card.locator('.margin-note-send').click();
  await card.getByText('取 0.30 和 0.35，比较两次的误差。').waitFor();
  const facts = JSON.parse(calls.at(-1).messages.at(-1).content);
  assert.equal(facts.learningMemories[0].text, style);
  assert.equal(facts.lastStudy.firstReply, '我想先试 0.25');
  const remembered = host.memory.list().find((item) => item.source === 'reflection');
  host.memory.apply({ action:'forget', requestId:'end-reflection', id:remembered.id, revision:remembered.revision });
  assert.equal(host.annotations.list('weights')[0].continuation.invitation, invitation);
  assert.deepEqual(errors, []);
  console.log(
    'PASS desktop → next-day OpenDot → mobile reply → original desktop annotation with teaching reflection',
  );
} finally {
  await browser?.close();
  await close(server);
  await host?.stop();
  await close(model);
  await rm(dir, { recursive: true, force: true });
}
