// Use the same Playwright installation and browser variables as multiple-margin-notes.mjs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const quotes = ['先看岸边树木的倒影。', '再看远处的山色。'];
const paragraph = '抬头读一行，再回到诗句，找出作者观察景物的次序。';
const repeat = (n) => Array(n).fill(paragraph);
const parts = [
  [...repeat(10), '**' + quotes[0] + '**', ...repeat(2)],
  ['**' + quotes[1] + '**', ...repeat(28)],
];
const messages = parts.flatMap((p, i) => [
  { role: 'user', text: i ? '这一句呢？' : '从哪句话开始读？' },
  {
    role: 'assistant',
    text: p.join('\n\n'),
    ...(i ? { thinking: { text: repeat(3).join('\n') } } : {}),
  },
]);
const notes = parts.map((p, i) => {
  const start = p.join('').replaceAll('**', '').indexOf(quotes[i]);
  return {
    id: 'note-' + i,
    chatId: 'lesson',
    messageIndex: i * 2 + 1,
    start,
    end: start + quotes[i].length,
    quote: quotes[i],
    turns: [
      {
        requestId: 'saved-' + i,
        question: '这里在写什么？',
        answer: '这里写的是' + (i ? '远处的山。' : '近处的树。'),
      },
    ],
  };
});

async function settle(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      ),
  );
}
async function position(page, line, targetY) {
  await line.evaluate((el, y) => {
    const t = document.querySelector('#transcript');
    t.scrollTop += el.getBoundingClientRect().top - t.getBoundingClientRect().top - y;
  }, targetY);
  await settle(page);
}
async function geometry(page) {
  return page.evaluate(() => {
    const transcript = document.querySelector('#transcript');
    const rect = (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
    };
    const lines = [...transcript.querySelectorAll('strong')].map(rect);
    const cards = [...document.querySelectorAll('.margin-note-card')].map((el) => {
      const b = rect(el),
        answer = el.querySelector('.margin-note-answer p');
      const range = document.createRange();
      range.selectNodeContents(answer);
      const r = range.getClientRects()[0];
      const painted =
        !!r &&
        answer.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
      const onSurface = [6, b.height / 2, b.height - 6].some((y) =>
        el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + y)),
      );
      return { ...b, quote: el.querySelector('blockquote').textContent, painted, onSurface };
    });
    return { lines, cards, body: rect(transcript) };
  });
}
const side = (card, body) =>
  card.right <= body.x + 2 ? 'left' : card.x >= body.right - 2 ? 'right' : 'overlap';

