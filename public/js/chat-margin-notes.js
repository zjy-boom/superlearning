import { renderMarkdown } from './chat-markdown.js';

const endpoint = '/api/companion/annotations';
const keyFor = ({ messageIndex, start, end }) => [messageIndex, start, end].join(':');

function button(label, className) {
  const item = document.createElement('button');
  item.type = 'button';
  item.textContent = label;
  item.className = className;
  return item;
}

// Offsets and quote share one coordinate system with the server: UTF-16 text
// in the rendered Markdown, including inline markup, excluding DOM decorations.
function getAnchor(range, body) {
  const prefix = document.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(range.startContainer, range.startOffset);
  const selectedText = range.toString();
  const quote = selectedText.trim();
  if (!quote) return null;
  const start = prefix.toString().length + selectedText.length - selectedText.trimStart().length;
  return {
    messageIndex: Number(body.dataset.messageIndex),
    start,
    end: start + quote.length,
    quote,
  };
}

function rangeFor(body, anchor) {
  if (!body || body.textContent.slice(anchor.start, anchor.end) !== anchor.quote) return null;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let pos = 0;
  let started = false;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const next = pos + text.length;
    if (!started && anchor.start >= pos && anchor.start < next) {
      range.setStart(text, anchor.start - pos);
      started = true;
    }
    if (started && anchor.end <= next) {
      range.setEnd(text, anchor.end - pos);
      return range;
    }
    pos = next;
  }
  return null;
}

async function request(url, options = {}) {
  const res = await fetch(url, { cache: 'no-store', ...options });
  if (res.status === 401) throw Error('登录已过期，请重新打开看山。');
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '旁批暂时无法连接，请重试。');
  return data;
}

// Older WebKit has no custom highlights. Split only existing text nodes so
// emphasis, link destinations and the canonical selection offsets survive.
function paintFallback(body, notes, active) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let pos = 0;
  for (const text of nodes) {
    const next = pos + text.length;
    const hits = notes.filter((note) => note.start < next && note.end > pos);
    if (hits.length) {
      const cuts = [
        ...new Set([
          pos,
          next,
          ...hits.flatMap((note) => [Math.max(pos, note.start), Math.min(next, note.end)]),
        ]),
      ].sort((a, b) => a - b);
      const parts = document.createDocumentFragment();
      for (let i = 1; i < cuts.length; i++) {
        const start = cuts[i - 1],
          end = cuts[i];
        const value = text.data.slice(start - pos, end - pos);
        const touching = hits.filter((note) => note.start <= start && note.end >= end);
        if (touching.length) {
          const mark = document.createElement('mark');
          mark.className = 'margin-note-fallback';
          mark.classList.toggle('is-active', touching.includes(active));
          mark.textContent = value;
          parts.append(mark);
        } else parts.append(value);
      }
      text.replaceWith(parts);
    }
    pos = next;
  }
}

