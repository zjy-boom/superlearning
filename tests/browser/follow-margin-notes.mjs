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
const denseQuotes = Array.from({ length: 12 }, (_, i) => '这是第' + (i + 1) + '处划线。');
const denseMessages = [
  { role: 'user', text: '这些句子分别怎样理解？' },
  {
    role: 'assistant',
    text: [...denseQuotes.map((q) => '**' + q + '**'), ...repeat(30)].join('\n\n'),
  },
];
const denseNotes = denseQuotes.map((quote, i) => {
  const start = denseQuotes.slice(0, i).join('').length;
  return {
    id: 'passage-' + i,
    chatId: 'dense',
    messageIndex: 1,
    quote,
    start,
    end: start + quote.length,
    turns: [{ requestId: 'q-' + i, question: '再说说这一句？', answer: repeat(3).join('\n\n') }],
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
    return {
      lines,
      cards,
      body: rect(transcript),
      canvas: rect(document.querySelector('#chat-view')),
    };
  });
}
const side = (card, body) =>
  card.right <= body.x + 2 ? 'left' : card.x >= body.right - 2 ? 'right' : 'overlap';

function checkOnlyOccupiedSide({ cards, body, canvas }) {
  const occupied = side(cards[0], body);
  assert.notEqual(occupied, 'overlap');
  assert.ok(
    cards.every((card) => side(card, body) === occupied),
    'all cards must be on the chosen side',
  );
  const freeGutter = occupied === 'right' ? body.x - canvas.x : canvas.right - body.right;
  assert.ok(freeGutter < 40, 'the empty side must not reserve a margin');
}

async function checkIndependentWidth(page, g) {
  const left = g.cards.find((c) => side(c, g.body) === 'left');
  const card = page
    .locator('.margin-note-card')
    .filter({ has: page.getByText(left.quote, { exact: true }) });
  const grip = card.locator('[data-card-handle="width"]');
  const handle = await grip.boundingBox();
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  const min = Number(await grip.getAttribute('aria-valuemin'));
  const max = Number(await grip.getAttribute('aria-valuemax'));
  const dx = max - left.width > left.width - min ? 26 : -26;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
  await settle(page);
  const after = await geometry(page);
  for (const previous of g.cards) {
    const now = after.cards.find((c) => c.quote === previous.quote);
    if (previous.quote === left.quote)
      assert.ok(Math.abs(now.width - left.width) > 8, 'drag must change the chosen rail width');
    else
      assert.ok(
        Math.abs(now.width - previous.width) <= 1,
        'resizing the left rail changed the right rail',
      );
  }
}

