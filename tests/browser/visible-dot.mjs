import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-visible-dot-'));
const browsers = [];
let host,
  server,
  now = Date.now();
try {
  host = await openStudyHost({
    dir,
    env: {},
    now: () => now,
    plan: async () => ({
      mode: 'model',
      action: 'invite',
      text: '昨天划的「终止条件」，今天一起看看吗？',
    }),
  });
  server = createServer({}, host);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/companion.html';
  const pages = [];
  for (const [engine, width] of [
    [chromium, 1440],
    [webkit, 390],
  ]) {
    const browser = await engine.launch(
      engine === chromium && process.env.BROWSER_CHANNEL
        ? { channel: process.env.BROWSER_CHANNEL }
        : {},
    );
    browsers.push(browser);
    const p = await browser.newPage({
      viewport: { width, height: 850 },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
    });
    await p.goto(url + '#chat');
    const dot = p.locator('#dot-trigger'),
      panel = p.locator('#dot-panel');
    await dot.click();
    await panel.getByRole('button', { name: '约个时间' }).waitFor();
    const bounds = await panel.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    await p.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await dot.click();
    await panel.getByRole('button', { name: '约个时间' }).click();
    await p.waitForURL(url + '#study');
    await p.goto(url + '#chat');
    pages.push(p);
  }
  const { id } = await host.documents.add(
    '递归.pdf',
    await readFile(new URL('../fixtures/course-documents/recursion.pdf', import.meta.url)),
  );
  const part = host.documents.read(id, 2),
    quote = '终止条件',
    start = part.text.indexOf(quote);
  assert.ok(start >= 0);
  await host.create({
    requestId: crypto.randomUUID(),
    annotation: {
      documentId: id,
      unit: 2,
      start,
      end: start + quote.length,
      quote,
      stuck: '为什么要停？',
    },
    wakeAt: now + 60000,
    timeZone: 'Asia/Singapore',
  });
  for (const p of pages) {
    await p.locator('#dot-trigger').click();
    await p.locator('#dot-quote').getByText(quote, { exact: true }).waitFor();
    assert.equal(await p.locator('#dot-trigger').getAttribute('data-invited'), null);
    await p.locator('.dot-close').click();
  }
  now += 60001;
  await host.tick();
  assert.equal(host.snapshot().agreement.status, 'invited');
  for (const p of pages) {
    await p.locator('#dot-trigger[data-invited]').waitFor();
    assert.equal(await p.locator('#dot-panel').isVisible(), false);
    await p.locator('#dot-trigger').click();
    await p
      .locator('#dot-message')
      .getByText(/昨天划的/)
      .waitFor();
    await p.getByRole('button', { name: '回到这句旁批', exact: true }).click();
    await p.waitForURL(url + '#document=' + id + '&unit=2&annotation=*');
    await p.getByRole('complementary', { name: '原文旁批' }).waitFor();
    await p.locator('#dot-trigger').click();
    await p.locator('#dot-panel').getByRole('button', { name: '回复同桌', exact: true }).click();
    await p.waitForURL(url + '#study');
  }
  console.log(
    'PASS Dot on desktop Chromium and mobile WebKit: idle, scheduled, passive invitation, original annotation and reply.',
  );
} finally {
  await Promise.all(browsers.map((b) => b.close()));
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await host?.stop();
  await rm(dir, { recursive: true, force: true });
}
