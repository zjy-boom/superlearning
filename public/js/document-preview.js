function withoutSpaces(value) {
  const offsets = [];
  for (let i = 0; i < value.length; i++) if (!/\s/u.test(value[i])) offsets.push(i);
  return { text: value.replace(/\s/gu, ''), offsets };
}

function firstAtOrAfter(offsets, value) {
  let low = 0,
    high = offsets.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

function uniqueIndex(text, needle) {
  const at = text.indexOf(needle);
  return at >= 0 && text.indexOf(needle, at + 1) < 0 ? at : -1;
}

// Both PDF.js and PowerPoint may split glyph runs mid-word or omit a
// presentational newline from the DOM. Preserve offsets in the stored text.
function textMapping(root, source) {
  if (!root || !source) return { locate: () => null, resolve: () => null };
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [],
    ends = [];
  let length = 0;
  while (walker.nextNode()) {
    if (!walker.currentNode.length) continue;
    nodes.push(walker.currentNode);
    length += walker.currentNode.length;
    ends.push(length);
  }
  const visual = withoutSpaces(nodes.map((node) => node.data).join(''));
  const canonical = withoutSpaces(source);
  const origin = uniqueIndex(visual.text, canonical.text);
  function resolve(start, end) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end > source.length ||
      end <= start
    )
      return null;
    const begin = firstAtOrAfter(canonical.offsets, start);
    const last = firstAtOrAfter(canonical.offsets, end);
    if (last <= begin) return null;
    const quote = canonical.text.slice(begin, last);
    const at = origin >= 0 ? origin + begin : uniqueIndex(visual.text, quote);
    if (at < 0 || (origin < 0 && uniqueIndex(canonical.text, quote) !== begin)) return null;
    const firstChar = visual.offsets[at],
      lastChar = visual.offsets[at + quote.length - 1];
    const left = firstAtOrAfter(ends, firstChar + 1),
      right = firstAtOrAfter(ends, lastChar + 1);
    const range = doc.createRange();
    range.setStart(nodes[left], firstChar - (ends[left - 1] || 0));
    range.setEnd(nodes[right], lastChar + 1 - (ends[right - 1] || 0));
    return range;
  }
  function locate(range) {
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const prefix = doc.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    const at = firstAtOrAfter(visual.offsets, prefix.toString().length);
    const selected = range.toString().replace(/\s/gu, '');
    if (!selected) return null;
    const begin = origin >= 0 ? at - origin : uniqueIndex(canonical.text, selected);
    if (
      begin < 0 ||
      !canonical.text.startsWith(selected, begin) ||
      (origin < 0 && uniqueIndex(visual.text, selected) !== at)
    )
      return null;
    const start = canonical.offsets[begin],
      end = canonical.offsets[begin + selected.length - 1] + 1;
    return { start, end, quote: source.slice(start, end) };
  }
  return { locate, resolve };
}

export function mountDocumentPreview(container, { file, part, onSelect, onReady }) {
  const frame = document.createElement('iframe');
  frame.className = 'document-preview-frame';
  frame.title = file.name + ' · 原版预览';
  frame.height = '180';
  const status = document.createElement('p');
  status.className = 'document-preview-status';
  status.setAttribute('role', 'status');
  status.textContent = '正在打开原件…';
  const controller = new AbortController();
  let renderer,
    page,
    mapping,
    stopped = false,
    revision = 0;
  let draw = Promise.resolve();
  const active = (token) => !stopped && token === revision;
  const selectionChanged = () => {
    const selection = frame.contentWindow?.getSelection();
    if (!page || !selection?.rangeCount || selection.isCollapsed) return onSelect?.(null);
    const range = selection.getRangeAt(0);
    let target = part,
      use = mapping;
    if (page.scopeFor) {
      const first = page.scopeFor(range.startContainer),
        last = page.scopeFor(range.endContainer);
      if (!first || first !== last) return onSelect?.(null);
      if (first.index !== part.index) {
        target = first;
        use = textMapping(first.root, first.text);
      }
    }
    const hit = use.locate(range);
    if (!hit) return onSelect?.(null);
    const outer = frame.getBoundingClientRect(),
      inner = range.getBoundingClientRect();
    const rect = new DOMRect(outer.x + inner.x, outer.y + inner.y, inner.width, inner.height);
    onSelect?.({ ...hit, index: target.index, rect });
  };
  function show(next) {
    const token = ++revision;
    part = next;
    page = mapping = null;
    onSelect?.(null);
    if (!renderer || stopped) return;
    status.textContent = '正在打开原件…';
    status.hidden = false;
    frame.hidden = false;
    frame.style.visibility = 'hidden';
    draw = draw
      .then(async () => {
        if (!active(token)) return;
        const rendered = await renderer.show(next);
        if (!active(token)) return;
        page = rendered;
        mapping = textMapping(page.root, part.text);
        status.hidden = true;
        frame.style.visibility = '';
        onReady?.(mapping.resolve, { rendered: true });
      })
      .catch(() => {
        if (active(token)) failed();
      });
    return draw;
  }
  function failed() {
    page = mapping = null;
    frame.hidden = true;
    status.hidden = false;
    status.textContent = '原版预览未能显示。可以重试打开课件，或下载原文件查看。';
    onReady?.(() => null, { rendered: false });
  }
  frame.addEventListener(
    'load',
    async () => {
      try {
        if (stopped) return;
        const opened = await frame.contentWindow.openCoursePreview(
          file.id,
          file.kind,
          (height) => {
            if (!stopped && height > 0) frame.style.height = height + 'px';
          },
          controller.signal,
        );
        if (stopped) {
          opened.dispose();
          return;
        }
        renderer = opened;
        frame.contentDocument.addEventListener('selectionchange', selectionChanged);
        await show(part);
      } catch {
        if (!stopped) failed();
      }
    },
    { once: true },
  );
  frame.src = '/document-preview.html';
  container.replaceChildren(status, frame);
  const dispose = () => {
    stopped = true;
    controller.abort();
    frame.contentDocument?.removeEventListener('selectionchange', selectionChanged);
    renderer?.dispose();
    frame.remove();
  };
  dispose.show = show;
  dispose.applyOcr = (updated) => {
    if (stopped || part.index !== updated.index || !page?.applyOcr) return;
    page.applyOcr(updated);
    part = updated;
    mapping = textMapping(page.root, part.text);
    onReady?.(mapping.resolve, { rendered: true });
  };
  return dispose;
}
