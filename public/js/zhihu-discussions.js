// Search stays with the selected passage. Opening a note never sends its text away.
export function mountZhihuSearch(details, note, addReference) {
  const form = details.querySelector('form');
  const input = form.querySelector('input');
  const submit = form.querySelector('button');
  const results = details.querySelector('ul');
  const status = details.querySelector('[role=status]');
  const more = details.querySelector('.margin-zhihu-more');
  let request;

  function updateLink() {
    const query = input.value.trim();
    more.hidden = !query;
    if (!query) return more.removeAttribute('href');
    const url = new URL('https://www.zhihu.com/search');
    url.searchParams.set('type', 'content');
    url.searchParams.set('q', query);
    more.href = url.href;
  }

  function showItems(items) {
    results.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.title;
      row.append(link);
      if (item.author) {
        const byline = document.createElement('small');
        byline.textContent = item.author;
        row.append(byline);
      }
      if (item.excerpt) {
        const excerpt = document.createElement('p');
        excerpt.textContent = item.excerpt;
        row.append(excerpt);
      }
      const use = document.createElement('button');
      use.type = 'button';
      use.textContent = '带回追问';
      use.onclick = () => {
        const reference = [
          '知乎《' + item.title + '》' + (item.author ? ' · ' + item.author : ''),
          item.excerpt && '知乎摘要：' + item.excerpt,
          item.url,
          '这段解释和我划的这句话有什么关系？',
        ]
          .filter(Boolean)
          .join('\n');
        const error = addReference(reference);
        if (error) status.textContent = error;
        else details.open = false;
      };
      row.append(use);
      results.append(row);
    }
    status.textContent = items.length
      ? '找到 ' + items.length + ' 条知乎讨论'
      : '没有找到相关讨论，试试换个关键词。';
  }

  const saved = note.zhihuDiscussion;
  const initial = saved?.query || note.turns.at(-1)?.question || note.quote;
  input.value = initial
    .trim()
    .slice(0, input.maxLength)
    .replace(/[\uD800-\uDBFF]$/u, '');
  updateLink();
  if (saved) showItems(saved.items);
  input.addEventListener('input', () => {
    request?.abort();
    request = null;
    submit.disabled = false;
    delete note.zhihuDiscussion;
    results.replaceChildren();
    status.textContent = '';
    updateLink();
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    const query = input.value.trim();
    if (request || !query) return;
    const current = new AbortController();
    request = current;
    submit.disabled = true;
    status.textContent = '正在查找知乎讨论…';
    results.replaceChildren();
    try {
      const response = await fetch('/api/companion/zhihu/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: current.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '暂时无法读取知乎讨论。');
      if (request !== current) return;
      note.zhihuDiscussion = { query, items: data.items };
      showItems(data.items);
    } catch (error) {
      if (request === current) {
        delete note.zhihuDiscussion;
        status.textContent =
          error instanceof TypeError || error instanceof SyntaxError
            ? '暂时连不上搜索服务，可以直接去知乎查看。'
            : error.message;
      }
    } finally {
      if (request === current) {
        request = null;
        submit.disabled = false;
      }
    }
  };
  return () => {
    request?.abort();
    request = null;
  };
}
