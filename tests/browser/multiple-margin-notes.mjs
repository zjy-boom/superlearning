// Run with Playwright's browsers installed: node tests/browser/multiple-margin-notes.mjs
// PLAYWRIGHT_MODULE can point to an existing installation's index.mjs file URL.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const quotes = ['星垂平野阔，月涌大江流。', '落霞与孤鹜齐飞，秋水共长天一色。'];
const answers = ['「垂」写出天空低近原野的观感。', '「齐飞」让远处的画面动了起来。'];
const fullAnswers = answers.map((first) =>
  [first, ...Array(5).fill('再读一遍原句，试着把这处景象用自己的话说出来。')].join('\n\n'),
);
const questions = ['这个「垂」字怎么读？', '为什么这里用「齐飞」？'];
const messages = [
  { role: 'user', text: '两句诗各写了什么？' },
  { role: 'assistant', text: quotes.map((quote) => '**' + quote + '**').join('\n\n') },
];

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

// Verify a line of the answer is actually painted inside the card's scrollport.
// Playwright visibility alone also passes for cards hidden underneath another one.
async function visibleAnswer(locator) {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    for (const line of range.getClientRects()) {
      const x = (line.left + line.right) / 2;
      const y = (line.top + line.bottom) / 2;
      if (element.contains(document.elementFromPoint(x, y))) return true;
    }
    return false;
  });
}

