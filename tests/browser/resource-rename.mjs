import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-rename-'));
async function run(engine, mobile) {
  const host = await openStudyHost({ dir: path.join(dir, engine.name()), env: {} });
  const app = createServer({}, host);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  let browser;
  try {
    const tree = await host.changeProjects({ action: 'createProject', name: '实习准备' });
    const projectId = tree.projects[0].id;
    await host.changeProjects({ action: 'createProject', name: '已占用' });
    const folders = await host.changeProjects({
      action: 'createFolder',
      projectId,
      name: '第一章',
    });
    const chat = await host.chat({
      text: '整理成清单：阅读',
      location: { projectId, folderId: folders.folders[0].id },
    });
    const loose = await host.chat({ text: '统计字数：例子' });
    browser = await engine.launch(
      !mobile && process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {},
    );
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: 'reduce',
    });
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const base = 'http://127.0.0.1:' + app.address().port + '/companion.html#chat=' + chat.id;
    const treeArea = page.locator('#project-sidebar');
    const recent = page.locator('#threads');
    const dialog = page.getByRole('dialog');
    const name = dialog.getByLabel('新名称');
    async function edit(area, kind, old) {
      const trigger = area.getByRole('button', {
        name: '重命名' + kind + '「' + old + '」',
        exact: true,
      });
      if (!mobile) await trigger.locator('..').hover();
      await trigger.click();
      assert.equal(await name.inputValue(), old);
    }
    async function save(value) {
      await name.fill(value);
      await dialog.getByRole('button', { name: '保存' }).click();
    }
    const named = (area, title) => area.getByRole('button', { name: title, exact: true });
    await page.goto(base);
    await page.locator('#transcript .chat-markdown').waitFor();
    await page.locator('#ask').fill('留在输入框里的问题');
    if (mobile) await page.locator('#toggle-side').click();
    await edit(treeArea, '项目', '实习准备');
    await save('已占用');
    await dialog.getByRole('alert').getByText('这个位置已有相同的名称。').waitFor();
    assert.equal(await name.inputValue(), '已占用');
    await save('面试准备');
    await named(treeArea, '面试准备').waitFor();
    await edit(treeArea, '文件夹', '第一章');
    await save('练习题');
    await named(treeArea, '练习题').waitFor();
    await edit(treeArea, '对话', chat.title);
    await save('第一轮练习');
    await named(recent, '第一轮练习').waitFor();
    await edit(recent, '对话', '第一轮练习');
    await name.fill('不保存这次');
    await name.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await edit(recent, '对话', '第一轮练习');
    await save('第二轮练习');
    await named(treeArea, '第二轮练习').waitFor();
    await edit(recent, '对话', loose.title);
    await save('未归档笔记');
    await named(recent, '未归档笔记').waitFor();
    assert.equal(page.url(), base);
    assert.equal(await page.locator('#ask').inputValue(), '留在输入框里的问题');
    await page.reload();
    if (mobile) await page.locator('#toggle-side').click();
    await named(recent, '第二轮练习').waitFor();
    await named(treeArea, '第二轮练习').waitFor();
    await named(treeArea, '面试准备').waitFor();
    await named(treeArea, '练习题').waitFor();
    assert.deepEqual(host.chats().find((item) => item.id === chat.id).messages, chat.messages);
    assert.deepEqual(problems, []);
    console.log('PASS resource rename', engine.name(), mobile ? 'mobile' : 'desktop');
  } finally {
    await browser?.close();
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    await host.stop();
  }
}
try {
  await run(chromium, false);
  await run(webkit, true);
} finally {
  await rm(dir, { recursive: true, force: true });
}
