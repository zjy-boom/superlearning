const root = () => document.getElementById('notebook-view');
const endpoint = '/api/companion/notebooks';
const actions = { read: 'resume', quiz: 'quiz', cards: 'cards' };
const names = { read: '阅读', quiz: '小测验', cards: '抽认卡' };
let current;

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function button(text, click, className = 'nb-button') {
  const control = element('button', className, text);
  control.type = 'button';
  control.addEventListener('click', click);
  return control;
}

function dispatch(event, detail) {
  document.dispatchEvent(new CustomEvent('kanshan:' + event, { detail }));
}

function navigate(action, book, section, itemId) {
  dispatch('hub-action', { action, notebookId: book?.id, sectionId: section?.id, itemId });
}

function sectionAction(action, state, section) {
  dispatch(action, {
    notebookId: state.book.id,
    sectionId: section.id,
    title: section.title,
    body: section.text,
  });
}

function bookmark(book, section, mode, card) {
  const url = new URL(location.pathname, location.origin);
  const params = new URLSearchParams({ notebook: book.id, section: section.id, mode });
  if (mode === 'cards' && card) params.set('item', card.id);
  url.hash = params.toString();
  return url.href;
}

function obsidianSource(value, heading) {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'obsidian:' &&
      url.hostname === 'open' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.pathname &&
      !url.hash &&
      url.searchParams.get('vault')?.trim() &&
      url.searchParams.get('file')?.trim() &&
      [...url.searchParams.keys()].every((key) => key === 'vault' || key === 'file')
    ) {
      if (heading)
        url.searchParams.set('file', url.searchParams.get('file').split('#')[0] + '#' + heading);
      return url;
    }
  } catch {}
  return null;
}