async function drag(page, handle, dx, dy) {
  const rect = await handle.boundingBox();
  assert.ok(rect, 'drag handle must be onscreen');
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function exercise(browser, engine, width) {
  const followups = ['可以把「垂」换成「落」吗？', '可以把「齐飞」换成「独飞」吗？'];
  const mobile = width < 500;
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-multi-note-'));
  const arrived = [Promise.withResolvers(), Promise.withResolvers()];
  const release = [Promise.withResolvers(), Promise.withResolvers()];
  const answersOut = ['「落」暗示下落，「垂」偏向静景。', '「独飞」会减弱画面中并行的意味。'];
  const received = [];
  const model = http.createServer(async (req, res) => {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    const body = JSON.parse(Buffer.concat(bytes));
    const facts = JSON.parse(body.messages.at(-1).content);
    if (facts.question === '新划线能独立保存吗？') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: '这是第三条旁批自己的回答。' } }],
        }),
      );
      return;
    }
    const i = followups.indexOf(facts.question);
    if (i < 0) {
      res.writeHead(400).end();
      return;
    }
    received[i] = facts;
    arrived[i].resolve();
    await release[i].promise;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: answersOut[i] } }] }),
    );
  });
  let host, server, page;
  try {
    const env = {
      MODEL_BASE_URL: await listen(model),
      MODEL_NAME: 'fixture',
      MODEL_API_KEY: 'fixture',
    };
    const notes = quotes.map((quote, i) => ({
      id: 'note-' + i,
      chatId: 'poem',
      messageIndex: 1,
      quote,
      start: i ? quotes[0].length : 0,
      end: (i ? quotes[0].length : 0) + quote.length,
      turns: [{ requestId: 'saved-' + i, question: questions[i], answer: fullAnswers[i] }],
    }));
    await writeFile(
      path.join(dir, 'state.json'),
      JSON.stringify({
        format: 1,
        pending: [],
        events: [],
        messages: [],
        chatAnnotations: notes,
        chats: [
          { id: 'poem', title: '古诗', messages },
          { id: 'empty', title: '另一节课', messages },
        ],
      }),
    );
    host = await openStudyHost({ dir, env });
    server = createServer(env, host);
    const base = await listen(server);
    page = await browser.newPage({
      viewport: { width, height: mobile ? (width === 320 ? 667 : 844) : 900 },
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: width === 320 ? 'reduce' : 'no-preference',
    });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const press = (control) => (mobile ? control.tap() : control.click());
    const lines = page.locator('#transcript strong');
    const badges = page.locator('#transcript .margin-note-link');
    const panel = page.locator('#chat-margin-note');
    const cards = panel.locator('.margin-note-card');
    const card = (i) =>
      cards.filter({ has: page.locator('.margin-note-quote', { hasText: quotes[i] }) });
    const input = (i) => card(i).locator('textarea');
    const edit = async (i) => {
      if (!(await input(i).isVisible())) await press(card(i).locator('.margin-note-compose'));
      await input(i).waitFor();
    };
    await page.goto(base + '/companion.html#chat=poem');
    await badges.nth(1).waitFor();
    await press(lines.first());
    await panel.locator('.margin-note-answer').first().waitFor();
    await panel.evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {}))),
    );
    if (mobile) {
      assert.equal(await panel.locator('textarea:visible').count(), 0);
      assert.equal(
        await page.evaluate(() => /INPUT|TEXTAREA/.test(document.activeElement.tagName)),
        false,
      );
    } else {
      const before = await panel.boundingBox();
      await drag(page, panel.locator('[data-note-handle="bottom"]'), 0, -55);
      assert.ok((await panel.boundingBox()).height <= before.height - 35);
      await drag(page, panel.locator('[data-note-handle="bottom"]'), 0, 55);
    }
    // An existing note works without a Zhihu credential. Simulate a successful
    // search separately to verify attribution and the editable follow-up draft.
    const firstCard = card(0);
    const lookup = firstCard.locator('.margin-zhihu');
    const searchInput = lookup.getByRole('searchbox');
    const searchButton = lookup.getByRole('button', { name: '搜索', exact: true });
    const searches = [];
    page.on('request', (req) => {
      if (req.url().endsWith('/api/companion/zhihu/search')) searches.push(req.postDataJSON());
    });
    await press(lookup.locator('summary'));
    assert.equal(await searchInput.inputValue(), questions[0]);
    assert.equal(await searchInput.evaluate((el) => el === document.activeElement), false);
    await searchInput.fill('杜甫 旅夜书怀');
    assert.deepEqual(searches, []);
    await press(searchButton);
    await lookup.getByText('当前工作区还未连接知乎站内搜索。').waitFor();
    assert.equal(
      new URL(await lookup.locator('.margin-zhihu-more').getAttribute('href')).searchParams.get(
        'q',
      ),
      '杜甫 旅夜书怀',
    );
    const result = {
      title: '测试讨论',
      author: '测试作者',
      excerpt: '测试摘录。',
      url: 'https://www.zhihu.com/question/123/answer/456?utm_source=openapi',
    };
    await page.route('**/api/companion/zhihu/search', (route) =>
      route.fulfill({ json: { items: [result] } }),
    );
    await press(searchButton);
    const resultLink = lookup.getByRole('link', { name: result.title });
    await resultLink.waitFor();
    assert.equal(await resultLink.getAttribute('href'), result.url);
    assert.equal(await resultLink.getAttribute('target'), '_blank');
    await lookup.getByText(result.author).waitFor();
    await lookup.getByText(result.excerpt).waitFor();
    await edit(0);
    await input(0).fill(followups[0]);
    await press(lookup.getByRole('button', { name: '带回追问' }));
    const citedQuestion = await input(0).inputValue();
    assert.ok(citedQuestion.startsWith(followups[0]));
    for (const value of Object.values(result)) assert.ok(citedQuestion.includes(value));
    followups[0] = citedQuestion;
    assert.equal(await firstCard.locator('.margin-note-turn').count(), 1);
    assert.deepEqual(searches, [{ query: '杜甫 旅夜书怀' }, { query: '杜甫 旅夜书怀' }]);
    await input(0).fill('');
    if (await firstCard.locator('.margin-note-read').isVisible())
      await press(firstCard.locator('.margin-note-read'));
    await page.unroute('**/api/companion/zhihu/search');
    await press(lines.nth(1));
    assert.deepEqual(
      await badges.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-expanded'))),
      ['true', 'true'],
      'opening the second annotation must keep the first expanded',
    );
    for (let i = 0; i < 2; i++) {
      const answer = card(i).locator('.margin-note-answer p').first();
      await answer.waitFor();
      assert.equal(await answer.textContent(), answers[i]);
      assert.ok(await visibleAnswer(answer), 'answer ' + i + ' is clipped or covered');
    }
    if (process.env.QA_SCREENSHOT_DIR)
      await page.screenshot({
        path: path.join(
          process.env.QA_SCREENSHOT_DIR,
          'multi-note-' + engine + '-' + width + '.png',
        ),
      });
    if (mobile) {
      const before = await panel.boundingBox();
      await drag(page, panel.locator('[data-note-handle="move"]:visible'), 0, -48);
      const after = await panel.boundingBox();
      assert.ok(after.y < before.y - 24);
      assert.ok(
        Math.abs(after.height - before.height) < 1 && Math.abs(after.width - before.width) < 1,
      );
    }
    await edit(0);
    await input(0).fill(followups[0]);
    if (mobile && (await card(0).locator('.margin-note-read').isVisible()))
      await press(card(0).locator('.margin-note-read'));
    // Collapse with the original sentence, then reopen from its badge.
    await press(lines.first());
    assert.equal(await card(0).isVisible(), false);
    assert.ok(await card(1).isVisible());
    await press(badges.first());
    await edit(0);
    assert.equal(await input(0).inputValue(), followups[0]);
    await press(card(0).locator('.margin-note-send'));
    await Promise.race([
      arrived[0].promise,
      page.waitForTimeout(6000).then(() => {
        throw Error('first model request missing');
      }),
    ]);
    await edit(1);
    assert.equal(await input(1).inputValue(), '');
    await input(1).fill(followups[1]);
    await press(card(1).locator('.margin-note-send'));
    await Promise.race([
      arrived[1].promise,
      page.waitForTimeout(6000).then(() => {
        throw Error('second concurrent request missing');
      }),
    ]);
    release[1].resolve();
    await card(1).getByText(answersOut[1], { exact: true }).waitFor();
    assert.equal(await card(0).getByText(answersOut[1]).count(), 0);
    assert.equal(await card(0).locator('.margin-note-answer').count(), 1);
    await press(card(0).locator('.margin-note-close'));
    assert.ok(
      await card(1).isVisible(),
      'closing a pending annotation should leave its sibling open',
    );
    await page.evaluate(() => {
      location.hash = 'chat=empty';
    });
    await page.waitForFunction(
      () =>
        document.getElementById('chat-margin-note').hidden &&
        !document.querySelector('.margin-note-link'),
    );
    const saved = page.waitForResponse(
      (r) => r.url().endsWith('/api/companion/annotations') && r.request().method() === 'POST',
    );
    release[0].resolve();
    assert.equal((await saved).status(), 200);
    assert.equal(await cards.locator('.margin-note-answer:visible').count(), 0);
    for (let i = 0; i < 2; i++) {
      assert.equal(received[i].quote, quotes[i]);
      assert.equal(received[i].question, followups[i]);
      assert.deepEqual(received[i].previousQuestions, [
        { question: questions[i], answer: fullAnswers[i] },
      ]);
      assert.equal(
        host.annotations
          .list('poem')
          .find((n) => n.id === notes[i].id)
          .turns.at(-1).answer,
        answersOut[i],
      );
    }
    assert.deepEqual(host.annotations.list('empty'), []);
    assert.deepEqual(host.chats().find((t) => t.id === 'poem').messages, messages);
    await page.goto(base + '/companion.html#chat=poem');
    await badges.nth(1).waitFor();
    for (let i = 0; i < 2; i++) {
      await press(badges.nth(i));
      await card(i).getByText(answersOut[i], { exact: true }).waitFor();
    }
    // Open a new, shorter selection while two saved notes remain open.
    await lines.first().evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const text = walker.nextNode();
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 2);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await press(page.locator('#chat-margin-ask'));
    const shortCard = cards.filter({ has: page.getByText('星垂', { exact: true }) });
    await shortCard.waitFor();
    assert.equal(await cards.count(), 3);
    const textBox = shortCard.locator('textarea');
    if (!(await textBox.isVisible())) await press(shortCard.locator('.margin-note-compose'));
    await textBox.fill('新划线能独立保存吗？');
    await press(shortCard.locator('.margin-note-send'));
    await shortCard.getByText('这是第三条旁批自己的回答。', { exact: true }).waitFor();
    assert.equal(host.annotations.list('poem').length, 3);
    await press(shortCard.locator('.margin-note-close'));
    assert.equal(await cards.count(), 2);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      engine,
      width,
      'two visible answers; independent draft, close, and concurrent replies; persisted, thread-isolated',
    );
  } finally {
    release.forEach((r) => r.resolve());
    await page?.close();
    await stop(server);
    await host?.stop();
    await stop(model);
    await rm(dir, { recursive: true, force: true });
  }
}

for (const engine of process.argv[2] ? [process.argv[2]] : ['chromium', 'webkit']) {
  const browser =
    engine === 'webkit'
      ? await webkit.launch()
      : await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL });
  try {
    for (const width of process.argv[3] ? [Number(process.argv[3])] : [1440, 390, 320])
      await exercise(browser, engine, width);
  } finally {
    await browser.close();
  }
}
