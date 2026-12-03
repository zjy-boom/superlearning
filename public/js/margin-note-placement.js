const gutter = 10;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const order = (a, b) => a.messageIndex - b.messageIndex || a.start - b.start || a.end - b.end;
const minimumCardHeight = 175;

export function noteWidthBounds(workspaceWidth, rails) {
  const dual = rails === 'both';
  const reserve = dual ? 540 : 518;
  return {
    min: 228,
    max: Math.max(228, Math.min(490, (workspaceWidth - reserve) / (dual ? 2 : 1))),
  };
}

function pixels(element, name, amount) {
  const value = Math.round(amount) + 'px';
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

// Preserve source order on each side. Only displace a note when it would collide
// with a neighbour or when its last line would fall outside the reading surface.
function fitColumn(items, ceiling, floor, scroll, reveal) {
  const space = Math.max(0, floor - ceiling - (items.length - 1) * gutter);
  const minimum = items.reduce((sum, item) => sum + Math.min(item.desired, minimumCardHeight), 0);
  const crowded = items.length > 1 && space < minimum;
  if (scroll.hidden === crowded) scroll.hidden = !crowded;
  if (!items.length) return;
  // Short notes use their natural height. Split any remaining room amongst long answers.
  let available = space;
  let remaining = items.length;
  for (const item of items.slice().sort((a, b) => a.desired - b.desired)) {
    item.height = crowded
      ? Math.min(item.desired, floor - ceiling)
      : Math.min(item.desired, Math.floor(available / remaining));
    available -= item.height;
    remaining--;
  }
  let next = ceiling;
  for (const item of items) {
    item.y = Math.max(
      next,
      crowded ? item.anchor - 14 : Math.min(item.anchor - 14, floor - item.height),
    );
    next = item.y + item.height + gutter;
  }
  if (crowded) {
    // A real scrollbar exposes every card even when their minimum readable
    // heights exceed the available page margin. The transcript keeps its scroll.
    pixels(scroll, 'top', ceiling);
    pixels(scroll, 'height', floor - ceiling);
    pixels(scroll.firstElementChild, 'height', next - gutter - ceiling);
    const target = items.find((item) => item.element === reveal);
    if (target) {
      const offset = scroll.scrollTop;
      if (target.y - offset < ceiling) scroll.scrollTop = target.y - ceiling;
      else if (target.y + target.height - offset > floor)
        scroll.scrollTop = target.y + target.height - floor;
    }
    const offset = scroll.scrollTop;
    for (const item of items) item.y -= offset;
    return;
  }
  next = floor;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    item.y = Math.max(ceiling, Math.min(item.y, next - item.height));
    next = item.y - gutter;
  }
}

function addGrips(card) {
  for (const [edge, label] of [
    ['bottom', '调整这条旁批的高度'],
    ['width', '调整旁批栏宽度'],
  ]) {
    const grip = document.createElement('span');
    grip.className = 'note-grip';
    grip.dataset.cardHandle = edge;
    grip.tabIndex = 0;
    grip.title = label + '（可用方向键）';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-label', label);
    grip.setAttribute('aria-controls', card.id);
    grip.setAttribute('aria-orientation', edge === 'width' ? 'vertical' : 'horizontal');
    card.append(grip);
  }
}

