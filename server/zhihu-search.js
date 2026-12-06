import { parseHTML } from 'linkedom';

const fail = (status, message) => Object.assign(new Error(message), { status });
const contentHosts = new Set(['zhihu.com', 'www.zhihu.com', 'zhuanlan.zhihu.com']);

function plain(value, limit) {
  if (typeof value !== 'string') return '';
  const doc = parseHTML('<html><body></body></html>').document;
  doc.body.innerHTML = value.slice(0, 8000);
  for (const node of doc.body.querySelectorAll('script,style')) node.remove();
  return Array.from(doc.body.textContent.trim().replace(/\s+/gu, ' ')).slice(0, limit).join('');
}

export async function searchZhihu(input, accessSecret) {
  const query = typeof input === 'string' && input.trim();
  if (!query || query.length > 120) throw fail(400, '请输入 1 至 120 字的搜索词。');
  if (!accessSecret?.trim()) throw fail(503, '当前工作区还未连接知乎站内搜索。');
  const endpoint = new URL('https://developer.zhihu.com/api/v1/content/zhihu_search');
  endpoint.searchParams.set('Query', query);
  endpoint.searchParams.set('Count', '3');
  let response, payload;
  try {
    response = await fetch(endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: 'Bearer ' + accessSecret.trim(),
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
        'Content-Type': 'application/json',
      },
    });
    payload = await response.json().catch(() => null);
  } catch {
    throw fail(502, '知乎搜索暂时没有响应，请稍后重试。');
  }
  if (response.status === 429 || payload?.Code === 30001)
    throw fail(429, '知乎搜索已达到调用限制，请稍后重试。');
  if ([401, 403].includes(response.status) || payload?.Code === 20001)
    throw fail(503, '知乎站内搜索授权暂不可用。');
  if (!response.ok || payload?.Code !== 0 || !Array.isArray(payload.Data?.Items))
    throw fail(502, '暂时无法读取知乎的搜索结果。');
  const items = [];
  const seen = new Set();
  for (const row of payload.Data.Items) {
    if (typeof row?.Url !== 'string' || !URL.canParse(row.Url)) continue;
    const url = new URL(row.Url);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !contentHosts.has(url.hostname)
    )
      continue;
    const key = url.origin + url.pathname;
    const title = plain(row.Title, 180);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    items.push({
      title,
      author: plain(row.AuthorName, 80),
      excerpt: plain(row.ContentText, 180),
      url: url.href,
    });
    if (items.length === 3) break;
  }
  return items;
}
