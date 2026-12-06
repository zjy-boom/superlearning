import { createMarginNoteCard, revealWithin } from './margin-note-cards.js';
import { enableMarginNoteGeometry } from './margin-note-geometry.js';
import { createMarginNotePlacement } from './margin-note-placement.js';

const endpoint = '/api/companion/annotations';
const keyFor = ({ messageIndex, start, end }) => [messageIndex, start, end].join(':');
const sourceOrder = (a, b) => a.messageIndex - b.messageIndex || a.start - b.start || a.end - b.end;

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
function paintFallback(body, notes, cards) {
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
          mark.classList.toggle(
            'is-active',
            touching.some((note) => cards.has(note)),
          );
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
  const geometry = enableMarginNoteGeometry(canvas, panel, align);
  const stack = panel.querySelector('.margin-note-stack');
  const template = document.getElementById('chat-margin-card-template');
  const cards = new Map();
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
  let anchorNote = null;
  let candidate = null;
  let selectionRange = null;
  let selectionDirty = false;
  let ranges = new Map();
  let frame = 0;
  let panelMotion = null;
  let actionSize = null;
  let actionMotion = null;
  const placement = createMarginNotePlacement({ canvas, panel, transcript, requestAlign: align });
  const rowSizes = new ResizeObserver(align);
  const observedRows = new Set();

  const current = () => chats.get(chatId);
  const bodyFor = (index) =>
    transcript.querySelector('.chat-markdown[data-message-index="' + index + '"]');
  const linkFor = (note) => transcript.querySelector('[data-margin-key="' + keyFor(note) + '"]');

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
      let triggerPosition = null;
      if (cards.size || panel.hidden) placement.update(cards, ranges, anchorNote);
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
      if (triggerPosition) {
        action.style.setProperty('--ask-x', triggerPosition[0] + 'px');
        action.style.setProperty('--ask-y', triggerPosition[1] + 'px');
        setActionVisible(true);
      } else setActionVisible(false);
    });
  }

  function revealAnchor(note, keepVisible = false) {
    const range = ranges.get(note) || rangeFor(bodyFor(note.messageIndex), note);
    if (!range) return;
    const target = range.getBoundingClientRect();
    const box = transcript.getBoundingClientRect();
    if (keepVisible && target.bottom > box.top && target.top < box.bottom) return;
    if (target.top < box.top || target.top >= box.bottom - 24) {
      transcript.scrollTop += target.top - box.top - 24;
      placement.update(cards, ranges, anchorNote);
    }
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
        if (matching.length) paintFallback(body, matching, cards);
      }
    }
    records.sort(sourceOrder);
    let number = 0;
    for (const note of records) {
      const body = bodyFor(note.messageIndex);
      const range = rangeFor(body, note);
      if (!range) continue;
      ranges.set(note, range);
      const card = cards.get(note);
      if (!card && !note.id && !note.draft && !note.pending && !note.error) continue;
      let group = links.get(body);
      if (!group) {
        group = document.createElement('div');
        group.className = 'margin-note-links';
        group.setAttribute('aria-label', '这条回复的旁批');
        body.after(group);
        links.set(body, group);
      }
      const label = '旁批 ' + ++number;
      const link = button(label, 'margin-note-link');
      link.dataset.marginKey = keyFor(note);
      link.title = note.quote;
      link.setAttribute('aria-label', label + '：' + note.quote.slice(0, 64));
      card?.setLabel(label);
      link.setAttribute('aria-controls', card?.element.id || panel.id);
      link.setAttribute('aria-expanded', String(!!card));
      link.onclick = () => toggle(note, true);
      group.append(link);
    }
    if (customHighlights) {
      const saved = [...ranges].filter(([note]) => !cards.has(note)).map(([, range]) => range);
      CSS.highlights.set('kanshan-margin', new Highlight(...saved));
      CSS.highlights.set(
        'kanshan-margin-active',
        new Highlight(...[...ranges].filter(([note]) => cards.has(note)).map(([, range]) => range)),
      );
    }
    if (current()?.loadError) {
      const retry = button('旁批未载入，点击重试', 'margin-note-retry');
      retry.onclick = () => load(chatId);
      transcript.append(retry);
    }
    // An earlier turn expanding (for example its reasoning or tool details)
    // can move a later passage without changing the scrollport's own dimensions.
    const rows = cards.size ? new Set(transcript.children) : new Set();
    for (const row of observedRows) {
      if (rows.has(row)) continue;
      rowSizes.unobserve(row);
      observedRows.delete(row);
    }
    for (const row of rows) {
      if (observedRows.has(row)) continue;
      rowSizes.observe(row);
      observedRows.add(row);
    }
    align();
  }

  function layoutCards() {
    if (!cards.size) return;
    const compact = getComputedStyle(panel).getPropertyValue('--margin-compact').trim() === '1';
    panel.classList.toggle('has-multiple', cards.size > 1);
    panel.classList.toggle(
      'has-turns',
      [...cards.keys()].some((note) => note.pending || note.turns.length),
    );
    for (const card of cards.values()) card.layout(compact, cards.size > 1);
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
    if (cards.has(note)) close(note, fromLink);
    else open(note, fromLink);
  }

  function open(anchor, fromLink = false, wantsToWrite = false) {
    if (!chatId || canvas.hidden) return;
    const notes = current().notes;
    const key = keyFor(anchor);
    if (!notes.has(key)) notes.set(key, { ...anchor, turns: [], draft: '' });
    const note = notes.get(key);
    const wasEmpty = !cards.size;
    let card = cards.get(note);
    if (!card) {
      const threadId = chatId;
      card = createMarginNoteCard(template, note, key, {
        chatId: threadId,
        saved: () => {
          chats.get(threadId)?.notes.set(key, note);
          if (chatId === threadId) {
            drawMarks();
            layoutCards();
          }
        },
        close: (revealSource) => close(note, fromLink && !revealSource, revealSource),
        submit: (question) => submit(threadId, note, question),
      });
      if (wasEmpty) {
        // A quick reopen can interrupt the last card's exit in either rail.
        panel.querySelectorAll('.margin-note-card').forEach((previous) => previous.remove());
      }
      stack.append(card.element);
      cards.set(note, card);
    }
    anchorNote = note;
    geometry.followAnchor();
    hideAction();
    window.getSelection()?.removeAllRanges();
    panel.hidden = false;
    panel.inert = false;
    setReadingLayout(true);
    drawMarks();
    layoutCards();
    card.render();
    placement.update(cards, ranges, anchorNote);
    revealAnchor(note, !fromLink);
    if (wasEmpty) animatePanel(true);
    card.focus(wantsToWrite);
    if (canvas.classList.contains('compact-margin-layout')) revealWithin(stack, card.element);
    card.revealEditor();
  }

  function discardEmpty(note) {
    if (!note.id && !note.draft && !note.pending && !note.error)
      current()?.notes.delete(keyFor(note));
  }

  function close(note, focusLink, revealSource = false) {
    const card = cards.get(note);
    if (!card) return;
    card.cancelSearch();
    cards.delete(note);
    discardEmpty(note);
    if (anchorNote === note) anchorNote = [...cards.keys()].at(-1) || null;
    if (cards.size) {
      card.element.remove();
      layoutCards();
    } else {
      panel.inert = true;
      animatePanel(false, () => {
        card.element.remove();
        stack.replaceChildren();
        panel.hidden = true;
        panel.inert = false;
        setReadingLayout(false);
        placement.update(cards, ranges, anchorNote);
        if (revealSource) revealAnchor(note);
      });
    }
    drawMarks();
    const target = (focusLink && linkFor(note)) || bodyFor(note.messageIndex);
    if (target) {
      if (!target.hasAttribute('tabindex') && target.tagName !== 'BUTTON') target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
    if (revealSource && cards.size) revealAnchor(note);
  }

  function closeAll() {
    panelMotion?.cancel();
    panelMotion = null;
    for (const [note, card] of cards) {
      card.cancelSearch();
      discardEmpty(note);
      card.element.remove();
    }
    cards.clear();
    anchorNote = null;
    stack.replaceChildren();
    panel.inert = false;
    panel.hidden = true;
    panel.classList.remove('has-multiple', 'has-turns');
    setReadingLayout(false);
    rowSizes.disconnect();
    observedRows.clear();
    placement.update(cards, ranges, anchorNote);
  }

  function load(id) {
    const state = chats.get(id);
    if (!state || state.loading) return state?.loading;
    state.loading = fetchNotes(id, state);
    return state.loading;
  }

  async function fetchNotes(id, state) {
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
        for (const card of cards.values()) card.render();
        layoutCards();
      }
    }
  }

  function showThread(id) {
    if (id !== chatId) {
      closeAll();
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
  // WebKit can keep a text selection active through touchend and omit its
  // synthetic click. Complete a tap on the selection button in that event.
  let touchPress = null;
  action.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0];
      touchPress =
        event.touches.length === 1 && candidate && !action.disabled
          ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, anchor: candidate }
          : null;
    },
    { passive: true },
  );
  function stayedOnAction(touch) {
    return (
      touchPress &&
      touch &&
      touch.identifier === touchPress.id &&
      Math.hypot(touch.clientX - touchPress.x, touch.clientY - touchPress.y) <= 12
    );
  }
  action.addEventListener(
    'touchmove',
    (event) => {
      if (event.touches.length !== 1 || !stayedOnAction(event.touches[0])) touchPress = null;
    },
    { passive: true },
  );
  action.addEventListener('touchcancel', () => {
    touchPress = null;
  });
  action.addEventListener(
    'touchend',
    (event) => {
      if (event.cancelable) event.preventDefault();
      const touch = event.changedTouches[0];
      const anchor = !event.touches.length && stayedOnAction(touch) ? touchPress.anchor : null;
      touchPress = null;
      if (
        anchor &&
        !action.disabled &&
        !action.inert &&
        action.contains(document.elementFromPoint(touch.clientX, touch.clientY))
      ) {
        open(anchor, false, true);
      }
    },
    { passive: false },
  );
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
    hits.sort(([a], [b]) => a.quote.length - b.quote.length);
    if (hits.length) toggle(hits[0][0]);
  });
  document.addEventListener('keydown', (event) => {
    if (canvas.hidden || event.isComposing) return;
    if (event.key === 'Escape' && !action.inert) {
      event.preventDefault();
      hideAction();
      window.getSelection()?.removeAllRanges();
    } else if (event.key === 'Escape' && anchorNote && panel.contains(event.target)) {
      event.preventDefault();
      close(anchorNote, false);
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
  async function submit(id, note, question) {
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
    cards.get(note)?.render();
    layoutCards();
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
      cards.get(note)?.render();
      layoutCards();
    }
  }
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
    layoutCards();
    for (const card of cards.values()) card.revealEditor();
    align();
  });
  observer.observe(canvas);
  observer.observe(panel);
  document.addEventListener('kanshan:view-changed', ({ detail }) => {
    if (detail.view !== 'chat') {
      hideAction();
      closeAll();
    }
  });
  async function showLinked(id, annotationId, route) {
    await load(id);
    if (chatId !== id || location.hash !== route) return;
    const note = [...current().notes.values()].find((entry) => entry.id === annotationId);
    if (note) open(note, true);
    else
      document.getElementById('ask-error').textContent = current().loadError
        ? '旁批还没读到，刷新后可以重试。'
        : '这条原句旁批在当前对话里找不到了。';
  }
  return { showThread, showLinked };
}