export function createChatMarginNotes() {
  const canvas = document.getElementById('chat-view');
  const transcript = document.getElementById('transcript');
  const panel = document.getElementById('chat-margin-note');
  const history = panel.querySelector('.margin-note-history');
  const input = document.getElementById('chat-margin-input');
  const form = panel.querySelector('form');
  const send = form.querySelector('button');
  const status = panel.querySelector('[role=status]');
  const action = button('问这句', 'margin-note-action');
  const customHighlights = Boolean(window.CSS?.highlights && typeof Highlight === 'function');
  action.id = 'chat-margin-ask';
  action.setAttribute('aria-controls', panel.id);
  action.hidden = true;
  document.body.append(action);
  const chats = new Map();
  let chatId = null;
  let active = null;
  let candidate = null;
  let ranges = new Map();
  let frame = 0;

  const current = () => chats.get(chatId);
  const bodyFor = (index) =>
    transcript.querySelector('.chat-markdown[data-message-index="' + index + '"]');
  const linkFor = (note) => transcript.querySelector('[data-margin-key="' + keyFor(note) + '"]');

  function showStatus(text) {
    status.hidden = !text;
    status.textContent = text;
  }

  function hideAction() {
    action.hidden = true;
    candidate = null;
  }

  function updateSelection() {
    if (!chatId || canvas.hidden || document.activeElement === action) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return hideAction();
    const range = selection.getRangeAt(0);
    const origin = range.startContainer;
    const element = origin.nodeType === Node.ELEMENT_NODE ? origin : origin.parentElement;
    const body = element?.closest('.chat-markdown[data-message-index]');
    if (!body || !transcript.contains(body) || !body.contains(range.endContainer))
      return hideAction();
    const anchor = getAnchor(range, body);
    if (!anchor) return hideAction();
    const rect = range.getBoundingClientRect();
    const viewport = transcript.getBoundingClientRect();
    if (!rect.width || rect.bottom < viewport.top || rect.top > viewport.bottom)
      return hideAction();
    candidate = anchor;
    action.textContent = anchor.quote.length > 1200 ? '请选短一些（最多 1200 字）' : '问这句';
    action.disabled = anchor.quote.length > 1200;
    action.hidden = false;
    const first = [...range.getClientRects()].find((r) => r.width && r.bottom > viewport.top);
    const near = first || rect;
    action.style.left =
      Math.max(
        8,
        Math.min(
          near.right - action.offsetWidth,
          document.documentElement.clientWidth - action.offsetWidth - 8,
        ),
      ) + 'px';
    const above = near.top - action.offsetHeight - 6;
    action.style.top =
      Math.max(
        4,
        Math.min(
          above >= 4 ? above : near.bottom + 6,
          window.innerHeight - action.offsetHeight - 4,
        ),
      ) + 'px';
  }

  function align() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (active && !panel.hidden) {
        const range = ranges.get(active);
        const top = range?.getBoundingClientRect().top;
        if (Number.isFinite(top)) {
          canvas.style.setProperty(
            '--margin-anchor-y',
            top - canvas.getBoundingClientRect().top + 'px',
          );
          canvas.style.setProperty('--margin-anchor-viewport-y', top + 'px');
        }
        canvas.style.setProperty('--margin-note-height', panel.offsetHeight + 'px');
      }
      if (!action.hidden) updateSelection();
    });
  }

  function revealAnchor(note) {
    const range = ranges.get(note);
    if (!range) return;
    const target = range.getBoundingClientRect();
    const box = transcript.getBoundingClientRect();
    if (target.top < box.top || target.top >= box.bottom - 24)
      transcript.scrollTop += target.top - box.top - 24;
    align();
  }

  function drawMarks() {
    const records = [...(current()?.notes.values() || [])];
    transcript
      .querySelectorAll('.margin-note-links,.margin-note-retry')
      .forEach((el) => el.remove());
    ranges = new Map();
    const links = new Map();
    if (!customHighlights) {
      for (const body of transcript.querySelectorAll('[data-message-index]')) {
        for (const mark of body.querySelectorAll('.margin-note-fallback'))
          mark.replaceWith(mark.textContent);
        const matching = records.filter(
          (note) =>
            note.messageIndex === Number(body.dataset.messageIndex) &&
            body.textContent.slice(note.start, note.end) === note.quote,
        );
        if (matching.length) paintFallback(body, matching, active);
      }
    }
    for (const note of records.sort((a, b) => a.start - b.start || a.end - b.end)) {
      const body = bodyFor(note.messageIndex);
      const range = rangeFor(body, note);
      if (!range) continue;
      ranges.set(note, range);
      if (!note.id && !note.draft && !note.pending && !note.error) continue;
      let group = links.get(body);
      if (!group) {
        group = document.createElement('div');
        group.className = 'margin-note-links';
        group.setAttribute('aria-label', '这条回复的旁批');
        body.after(group);
        links.set(body, group);
      }
      const label = '旁批 ' + (group.childElementCount + 1);
      const link = button(label, 'margin-note-link');
      link.dataset.marginKey = keyFor(note);
      link.title = note.quote;
      link.setAttribute('aria-label', label + '：' + note.quote.slice(0, 64));
      link.setAttribute('aria-controls', panel.id);
      link.setAttribute('aria-expanded', String(active === note));
      link.onclick = () => (active === note ? close(true) : open(note, true));
      group.append(link);
    }
    if (customHighlights) {
      const saved = [...ranges].filter(([note]) => note !== active).map(([, range]) => range);
      CSS.highlights.set('kanshan-margin', new Highlight(...saved));
      CSS.highlights.set(
        'kanshan-margin-active',
        new Highlight(...(ranges.has(active) ? [ranges.get(active)] : [])),
      );
    }
    if (current()?.loadError) {
      const retry = button('旁批未载入，点击重试', 'margin-note-retry');
      retry.onclick = () => load(chatId);
      transcript.append(retry);
    }
    align();
  }

  function renderPanel() {
    if (!active) return;
    const note = active;
    panel.querySelector('blockquote').textContent = note.quote;
    history.replaceChildren();
    const turns = note.pending ? [...note.turns, { question: note.pending }] : note.turns;
    for (const { question, answer } of turns) {
      const turn = document.createElement('div');
      turn.className = 'margin-note-turn';
      const q = document.createElement('p');
      q.className = 'margin-note-question';
      q.textContent = question;
      turn.append(q);
      if (answer) {
        const reply = document.createElement('div');
        reply.className = 'margin-note-answer chat-markdown';
        reply.append(renderMarkdown(answer));
        turn.append(reply);
      }
      history.append(turn);
    }
    const full = note.turns.length >= 20;
    input.value = note.pending ? '' : note.draft;
    input.readOnly = !!note.pending || full;
    input.placeholder = note.turns.length ? '接着问这一句…' : '这一句，哪里没懂？';
    send.disabled = !!note.pending || full || !note.draft.trim();
    send.textContent = note.error ? '重试' : note.turns.length ? '追问' : '提问';
    showStatus(note.pending ? '助教正在回答…' : full ? '这条旁批已达到 20 轮。' : note.error);
    const last = history.lastElementChild;
    if (last)
      history.scrollTop += last.getBoundingClientRect().top - history.getBoundingClientRect().top;
    align();
  }

  function open(note, reveal = false) {
    if (!chatId || canvas.hidden) return;
    const notes = current().notes;
    const existing = notes.get(keyFor(note));
    if (!existing) notes.set(keyFor(note), { ...note, turns: [], draft: '' });
    if (active && active !== existing) close(false);
    active = notes.get(keyFor(note));
    hideAction();
    window.getSelection()?.removeAllRanges();
    panel.hidden = false;
    canvas.classList.add('margin-note-open');
    drawMarks();
    renderPanel();
    if (reveal) revealAnchor(active);
    input.focus({ preventScroll: true });
  }

  function close(focus) {
    const previous = active;
    if (!previous) return;
    active = null;
    panel.hidden = true;
    canvas.classList.remove('margin-note-open');
    if (!previous.id && !previous.draft && !previous.pending && !previous.error)
      current()?.notes.delete(keyFor(previous));
    drawMarks();
    if (focus) {
      const target = linkFor(previous) || bodyFor(previous.messageIndex);
      if (target) {
        if (!target.hasAttribute('tabindex') && target.tagName !== 'BUTTON') target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    }
  }

  async function load(id) {
    const state = chats.get(id);
    if (!state || state.loading) return;
    state.loading = true;
    try {
      const data = await request(endpoint + '?' + new URLSearchParams({ chatId: id }));
      for (const note of data.annotations) {
        const key = keyFor(note);
        const existing = state.notes.get(key);
        if (!existing) state.notes.set(key, { ...note, draft: '' });
        else if (note.turns.length >= existing.turns.length) Object.assign(existing, note);
      }
      state.loadError = false;
    } catch {
      state.loadError = true;
    } finally {
      state.loading = false;
      if (chatId === id) {
        drawMarks();
        if (active) renderPanel();
      }
    }
  }

  function showThread(id) {
    if (id !== chatId) {
      close(false);
      hideAction();
      chatId = id;
      if (id) {
        if (!chats.has(id)) chats.set(id, { notes: new Map() });
        load(id);
      }
    }
    drawMarks();
  }

  action.addEventListener('pointerdown', (event) => event.preventDefault());
  action.onclick = () => {
    if (candidate && !action.disabled) open(candidate);
  };
  document.addEventListener('selectionchange', updateSelection);
  transcript.addEventListener('click', (event) => {
    if (!window.getSelection()?.isCollapsed || event.target.closest('a,button')) return;
    const body = event.target.closest('.chat-markdown[data-message-index]');
    if (!body) return;
    const index = Number(body.dataset.messageIndex);
    // Nested highlights select the shortest matching excerpt.
    const hits = [...ranges].filter(
      ([note, range]) =>
        note.messageIndex === index &&
        [...range.getClientRects()].some(
          (r) =>
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom,
        ),
    );
    hits.sort(([a], [b]) => a.quote.length - b.quote.length);
    if (hits.length) open(hits[0][0]);
  });
  panel.querySelector('.margin-note-close').onclick = () => close(true);
  document.addEventListener('keydown', (event) => {
    if (canvas.hidden || event.isComposing) return;
    if (event.key === 'Escape' && !action.hidden) {
      event.preventDefault();
      hideAction();
      window.getSelection()?.removeAllRanges();
    } else if (event.key === 'Escape' && active && panel.contains(event.target)) {
      event.preventDefault();
      close(true);
    } else if (
      !action.hidden &&
      !action.disabled &&
      candidate &&
      event.key === 'Enter' &&
      event.altKey
    ) {
      event.preventDefault();
      open(candidate);
    } else if (
      !action.hidden &&
      !action.disabled &&
      candidate &&
      event.key === 'Tab' &&
      !event.shiftKey &&
      document.activeElement !== action
    ) {
      event.preventDefault();
      action.focus({ preventScroll: true });
    }
  });
  input.addEventListener('input', () => {
    if (!active) return;
    active.draft = input.value;
    send.disabled = !input.value.trim() || !!active.pending;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    const note = active;
    const id = chatId;
    const question = input.value.trim();
    if (!note || !id || note.pending || !question || note.turns.length >= 20) return;
    if (note.retry?.question !== question)
      note.retry = { question, requestId: crypto.randomUUID() };
    const payload = note.id
      ? { annotationId: note.id }
      : {
          messageIndex: note.messageIndex,
          start: note.start,
          end: note.end,
          quote: note.quote,
        };
    note.pending = question;
    note.error = '';
    renderPanel();
    drawMarks();
    try {
      const saved = await request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: id, ...payload, ...note.retry }),
      });
      Object.assign(note, saved);
      note.draft = '';
      note.retry = null;
    } catch (error) {
      note.error = error instanceof TypeError ? '连接中断，问题已保留，可以重试。' : error.message;
    } finally {
      note.pending = '';
      if (chatId === id) drawMarks();
      if (active === note) renderPanel();
    }
  };
  transcript.addEventListener('scroll', align, { passive: true });
  window.addEventListener('resize', align);
  window.visualViewport?.addEventListener('resize', align);
  const observer = new ResizeObserver(align);
  observer.observe(canvas);
  observer.observe(panel);
  document.addEventListener('kanshan:view-changed', ({ detail }) => {
    if (detail.view !== 'chat') {
      hideAction();
      close(false);
    }
  });
  return { showThread };
}
