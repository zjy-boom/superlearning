import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
for (const [engine, width, height] of [
  [chromium, 1440, 900],
  [process.argv[2] === 'chromium' ? chromium : webkit, 390, 844],
]) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-reading-'));
  const host = await openStudyHost({ dir, env: {} });
  const app = createServer({}, host);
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
    const p = await browser.newPage({
      viewport: { width, height },
      hasTouch: width < 600,
      isMobile: width < 600,
      reducedMotion: 'reduce',
    });
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(base + '#desk');
    const feature = p.locator('.reading-feature');
    await feature.getByText('粘贴材料').waitFor();
    await p.locator('#demo-lesson').click();
    await p.locator('#reader-view').waitFor();
    assert.equal(await p.locator('#lesson-title').innerText(), '什么是间隔复习');
    await p.locator('#reader-back').click();
    await feature.getByText('粘贴材料').waitFor();
    await feature.click();
    await p.locator('#course-topic').fill('信号与系统');
    const chapter = '采样定理与信号的重构';
    const heading = '## ' + chapter;
    await p
      .locator('#course-source')
      .fill('第一段讨论连续信号。\n' + heading + '\n第三段讨论重构。');
    await p.locator('#course-form button[type=submit]').click();
    await p.getByText('第一段讨论连续信号。', { exact: true }).waitFor();
    await p.locator('#lesson-next').click();
    await p.getByText(heading, { exact: true }).waitFor();
    const secondPartUrl = p.url();
    const otherDevice = await browser.newPage();
    await otherDevice.goto(base + '#desk');
    await otherDevice.locator('.reading-feature').getByText('可从这里继续 · 第 2 段').waitFor();
    await otherDevice.locator('.reading-feature').click();
    await otherDevice.getByText(heading, { exact: true }).waitFor();
    await otherDevice.close();
    await p.locator('#segment-tabs button').first().click();
    await p.locator('#reader-back').click();
    await feature.getByText('本机上次打开 · 第 1 段').waitFor();
    await p.reload();
    await feature.click();
    await p.getByText('第一段讨论连续信号。', { exact: true }).waitFor();
    await p.goto(secondPartUrl);
    await p.getByText(heading, { exact: true }).waitFor();
    await p.locator('#reader-back').click();
    await feature.getByText('本机上次打开 · 第 2 段').waitFor();
    assert.equal(await feature.locator('.reading-chapter').getAttribute('title'), chapter);
    assert.equal(
      await feature.locator('small').evaluate((e) => getComputedStyle(e).whiteSpace),
      'nowrap',
    );
    await p.locator('#new-lesson').click();
    await p.locator('#course-source').fill('这份材料只有一段。');
    await p.locator('#course-form button[type=submit]').click();
    await p.getByRole('button', { name: '读懂了，完成本课' }).click();
    await p.getByRole('button', { name: '回到工作台' }).click();
    await feature.getByText('信号与系统').waitFor();
    const history = p.locator('.reading-history');
    await history.locator('summary').click();
    await history.getByText('已读完 · 共 1 段').waitFor();
    await history.getByRole('button', { name: /这份材料只有一段/ }).click();
    await p.locator('#segment-body').filter({ hasText: '这份材料只有一段。' }).waitFor();
    await p.locator('#reader-back').click();
    await feature.click();
    await p.getByText(heading, { exact: true }).waitFor();
    await p.locator('#lesson-next').click();
    await p.getByText('第三段讨论重构。', { exact: true }).waitFor();
    await p.locator('#lesson-next').click();
    await p.getByText('回到工作台', { exact: true }).click();
    await p.getByRole('heading', { name: '读过的材料' }).waitFor();
    await feature.getByText('信号与系统').waitFor();
    await feature.click();
    await p.getByText('第一段讨论连续信号。', { exact: true }).waitFor();
    await p.locator('#reader-back').click();
    await p.locator('#desk-view').waitFor();
    assert.equal(await p.getByRole('heading', { name: '进阶学习体验' }).count(), 0);
    assert.equal(await p.locator('.hub-activities').count(), 0);
    assert.equal(await p.locator('[href="#documents"]').first().isVisible(), true);
    assert.equal(
      await p.locator('.hub-inner').evaluate((e) => e.scrollWidth <= e.clientWidth),
      true,
    );
    await p.getByRole('button', { name: /从一篇笔记开始/ }).click();
    await p.locator('#nb-example').click();
    await p.locator('#nb-create').click();
    const reader = p.locator('#notebook-view');
    await reader.locator('.nb-reading').waitFor();
    const notebookId = new URLSearchParams(new URL(p.url()).hash.slice(1)).get('notebook');
    const { sections } = host.notebook(notebookId);
    const section = sections[1];
    if (width < 600) await reader.getByLabel('切换章节').selectOption(section.id);
    else await reader.getByRole('button', { name: section.title, exact: true }).click();
    await reader.locator('.nb-section-title').getByText(section.title, { exact: true }).waitFor();
    const sectionUrl =
      base + '#' + new URLSearchParams({ notebook: notebookId, section: section.id });
    await p.goto(sectionUrl + '&mode=quiz');
    await reader.getByLabel('你的答案').fill(section.quiz.answer);
    await reader.getByRole('button', { name: '核对答案' }).click();
    await reader.getByText('答对了', { exact: true }).waitFor();
    await reader.getByRole('button', { name: /学习工作台/ }).click();
    await p.getByRole('button', { name: /继续阅读/ }).click();
    await reader.locator('.nb-reading').waitFor();
    assert.equal(await reader.locator('.nb-section-title').innerText(), section.title);
    assert.match(p.url(), /mode=read/);
    assert.equal(
      await reader.getByRole('button', { name: /小测验|练一道题|抽认卡|探索|约下次练习/ }).count(),
      0,
    );
    await p.goto(sectionUrl + '&mode=quiz');
    await reader.getByText('你的作答：' + section.quiz.answer, { exact: true }).waitFor();
    const card = section.cards.at(-1);
    await p.goto(sectionUrl + '&mode=cards&item=' + card.id);
    await reader.getByText(card.front, { exact: true }).waitFor();
    await p.goto(sectionUrl + '&mode=explore&step=2');
    await reader.getByRole('heading', { name: '请求网页内容' }).waitFor();
    await p.goto(base + '#notebook=' + notebookId);
    await reader.locator('.nb-reading').waitFor();
    assert.equal(await reader.locator('.nb-section-title').innerText(), section.title);
    assert.equal(host.notebook(notebookId).sections[1].attempts.length, 1);
    assert.deepEqual(errors, []);
    console.log('PASS reading desk', width, height);
  } finally {
    await browser?.close();
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  }
}
