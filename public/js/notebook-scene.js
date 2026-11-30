const stations = [
  {
    name: '浏览器',
    short: 'www.example.org',
    glyph: '▣',
    title: '从一个网址出发',
    text: '你在浏览器里输入 www.example.org。域名方便记忆，建立网络连接时还需要服务器的 IP 地址。浏览器先查有没有仍然有效的地址记录。',
  },
  {
    name: '域名解析',
    short: 'DNS',
    glyph: '◎',
    title: '把域名查成地址',
    text: '本地没有记录时，系统会向 DNS 解析器查询。解析器可能直接使用缓存，也可能继续查询，最后把 IP 地址和有效期带回来。',
  },
  {
    name: '网站服务器',
    short: 'HTTPS',
    glyph: '▤',
    title: '请求网页内容',
    text: '有了地址，浏览器可以和目标服务器建立安全连接，发出 HTTP 请求。服务器返回状态码、响应头和网页内容，浏览器据此构建页面。',
  },
  {
    name: '网页',
    short: 'HTML · CSS',
    glyph: '▦',
    title: '把响应画到屏幕上',
    text: '浏览器解析 HTML，并按需加载样式、脚本和图片。你看到的完整页面，通常来自多次请求。',
  },
];
function elem(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function button(text, fn, cls) {
  const b = elem('button', text, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
export function renderExploration(target, { book, sectionId, openAction }) {
  const query = new URLSearchParams(location.hash.slice(1));
  const saved = book?.sections.find((s) => s.id === sectionId)?.exploration;
  let stage = Math.min(3, Math.max(0, Number(query.get('step') ?? saved?.step) || 0));
  if (!Number.isInteger(stage)) stage = 0;
  let cacheHit = query.has('step') ? query.get('cache') === 'yes' : saved?.cacheHit === true;
  if (cacheHit && stage === 1) stage = 2;
  const page = elem('div', null, 'nh-page nh-scene');
  const back = button(
    book ? '‹ 返回本节' : '‹ 学习工作台',
    () =>
      openAction(book ? { action: 'resume', notebookId: book.id, sectionId } : { action: 'home' }),
    'nh-back',
  );
  page.append(
    back,
    elem('h1', '一次网页请求'),
    elem('p', '点一个节点看它的工作，或逐步跟随一次请求。', 'nh-sub'),
  );
  const stageArea = elem('div', null, 'nh-scene-board');
  const controls = elem('div', null, 'nh-scene-controls');
  const steps = elem('div', null, 'nh-stations');
  steps.setAttribute('aria-label', '请求路径');
  const detail = elem('article', null, 'nh-step-detail');
  detail.setAttribute('aria-live', 'polite');
  stageArea.append(controls, steps);
  page.append(stageArea, detail);
  const actions = elem('div', null, 'nh-actions');
  const next = button(
    '下一步 →',
    () => {
      const path = cacheHit ? [0, 2, 3] : [0, 1, 2, 3];
      stage = path[(path.indexOf(stage) + 1) % path.length];
      draw();
    },
    'nh-primary',
  );
  actions.append(
    next,
    button(
      '问看山这个节点',
      () => {
        const s = stations[stage];
        const prompt =
          '我在学习“一次网页请求”中的“' +
          s.name +
          '”。' +
          s.text +
          ' 请用一个日常例子帮我理解这一步。';
        document.dispatchEvent(
          new CustomEvent('kanshan:hub-chat', { cancelable: true, detail: { text: prompt } }),
        );
      },
      'nh-button',
    ),
  );
  page.append(actions);
  const filing = elem('div', null, 'nh-scene-save');
  const feedback = elem('p', '', 'nh-note');
  feedback.setAttribute('role', 'status');
  async function persist(id, sid) {
    const res = await fetch('/api/companion/notebooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'scene',
        id,
        sectionId: sid,
        step: stage,
        cacheHit,
        requestId: crypto.randomUUID(),
      }),
    });
    const result = await res.json();
    if (!res.ok) throw Error(result.error || '保存失败。');
    document.dispatchEvent(new Event('kanshan:notebooks-changed'));
    if (!page.isConnected || target.hidden) return;
    if (!book) openAction({ action: 'explore', notebookId: id, sectionId: sid });
    else feedback.textContent = '已保存。下次从工作台继续，会回到这个节点。';
  }
  const save = button(
    book ? '保存探索位置' : '收藏到学习笔记本',
    async () => {
      save.disabled = true;
      try {
        if (book) await persist(book.id, sectionId);
        else {
          const response = await fetch('/api/companion/notebooks', { cache: 'no-store' }),
            data = await response.json();
          if (!response.ok) throw Error(data.error || '无法读取笔记本。');
          if (!data.notebooks.length) {
            feedback.textContent = '先建立一本笔记，就能把探索位置存进相应的章节。';
            return;
          }
          const label = elem('label', '笔记本与章节 '),
            books = elem('select'),
            sections = elem('select');
          books.setAttribute('aria-label', '收藏到笔记本');
          sections.setAttribute('aria-label', '收藏到章节');
          for (const b of data.notebooks) {
            const opt = elem('option', b.title);
            opt.value = b.id;
            books.append(opt);
          }
          const confirm = button(
            '保存到本节',
            async () => {
              confirm.disabled = true;
              try {
                await persist(books.value, sections.value);
              } catch (e) {
                feedback.textContent = e.message;
                confirm.disabled = false;
              }
            },
            'nh-primary',
          );
          async function listSections() {
            const id = books.value;
            confirm.disabled = true;
            sections.replaceChildren();
            try {
              const res = await fetch('/api/companion/notebooks?id=' + encodeURIComponent(id)),
                data = await res.json();
              if (id !== books.value) return;
              if (!res.ok) throw Error(data.error || '无法读取章节。');
              for (const s of data.sections) {
                const opt = elem('option', s.title);
                opt.value = s.id;
                sections.append(opt);
              }
              confirm.disabled = !sections.value;
            } catch (e) {
              feedback.textContent = e.message;
            }
          }
          books.onchange = listSections;
          label.append(books, sections);
          filing.replaceChildren(label, confirm, feedback);
          await listSections();
        }
      } catch (e) {
        feedback.textContent = e.message;
      } finally {
        save.disabled = false;
      }
    },
    'nh-link',
  );
  filing.append(save, feedback);
  page.append(filing);
  function draw() {
    controls.replaceChildren(
      ...['首次访问', '已有有效地址缓存'].map((name, i) => {
        const b = button(
          name,
          () => {
            cacheHit = !!i;
            stage = 0;
            draw();
          },
          'nh-toggle',
        );
        b.setAttribute('aria-pressed', String(cacheHit === !!i));
        return b;
      }),
    );
    steps.replaceChildren(
      ...stations.map((s, i) => {
        const b = button(
          '',
          () => {
            stage = i;
            draw();
          },
          'nh-station',
        );
        b.append(
          elem('span', s.glyph, 'nh-station-icon'),
          elem('strong', s.name),
          elem('small', cacheHit && i === 1 ? '本轮跳过' : s.short),
        );
        b.setAttribute('aria-current', i === stage ? 'step' : 'false');
        b.disabled = cacheHit && i === 1;
        return b;
      }),
    );
    detail.replaceChildren(
      elem('small', cacheHit ? '已有缓存' : '首次访问'),
      elem('h2', stations[stage].title),
      elem(
        'p',
        cacheHit && stage === 0
          ? '浏览器找到了仍有效的地址记录，本轮直接使用这个地址。点下一步，观察路径发生了什么变化。'
          : stations[stage].text,
      ),
    );
    next.textContent = stage === 3 ? '再走一遍 ↺' : '下一步 →';
    const q = new URLSearchParams(location.hash.slice(1));
    q.set('step', String(stage));
    if (cacheHit) q.set('cache', 'yes');
    else q.delete('cache');
    history.replaceState(history.state, '', location.pathname + location.search + '#' + q);
  }
  target.replaceChildren(page);
  draw();
}
