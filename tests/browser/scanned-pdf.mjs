import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as modelServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const fixture = new URL('../fixtures/course-documents/scanned-lesson.pdf', import.meta.url);
const quote = '每次解决一个问题';
const question = '请用一个简单的例子解释我划的这句话。';

export async function verifyScan(page, base) {
  const filename = '扫描阅读验收-' + crypto.randomUUID() + '.pdf';
  const headers = { Origin: base };
  let id;
  try {
    await page.goto(base + '/companion.html#chat');
    const uploaded = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().includes('/documents?name='),
    );
    await page
      .locator('#chat-file')
      .setInputFiles({
        name: filename,
        mimeType: 'application/pdf',
        buffer: await readFile(fixture),
      });
    const response = await uploaded;
    assert.equal(response.status(), 201);
    const saved = await response.json();
    assert.equal(saved.name, filename);
    id = saved.id;
    assert.match(id, /^[a-f0-9]{64}$/);
    const unitUrl = base + '/api/companion/documents?' + new URLSearchParams({ id, unit: '1' });
    const native = await (await page.request.get(unitUrl)).json();
    assert.equal(native.text, '');
    const posts = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).searchParams.has('ocr')) posts.push(r.url());
    });
    await page
      .locator('#chat-attachments')
      .getByRole('link', { name: filename, exact: true })
      .click();
    await page.getByText('已识别文字，可在原页划线提问。', { exact: true }).waitFor();
    const part = await (await page.request.get(unitUrl)).json();
    const from = part.text.indexOf(quote);
    assert.ok(from >= 0, 'Chinese scan transcription: ' + part.text);
    const selected = part.ocr.words
      .map((w, i) => ({ ...w, i }))
      .filter((w) => w.start < from + quote.length && w.end > from);
    const iframe = page.locator('.document-visual iframe');
    const frame = page.frameLocator('.document-visual iframe');
    const first = await frame.locator('.ocr-word').nth(selected[0].i).boundingBox();
    const last = await frame.locator('.ocr-word').nth(selected.at(-1).i).boundingBox();
    await page.mouse.move(first.x + 1, first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.x + last.width - 1, last.y + last.height / 2, { steps: 22 });
    await page.mouse.up();
    await page.getByRole('button', { name: '问这句', exact: true }).click();
    const rail = page.getByRole('complementary', { name: '原文旁批' });
    assert.equal((await rail.locator('blockquote').innerText()).trim(), quote);
    await rail.getByRole('textbox', { name: '旁批问题' }).fill(question);
    await rail.locator('.margin-note-send').click();
    await rail.locator('.margin-note-answer').waitFor({ timeout: 120000 });
    const reply = (await rail.locator('.margin-note-answer').first().innerText()).trim();
    assert.ok(reply.length > 4);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.waitForFunction(() =>
      document
        .querySelector('.document-visual iframe')
        ?.contentWindow.CSS.highlights.has('kanshan-document-note'),
    );
    assert.ok(await iframe.isVisible());
    await page.getByRole('button', { name: '旁批 1，' + quote }).click();
    assert.equal((await rail.locator('.margin-note-answer').innerText()).trim(), reply);
    assert.equal(posts.length, 1, 'Reopening the page uses its saved OCR');
    console.log(
      'Scanned PDF verified: original page, mouse selection, AI answer, mobile reload and one recognition. Quote: ' +
        quote,
    );
  } finally {
    if (id) {
      const deleted = await page.request.delete(base + '/api/companion/documents?id=' + id, {
        headers,
      });
      assert.ok(deleted.ok());
    }
  }
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-ocr-test-'));
  const inputs = [];
  const model = modelServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    inputs.push(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          { finish_reason: 'stop', message: { content: '先解决一个小问题，然后再走下一步。' } },
        ],
      }),
    );
  });
  let host, server, browser;
  try {
    const env = {
      MODEL_BASE_URL: await listen(model),
      MODEL_API_KEY: 'fixture',
      MODEL_NAME: 'test',
    };
    host = await openStudyHost({ dir, env });
    server = createServer(env, host);
    const base = await listen(server);
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(20000);
    await verifyScan(page, base);
    assert.ok(inputs.some((input) => input.includes(quote) && input.includes(question)));
  } finally {
    await browser?.close();
    for (const srv of [server, model])
      if (srv?.listening) {
        srv.closeAllConnections();
        await new Promise((resolve) => srv.close(resolve));
      }
    await host?.stop();
    await rm(dir, { recursive: true, force: true });
  }
}
