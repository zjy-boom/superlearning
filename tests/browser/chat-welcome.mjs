import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-welcome-'));
const host = await openStudyHost({ dir, env: {} });
const app = createServer({}, host);
app.listen(0, '127.0.0.1');
await once(app, 'listening');
const base = 'http://127.0.0.1:' + app.address().port + '/companion.html';

async function assertWelcome(page, greeting) {
  const welcome = page.locator('body[data-view="chat"] #welcome');
  await welcome.waitFor();
  assert.equal(await welcome.getByRole('heading', { level: 1 }).innerText(), greeting);
  const lines = (await welcome.innerText()).split(/\n+/u).map((line) => line.trim());
  assert.deepEqual(lines, [greeting, '有什么想一起琢磨的？']);
  assert.equal(await welcome.getByRole('link').count(), 0);
}

try {
  for (const [engine, width, height] of [
    [chromium, 1366, 800],
    [webkit, 390, 844],
  ]) {
    const mobile = width < 500;
    const browser = await engine.launch(
      engine === chromium && process.env.BROWSER_CHANNEL
        ? { channel: process.env.BROWSER_CHANNEL }
        : {},
    );
    try {
      const p = await browser.newPage({
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        timezoneId: 'Asia/Singapore',
        reducedMotion: 'reduce',
      });
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      await p.clock.setFixedTime(new Date('2026-12-04T00:43:00+08:00'));
      await p.route('**/api/companion/chats', (r) =>
        r.fulfill({
          json: {
            threads: [
              {
                id: 'sample',
                title: '回答样例',
                messages: [{ role: 'assistant', text: '从第一段开始。' }],
              },
            ],
            model: true,
            deepThinkingAvailable: true,
          },
        }),
      );
      await p.goto(base);
      await assertWelcome(p, '夜深了，同桌');
      assert.equal(await p.locator('[data-heat-preview]').isVisible(), false);
      assert.equal(await p.locator('#model-status').isVisible(), false);
      const input = p.locator('#ask');
      assert.equal(await input.isVisible(), true);
      const [panel, title, invitation, form] = await Promise.all([
        p.locator('#chat-view').boundingBox(),
        p.locator('#welcome h1').boundingBox(),
        p.getByText('有什么想一起琢磨的？', { exact: true }).boundingBox(),
        p.locator('#ask-form').boundingBox(),
      ]);
      assert(title.y >= panel.y && title.y + title.height <= invitation.y);
      assert(invitation.y + invitation.height < form.y);
      const welcomeBottom = mobile ? invitation.y + invitation.height : form.y + form.height;
      const groupCenter = (title.y + welcomeBottom) / 2;
      assert(
        groupCenter < panel.y + panel.height * 0.48,
        `welcome center at ${groupCenter} in panel from ${panel.y} to ${panel.y + panel.height}`,
      );
      assert(form.y >= 0 && form.y + form.height <= height);
      if (mobile)
        assert(
          height - form.y - form.height < 40,
          'composer should sit above the bottom safe area',
        );
      await p.locator('#chat-tools').click();
      for (const id of [
        'chat-upload',
        'chat-thinking',
        'pick-skill',
        'tool-study-reminder',
        'word-starter',
      ]) {
        assert.equal(await p.locator('#chat-tool-menu #' + id).isVisible(), true, id);
      }
      await p.locator('#word-starter').click();
      assert.match(await input.inputValue(), /统计字数/);
      assert.equal(await p.locator('#chat-tools').getAttribute('aria-expanded'), 'false');
      await p.goto(base + '#chat=sample');
      await p.locator('#transcript .chat-markdown').waitFor();
      assert.equal(await p.locator('#welcome').isVisible(), false);
      assert.equal(await p.locator('.ask-tools #chat-upload').isVisible(), true);
      if (mobile) await p.locator('#toggle-side').click();
      await p.locator('#home-nav').click();
      assert.equal(new URL(p.url()).hash, '#desk');
      await p.reload();
      await p.locator('#desk-view .heat-preview').waitFor();
      if (
        mobile &&
        !(await p
          .locator('#toggle-side')
          .evaluate((b) => b.getAttribute('aria-expanded') === 'true'))
      )
        await p.locator('#toggle-side').click();
      await p.locator('#new-chat').click();
      await p.locator('#welcome').waitFor();
      await p.clock.setFixedTime(new Date('2026-12-04T09:15:00+08:00'));
      let status = 'scheduled';
      await p.route('**/api/companion/state', (r) =>
        r.fulfill({
          json: {
            agreement: {
              id: 'plan',
              status,
              goal: '读懂 Z 变换',
              wakeAt: '2026-12-04T14:00:00+08:00',
            },
            messages: [],
            events: [],
          },
        }),
      );
      for (const stage of ['scheduled', 'invited']) {
        status = stage;
        await p.reload();
        await p.locator('#desk-view [data-study-glance][data-stage="' + stage + '"]').waitFor({
          state: 'attached',
        });
        await assertWelcome(p, '早上好，同桌');
      }
      if (mobile) await p.locator('#toggle-side').click();
      await p.locator('#open-study').click();
      await p.locator('#study-view').waitFor();
      assert.equal(await p.locator('#current-goal').innerText(), '读懂 Z 变换');
      assert.equal(await p.locator('#welcome').isVisible(), false);
      assert.deepEqual(errors, []);
      console.log('PASS chat welcome', width, height);
    } finally {
      await browser.close();
    }
  }
} finally {
  app.closeAllConnections();
  await new Promise((resolve) => app.close(resolve));
  await host.stop();
  await rm(dir, { recursive: true, force: true });
}
