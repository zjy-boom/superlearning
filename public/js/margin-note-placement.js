const gutter = 10;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const order = (a, b) => a.messageIndex - b.messageIndex || a.start - b.start || a.end - b.end;
const minimumCardHeight = 175;

export function noteWidthBounds(workspaceWidth, rails, oppositeWidth = 228) {
  const reserved = rails === 'both' ? 540 + oppositeWidth : 518;
  return { min: 228, max: Math.max(228, Math.min(490, workspaceWidth - reserved)) };
}

function pixels(element, name, amount) {
  const value = Math.round(amount) + 'px';
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

// Each native scrollport contains its own cards in passage order. Keep a card
// beside its passage while it is visible, then rest it at the near edge.
// If the cards no longer fit, keep their reading heights and scroll the rail.
function fitColumn(items, height) {
  let next = 0;
  for (const item of items) {
    item.height = Math.min(height, item.desired);
    item.y = Math.max(next, clamp(item.anchor - 14, 0, height - item.height));
    next = item.y + item.height + gutter;
  }
  const total = items.reduce((sum, item) => sum + item.height + gutter, -gutter);
  let end = Math.max(height, total);
  for (let i = items.length - 1; i >= 0; i--) {
    items[i].y = Math.min(items[i].y, end - items[i].height);
    end = items[i].y - gutter;
  }
}

function arrange(parent, elements) {
  // Moving a focused textarea through the DOM may dismiss its keyboard.
  // Keep the actual node and do nothing when its siblings are already ordered.
  let next = parent.firstElementChild;
  for (const element of elements) {
    if (element !== next) {
      const active = element.contains(document.activeElement) ? document.activeElement : null;
      if (parent.moveBefore && parent.isConnected && element.isConnected)
        parent.moveBefore(element, next);
      else {
        parent.insertBefore(element, next);
        active?.focus({ preventScroll: true });
      }
    }
    next = element.nextElementSibling;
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
  const stack = panel.querySelector('.margin-note-stack');
  const sides = ['right', 'left'];
  const tracks = {};
  const opposite = (side) => (side === 'left' ? 'right' : 'left');
  let singleSide = 'right';
  let currentCards;
  let lastFocused;
  let drag = null;

  function resume(track) {
    track.paused = false;
    track.reveal = null;
    track.follow.hidden = true;
    requestAlign();
  }

  function pause(track) {
    if (!track || track.paused || !canvas.dataset.noteRails) return;
    track.paused = true;
    track.follow.hidden = false;
  }

  for (const side of sides) {
    const scroll = document.createElement('div');
    scroll.dataset.railScroll = side;
    scroll.hidden = true;
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', (side === 'left' ? '左侧' : '右侧') + '旁批');
    const content = document.createElement('div');
    scroll.append(content);
    panel.append(scroll);

    const follow = document.createElement('button');
    follow.type = 'button';
    follow.dataset.railFollow = side;
    follow.className = 'margin-note-follow';
    follow.textContent = '跟随原文';
    follow.hidden = true;
    follow.setAttribute('aria-label', (side === 'left' ? '左侧' : '右侧') + '旁批跟随原文');
    canvas.append(follow);
    const track = {
      scroll,
      content,
      follow,
      paused: false,
      expectedScroll: 0,
      anchors: new WeakMap(),
      reveal: null,
      sourceScroll: 0,
    };
    tracks[side] = track;
    follow.onclick = () => {
      const target = [...(currentCards?.values() || [])].find(
        (card) => card.element.dataset.noteSide === side,
      );
      target?.element.querySelector('h2')?.focus({ preventScroll: true });
      resume(track);
    };
    scroll.addEventListener(
      'scroll',
      () => {
        // Scrollbar drags and keyboard navigation are user input too. Ignore
        // the scroll event generated when following a passage programmatically.
        if (Math.abs(scroll.scrollTop - track.expectedScroll) > 1) pause(track);
      },
      { passive: true },
    );
  }

  function readingTrack(target) {
    const card = target.closest('.margin-note-card');
    return tracks[
      card?.dataset.noteSide || target.closest('[data-rail-scroll]')?.dataset.railScroll
    ];
  }
  panel.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && event.deltaY) pause(readingTrack(event.target));
    },
    { passive: true },
  );
  panel.addEventListener('keydown', (event) => {
    if (event.target.closest('input,textarea,.note-grip')) return;
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key))
      pause(readingTrack(event.target));
  });
  panel.addEventListener(
    'scroll',
    (event) => {
      if (
        event.target.matches?.('.margin-note-history') &&
        event.target.contains(document.activeElement)
      )
        pause(readingTrack(event.target));
    },
    true,
  );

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
    const focusChanged = focusedNote !== lastFocused;
    lastFocused = focusedNote;
    const workspaceWidth = workspace.clientWidth;
    const notes = [...cards.keys()].sort(order);
    const desktop = workspaceWidth >= 820 && !touchPointer.matches && notes.length;
    if (!desktop) {
      delete canvas.dataset.noteRails;
      arrange(
        stack,
        notes.map((note) => cards.get(note).element),
      );
      for (const card of cards.values())
        card.element.querySelector('.margin-note-side').hidden = true;
      for (const track of Object.values(tracks)) {
        track.paused = false;
        track.reveal = null;
        track.follow.hidden = true;
        track.scroll.hidden = true;
        track.expectedScroll = 0;
      }
      return;
    }

    const dual = workspaceWidth >= 1040;
    const columns = { right: [], left: [] };
    // Balance the occupied rails. Break ties by passage order and keep the
    // chosen side even when another note closes.
    const source = [...ranges.keys()].sort(order);
    const counts = { left: 0, right: 0 };
    for (const note of notes) if (preference.has(note)) counts[preference.get(note)]++;
    for (const note of notes) {
      if (!preference.has(note)) {
        const preferred = source.indexOf(note) % 2 === 1 ? 'left' : 'right';
        const side =
          counts[preferred] <= counts[opposite(preferred)] ? preferred : opposite(preferred);
        preference.set(note, side);
        counts[side]++;
      }
      const side = dual ? preference.get(note) : singleSide;
      const element = cards.get(note).element;
      columns[side].push({ element, note });
      if (element.dataset.noteSide !== side) element.dataset.noteSide = side;
      const button = element.querySelector('.margin-note-side');
      const label = side === 'left' ? '移到右侧' : '移到左侧';
      button.hidden = false;
      if (button.title !== label) {
        button.title = label;
        button.setAttribute('aria-label', label);
      }
      if (!initialized.has(element)) {
        addGrips(element);
        initialized.add(element);
      }
    }
    const occupied = sides.filter((side) => columns[side].length);
    const rails = occupied.length === 2 ? 'both' : occupied[0];
    if (canvas.dataset.noteRails !== rails) canvas.dataset.noteRails = rails;
    const widths = {};
    const preferred = {};
    for (const side of occupied) {
      preferred[side] = parseFloat(
        canvas.style.getPropertyValue('--margin-user-' + side + '-width'),
      );
      const natural = clamp(workspaceWidth * 0.21, 228, 315);
      widths[side] = clamp(
        preferred[side] || natural,
        228,
        noteWidthBounds(workspaceWidth, rails).max,
      );
    }
    if (rails === 'both') {
      let excess = widths.left + widths.right - (workspaceWidth - 540);
      // Preserve explicit sizes as far as the current viewport permits.
      for (const side of [...occupied].sort(
        (a, b) => Number(!!preferred[a]) - Number(!!preferred[b]),
      )) {
        const cut = clamp(excess, 0, widths[side] - 228);
        widths[side] -= cut;
        excess -= cut;
      }
    }
    for (const side of occupied) pixels(canvas, '--' + side + '-note-width', widths[side]);
    const multi = notes.length > 1;
    const bounds = canvas.getBoundingClientRect();
    const viewport = transcript.getBoundingClientRect();
    const ceiling = Math.max(4, viewport.top - bounds.top + 4);
    const height = Math.max(1, bounds.height - ceiling - 35);
    for (const side of sides) {
      const items = columns[side];
      const track = tracks[side];
      const { scroll, content } = track;
      if (!items.length) {
        track.paused = false;
        track.reveal = null;
        track.follow.hidden = true;
        scroll.hidden = true;
        track.expectedScroll = 0;
        continue;
      }
      scroll.hidden = !multi;
      if (multi) {
        arrange(
          content,
          items.map((item) => item.element),
        );
        pixels(scroll, 'top', ceiling);
        pixels(scroll, 'height', height);
        // A single card uses the legacy panel handles. Multiple cards own
        // their original elements inside the independent native scrollports.
      } else {
        arrange(stack, [items[0].element]);
        if (panel.dataset.noteSide !== side) panel.dataset.noteSide = side;
      }
      for (const item of items) {
        const range = ranges.get(item.note)?.getBoundingClientRect();
        const measured = range && range.height ? range.top - bounds.top - ceiling : 0;
        if (!track.paused || !track.anchors.has(item.note)) track.anchors.set(item.note, measured);
        item.anchor = track.anchors.get(item.note);
        if (multi) {
          item.desired =
            Number(item.element.dataset.preferredHeight) ||
            contentHeight(item.element, widths[side]);
        } else {
          pixels(
            panel,
            '--source-y',
            ceiling + clamp(item.anchor - 14, 0, height - panel.offsetHeight),
          );
        }
      }
      if (!multi) continue;
      fitColumn(items, height);
      const last = items.at(-1);
      pixels(content, 'height', Math.max(height, last.y + last.height));
      for (const item of items) {
        pixels(item.element, '--card-anchor-y', item.y);
        pixels(item.element, '--card-height', item.height);
        for (const grip of item.element.querySelectorAll('[data-card-handle]')) {
          const isWidth = grip.dataset.cardHandle === 'width';
          const dims = limits(isWidth, side);
          for (const [key, value] of [
            ['min', dims.min],
            ['max', dims.max],
            ['now', isWidth ? widths[side] : item.height],
          ]) {
            const name = 'aria-value' + key;
            const text = String(Math.round(value));
            if (grip.getAttribute(name) !== text) grip.setAttribute(name, text);
          }
        }
      }
      if (
        track.sourceScroll !== transcript.scrollTop ||
        !items.some((item) => item.note === track.reveal)
      )
        track.reveal = null;
      track.sourceScroll = transcript.scrollTop;
      if (focusChanged && items.some((item) => item.note === focusedNote))
        track.reveal = focusedNote;
      const focused = !track.paused && items.find((item) => item.note === track.reveal);
      if (focused) {
        const top = scroll.scrollTop;
        if (focused.y < top) scroll.scrollTop = focused.y;
        else if (focused.y + focused.height > top + height)
          scroll.scrollTop = focused.y + focused.height - height;
      } else if (!track.paused) {
        // With many notes, bring the one nearest the topmost visible passage
        // alongside it. A manually scrolled rail keeps its own reading place.
        const target = items.find((item) => item.anchor >= 0) || last;
        const y = clamp(target.anchor - 14, 0, height - target.height);
        scroll.scrollTop = Math.max(0, target.y - y);
      }
      track.expectedScroll = scroll.scrollTop;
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

  function limits(width, side) {
    if (!width)
      return { min: minimumCardHeight, max: Math.max(minimumCardHeight, canvas.clientHeight - 12) };
    return noteWidthBounds(
      workspace.clientWidth,
      canvas.dataset.noteRails,
      parseFloat(canvas.style.getPropertyValue('--' + opposite(side) + '-note-width')) || 228,
    );
  }

  function setSize(element, width, requested) {
    const { min, max } = limits(width, element.dataset.noteSide);
    const value = Math.round(clamp(requested, min, max));
    if (width) pixels(canvas, '--margin-user-' + element.dataset.noteSide + '-width', value);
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
    const { min, max } = limits(width, card.dataset.noteSide);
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
  return { update };
}