export function createMarginNotePlacement({ canvas, panel, transcript, requestAlign }) {
  const workspace = canvas.closest('.chat-space');
  const preference = new WeakMap();
  const initialized = new WeakSet();
  const contentSizes = new WeakMap();
  const touchPointer = window.matchMedia('(hover: none) and (pointer: coarse)');
  const tracks = {};
  for (const side of ['left', 'right']) {
    const scroll = document.createElement('div');
    scroll.dataset.railScroll = side;
    scroll.hidden = true;
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', (side === 'left' ? '左侧' : '右侧') + '旁批滚动条');
    scroll.append(document.createElement('div'));
    scroll.addEventListener('scroll', requestAlign, { passive: true });
    panel.append(scroll);
    tracks[side] = scroll;
  }
  let singleSide = 'right';
  let drag = null;
  let currentCards;
  let lastFocused;

  function contentHeight(element, railWidth) {
    const form = element.querySelector('form');
    const history = element.querySelector('.margin-note-history');
    const latest = history.lastElementChild;
    const answer = latest?.lastElementChild?.firstChild;
    const status = element.querySelector('[role=status]');
    const previous = contentSizes.get(element);
    if (
      previous &&
      previous.railWidth === railWidth &&
      previous.latest === latest &&
      previous.answer === answer &&
      previous.formHidden === form.hidden &&
      previous.status === status.textContent
    )
      return previous.height;
    const header = Math.max(
      ...[...element.querySelectorAll('.margin-note-head > *, .margin-note-compose')].map(
        (el) => el.offsetHeight,
      ),
    );
    const intro = element.querySelector('blockquote').offsetHeight;
    const question = latest ? latest.offsetTop + latest.offsetHeight : 0;
    // Card padding, borders and up to four 5px grid gaps.
    const height = Math.min(
      360,
      Math.max(95, 42 + header + intro + question + form.offsetHeight + status.offsetHeight),
    );
    contentSizes.set(element, {
      railWidth,
      latest,
      answer,
      formHidden: form.hidden,
      status: status.textContent,
      height,
    });
    return height;
  }

  function update(cards, ranges, focusedNote) {
    currentCards = cards;
    const newlyFocused = focusedNote !== lastFocused ? cards.get(focusedNote)?.element : null;
    lastFocused = focusedNote;
    const workspaceWidth = workspace.clientWidth;
    const desktop = workspaceWidth >= 820 && !touchPointer.matches && cards.size > 0;
    if (!desktop) {
      delete canvas.dataset.noteRails;
      for (const card of cards.values()) {
        delete card.element.dataset.anchorOutside;
        card.element.inert = false;
        const sideButton = card.element.querySelector('.margin-note-side');
        if (sideButton) sideButton.hidden = true;
      }
      panel.removeAttribute('data-anchor-outside');
      for (const scroll of Object.values(tracks)) scroll.hidden = true;
      return;
    }

    // Two 228px notes, two gutters, outer margins and roughly 500px for text.
    const dual = workspaceWidth >= 1040;
    const rails = dual ? 'both' : singleSide;
    if (canvas.dataset.noteRails !== rails) canvas.dataset.noteRails = rails;
    const bounds = canvas.getBoundingClientRect();
    const viewport = transcript.getBoundingClientRect();
    const ceiling = Math.max(4, viewport.top - bounds.top + 4);
    const floor = Math.max(ceiling + 1, bounds.height - 6);
    const columns = { left: [], right: [] };
    const notes = [...cards.keys()].sort(order);
    const multi = notes.length > 1;
    const firstElement = cards.get(notes[0]).element;
    const width = multi ? parseFloat(getComputedStyle(firstElement).width) : 0;
    for (const [index, note] of notes.entries()) {
      const element = cards.get(note).element;
      const side = dual ? preference.get(note) || (index % 2 ? 'left' : 'right') : singleSide;
      if (element.dataset.noteSide !== side) element.dataset.noteSide = side;
      if (!multi && panel.dataset.noteSide !== side) panel.dataset.noteSide = side;
      const button = element.querySelector('.margin-note-side');
      if (button) {
        const label = side === 'left' ? '移到右侧' : '移到左侧';
        if (button.hidden) button.hidden = false;
        if (button.title !== label) {
          button.title = label;
          button.setAttribute('aria-label', label);
        }
      }
      if (!initialized.has(element)) {
        addGrips(element);
        initialized.add(element);
      }
      // A multi-line selection remains attached until its last line scrolls out.
      const rect = ranges.get(note)?.getBoundingClientRect();
      const visible =
        !!rect && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom;
      element.toggleAttribute('data-anchor-outside', !visible);
      if (element.inert === visible) element.inert = !visible;
      if (!visible) continue;
      const anchor = Math.max(rect.top, viewport.top) - bounds.top;
      if (multi) {
        const saved = Number(element.dataset.preferredHeight);
        const desired = saved || contentHeight(element, width);
        columns[side].push({ element, anchor, desired });
      } else {
        pixels(panel, '--source-y', clamp(anchor - 14, ceiling, floor - panel.offsetHeight));
      }
    }
    panel.toggleAttribute('data-anchor-outside', !multi && cards.get(notes[0]).element.inert);
    if (!multi) {
      for (const scroll of Object.values(tracks)) if (!scroll.hidden) scroll.hidden = true;
      return;
    }
    for (const [side, column] of Object.entries(columns)) {
      const track = tracks[side];
      fitColumn(column, ceiling, floor, track, newlyFocused);
      for (const item of column) {
        pixels(item.element, '--card-anchor-y', item.y);
        pixels(item.element, '--card-height', item.height);
        item.element.toggleAttribute('data-crowded', !track.hidden);
        pixels(item.element, '--rail-clip-start', Math.max(0, ceiling - item.y));
        pixels(item.element, '--rail-clip-end', Math.max(0, item.y + item.height - floor));
        for (const grip of item.element.querySelectorAll('[data-card-handle]')) {
          const isWidth = grip.dataset.cardHandle === 'width';
          const dims = limits(isWidth);
          for (const [key, value] of [
            ['min', dims.min],
            ['max', dims.max],
            ['now', isWidth ? width : item.height],
          ]) {
            const name = 'aria-value' + key;
            const text = String(Math.round(value));
            if (grip.getAttribute(name) !== text) grip.setAttribute(name, text);
          }
        }
      }
    }
  }

  // User preferences belong to this passage even if its card closes and reopens.
  panel.addEventListener('click', (event) => {
    const button = event.target.closest('.margin-note-side');
    if (!button || !canvas.dataset.noteRails) return;
    const element = button.closest('.margin-note-card');
    const next = element.dataset.noteSide === 'left' ? 'right' : 'left';
    for (const [note, card] of currentCards || []) {
      if (card.element === element) preference.set(note, next);
    }
    singleSide = next;
    requestAlign();
  });

  function limits(width) {
    if (!width)
      return { min: minimumCardHeight, max: Math.max(minimumCardHeight, canvas.clientHeight - 12) };
    return noteWidthBounds(workspace.clientWidth, canvas.dataset.noteRails);
  }

  function setSize(element, width, requested) {
    const { min, max } = limits(width);
    const value = Math.round(clamp(requested, min, max));
    if (width) pixels(canvas, '--margin-user-width', value);
    else element.dataset.preferredHeight = String(value);
    requestAlign();
  }

  panel.addEventListener('pointerdown', (event) => {
    const grip = event.target.closest('[data-card-handle]');
    if (!grip || event.button !== 0 || !event.isPrimary) return;
    const card = grip.closest('.margin-note-card');
    const width = grip.dataset.cardHandle === 'width';
    drag = {
      id: event.pointerId,
      card,
      width,
      x: event.clientX,
      y: event.clientY,
      size: width ? card.offsetWidth : card.offsetHeight,
      sign: card.dataset.noteSide === 'left' ? 1 : -1,
    };
    grip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  function resize(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const { card, width, size, x, y, sign } = drag;
    setSize(card, width, size + (width ? sign * (event.clientX - x) : event.clientY - y));
  }
  panel.addEventListener('pointermove', resize);
  panel.addEventListener('pointerup', (event) => {
    resize(event);
    if (drag?.id === event.pointerId) drag = null;
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    panel.addEventListener(type, (event) => {
      if (drag?.id === event.pointerId) drag = null;
    });
  }
  panel.addEventListener('keydown', (event) => {
    const grip = event.target.closest('[data-card-handle]');
    if (!grip) return;
    const card = grip.closest('.margin-note-card');
    const width = grip.dataset.cardHandle === 'width';
    const direction = card.dataset.noteSide === 'left' ? 1 : -1;
    const steps = width
      ? { ArrowRight: direction, ArrowLeft: -direction }
      : { ArrowDown: 1, ArrowUp: -1 };
    const { min, max } = limits(width);
    const value = width ? card.offsetWidth : card.offsetHeight;
    const next =
      event.key === 'Home'
        ? min
        : event.key === 'End'
          ? max
          : value + steps[event.key] * (event.shiftKey ? 48 : 16);
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    setSize(card, width, next);
  });
  panel.addEventListener(
    'wheel',
    (event) => {
      const element = event.target.closest('.margin-note-card[data-crowded]');
      const scroll = tracks[element?.dataset.noteSide];
      if (!scroll || scroll.hidden || event.ctrlKey || !event.deltaY || !event.cancelable) return;
      // Read the answer itself first. At its boundary, continue to the next
      // annotation on this side, without moving the source paragraph away.
      for (
        let inner = event.target;
        inner && inner !== element.parentElement;
        inner = inner.parentElement
      ) {
        if (
          inner.scrollHeight > inner.clientHeight + 1 &&
          (event.deltaY < 0
            ? inner.scrollTop > 0
            : inner.scrollTop + inner.clientHeight < inner.scrollHeight - 1)
        )
          return;
      }
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1);
      const next = clamp(scroll.scrollTop + delta, 0, scroll.scrollHeight - scroll.clientHeight);
      if (next !== scroll.scrollTop) {
        event.preventDefault();
        scroll.scrollTop = next;
      }
    },
    { passive: false },
  );
  panel.addEventListener('focusin', (event) => {
    const card = event.target.closest('.margin-note-card[data-crowded]');
    const scroll = tracks[card?.dataset.noteSide];
    if (!scroll || scroll.hidden) return;
    const focus = event.target.getBoundingClientRect(),
      box = scroll.getBoundingClientRect();
    if (focus.top < box.top) scroll.scrollTop += focus.top - box.top;
    else if (focus.bottom > box.bottom) scroll.scrollTop += focus.bottom - box.bottom;
  });
  return { update };
}
