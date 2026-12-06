import assert from 'node:assert/strict';
import test from 'node:test';
import { searchZhihu } from '../server/zhihu-search.js';

test('知乎搜索只发送确认后的关键词，保留署名及溯源链接', async (t) => {
  const original = 'https://www.zhihu.com/question/123/answer/456?utm_source=openapi';
  const row = {
    Title: '怎样理解<em>链式法则</em>？',
    AuthorName: '原作者',
    ContentText: '先看外层。',
    Url: original,
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(
      url.origin + url.pathname,
      'https://developer.zhihu.com/api/v1/content/zhihu_search',
    );
    assert.equal(url.searchParams.get('Query'), '链式法则');
    assert.equal(url.searchParams.get('Count'), '3');
    assert.equal(init.headers.Authorization, 'Bearer test-secret');
    assert.match(init.headers['X-Request-Timestamp'], /^\d{10}$/);
    assert.equal(init.redirect, 'error');
    return Response.json({
      Code: 0,
      Data: { Items: [row, row, { ...row, Url: 'https://example.org/not-zhihu' }] },
    });
  });
  assert.deepEqual(await searchZhihu('  链式法则 ', 'test-secret'), [
    { title: '怎样理解链式法则？', author: '原作者', excerpt: '先看外层。', url: original },
  ]);
});

test('缺少密钥和无效查询不会调用上游，额度不足和空结果可区分', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ Code: 30001, Message: 'upstream details' }),
  );
  await assert.rejects(searchZhihu('链式法则', ''), { status: 503 });
  await assert.rejects(searchZhihu(' ', 'test'), { status: 400 });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(searchZhihu('链式法则', 'test'), { status: 429 });
  fetch.mock.mockImplementation(async () => Response.json({ Code: 0, Data: { Items: [] } }));
  assert.deepEqual(await searchZhihu('无匹配', 'test'), []);
});