function markdownText(value) {
  return String(value ?? '').replace(/([\\`*_{\}\[\]()<>!#|~])/g, '\\$1');
}

function reviewText(state, section, card, note) {
  const { book, mode } = state;
  const parts = ['# ' + markdownText(section.title), markdownText(book.title)];
  if (mode === 'quiz') {
    parts.push('## 练习', markdownText(section.quiz.prompt));
    const attempt = section.attempts.at(-1);
    if (attempt && attempt.outcome !== 'skipped') {
      parts.push(
        '## 我的作答',
        markdownText(attempt.answer),
        '## 练习反馈',
        markdownText(attempt.feedback),
      );
    } else if (attempt) parts.push('这道题留到下次练习。');
    if (attempt?.coaching) parts.push('## 助教讲解', markdownText(attempt.coaching));
  } else if (mode === 'cards' && card) {
    parts.push('## 抽认卡', markdownText(card.front), markdownText(card.back));
  } else {
    parts.push('## 章节原文', markdownText(section.text));
  }
  if (note.trim()) parts.push('## 我的笔记', markdownText(note.trim()));
  parts.push(
    '[回看山继续' +
      (mode === 'quiz' ? '本题' : mode === 'cards' ? '这张卡' : '本节') +
      '](' +
      bookmark(book, section, mode, card) +
      ')',
  );
  return parts.join('\n\n') + '\n';
}

function exportPanel(state, section, card) {
  const details = element('details', 'nb-export');
  details.append(element('summary', '', '存到 Obsidian'));
  const panel = element('div', 'nb-export-body');
  const noteLabel = element('label', '', '留给下次的笔记（可选）');
  const notes = element('textarea');
  notes.rows = 2;
  notes.maxLength = 2000;
  noteLabel.append(notes);
  const preview = element('pre', 'nb-preview');
  preview.setAttribute('aria-label', 'Markdown 预览');
  const vaultLabel = element('label', '', '目标笔记库（可选）');
  const vault = element('input');
  vault.placeholder = '留空使用 Obsidian 当前库';
  vault.maxLength = 200;
  vault.value = obsidianSource(state.book.sourceUrl)?.searchParams.get('vault') || '';
  vaultLabel.append(vault);
  const actions = element('div', 'nb-actions');
  const open = element('a', 'nb-button nb-primary', '在 Obsidian 新建复习笔记');
  const tooLong = element('p', 'nb-muted', '内容较长，请下载 Markdown 后放入笔记库。');
  const baseName =
    (section.title + ' - ' + names[state.mode])
      .replace(/[<>:"/\\|?*\u0000-\u001f#^[\]]/gu, ' ')
      .trim()
      .slice(0, 65) || '看山复习';
  const suffix = crypto.randomUUID().slice(0, 8);
  const name = baseName + '-' + suffix;
  let frame = 0;
  let noteValue;
  let vaultValue;
  let content;
  let changedSection = true;
  function sync() {
    cancelAnimationFrame(frame);
    frame = 0;
    const changedNote = changedSection || noteValue !== notes.value;
    if (changedNote) {
      noteValue = notes.value;
      const next = reviewText(state, section, card, noteValue);
      if (next !== content) preview.textContent = next;
      content = next;
      changedSection = false;
    }
    const target = vault.value.trim();
    if (!changedNote && target === vaultValue) return content;
    vaultValue = target;
    const params = { name, content };
    if (target) params.vault = target;
    const uri =
      'obsidian://new?' +
      Object.entries(params)
        .map(([key, value]) => key + '=' + encodeURIComponent(value))
        .join('&');
    open.hidden = uri.length > 6500;
    tooLong.hidden = !open.hidden;
    if (open.hidden) open.removeAttribute('href');
    else open.href = uri;
    return content;
  }
  function schedule() {
    if (frame || !details.open) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (details.open && details.isConnected) sync();
    });
  }
  function prepareLink(event) {
    sync();
    if (open.hidden) event.preventDefault();
  }
  open.addEventListener('click', prepareLink);
  open.addEventListener('auxclick', prepareLink);
  open.addEventListener('contextmenu', prepareLink);
  const download = button('下载 Markdown', () => {
    const blob = new Blob([sync()], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.download = name + '.md';
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  notes.oninput = schedule;
  vault.oninput = schedule;
  details.addEventListener('toggle', () => {
    if (details.open) sync();
  });
  details.addEventListener('nb-refresh', () => {
    changedSection = true;
    schedule();
  });
  actions.append(open, download);
  panel.append(noteLabel, preview, vaultLabel, actions, tooLong);
  details.append(panel);
  return details;
}

function manuscript(markdown) {
  const page = element('div', 'nb-manuscript');
  // Render note text without passing any imported HTML through the browser parser.
  const appendInline = (target, text) => {
    for (const token of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[\[[^\]\n]+\]\])/gu)) {
      if (token.startsWith('**') && token.endsWith('**') && token.length > 4)
        target.append(element('strong', '', token.slice(2, -2)));
      else if (token.startsWith('`') && token.endsWith('`') && token.length > 2)
        target.append(element('code', '', token.slice(1, -1)));
      else if (token.startsWith('[[') && token.endsWith(']]'))
        target.append(document.createTextNode(token.slice(2, -2).split('|').at(-1)));
      else target.append(document.createTextNode(token));
    }
  };
  let paragraph = null,
    list = null,
    fence = null;
  for (const line of markdown.split(/\r?\n/u)) {
    if (line.startsWith('```')) {
      if (fence) fence = null;
      else {
        fence = element('pre');
        page.append(fence);
      }
      paragraph = list = null;
      continue;
    }
    if (fence) {
      fence.append(document.createTextNode(line + '\n'));
      continue;
    }
    if (!line.trim()) {
      paragraph = list = null;
      continue;
    }
    const match = line.match(/^(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)(.*)$/u);
    if (match) {
      paragraph = null;
      const [, marker, content] = match;
      if (marker[0] === '#' || marker[0] === '>') {
        list = null;
        const block = element(marker[0] === '#' ? 'h3' : 'blockquote');
        appendInline(block, content);
        page.append(block);
      } else {
        const kind = /^\d/u.test(marker) ? 'ol' : 'ul';
        if (!list || list.localName !== kind) {
          list = element(kind);
          page.append(list);
        }
        const entry = element('li');
        appendInline(entry, content);
        list.append(entry);
      }
    } else {
      list = null;
      if (!paragraph) {
        paragraph = element('p');
        page.append(paragraph);
      } else paragraph.append(document.createTextNode('\n'));
      appendInline(paragraph, line);
    }
  }
  return page;
}

function readPanel(state, section) {
  const pane = element('article', 'nb-reading');
  pane.append(manuscript(section.text));
  const tools = element('div', 'nb-actions');
  tools.append(
    button('练一道题 →', () => navigate('quiz', state.book, section), 'nb-button nb-primary'),
    button('用分段主讲学习', () => sectionAction('teach-section', state, section)),
  );
  tools.append(button('探索网页请求', () => navigate('explore', state.book, section), 'nb-text'));
  const source = obsidianSource(state.book.sourceUrl, section.sourceHeading);
  if (source) {
    const link = element('a', 'nb-text', '打开 Obsidian 原笔记 ↗');
    link.href = source.href;
    tools.append(link);
  }
  pane.append(tools);
  const revision = element('div', 'nb-revision');
  if (Number.isFinite(state.book.createdAt))
    revision.append(
      element(
        'span',
        'nb-muted',
        '导入于 ' +
          new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(state.book.createdAt),
      ),
    );
  revision.append(button('导入新版笔记', () => navigate('revise', state.book, section), 'nb-text'));
  if (state.book.previousNotebookId)
    revision.append(
      button(
        '查看上一版',
        () => navigate('resume', { id: state.book.previousNotebookId }),
        'nb-text',
      ),
    );
  pane.append(revision);
  return pane;
}

async function save(state, section, values) {
  if (state.saving) return false;
  state.saving = true;
  const sectionRoot = root();
  const controls = [
    ...sectionRoot.querySelectorAll('.nb-exercise button,.nb-exercise input'),
  ].filter((node) => !node.disabled);
  for (const control of controls) control.disabled = true;
  const status = sectionRoot.querySelector('.nb-status');
  status.textContent = '正在保存…';
  const payload = { id: state.book.id, sectionId: section.id, ...values };
  const signature = JSON.stringify(payload);
  if (state.lastWrite?.signature !== signature)
    state.lastWrite = { signature, requestId: crypto.randomUUID() };
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, requestId: state.lastWrite.requestId }),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || '暂时无法保存，请重试。');
    state.book = data;
    state.lastWrite = null;
    dispatch('notebooks-changed');
    return state === current;
  } catch (error) {
    if (current === state) status.textContent = error.message || '连接中断，可以重新保存。';
    return false;
  } finally {
    state.saving = false;
    for (const control of controls) control.disabled = false;
  }
}

