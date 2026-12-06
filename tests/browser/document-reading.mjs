import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fixtures = new URL('../fixtures/course-documents/', import.meta.url);
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-document-reading-'));
const calls = [];
const model = createHttpServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  calls.push(JSON.parse(Buffer.concat(chunks)).messages);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: '可以从这里举一个小例子。' } }],
    }),
  );
});
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function stop(server) {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
let host, server, browser;
try {
  const env = {
    MODEL_BASE_URL: await listen(model),
    MODEL_API_KEY: 'local-fixture',
    MODEL_NAME: 'test',
  };
  host = await openStudyHost({ dir, env });
  server = createServer(env, host);
  const base = await listen(server);
  browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL });
  const errors = [];
  for (const [kind, unit, quote] of [
    ['pdf', 2, '终止条件'],
    ['docx', 3, '缩小问题'],
    ['pptx', 2, '边界条件'],
  ]) {
    const mobile = kind === 'pptx';
    const p = await browser.newPage({
      viewport: { width: mobile ? 390 : 1440, height: 840 },
      hasTouch: mobile,
      isMobile: mobile,
    });
    p.on('pageerror', (err) => errors.push(err.message));
    p.setDefaultTimeout(15000);
    await p.goto(base + '/companion.html#chat');
    await p
      .locator('#chat-file')
      .setInputFiles(fileURLToPath(new URL('recursion.' + kind, fixtures)));
    await p.locator('#chat-attachments a').click();
    await p.getByLabel('定位原文').selectOption(String(unit));
    if (mobile) await p.getByRole('button', { name: '文字', exact: true }).click();
    const text = mobile ? p.locator('.document-transcript') :
      p.frameLocator('.document-visual iframe').locator(kind === 'pdf' ? '.preview-text-layer' : '[data-preview-unit="3"]');
    await text.waitFor();
    await p.waitForFunction(({ value, mobile }) => {
      const doc = document.querySelector('.document-visual iframe')?.contentDocument;
      const target = mobile ? document.querySelector('.document-transcript') : doc?.querySelector('#preview-stage');
      return target?.textContent.includes(value);
    }, { value: quote, mobile });
    await text.evaluate((el, value) => {
      const doc = el.ownerDocument;
      const start = el.textContent.indexOf(value);
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = doc.createRange();
      let offset = 0;
      while (walker.nextNode()) {
        const n = walker.currentNode;
        const next = offset + n.length;
        if (start >= offset && start < next) range.setStart(n, start - offset);
        if (start + value.length <= next) { range.setEnd(n, start + value.length - offset); break; }
        offset = next;
      }
      doc.getSelection().removeAllRanges();
      doc.getSelection().addRange(range);
    }, quote);
    await p.getByRole('button', { name: '问这句', exact: true }).click();
    const rail = p.getByRole('complementary', { name: '原文旁批' });
    const input = rail.getByRole('textbox', { name: '旁批问题' });
    if (mobile) {
      assert.equal(await input.isVisible(), false);
      await rail.getByRole('button', { name: '提问', exact: true }).click();
    }
    await input.fill('这一句怎么理解？');
    await rail.locator('.margin-note-send').click();
    await rail.getByText('可以从这里举一个小例子。', { exact: true }).waitFor();
    assert.ok(JSON.stringify(calls.at(-1)).includes(quote));
    await p.reload();
    if (!mobile) {
      await p.waitForFunction(() =>
        document.querySelector('.document-visual iframe')?.contentWindow.CSS.highlights.has('kanshan-document-note')
      );
    }
    await p.getByRole('button', { name: '旁批 1，' + quote }).click();
    await rail.getByText('这一句怎么理解？', { exact: true }).waitFor();
    if (kind === 'docx') {
      await rail.getByText('明天从这句继续', { exact: true }).click();
      await rail.getByRole('button', { name: '约好时间' }).click();
      await rail.getByRole('link', { name: /约在/ }).click();
      await p.getByRole('button', { name: '回到这句旁批' }).click();
      await rail.getByText('这一句怎么理解？', { exact: true }).waitFor();
      assert.equal(await p.getByLabel('定位原文').inputValue(), String(unit));
      assert.ok(p.url().includes('annotation='));
    }
    if (mobile) assert.equal(await input.isVisible(), false);
    await rail.getByRole('button', { name: '收起旁批 1' }).click();
    assert.equal(await rail.isVisible(), false);
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      true,
    );
    await p.close();
    console.log('PASS upload, open, annotate and reopen ' + kind);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await stop(server);
  await stop(model);
  await host?.stop();
  await rm(dir, { recursive: true, force: true });
}
