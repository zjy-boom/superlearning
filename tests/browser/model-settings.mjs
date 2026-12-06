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
  if (new URL(url).hostname === 'api.deepseek.com') {
    const body = JSON.parse(options.body);
    const message = body.tools?.some((tool) => tool.type === 'deepseek_web_search')
      ? {
          content: '课程表周五发布。',
          annotations: [
            {
              type: 'url_citation',
              url_citation: { title: '课程公告', url: 'https://example.org/course' },
            },
          ],
        }
      : body.messages.at(-1).role === 'tool'
        ? { content: '查到了，周五发布。' }
        : {
            tool_calls: [
              {
                type: 'function',
                id: 'w',
                function: { name: 'search_web', arguments: '{"query":"课程表发布日期"}' },
              },
            ],
          };
    return Response.json({
      choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
    });
  }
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
    assert.equal(await trigger.isVisible(), true);
    await page.locator('#chat-tools').click();
    const modes = await page.locator('#chat-tool-menu button[aria-pressed]').evaluateAll((nodes) =>
      nodes.map((el) => {
        const rect = el.getBoundingClientRect();
        return { name: el.textContent.trim(), x: rect.x, y: rect.y, h: rect.height };
      }),
    );
    assert.deepEqual(
      modes.map((item) => item.name),
      ['深度思考', '联网搜索'],
    );
    assert.equal(modes[0].x, modes[1].x);
    assert.equal(modes[0].h, modes[1].h);
    assert.equal(modes[1].y - modes[0].y, modes[0].h);
    assert.equal(await page.locator('#tool-mcp, #tool-stats').count(), 0);
    await page.locator('#chat-tools').click();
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
    assert.equal(await page.locator('#chat-web-search').evaluate((e) => e.hidden), true);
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
    await page.locator('#chat-tools').click();
    const webToggle = page.getByRole('button', { name: '联网搜索' });
    await webToggle.click();
    await page.locator('#ask').fill('联网查一下，课程表什么时候发布？');
    await page.locator('#ask-send').click();
    await page.getByText('查到了，周五发布。').waitFor();
    await page.getByText('网页来源 · 1 处').click();
    assert.equal(
      await page.getByRole('link', { name: '课程公告' }).getAttribute('href'),
      'https://example.org/course',
    );
    await page.locator('#chat-tools').click();
    assert.equal(await webToggle.getAttribute('aria-pressed'), 'true');
    await webToggle.click();
    assert.equal(await page.locator('#chat-web-search').getAttribute('aria-pressed'), 'false');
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
