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
  decision = 'invite',
  now = Date.now();
try {
  host = await openStudyHost({
    dir,
    env: {},
    now: () => now,
    plan: async () => ({
      mode: 'model',
      action: decision,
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
    await p.locator('#dot-panel .dot-close').click();
    assert.equal(await p.locator('#dot-bubble').isVisible(), false);
    await p.locator('#ask').fill('我还在写这句话');
  }
  now += 60001;
  await host.tick();
  assert.equal(host.snapshot().agreement.status, 'invited');
  for (const [index, p] of pages.entries()) {
    await p.locator('#dot-trigger[data-invited]').waitFor();
    const bubble = p.locator('#dot-bubble');
    await bubble.waitFor();
    assert.equal(await bubble.locator('blockquote').textContent(), quote);
    assert.match(await bubble.locator('p').textContent(), /昨天划的/);
    assert.equal(await p.locator('#ask').evaluate((node) => node === document.activeElement), true);
    assert.equal(await p.locator('#ask').inputValue(), '我还在写这句话');
    const bounds = await bubble.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.x >= 0 && bounds.x + bounds.width <= p.viewportSize().width);
    assert.equal(await p.locator('#dot-panel').isVisible(), false);
    if (index === 0) {
      await bubble.getByRole('button', { name: '接着看这句' }).click();
    } else {
      await bubble.getByRole('button', { name: '收起这次邀请' }).click();
      await p.reload();
      await p.locator('#dot-trigger[data-invited]').waitFor();
      assert.equal(await bubble.isVisible(), false);
      await p.locator('#dot-trigger').click();
      await p.locator('#dot-original').click();
    }
    await p.waitForURL(url + '#document=' + id + '&unit=2&annotation=*');
    await p.getByRole('complementary', { name: '原文旁批' }).waitFor();
    await p.locator('#dot-trigger').click();
    await p.locator('#dot-panel').getByRole('button', { name: '回复同桌', exact: true }).click();
    await p.waitForURL(url + '#study');
  }
  await host.receive('学完了');
  decision = 'wait';
  await host.create({
    requestId: crypto.randomUUID(),
    goal: '复习递归',
    wakeAt: now + 60000,
    timeZone: 'Asia/Singapore',
  });
  now += 60001;
  await host.tick();
  assert.equal(host.snapshot().agreement.status, 'quiet');
  for (const p of pages) {
    await p.waitForFunction(
      () => !document.querySelector('#dot-trigger').hasAttribute('data-invited'),
    );
    assert.equal(await p.locator('#dot-bubble').isVisible(), false);
  }
  console.log(
    'PASS desktop Chromium and mobile WebKit: automatic invitation with quote, focus preserved, exact return, dismissal across reload, manual access and quiet decision.',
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