async function checkIndependentScroll(browser, engine, url) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 760 },
    reducedMotion: 'reduce',
  });
  try {
    await page.goto(url + '/companion.html#chat=dense');
    await page
      .locator('.margin-note-link')
      .nth(denseQuotes.length - 1)
      .waitFor();
    const lines = page.locator('#transcript strong');
    for (let i = denseQuotes.length - 1; i >= 0; i--) {
      await lines.nth(i).click();
      await settle(page);
    }
    await position(page, lines.first(), 45);
    const g = await geometry(page);
    assert.equal(g.cards.length, denseQuotes.length);
    for (const lane of ['left', 'right']) {
      const cards = g.cards.filter((c) => side(c, g.body) === lane);
      assert.ok(cards.length >= 3, 'both rails must hold several open notes');
      const sourceOrder = cards
        .slice()
        .sort((a, b) => denseQuotes.indexOf(a.quote) - denseQuotes.indexOf(b.quote));
      for (let i = 1; i < sourceOrder.length; i++)
        assert.ok(
          sourceOrder[i - 1].bottom <= sourceOrder[i].y + 2,
          'notes in one rail must follow source order without overlapping',
        );
    }
    const read = () =>
      page.evaluate(() => ({
        transcript: document.querySelector('#transcript').scrollTop,
        left: document.querySelector('[data-rail-scroll="left"]').scrollTop,
        right: document.querySelector('[data-rail-scroll="right"]').scrollTop,
      }));
    const before = await read();
    // Start the wheel over a visible note header/rail, outside its nested answer history.
    const point = await page.evaluate(() => {
      const sidebarText = [
        ...document.querySelectorAll('.margin-note-card[data-note-side="left"] h2'),
      ];
      for (const title of sidebarText) {
        const r = title.getBoundingClientRect();
        const x = r.left + r.width / 2,
          y = r.top + r.height / 2;
        if (title.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      const track = document.querySelector('[data-rail-scroll="left"]');
      const b = track.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    const left = page.locator('[data-rail-scroll="left"]');
    const delta = await left.evaluate((el) =>
      el.scrollTop < (el.scrollHeight - el.clientHeight) / 2 ? 175 : -175,
    );
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(
      (offset) =>
        Math.abs(document.querySelector('[data-rail-scroll="left"]').scrollTop - offset) > 30,
      before.left,
    );
    await settle(page);
    const moved = await read();
    assert.ok(
      Math.abs(moved.right - before.right) < 2,
      'scrolling the left margin must not move the right',
    );
    assert.ok(
      Math.abs(moved.transcript - before.transcript) < 2,
      'a margin wheel must not scroll the response',
    );
    // Once the reader takes control of one margin, it should keep their place while the source moves.
    await page.locator('#transcript').evaluate((el) => {
      el.scrollTop += 100;
    });
    await settle(page);
    const detached = await read();
    assert.ok(detached.transcript > moved.transcript + 75);
    assert.ok(
      Math.abs(detached.left - moved.left) < 2,
      'manual scrolling must retain the reading position',
    );
    await page.locator('[data-rail-follow="left"]').click();
    await settle(page);
    // Return to the same source position and check that following is reversible for this side.
    await page.locator('#transcript').evaluate((el, y) => {
      el.scrollTop = y;
    }, before.transcript);
    await settle(page);
    assert.ok(
      Math.abs((await read()).left - before.left) < 4,
      'rejoining must restore source-based positioning',
    );
    console.log(
      'PASS',
      engine,
      'both margins scroll independently, in passage order, with resume-follow',
    );
  } finally {
    await page.close();
  }
}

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
    await settle(page);
    if (!phone) {
      const single = await geometry(page);
      assert.equal(single.cards.length, 1);
      checkOnlyOccupiedSide(single);
      await position(page, second, -400);
      const retained = await geometry(page);
      assert.ok(
        retained.lines[1].bottom < retained.body.y && retained.cards[0].painted,
        'a lone open note stays readable after the original line scrolls away',
      );
    }
    await position(page, first, 95);
    await press(first);
    await settle(page);
    let g = await geometry(page);
    if (process.env.QA_DEBUG) console.log('opened', engine, width, JSON.stringify(g));
    if (phone) {
      assert.deepEqual(
        g.cards.map((c) => c.quote),
        quotes,
        'mobile notes use passage order',
      );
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
        await checkIndependentWidth(page, g);
        await position(page, first, 160);
        g = await geometry(page);
        assert.deepEqual(
          new Set(g.cards.map((c) => side(c, g.body))),
          new Set(['left', 'right']),
          'both desktop margins are usable',
        );
        for (let i = 0; i < 2; i++)
          assert.ok(
            Math.abs(g.cards.find((c) => c.quote === quotes[i]).y - g.lines[i].y) < 65,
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
            Math.abs(
              opened.cards.find((c) => c.quote === quotes[i]).y -
                g.cards.find((c) => c.quote === quotes[i]).y -
                (opened.lines[i].y - g.lines[i].y),
            ) < 8,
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
            Math.abs(
              g.cards.find((c) => c.quote === quotes[i]).y -
                previous.cards.find((c) => c.quote === quotes[i]).y -
                sourceShift,
            ) < 6,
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
        g.cards.find((c) => c.quote === quotes[0])?.painted,
        'first answer must remain readable after its source scrolls above the transcript',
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
        g.cards.every((c) => c.onSurface && c.painted),
        'both open notes must remain readable until the learner closes them',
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
        checkOnlyOccupiedSide(g);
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
      checkOnlyOccupiedSide(g);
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
        : 'single and independent margins, following and retaining the original passages',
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
      chats: [
        { id: 'lesson', title: '诗句', messages },
        { id: 'dense', title: '整页旁批', messages: denseMessages },
      ],
      chatAnnotations: [...notes, ...denseNotes],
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
      if (!process.argv[3] || Number(process.argv[3]) === 1440)
        await checkIndependentScroll(browser, engine, url);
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
