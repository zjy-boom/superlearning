import { createMarginNoteCard } from './margin-note-cards.js';

const endpoint = '/api/companion/annotations';
const markName = 'kanshan-document-note';
const key = ({ start, end }) => start + ':' + end;

export function mountDocumentNotes({
  file,
  part,
  raw,
  rail,
  links,
  initialId,
  selectUnit,
  signal,
}) {
  const source = { documentId: file.id, unit: part.index };
  const notes = new Map();
  const cards = new Map();
  const highlightScopes = new Set();
  const template = document.getElementById('chat-margin-card-template');
  const compact = matchMedia('(max-width: 840px)');
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'margin-note-action document-ask';
  action.textContent = '问这句';
  action.hidden = true;
  document.body.append(action);
  let selected = null;
  let previewRange = null;
  let previewDoc = null;
  let hits = [];
  let frame = 0;

  function selection(anchor) {
    selected = anchor;
    action.hidden = !anchor;
    if (!anchor) return;
    const tooLong = anchor.quote.length > 1200;
    action.disabled = tooLong;
    action.textContent = tooLong ? '最多选 1200 个字' : '问这句';
    const rect = anchor.rect;
    const x = Math.max(8, Math.min(innerWidth - action.offsetWidth - 8, rect.left));
    const y =
      rect.top > action.offsetHeight + 10 ? rect.top - action.offsetHeight - 5 : rect.bottom + 5;
    action.style.transform =
      'translate(' + x + 'px,' + Math.min(innerHeight - action.offsetHeight - 6, y) + 'px)';
  }

  function readSelection() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !raw.contains(sel.anchorNode) || !raw.contains(sel.focusNode)) {
      if (selected?.fromText) selection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const text = range.toString();
    const quote = text.trim();
    if (!quote) return selection(null);
    const prefix = range.cloneRange();
    prefix.selectNodeContents(raw);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length + text.length - text.trimStart().length;
    selection({
      start,
      end: start + quote.length,
      quote,
      rect: range.getBoundingClientRect(),
      fromText: true,
    });
  }

  function drawMarks() {
    hits = [];
    const byScope = new Map();
    for (const note of notes.values()) {
      const ranges = [];
      if (
        !raw.hidden &&
        raw.firstChild?.nodeType === Node.TEXT_NODE &&
        part.text.slice(note.start, note.end) === note.quote
      ) {
        const r = document.createRange();
        r.setStart(raw.firstChild, note.start);
        r.setEnd(raw.firstChild, note.end);
        ranges.push(r);
      }
      if (raw.hidden) {
        const r = previewRange?.(note.start, note.end);
        if (r) ranges.push(r);
      }
      for (const range of ranges) {
        const doc = range.startContainer.ownerDocument;
        const scope = doc.defaultView;
        if (!scope) continue;
        if (!byScope.has(scope)) byScope.set(scope, []);
        byScope.get(scope).push(range);
        hits.push({ note, range });
        if (doc !== document && doc !== previewDoc) {
          previewDoc?.removeEventListener('click', hitTest);
          previewDoc = doc;
          doc.addEventListener('click', hitTest, { signal });
        }
      }
    }
    for (const scope of highlightScopes) scope.CSS?.highlights?.delete(markName);
    highlightScopes.clear();
    for (const [scope, ranges] of byScope) {
      if (!scope.Highlight || !scope.CSS?.highlights) continue;
      scope.CSS.highlights.set(markName, new scope.Highlight(...ranges));
      highlightScopes.add(scope);
    }
  }

  function hitTest(event) {
    const doc = event.target.ownerDocument;
    if (!doc || !doc.getSelection()?.isCollapsed) return;
    for (const { note, range } of hits) {
      if (
        range.startContainer.ownerDocument !== doc ||
        (!event.target.contains(range.commonAncestorContainer) &&
          !range.intersectsNode(event.target))
      )
        continue;
      if (
        [...range.getClientRects()].some(
          (r) =>
            event.clientX >= r.left &&
            event.clientX <= r.right &&
            event.clientY >= r.top &&
            event.clientY <= r.bottom,
        )
      ) {
        toggle(note);
        return;
      }
    }
  }

  function refresh() {
    const ordered = [...notes.values()].sort((a, b) => a.start - b.start || a.end - b.end);
    links.replaceChildren();
    for (const [i, note] of ordered.entries()) {
      const label = '旁批 ' + (i + 1);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'margin-note-link';
      b.textContent = label;
      b.title = note.quote;
      b.setAttribute('aria-label', label + '，' + note.quote);
      const card = cards.get(key(note));
      b.setAttribute('aria-expanded', String(!!card));
      b.onclick = () => toggle(note);
      links.append(b);
      if (card) {
        card.setLabel(label);
        card.layout(compact.matches, cards.size > 1);
      }
    }
    rail.hidden = cards.size === 0;
    drawMarks();
  }

  function close(note, restoreFocus) {
    const k = key(note);
    const card = cards.get(k);
    if (!card) return;
    card.cancelSearch();
    card.element.remove();
    cards.delete(k);
    if (!note.id && !note.draft && !note.pending) notes.delete(k);
    refresh();
    if (restoreFocus)
      (Array.from(links.children).find((b) => b.title === note.quote) || raw.parentElement).focus({
        preventScroll: true,
      });
  }

  async function submit(note, question) {
    if (note.pending) return;
    if (note.retry?.question !== question)
      note.retry = { question, requestId: crypto.randomUUID() };
    note.pending = question;
    note.error = '';
    const card = () => cards.get(key(note));
    card()?.render();
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...source,
          ...(note.id
            ? { annotationId: note.id }
            : {
                start: note.start,
                end: note.end,
                quote: note.quote,
              }),
          ...note.retry,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error || '旁批未能保存，请重试。');
      Object.assign(note, result, { draft: '', retry: null });
      document.dispatchEvent(new CustomEvent('kanshan:document-note-saved', { detail: source }));
    } catch (err) {
      note.error = err instanceof TypeError ? '连接中断，问题已保留，可以重试。' : err.message;
    } finally {
      note.pending = '';
      if (!signal.aborted) {
        card()?.render();
        refresh();
      }
    }
  }

  function open(note, write = false) {
    const k = key(note);
    if (!cards.has(k)) {
      const card = createMarginNoteCard(template, note, 'doc:' + k, {
        close: () => close(note, true),
        submit: (q) => submit(note, q),
        saved: () => {
          refresh();
          document.dispatchEvent(new CustomEvent('kanshan:document-note-saved', { detail: source }));
        },
      });
      cards.set(k, card);
      const next = [...rail.children].find((el) => Number(el.dataset.noteStart) > note.start);
      card.element.dataset.noteStart = note.start;
      rail.insertBefore(card.element, next || null);
      refresh();
      card.render();
    }
    cards.get(k).focus(write);
  }

  function toggle(note) {
    if (cards.has(key(note))) close(note, false);
    else open(note);
  }
  action.onpointerdown = (e) => e.preventDefault();
  action.onclick = () => {
    if (selected && !action.disabled) askSelection(selected);
  };
  function askSelection(anchor) {
    const { start, end, quote, index } = anchor;
    if (index != null && index !== part.index) {
      selection(null);
      selectUnit({ start, end, quote, index });
      return;
    }
    if (part.text.slice(start, end) !== quote) return selection(null);
    const k = key(anchor);
    if (!notes.has(k)) notes.set(k, { ...source, start, end, quote, draft: '', turns: [] });
    window.getSelection()?.removeAllRanges();
    previewDoc?.getSelection()?.removeAllRanges();
    selection(null);
    open(notes.get(k), true);
  }
  function scheduleSelection() {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        readSelection();
      });
  }
  document.addEventListener('selectionchange', scheduleSelection, { signal });
  document.addEventListener('click', hitTest, { signal });
  document.addEventListener('scroll', () => selection(null), {
    capture: true,
    passive: true,
    signal,
  });
  compact.addEventListener('change', refresh, { signal });
  async function load() {
    try {
      const res = await fetch(endpoint + '?' + new URLSearchParams(source), {
        cache: 'no-store',
        signal,
      });
      if (!res.ok) throw Error();
      const { annotations } = await res.json();
      if (signal.aborted) return;
      for (const item of annotations) {
        const k = key(item);
        const existing = notes.get(k);
        if (!existing) notes.set(k, { ...item, draft: '' });
        else if (!existing.pending && existing.turns.length <= item.turns.length)
          Object.assign(existing, item);
      }
      refresh();
      const linked = initialId && [...notes.values()].find((n) => n.id === initialId);
      if (linked) {
        initialId = null;
        open(linked);
      }
    } catch {
      if (signal.aborted) return;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'margin-note-retry';
      retry.textContent = '重新加载旁批';
      retry.onclick = load;
      links.replaceChildren(retry);
    }
  }
  document.addEventListener(
    'kanshan:document-note-saved',
    ({ detail }) => {
      if (detail.documentId === file.id && detail.unit === part.index) load();
    },
    { signal },
  );
  signal.addEventListener(
    'abort',
    () => {
      action.remove();
      cancelAnimationFrame(frame);
      for (const scope of highlightScopes) scope.CSS?.highlights?.delete(markName);
      for (const card of cards.values()) card.cancelSearch();
    },
    { once: true },
  );
  load();
  return {
    select: selection,
    askSelection,
    ready(resolveRange) {
      if (!signal.aborted) {
        previewRange = resolveRange;
        drawMarks();
      }
    },
    refresh,
  };
}
