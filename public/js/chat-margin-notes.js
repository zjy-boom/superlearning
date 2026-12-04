import { renderMarkdown } from './chat-markdown.js';
import { enableMarginNoteGeometry } from './margin-note-geometry.js';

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
  const geometry = enableMarginNoteGeometry(canvas, panel);
  const history = panel.querySelector('.margin-note-history');
  const input = document.getElementById('chat-margin-input');
  const form = panel.querySelector('form');
  const send = form.querySelector('button');
  const status = panel.querySelector('[role=status]');
  const heading = panel.querySelector('h2');
  heading.tabIndex = -1;
  const quote = panel.querySelector('blockquote');
  const source = button('查看原句', 'margin-note-source');
  source.hidden = true;
  heading.after(source);
  form.id = 'chat-margin-form';
  const compose = button('提问', 'margin-note-compose');
  compose.hidden = true;
  compose.setAttribute('aria-controls', form.id);
  form.before(compose);
  const read = button('返回阅读', 'margin-note-read');
  read.hidden = true;
  form.insertBefore(read, send);
  const action = button('问这句', 'margin-note-action');
  const customHighlights = Boolean(window.CSS?.highlights && typeof Highlight === 'function');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motionCurve = 'cubic-bezier(0.22, 1, 0.36, 1)';
  action.id = 'chat-margin-ask';
  action.setAttribute('aria-controls', panel.id);
  action.hidden = true;
  action.inert = true;
  document.body.append(action);
  const chats = new Map();
  let chatId = null;
  let active = null;
  let editing = false;
  let compact = false;
  let returnToLink = false;
  let candidate = null;
  let selectionRange = null;
  let selectionDirty = false;
  let ranges = new Map();
  let frame = 0;
  let panelMotion = null;
  let displayedNote = null;
  const displayedAnswers = new Map();
  let scrollTurn = null;
  let actionSize = null;
  let actionMotion = null;

  const current = () => chats.get(chatId);
  const bodyFor = (index) =>
    transcript.querySelector('.chat-markdown[data-message-index="' + index + '"]');
  const linkFor = (note) => transcript.querySelector('[data-margin-key="' + keyFor(note) + '"]');

  function showStatus(text) {
    status.hidden = !text;
    status.textContent = text;
  }

  function setActionVisible(visible) {
    if (action.inert === !visible) return;
    const opacity = action.hidden ? '0' : getComputedStyle(action).opacity;
    const from = visible && !actionMotion ? '0' : opacity;
    actionMotion?.cancel();
    actionMotion = null;
    action.inert = !visible;
    if (reducedMotion.matches || !action.animate) {
      action.hidden = !visible;
      return;
    }
    action.hidden = false;
    const motion = action.animate([{ opacity: from }, { opacity: visible ? 1 : 0 }], {
      duration: visible ? 180 : 150,
      easing: motionCurve,
      fill: 'both',
    });
    actionMotion = motion;
    motion.onfinish = () => {
      if (actionMotion !== motion) return;
      actionMotion = null;
      action.hidden = !visible;
      motion.cancel();
    };
  }

  function hideAction() {
    setActionVisible(false);
    candidate = null;
    selectionRange = null;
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
    candidate = anchor;
    selectionRange = range.cloneRange();
    const label = anchor.quote.length > 1200 ? '请选短一些（最多 1200 字）' : '问这句';
    if (action.textContent !== label) {
      action.textContent = label;
      actionSize = null;
    }
    action.disabled = anchor.quote.length > 1200;
  }

  function align() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (selectionDirty) {
        selectionDirty = false;
        updateSelection();
      }
      // Measure once per frame. Scrolling reuses the selected range and never
      // re-scans the Markdown before it to compute canonical offsets.
      let noteY = null;
      let triggerPosition = null;
      if (active && !panel.hidden) {
        const top = ranges.get(active)?.getBoundingClientRect().top;
        if (Number.isFinite(top)) {
          const bounds = canvas.getBoundingClientRect();
          noteY = Math.round(
            Math.max(12, Math.min(top - bounds.top - 16, bounds.height - panel.offsetHeight - 12)),
          );
        }
      }
      if (candidate && selectionRange) {
        const viewport = transcript.getBoundingClientRect();
        const near = [...selectionRange.getClientRects()].find(
          (r) => r.width && r.bottom > viewport.top && r.top < viewport.bottom,
        );
        if (near) {
          // Measure only when the label changes, not on each pointer or scroll.
          if (!actionSize) {
            action.hidden = false;
            actionSize = { width: action.offsetWidth, height: action.offsetHeight };
          }
          const x = Math.max(
            8,
            Math.min(
              near.right - actionSize.width,
              document.documentElement.clientWidth - actionSize.width - 8,
            ),
          );
          const above = near.top - actionSize.height - 6;
          const y = Math.max(
            4,
            Math.min(
              above >= 4 ? above : near.bottom + 6,
              window.innerHeight - actionSize.height - 4,
            ),
          );
          triggerPosition = [Math.round(x), Math.round(y)];
        }
      }
      if (noteY !== null) panel.style.setProperty('--margin-position-y', noteY + 'px');
      if (triggerPosition) {
        action.style.setProperty('--ask-x', triggerPosition[0] + 'px');
        action.style.setProperty('--ask-y', triggerPosition[1] + 'px');
        setActionVisible(true);
      } else setActionVisible(false);
      if (scrollTurn?.isConnected) {
        history.scrollTop = scrollTurn.offsetTop;
      }
      scrollTurn = null;
    });
  }

  function revealAnchor(note) {
    const range = ranges.get(note) || rangeFor(bodyFor(note.messageIndex), note);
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
      link.onclick = () => toggle(note, true);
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

  function syncComposer() {
    if (!active) return;
    source.hidden = quote.scrollHeight <= quote.clientHeight + 1;
    const small =
      getComputedStyle(panel).getPropertyValue('--margin-compact').trim() === '1' ||
      window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    if (small !== compact) {
      compact = small;
      editing = false;
      if (compact && form.contains(document.activeElement)) heading.focus({ preventScroll: true });
    }
    form.hidden = compact && !editing;
    read.hidden = !compact || !editing;
    compose.hidden = !compact || editing || !!active.pending || active.turns.length >= 20;
    compose.setAttribute('aria-expanded', String(!form.hidden));
    const label = active.error
      ? '编辑并重试'
      : active.draft
        ? '继续写问题'
        : active.turns.length
          ? '追问'
          : '提问';
    if (compose.textContent !== label) compose.textContent = label;
  }

  function returnToReading() {
    editing = false;
    // Put focus on a non-editable element before hiding the composer. This also
    // dismisses an already-open software keyboard without moving the transcript.
    heading.focus({ preventScroll: true });
    syncComposer();
  }

  function renderPanel() {
    if (!active) return;
    const note = active;
    const switched = displayedNote !== note;
    if (switched) {
      displayedNote = note;
      displayedAnswers.clear();
      history.replaceChildren();
      quote.textContent = note.quote;
    }
    const turns = note.pending ? [...note.turns, { question: note.pending }] : note.turns;
    panel.classList.toggle('has-turns', turns.length > 0);
    panel.classList.toggle('awaiting-answer', !!note.pending);
    for (let i = 0; i < turns.length; i++) {
      const { question, answer } = turns[i];
      let turn = history.children[i];
      if (!turn) {
        turn = document.createElement('div');
        turn.className = 'margin-note-turn';
        const q = document.createElement('p');
        q.className = 'margin-note-question';
        q.textContent = question;
        const content = document.createElement('div');
        turn.append(q, content);
        history.append(turn);
        scrollTurn = turn;
      }
      if (displayedAnswers.has(i) && displayedAnswers.get(i) === answer) continue;
      displayedAnswers.set(i, answer);
      const content = turn.lastElementChild;
      if (answer) {
        content.className = 'margin-note-answer chat-markdown';
        content.removeAttribute('aria-hidden');
        content.replaceChildren(renderMarkdown(answer));
      } else {
        content.className = 'margin-note-skeleton';
        content.setAttribute('aria-hidden', 'true');
      }
    }
    while (history.children.length > turns.length) {
      displayedAnswers.delete(history.children.length - 1);
      history.lastElementChild.remove();
    }
    const full = note.turns.length >= 20;
    input.value = note.pending ? '' : note.draft;
    input.readOnly = !!note.pending || full;
    input.placeholder = note.turns.length ? '接着问这一句…' : '这一句，哪里没懂？';
    send.disabled = !!note.pending || full || !note.draft.trim();
    send.textContent = note.error ? '重试' : note.turns.length ? '追问' : '提问';
    showStatus(note.pending ? '助教正在回答…' : full ? '这条旁批已达到 20 轮。' : note.error);
    syncComposer();
    align();
  }

  function animatePanel(enter, done) {
    const previous = panelMotion;
    const inFlight = previous && {
      opacity: getComputedStyle(panel).opacity,
      transform: getComputedStyle(panel).transform,
    };
    if (previous) previous.cancel();
    panelMotion = null;
    if (reducedMotion.matches || !panel.animate) {
      done?.();
      return;
    }
    const resting = { opacity: 1, transform: 'translate3d(0, var(--note-y, 0px), 0)' };
    const folded = {
      opacity: 0,
      transform: 'translate3d(0, calc(var(--note-y, 0px) + 9px), 0) scale(.987)',
    };
    const motion = panel.animate(
      [inFlight || (enter ? folded : resting), enter ? resting : folded],
      { duration: 280, easing: motionCurve, fill: 'both' },
    );
    panelMotion = motion;
    motion.onfinish = () => {
      if (panelMotion !== motion) return;
      panelMotion = null;
      done?.();
      motion.cancel();
    };
  }

  const readingMotion = new Map();
  function setReadingLayout(opened) {
    if (canvas.classList.contains('margin-note-open') === opened) return;
    const animated = !reducedMotion.matches && !canvas.hidden && transcript.animate;
    const from = animated ? transcript.getBoundingClientRect().left : 0;
    for (const motion of readingMotion.values()) motion.cancel();
    readingMotion.clear();
    canvas.classList.toggle('margin-note-open', opened);
    if (!animated) return;
    // Let the column wrap once at its destination size. Only its visual
    // displacement is animated; no width, margin or inset is tweened.
    const delta = from - transcript.getBoundingClientRect().left;
    if (Math.abs(delta) < 1) return;
    for (const item of [transcript, document.getElementById('ask-form')]) {
      const motion = item.animate(
        [{ transform: 'translateX(' + delta + 'px)' }, { transform: 'translateX(0)' }],
        { duration: 280, easing: motionCurve },
      );
      readingMotion.set(item, motion);
      motion.onfinish = () => {
        if (readingMotion.get(item) === motion) readingMotion.delete(item);
      };
    }
  }

  function toggle(note, fromLink = false) {
    if (active && keyFor(note) === keyFor(active)) {
      returnToLink = fromLink;
      close(true);
    } else open(note, fromLink);
  }

  function open(note, reveal = false, wantsToWrite = false) {
    if (!chatId || canvas.hidden) return;
    const notes = current().notes;
    const existing = notes.get(keyFor(note));
    if (!existing) notes.set(keyFor(note), { ...note, turns: [], draft: '' });
    const wasActive = !!active;
    if (
      active &&
      active !== existing &&
      !active.id &&
      !active.draft &&
      !active.pending &&
      !active.error
    )
      notes.delete(keyFor(active));
    active = notes.get(keyFor(note));
    geometry.followAnchor();
    editing = false;
    returnToLink = reveal;
    hideAction();
    window.getSelection()?.removeAllRanges();
    panel.hidden = false;
    panel.inert = false;
    setReadingLayout(true);
    drawMarks();
    renderPanel();
    if (reveal) revealAnchor(active);
    if (!wasActive) animatePanel(true);
    if (wantsToWrite && !compact && !input.readOnly) input.focus({ preventScroll: true });
    else heading.focus({ preventScroll: true });
  }

  function close(focus, animate = true, revealSource = false) {
    const previous = active;
    const finish = () => {
      panel.hidden = true;
      panel.inert = false;
      setReadingLayout(false);
      if (revealSource && previous) revealAnchor(previous);
    };
    if (!previous) {
      if (!animate && !panel.hidden) {
        panelMotion?.cancel();
        panelMotion = null;
        finish();
      }
      return;
    }
    active = null;
    panel.inert = true;
    if (animate) animatePanel(false, finish);
    else {
      panelMotion?.cancel();
      panelMotion = null;
      finish();
    }
    if (!previous.id && !previous.draft && !previous.pending && !previous.error)
      current()?.notes.delete(keyFor(previous));
    drawMarks();
    if (focus) {
      const target = (returnToLink && linkFor(previous)) || bodyFor(previous.messageIndex);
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
      close(false, false);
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
    if (candidate && !action.disabled) open(candidate, false, true);
  };
  document.addEventListener('selectionchange', () => {
    selectionDirty = true;
    align();
  });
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
    const currentHit = hits.find(([note]) => note === active);
    hits.sort(([a], [b]) => a.quote.length - b.quote.length);
    if (hits.length) toggle((currentHit || hits[0])[0]);
  });
  panel.querySelector('.margin-note-close').onclick = () => close(true);
  source.onclick = () => {
    returnToLink = false;
    close(true, true, true);
  };
  document.addEventListener('keydown', (event) => {
    if (canvas.hidden || event.isComposing) return;
    if (event.key === 'Escape' && !action.inert) {
      event.preventDefault();
      hideAction();
      window.getSelection()?.removeAllRanges();
    } else if (event.key === 'Escape' && active && panel.contains(event.target)) {
      event.preventDefault();
      if (compact && editing) returnToReading();
      else close(true);
    } else if (
      !action.inert &&
      !action.disabled &&
      candidate &&
      event.key === 'Enter' &&
      event.altKey
    ) {
      event.preventDefault();
      open(candidate, false, true);
    } else if (
      !action.inert &&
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
  compose.onclick = () => {
    if (!active || active.pending || active.turns.length >= 20) return;
    editing = true;
    syncComposer();
    // Keep this inside the user's click so iOS can open its software keyboard.
    input.focus({ preventScroll: true });
  };
  read.onclick = returnToReading;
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
    if (compact) returnToReading();
    renderPanel();
    if (!linkFor(note)) drawMarks();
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
      if (active === note) renderPanel();
    }
  };
  transcript.addEventListener('scroll', align, { passive: true });
  window.addEventListener('resize', align);
  window.visualViewport?.addEventListener('resize', align);
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) {
      panelMotion?.finish();
      actionMotion?.finish();
      for (const motion of readingMotion.values()) motion.finish();
    }
  });
  const observer = new ResizeObserver(() => {
    syncComposer();
    align();
  });
  observer.observe(canvas);
  observer.observe(panel);
  document.addEventListener('kanshan:view-changed', ({ detail }) => {
    if (detail.view !== 'chat') {
      hideAction();
      close(false, false);
    }
  });
  return { showThread };
}