async function run(browser, engine, width, url) {
  const phone = width < 500;
  const dual = width >= 1280;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 1000 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    if (process.env.QA_DEBUG) console.error(e.stack);
  });
  page.setDefaultTimeout(6000);
  const lines = page.locator('#transcript strong');
  const press = (locator) => (phone ? locator.tap() : locator.click());
  try {
    await page.goto(url + '/companion.html#chat=lesson');
    await page.locator('.margin-note-link').nth(1).waitFor();
    const first = lines.nth(0),
      second = lines.nth(1);
    // Open from the later passage first, so insertion order is different from source order.
    await position(page, second, 100);
    await press(second);
    await position(page, first, 95);
    await press(first);
    await settle(page);
    let g = await geometry(page);
    if (process.env.QA_DEBUG) console.log('opened', engine, width, JSON.stringify(g));
    assert.deepEqual(
      g.cards.map((c) => c.quote),
      quotes,
      'cards must be in the order of their passages',
    );
    if (phone) {
      assert.deepEqual(
        g.cards.map((c) => c.painted),
        [true, true],
      );
      assert.equal(await page.locator('.margin-note-form textarea:visible').count(), 0);
      assert.equal(await page.locator('[data-note-handle="move"]:visible').count(), 1);
    } else {
      await position(page, first, 160);
      g = await geometry(page);
      const [a, b] = g.cards;
      assert.ok(a.painted && b.painted, 'both answers are on screen');
      if (dual) {
        assert.deepEqual(
          new Set(g.cards.map((c) => side(c, g.body))),
          new Set(['left', 'right']),
          'both desktop margins are usable',
        );
        for (let i = 0; i < 2; i++)
          assert.ok(
            Math.abs(g.cards[i].y - g.lines[i].y) < 65,
            'card should sit near its own anchor: ' + JSON.stringify(g),
          );
        // Expand actual detail content in the second turn: only this passage moves.
        const detail = page.locator('#transcript .chat-thinking-details summary');
        await detail.click();
        await settle(page);
        const opened = await geometry(page);
        assert.ok(
          opened.lines[1].y - g.lines[1].y > 35,
          'opening details should move the later source',
        );
        for (let i = 0; i < 2; i++)
          assert.ok(
            Math.abs(opened.cards[i].y - g.cards[i].y - (opened.lines[i].y - g.lines[i].y)) < 8,
            'reflow must move each note only with its own passage',
          );
        await detail.click();
        await settle(page);
        g = await geometry(page);
      }
      const previous = g;
      await position(page, first, 100);
      g = await geometry(page);
      if (dual)
        for (let i = 0; i < 2; i++) {
          const sourceShift = g.lines[i].y - previous.lines[i].y;
          assert.ok(Math.abs(sourceShift) > 40);
          assert.ok(
            Math.abs(g.cards[i].y - previous.cards[i].y - sourceShift) < 6,
            'card should follow its own line on scroll',
          );
        }
      await position(page, first, -65);
      g = await geometry(page);
      assert.ok(
        g.lines[0].bottom < g.body.y && g.lines[1].y > g.body.y,
        'only the first source left the viewport',
      );
      assert.ok(
        !g.cards.find((c) => c.quote === quotes[0])?.onSurface,
        'first card must follow only its own source off-screen',
      );
      assert.ok(
        g.cards.find((c) => c.quote === quotes[1])?.painted,
        'second card must stay with the visible passage',
      );
      // Bring a later part of the lesson into view without closing its open notes.
      await position(page, second, -1200);
      g = await geometry(page);
      assert.ok(g.lines.every((l) => l.bottom < g.body.y));
      assert.ok(
        g.cards.every((c) => !c.onSurface),
        'old notes must leave the reading surface with their anchors',
      );
      await position(page, first, 160);
      g = await geometry(page);
      assert.ok(
        g.cards.length === 2 && g.cards.every((c) => c.painted),
        'both answers return beside their original lines',
      );
      if (process.env.QA_SCREENSHOT_DIR)
        await page.screenshot({
          path: path.join(
            process.env.QA_SCREENSHOT_DIR,
            'follow-notes-' + engine + '-' + width + '.png',
          ),
        });
      if (dual) {
        const rightCard = g.cards.find((c) => side(c, g.body) === 'right');
        const card = page
          .locator('.margin-note-card')
          .filter({ has: page.getByText(rightCard.quote, { exact: true }) });
        await press(card.locator('.margin-note-side'));
        await settle(page);
        g = await geometry(page);
        const switched = g.cards.find((c) => c.quote === rightCard.quote);
        assert.equal(side(switched, g.body), 'left');
        const [c, d] = g.cards;
        assert.ok(
          c.bottom <= d.y + 2 || d.bottom <= c.y + 2 || c.right <= d.x + 2 || d.right <= c.x + 2,
          'cards must not cover each other',
        );
      } else {
        const card = page.locator('.margin-note-card').first();
        if (side(g.cards[0], g.body) !== 'left') await press(card.locator('.margin-note-side'));
        await settle(page);
        g = await geometry(page);
        assert.equal(side(g.cards[0], g.body), 'left', 'mid-size desktop supports the left margin');
      }
      await page.locator('.margin-note-card .margin-note-close').last().click();
      await settle(page);
      g = await geometry(page);
      assert.equal(g.cards.length, 1);
      const current = side(g.cards[0], g.body);
      assert.notEqual(current, 'overlap');
      const control = page.locator('.margin-note-card .margin-note-side');
      await control.focus();
      await control.press('Enter');
      await settle(page);
      g = await geometry(page);
      assert.equal(side(g.cards[0], g.body), current === 'left' ? 'right' : 'left');
      assert.ok(g.cards[0].painted);
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      engine,
      width,
      phone
        ? 'source order and read-first sheet'
        : 'independent scroll, edge clipping, and left margin',
    );
  } finally {
    await page.close();
  }
}
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-margin-follow-'));
let server, host;
try {
  await writeFile(
    path.join(dir, 'state.json'),
    JSON.stringify({
      format: 1,
      pending: [],
      events: [],
      messages: [],
      chats: [{ id: 'lesson', title: '诗句', messages }],
      chatAnnotations: notes,
    }),
  );
  host = await openStudyHost({ dir, env: {} });
  server = createServer({}, host);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  for (const engine of process.argv[2] ? [process.argv[2]] : ['chromium', 'webkit']) {
    const browser =
      engine === 'webkit'
        ? await webkit.launch()
        : await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL });
    try {
      for (const width of process.argv[3] ? [Number(process.argv[3])] : [1440, 1280, 1140, 390])
        await run(browser, engine, width, url);
    } finally {
      await browser.close();
    }
  }
} finally {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  await host?.stop();
  await rm(dir, { recursive: true, force: true });
}
