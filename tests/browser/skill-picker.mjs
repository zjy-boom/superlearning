import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = await mkdtemp(path.join(tmpdir(), 'kanshan-tool-picker-'));

async function run(engine, width, height) {
  const configured = width === 320;
  const env = configured
    ? { MODEL_NAME: 'fixture', MODEL_BASE_URL: 'https://example.invalid', MODEL_API_KEY: 'fixture' }
    : {};
  const host = await openStudyHost({ dir: path.join(root, String(width)), env });
  const app = createServer(env, host);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = 'http://127.0.0.1:' + app.address().port + '/companion.html';
  let browser;
  try {
    browser = await engine.launch(
      engine === chromium && process.env.BROWSER_CHANNEL
        ? { channel: process.env.BROWSER_CHANNEL }
        : {},
    );
    const mobile = width < 500;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const thread = await host.chat({ skillId: 'checklist', text: '准备；复习' });
    await page.goto(base + '#chat=' + thread.id);
    await page.locator('#transcript .chat-markdown').waitFor();
    await page.locator('#ask').fill('春江水暖');
    const openPicker = async () => {
      await page.locator('#chat-tools').click();
      await page.locator('#chat-more-actions summary').click();
      await page.locator('#pick-skill').click();
      await page.getByRole('button', { name: '在对话中使用统计字数', exact: true }).waitFor();
    };
    await openPicker();
    await page.locator('#sl-back').click();
    assert.equal(new URL(page.url()).hash, '#chat=' + thread.id);
    assert.equal(await page.locator('#ask').inputValue(), '春江水暖');
    await openPicker();
    const use = page.locator('#sl-list .sl-use:visible');
    assert.equal(await use.count(), configured ? 6 : 4);
    assert.equal(
      await page.locator('#sl-list .sl-unavailable:visible').count(),
      configured ? 0 : 2,
    );
    const order = await page
      .locator('.sl-item:visible')
      .evaluateAll((items) => items.map((item) => Boolean(item.querySelector('.sl-use'))));
    assert.deepEqual(
      order,
      [...order].sort((a, b) => Number(b) - Number(a)),
    );
    assert.ok(
      await page.locator('#sl-folders').evaluate((select) => {
        const style = getComputedStyle(select);
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = style.fontSize + ' ' + style.fontFamily;
        const available =
          select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return ctx.measureText(select.selectedOptions[0].text).width <= available;
      }),
      'the default folder name fits in full',
    );
    assert.equal(await page.locator('#sl-list code:visible').count(), 0);
    assert.equal(
      await page.locator('#skills-view').evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      true,
    );
    if (process.env.SKILL_SCREENSHOTS)
      await page.screenshot({
        path: path.join(process.env.SKILL_SCREENSHOTS, 'skill-picker-' + width + '.png'),
      });
    await page.getByRole('button', { name: '在对话中使用统计字数', exact: true }).click();
    assert.equal(await page.locator('#ask').inputValue(), '春江水暖');
    assert.match(await page.locator('#skill-choice').innerText(), /统计字数/);
    await page.locator('#ask-send').click();
    await page
      .getByText('统计字数', { exact: true })
      .and(page.locator('#transcript .sl-trace-name'))
      .waitFor();
    assert.equal(
      host
        .chats()
        .find((c) => c.id === thread.id)
        .messages.at(-1).skillCalls[0].id,
      'word-count',
    );

    if (mobile) await page.locator('#toggle-side').click();
    await page.locator('#open-skills').click();
    await page.getByRole('button', { name: '参考目录', exact: true }).click();
    assert.equal(await use.count(), 0);
    await page.locator('#sl-search').fill('/hs-xray');
    await page.getByRole('button', { name: '查看读懂开源项目的说明', exact: true }).click();
    await page.locator('.sl-detail:visible').getByText('/hs-xray').waitFor();
    await page.locator('#sl-organize').click();
    await page.locator('#sl-add').click();
    await page.locator('#sl-editor input').fill('本周复习');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByText('文件夹已创建。', { exact: true }).waitFor();
    const folder = host.skills().folders.find((f) => f.name === '本周复习').id;
    assert.equal(await page.locator('#sl-folders').inputValue(), folder);
    await page.locator('#sl-file').setInputFiles({
      name: 'SKILL.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '---\nname: 自测提问\ndescription: 从笔记中出一道题。\n---\n给我一道题。',
      ),
    });
    await page.getByText('工具已导入。', { exact: true }).waitFor();
    await page.getByRole('heading', { name: '自测提问', exact: true }).waitFor();
    assert.equal(await use.count(), configured ? 1 : 0);
    assert.equal(host.skills().skills.find((s) => s.name === '自测提问').folderId, folder);
    await page.reload();
    await page
      .locator('#sl-folders option')
      .filter({ hasText: '本周复习' })
      .waitFor({ state: 'attached' });
    await page.locator('#sl-folders').selectOption(folder);
    await page.getByRole('button', { name: '查看自测提问的说明' }).click();
    await page.getByRole('combobox', { name: '移动 自测提问 到文件夹' }).selectOption('');
    await page.getByText('自测提问 已移入未归档。', { exact: true }).waitFor();
    assert.equal(host.skills().skills.find((s) => s.name === '自测提问').folderId, null);
    assert.deepEqual(errors, []);
    console.log(
      'PASS learning tool selection, chat return, reference-only and private import',
      width,
      height,
    );
  } finally {
    await browser?.close();
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    await host.stop();
  }
}

try {
  await run(chromium, 1366, 800);
  await run(webkit, 390, 844);
  await run(webkit, 320, 568);
} finally {
  await rm(root, { recursive: true, force: true });
}
