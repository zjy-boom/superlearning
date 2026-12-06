import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-document-preview-'));
const host = await openStudyHost({ dir, env: {} });
const server = createServer({}, host);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const localFile = (name) =>
  readFile(new URL('../fixtures/course-documents/' + name, import.meta.url));
let browser;
try {
  browser = await chromium.launch(
    process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {},
  );
  const page = await browser.newPage({ viewport: { width: 1000, height: 750 } });
  const external = [];
  const downloads = [];
  page.on('request', (req) => {
    if (/^https?:/.test(req.url()) && !req.url().startsWith(base + '/')) external.push(req.url());
    if (req.url().includes('download=1')) downloads.push(req.url());
  });
  await page.goto(base + '/review.html');
  await page.addStyleTag({ url: base + '/css/document-preview.css' });
  async function preview(name, bytes, index) {
    const file = await host.documents.add(name, bytes);
    const part = host.documents.read(file.id, index);
    await page.evaluate(
      async ({ file, part }) => {
        window.disposePreview?.();
        const main = document.createElement('main');
        document.body.replaceChildren(main);
        const { mountDocumentPreview } = await import('/js/document-preview.js');
        window.resolvePreviewRange = null;
        window.disposePreview = mountDocumentPreview(main, {
          file,
          part,
          onReady(resolve) {
            window.resolvePreviewRange = resolve;
          },
          onSelect(hit) {
            window.quoteHit = hit;
          },
        });
      },
      { file, part },
    );
    await page.waitForFunction(() => !!window.resolvePreviewRange, null, { timeout: 25000 });
    assert.equal(
      await page.locator('iframe').getAttribute('hidden'),
      null,
      name + ' rendered its original',
    );
    return { file, part };
  }
  async function select(part, quote) {
    const start = part.text.indexOf(quote);
    assert.ok(start >= 0);
    const value = await page.evaluate(
      ({ start, end }) => {
        const range = window.resolvePreviewRange(start, end);
        if (!range) return null;
        const selection = range.startContainer.ownerDocument.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return range.toString();
      },
      { start, end: start + quote.length },
    );
    assert.equal(value, quote);
    await page.waitForFunction((q) => window.quoteHit?.quote === q, quote);
    const hit = await page.evaluate(() => ({
      start: window.quoteHit.start,
      index: window.quoteHit.index,
      width: window.quoteHit.rect.width,
    }));
    assert.equal(hit.index, part.index);
    assert.equal(hit.start, start);
    assert.ok(hit.width > 0);
  }
  const pdf = await preview('递归.pdf', await localFile('recursion.pdf'), 2);
  assert.ok(await page.frameLocator('iframe').locator('canvas').count());
  await select(pdf.part, '递归的终止条件');
  const slide = await preview('课件.pptx', gunzipSync(await localFile('lecture-image.pptx.gz')), 2);
  await page.frameLocator('iframe').locator('img').first().waitFor({ state: 'visible' });
  await page.waitForFunction(() =>
    [...document.querySelector('iframe').contentDocument.querySelectorAll('img')].some(
      (img) => img.naturalWidth === 2048,
    ),
  );
  await select(slide.part, '第二张的边界条件');
  const slidePosition = await page.evaluate(() => {
    const rect = window.quoteHit.rect;
    document.querySelector('iframe').contentWindow.getSelection().removeAllRanges();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.waitForFunction(() => window.quoteHit === null);
  await page.mouse.move(slidePosition.left + 1, slidePosition.y);
  await page.mouse.down();
  await page.mouse.move(slidePosition.right - 1, slidePosition.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(() => window.quoteHit?.quote.includes('边界条件'), null, {
    timeout: 5000,
  });
  const firstSlide = host.documents.read(slide.file.id, 1);
  const before = downloads.length;
  await page.evaluate((part) => window.disposePreview.show(part), firstSlide);
  await select(firstSlide, '第一张的递归定义');
  assert.equal(downloads.length, before);
  await page.setViewportSize({ width: 390, height: 820 });
  const word = await preview('讲义.docx', await localFile('recursion.docx'), 3);
  await select(word.part, '缩小问题');
  const sheet = page.frameLocator('iframe').locator('section.docx');
  assert.ok((await sheet.boundingBox()).width <= 390);
  // A selection in a neighbouring paragraph carries its own original index.
  await page
    .frameLocator('iframe')
    .locator('article p')
    .first()
    .evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
  await page.waitForFunction(
    () => window.quoteHit?.index === 1 && window.quoteHit.quote === '递归基础',
  );
  await preview('图形.docx', await localFile('image-only.docx'), 1);
  await page.waitForFunction(() =>
    [...document.querySelector('iframe').contentDocument.images].some(
      (img) => img.naturalWidth === 100,
    ),
  );
  const picture = await preview('图形.pptx', await localFile('image-only.pptx'), 1);
  assert.equal(picture.part.text, '');
  await page.waitForFunction(() =>
    [...document.querySelector('iframe').contentDocument.images].some(
      (img) => img.naturalWidth === 100,
    ),
  );
  const scan = await preview('扫描件.pdf', await localFile('image-only.pdf'), 1);
  assert.equal(scan.part.text, '');
  assert.equal(
    await page
      .frameLocator('iframe')
      .locator('#preview-stage canvas')
      .evaluate((canvas) => {
        const ctx = canvas.getContext('2d');
        const pixel = ctx.getImageData(
          Math.round(canvas.width / 2),
          Math.round(canvas.height / 2),
          1,
          1,
        ).data;
        return pixel[0] > 210 && pixel[1] > 130 && pixel[2] < 110;
      }),
    true,
  );
  assert.deepEqual(external, []);
  console.log(
    'PDF, PowerPoint and Word original layout, images, selection offsets, mobile width and workspace-only requests passed.',
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  await host.stop();
  await rm(dir, { recursive: true, force: true });
}