function coaching(state, section, attempt) {
  const block = element('div', 'nb-coaching');
  if (!state.book.coachAvailable && !attempt.coaching) return block;
  const text = element('p', '', attempt.coaching || '');
  text.setAttribute('role', 'status');
  const title = element('strong', '', '助教讲解');
  title.hidden = !attempt.coaching;
  const ask = button('让助教讲讲这道题', async () => {
    ask.disabled = true;
    text.textContent = '正在结合原文和你的作答准备讲解…';
    try {
      const response = await fetch(endpoint + '/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: state.book.id, sectionId: section.id, attemptId: attempt.id }),
      });
      const info = await response.json();
      if (!response.ok || typeof info.text !== 'string' || info.attemptId !== attempt.id)
        throw Error('助教暂时无法讲解，你的作答已保存。可以重试。');
      attempt.coaching = info.text;
      text.textContent = info.text;
      ask.hidden = true;
      title.hidden = false;
      if (current === state)
        root().querySelector('.nb-export')?.dispatchEvent(new Event('nb-refresh'));
    } catch {
      text.textContent = '助教暂时无法讲解，你的作答已保存。可以重试。';
    } finally {
      ask.disabled = false;
    }
  });
  ask.hidden = !!attempt.coaching;
  block.append(title, ask, text);
  return block;
}

