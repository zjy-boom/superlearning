const home = document.getElementById('desk-view');
const books = document.getElementById('hub-books');
const addNotebook = document.querySelector('.hub-shelf [data-hub-action="create"]');
const chat = document.getElementById('hub-chat-input');
let revision = 0;

function start(action, notebookId) {
  document.dispatchEvent(new CustomEvent('kanshan:hub-action', { detail: { action, notebookId } }));
}

home.querySelectorAll('[data-hub-action]').forEach((button) => {
  button.addEventListener('click', () => start(button.dataset.hubAction));
});

document.getElementById('hub-chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = chat.value.trim();
  if (!text) {
    chat.focus();
    return;
  }
  if (
    document.dispatchEvent(
      new CustomEvent('kanshan:hub-chat', { detail: { text }, cancelable: true }),
    )
  ) {
    chat.value = '';
  }
});

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label) node.textContent = label;
  return node;
}

function bookRow(book) {
  const row = element('button', 'hub-book-row');
  row.type = 'button';
  const mark = element('span', 'hub-book-mark');
  mark.setAttribute('aria-hidden', 'true');
  const copy = element('span', 'hub-book-copy');
  const resumeLabels = { quiz: '继续练习', cards: '继续复习', explore: '继续探索' };
  const resume = resumeLabels[book?.cursor?.activity] || '继续学习';
  if (book) {
    row.dataset.notebookId = book.id;
    const details = [book.sectionTitle, book.sectionCount ? book.sectionCount + ' 节' : ''].filter(
      Boolean,
    );
    copy.append(element('strong', '', book.title), element('small', '', details.join(' · ')));
    row.addEventListener('click', () => start('resume', book.id));
  } else {
    copy.append(
      element('strong', '', '从一篇笔记开始'),
      element('small', '', '导入 Obsidian 的 Markdown，或粘贴一份课程大纲。'),
    );
    row.addEventListener('click', () => start('create'));
  }
  row.append(mark, copy, element('span', 'hub-book-arrow', book ? resume + ' →' : '建笔记本 →'));
  return row;
}

async function refreshBooks() {
  const version = ++revision;
  try {
    const response = await fetch('/api/companion/notebooks', { cache: 'no-store' });
    if (!response.ok) throw new Error('notebook request failed');
    const { notebooks } = await response.json();
    if (!Array.isArray(notebooks)) throw new Error('invalid notebook list');
    if (version !== revision) return;
    addNotebook.hidden = notebooks.length === 0;
    books.replaceChildren(...(notebooks.length ? notebooks.map(bookRow) : [bookRow(null)]));
  } catch {
    if (version !== revision) return;
    addNotebook.hidden = false;
    const status = element('p', 'hub-wait', '笔记本暂时无法读取。');
    const retry = element('button', 'hub-retry', '重新加载');
    retry.type = 'button';
    retry.onclick = refreshBooks;
    status.append(retry);
    books.replaceChildren(status);
  }
}

document.addEventListener('kanshan:notebooks-changed', refreshBooks);
document.addEventListener('kanshan:view-changed', (e) => {
  if (e.detail?.view === 'desk') refreshBooks();
});
refreshBooks();
