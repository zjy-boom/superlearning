import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../../server/index.js';
import { openStudyHost } from '../../server/study-host.js';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = await mkdtemp(path.join(tmpdir(), 'kanshan-picker-'));
const originalFetch = globalThis.fetch;
const calls = [];
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).hostname, 'api.openai.com');
  if (options.headers.Authorization !== 'Bearer fixture-key')
    return new Response('', { status: 401 });
  const body = JSON.parse(options.body);
  calls.push(body);
  return Response.json({
    choices: [{ message: { role: 'assistant', content: '模型切换成功。' }, finish_reason: 'stop' }],
  });
};
async function check(engine, mobile) {
  const env = {
    MODEL_BASE_URL: 'https://api.deepseek.com',
    MODEL_API_KEY: 'fixture-default',
    MODEL_NAME: 'deepseek-flash',
  };
  const host = await openStudyHost({ dir: path.join(root, engine.name()), env });
  const server = createServer(env, host);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await engine.launch(
      !mobile && process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {},
    );
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 800 },
      hasTouch: mobile,
      isMobile: mobile,
      timezoneId: mobile ? 'Asia/Shanghai' : 'America/New_York',
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // The same instant crosses 18:00 in Shanghai and 05:00 in New York.
    await page.clock.install({ time: new Date('2026-12-04T09:59:50Z') });
    await page.goto('http://127.0.0.1:' + server.address().port + '/companion.html#chat');
    const greeting = page.locator('kanshan-greeting');
    await greeting.getByText(mobile ? '下午好，同桌' : '夜深了，同桌').waitFor();
    await page.clock.fastForward(11000);
    await greeting.getByText(mobile ? '晚上好，同桌' : '早上好，同桌').waitFor();
    const trigger = page.locator('#model-status');
    await trigger.getByText('DeepSeek · deepseek-flash', { exact: true }).waitFor();
    await page.locator('#ask').fill('最近学了什么？');
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: '模型设置' });
    await dialog.getByLabel('服务商').selectOption('openai');
    await dialog.getByLabel('API 密钥').fill('invalid');
    await dialog.getByRole('button', { name: '验证并使用' }).click();
    await dialog
      .getByRole('alert')
      .getByText(/密钥无效/)
      .waitFor();
    assert.equal(host.models.status().active, 'default');
    await dialog.getByLabel('API 密钥').fill('fixture-key');
    await dialog.getByRole('button', { name: '验证并使用' }).click();
    await trigger.getByText('OpenAI · gpt-4.1-mini', { exact: true }).waitFor();
    assert.equal(await page.locator('#ask').inputValue(), '最近学了什么？');
    assert.equal(await page.locator('#chat-thinking').evaluate((e) => e.hidden), true);
    await page.locator('#ask-send').click();
    await page.locator('#transcript').getByText('模型切换成功。').waitFor();
    assert.equal(calls.at(-1).model, 'gpt-4.1-mini');
    assert.ok(calls.at(-1).tools.length);
    await page.reload();
    await trigger.getByText('OpenAI · gpt-4.1-mini', { exact: true }).waitFor();
    await trigger.click();
    assert.equal(await dialog.getByLabel('API 密钥').inputValue(), '');
    await dialog.getByLabel('服务商').selectOption('default');
    await dialog.getByRole('button', { name: '使用此模型' }).click();
    await trigger.getByText('DeepSeek · deepseek-flash', { exact: true }).waitFor();
    assert.equal(await page.locator('#chat-thinking').evaluate((e) => e.hidden), false);
    assert.deepEqual(errors, []);
    console.log('PASS model picker and local greeting', engine.name());
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await host.stop();
  }
}
try {
  await check(chromium, false);
  await check(webkit, true);
} finally {
  globalThis.fetch = originalFetch;
  await rm(root, { recursive: true, force: true });
}