function quizPanel(state, section) {
  const pane = element('section', 'nb-exercise nb-quiz');
  const attempts = section.attempts;
  const last = attempts.at(-1);
  pane.append(
    element('p', 'nb-meta', '依据本节原文填空'),
    element('h3', 'nb-question', section.quiz.prompt),
  );
  if (last && !state.retrying) {
    const labels = { correct: '答对了', retry: '再看一眼', skipped: '已留到下次' };
    const result = element('div', 'nb-feedback');
    result.tabIndex = -1;
    result.append(element('strong', '', labels[last.outcome] || '练习反馈'));
    if (last.outcome !== 'skipped') result.append(element('p', '', '你的作答：' + last.answer));
    result.append(element('p', '', last.feedback));
    if (last.outcome !== 'skipped') result.append(coaching(state, section, last));
    const tools = element('div', 'nb-actions');
    tools.append(
      button(last.outcome === 'correct' ? '再试一次' : '重新作答', () => {
        state.retrying = true;
        state.hint = false;
        paint(state);
        root().querySelector('.nb-answer')?.focus();
      }),
      button('返回本节', () => navigate('resume', state.book, section), 'nb-text'),
    );
    pane.append(result, tools);
  } else {
    const form = element('form', 'nb-answer-form');
    const label = element('label', '', '你的答案');
    const answer = element('input', 'nb-answer');
    answer.name = 'answer';
    answer.required = true;
    answer.maxLength = 200;
    answer.autocomplete = 'off';
    label.append(answer);
    const bar = element('div', 'nb-actions');
    const submit = element('button', 'nb-button nb-primary', '核对答案');
    submit.type = 'submit';
    const hint = element('p', 'nb-hint', section.quiz.hint);
    hint.hidden = !state.hint;
    const help = button('给个提示', () => {
      state.hint = !state.hint;
      hint.hidden = !state.hint;
      help.setAttribute('aria-expanded', String(state.hint));
    });
    help.setAttribute('aria-expanded', String(state.hint));
    const finish = async (values) => {
      if (!(await save(state, section, values))) return;
      state.retrying = false;
      state.hint = false;
      paint(state);
      if (!root().hidden) root().querySelector('.nb-feedback')?.focus({ preventScroll: true });
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      if (answer.value.trim()) finish({ action: 'answer', answer: answer.value.trim() });
    };
    bar.append(
      submit,
      help,
      button('这题先跳过', () => finish({ action: 'skip' }), 'nb-text'),
    );
    form.append(label, bar, hint);
    pane.append(form);
  }
  if (attempts.length > 1) {
    const history = element('details', 'nb-history');
    history.append(element('summary', '', '此前作答（' + (attempts.length - 1) + '）'));
    for (const entry of attempts.slice(0, -1).reverse()) {
      if (entry.coaching) {
        history.append(
          element('p', '', entry.answer + ' · ' + entry.feedback),
          element('p', '', '助教：' + entry.coaching),
        );
        continue;
      }
      history.append(
        element(
          'p',
          '',
          entry.outcome === 'skipped' ? '已跳过' : entry.answer + ' · ' + entry.feedback,
        ),
      );
    }
    pane.append(history);
  }
  return pane;
}

function cardPanel(state, section, card) {
  const pane = element('section', 'nb-exercise nb-cards');
  if (!card) {
    pane.append(element('p', 'nb-muted', '本节暂无抽认卡。'));
    return pane;
  }
  const list = section.cards;
  const index = list.findIndex((c) => c.id === card.id);
  const known = list.filter((c) => section.ratings[c.id] === 'known').length;
  const header = element('div', 'nb-card-top');
  header.append(
    element('span', '', '第 ' + (index + 1) + ' / ' + list.length + ' 张'),
    element('span', '', '已记得 ' + known + ' 张'),
  );
  const side = element('div', 'nb-card-face');
  side.setAttribute('aria-live', 'polite');
  side.append(
    element('p', 'nb-meta', state.flipped ? '答案' : '问题'),
    element('p', 'nb-card-copy', state.flipped ? card.back : card.front),
  );
  const tools = element('div', 'nb-actions');
  if (!state.flipped)
    tools.append(
      button(
        '翻面核对',
        () => {
          state.flipped = true;
          paint(state);
          root().querySelector('.nb-cards button')?.focus({ preventScroll: true });
        },
        'nb-button nb-primary',
      ),
    );
  else {
    const rate = async (rating) => {
      if (!(await save(state, section, { action: 'rate', cardId: card.id, rating }))) return;
      const fresh = state.book.sections.find((s) => s.id === section.id);
      const ordered = [...list.slice(index + 1), ...list.slice(0, index)];
      const next =
        ordered.find((c) => !fresh.ratings[c.id]) ||
        ordered.find((c) => fresh.ratings[c.id] === 'again');
      state.cardId = next?.id || card.id;
      state.flipped = false;
      state.cardNotice = rating === 'known' ? '已记为「记得」' : '已加入「再练」';
      paint(state);
      root().querySelector('.nb-cards button')?.focus({ preventScroll: true });
    };
    tools.append(
      button('再练', () => rate('again')),
      button('记得', () => rate('known'), 'nb-button nb-primary'),
    );
  }
  const next = (direction) => {
    state.cardId = list[(index + direction + list.length) % list.length].id;
    state.flipped = false;
    state.cardNotice = '';
    paint(state);
  };
  if (list.length > 1)
    tools.append(
      button('上一张', () => next(-1), 'nb-text'),
      button('下一张', () => next(1), 'nb-text'),
    );
  pane.append(header, side, tools);
  if (state.cardNotice) {
    const status = element('p', 'nb-muted', state.cardNotice);
    status.setAttribute('role', 'status');
    pane.append(status);
  }
  return pane;
}

function paint(state) {
  if (current !== state) return;
  const { book, mode } = state;
  const section = book.sections.find((s) => s.id === state.sectionId) || book.sections[0];
  if (!section) {
    root().replaceChildren(element('p', 'nb-muted', '这本笔记还没有章节。'));
    return;
  }
  const article = element('div', 'nb-page');
  const back = button('‹ 学习工作台', () => navigate('home'), 'nb-back');
  article.append(back, element('h1', 'nb-notebook-title', book.title));
  const grid = element('div', 'nb-grid');
  const toc = element('nav', 'nb-toc');
  toc.setAttribute('aria-label', '章节目录');
  toc.append(element('h2', 'nb-meta', '章节目录'));
  for (const part of book.sections) {
    const entry = button(part.title, () => navigate(actions[mode], book, part), 'nb-toc-entry');
    if (part.id === section.id) entry.setAttribute('aria-current', 'true');
    toc.append(entry);
  }
  const content = element('div', 'nb-content');
  const jump = element('label', 'nb-mobile-toc', '切换章节');
  const picker = element('select');
  for (const part of book.sections) {
    const opt = element('option', '', part.title);
    opt.value = part.id;
    picker.append(opt);
  }
  picker.value = section.id;
  picker.onchange = () =>
    navigate(
      actions[mode],
      book,
      book.sections.find((s) => s.id === picker.value),
    );
  jump.append(picker);
  const title = element('h2', 'nb-section-title', section.title);
  const modes = element('nav', 'nb-modes');
  modes.setAttribute('aria-label', '本节活动');
  for (const key of Object.keys(names)) {
    const control = button(names[key], () => navigate(actions[key], book, section), 'nb-mode');
    if (mode === key) control.setAttribute('aria-current', 'page');
    modes.append(control);
  }
  const card =
    section.cards.find((c) => c.id === state.cardId) ||
    section.cards.find((c) => section.ratings[c.id] === 'again') ||
    section.cards.find((c) => !section.ratings[c.id]) ||
    section.cards[0];
  if (card) {
    state.cardId = card.id;
    const route = new URLSearchParams(location.hash.slice(1));
    if (
      mode === 'cards' &&
      route.get('notebook') === book.id &&
      route.get('section') === section.id &&
      route.get('mode') === mode &&
      route.get('item') !== card.id
    )
      history.replaceState(history.state, '', bookmark(book, section, mode, card));
  }
  content.append(jump, title, modes);
  if (mode === 'quiz') content.append(quizPanel(state, section));
  else if (mode === 'cards') content.append(cardPanel(state, section, card));
  else content.append(readPanel(state, section));
  const status = element('p', 'nb-status');
  status.setAttribute('role', 'status');
  content.append(status, exportPanel(state, section, card));
  const footer = element('div', 'nb-footer');
  footer.append(
    button('约下次练习', () => sectionAction('remind-section', state, section), 'nb-text'),
  );
  const next = book.sections[book.sections.findIndex((s) => s.id === section.id) + 1];
  if (next) footer.append(button('下一节 →', () => navigate('resume', book, next), 'nb-text'));
  content.append(footer);
  grid.append(toc, content);
  article.append(grid);
  root().replaceChildren(article);
}

export function renderNotebook(book, mode = 'read', sectionId, itemId) {
  current = {
    book,
    mode: Object.hasOwn(names, mode) ? mode : 'read',
    sectionId: sectionId || book.cursor?.sectionId,
    cardId: itemId,
    hint: false,
    retrying: false,
    flipped: false,
    cardNotice: '',
    saving: false,
    lastWrite: null,
  };
  paint(current);
}
