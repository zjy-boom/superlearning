import { renderMarkdown } from './chat-markdown.js';
import { mountZhihuSearch } from './zhihu-discussions.js';
import { mountContinuation, mountReflection } from './study-continuation.js';

// Scroll this reading surface only; the student's place in the main reply stays put.
export function revealWithin(scroller, target) {
  if (scroller.scrollHeight <= scroller.clientHeight) return;
  const viewport = scroller.getBoundingClientRect();
  const item = target.getBoundingClientRect();
  const above = item.top - viewport.top;
  const below = item.bottom - viewport.bottom;
  scroller.scrollTop += above < 0 ? above : Math.max(0, Math.min(above, below));
}

// Keep input, focus and pending feedback local to the passage they belong to.
// The owner keeps the note itself alive if its card closes during a request.
export function createMarginNoteCard(template, note, key, { close, submit, chatId, saved }) {
  const element = template.content.firstElementChild.cloneNode(true);
  element.dataset.marginKey = key;
  element.id = 'margin-card-' + key.replaceAll(':', '-');
  const heading = element.querySelector('h2');
  const quote = element.querySelector('blockquote');
  const source = element.querySelector('.margin-note-source');
  const scroller = element.querySelector('.margin-note-history');
  const history = element.querySelector('.margin-note-turns');
  const compose = element.querySelector('.margin-note-compose');
  const form = element.querySelector('.margin-note-form');
  const input = form.querySelector('textarea');
  const read = form.querySelector('.margin-note-read');
  const send = form.querySelector('.margin-note-send');
  const status = element.querySelector('.margin-note-status');
  const dismiss = element.querySelector('.margin-note-close');
  quote.textContent = note.quote;
  heading.id = element.id + '-title';
  element.setAttribute('aria-labelledby', heading.id);
  form.id = element.id + '-form';
  compose.setAttribute('aria-controls', form.id);

  let editing = false;
  let compact = false;
  let readFirst = true;
  const displayed = new Map();
  const renderContinuation = mountContinuation(element, chatId, note, saved);
  mountReflection(element.querySelector('.note-reflection'));
  const cancelSearch = mountZhihuSearch(
    element.querySelector('.margin-zhihu'),
    note,
    (reference) => {
      if (note.pending) return '等这一轮旁批答完，就可以接着问。';
      if (note.turns.length >= 20) return '这条旁批已达到 20 轮。';
      const draft = [note.draft.trimEnd(), reference].filter(Boolean).join('\n\n');
      if (draft.length > input.maxLength) return '草稿空间不足，请先精简问题。';
      note.draft = draft;
      render();
      startWriting();
      input.setSelectionRange(draft.length, draft.length);
      scroller.scrollTop = history.lastElementChild?.offsetTop || 0;
      return '';
    },
  );

  function setLabel(label) {
    if (heading.textContent !== label) heading.textContent = label;
    dismiss.setAttribute('aria-label', '收起' + label);
  }

  function syncComposer() {
    const full = note.turns.length >= 20;
    source.hidden = quote.scrollHeight <= quote.clientHeight + 1;
    form.hidden = readFirst && !editing;
    read.hidden = !readFirst || !editing;
    compose.hidden = !form.hidden || !!note.pending || full;
    compose.setAttribute('aria-expanded', String(!form.hidden));
    compose.textContent = note.error
      ? '编辑并重试'
      : note.draft
        ? '继续写问题'
        : note.turns.length
          ? '追问'
          : '提问';
  }

  function layout(small, multiple) {
    const nextReadFirst = small || multiple;
    if (small && !compact) {
      editing = false;
      if (form.contains(document.activeElement)) heading.focus({ preventScroll: true });
    } else if (nextReadFirst && !readFirst) {
      editing = !!note.draft || form.contains(document.activeElement);
    }
    compact = small;
    readFirst = nextReadFirst;
    syncComposer();
  }

  function readAnswer() {
    editing = false;
    heading.focus({ preventScroll: true });
    syncComposer();
  }

  function startWriting() {
    if (note.pending || note.turns.length >= 20) return;
    editing = true;
    syncComposer();
    input.focus({ preventScroll: true });
    revealEditor();
  }

  function revealEditor() {
    if (document.activeElement !== input) return;
    revealWithin(element, form);
    revealWithin(element.parentElement, form);
  }

  function render() {
    renderContinuation();
    const turns =
      note.pending && !note.turns.some((t) => t.requestId === note.retry?.requestId)
        ? [...note.turns, { question: note.pending }]
        : note.turns;
    element.classList.toggle('has-turns', turns.length > 0);
    element.classList.toggle('awaiting-answer', !!note.pending);
    let newest = null;
    for (const [index, { question, answer }] of turns.entries()) {
      let turn = history.children[index];
      if (!turn) {
        turn = document.createElement('div');
        turn.className = 'margin-note-turn';
        const questionNode = document.createElement('p');
        questionNode.className = 'margin-note-question';
        turn.append(questionNode, document.createElement('div'));
        history.append(turn);
        newest = turn;
      }
      if (turn.firstElementChild.textContent !== question)
        turn.firstElementChild.textContent = question;
      if (displayed.has(index) && displayed.get(index) === answer) continue;
      displayed.set(index, answer);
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
      displayed.delete(history.children.length - 1);
      history.lastElementChild.remove();
    }
    const full = note.turns.length >= 20;
    const draft = note.pending ? '' : note.draft;
    if (input.value !== draft) input.value = draft;
    input.readOnly = !!note.pending || full;
    input.placeholder = note.turns.length ? '接着问这一句…' : '这一句，哪里没懂？';
    send.disabled = !!note.pending || full || !note.draft.trim();
    send.textContent = note.error ? '重试' : note.turns.length ? '追问' : '提问';
    status.textContent = note.pending
      ? '助教正在回答…'
      : full
        ? '这条旁批已达到 20 轮。'
        : note.error || '';
    status.hidden = !status.textContent;
    syncComposer();
    if (newest && turns.length > 1)
      requestAnimationFrame(() => {
        if (newest.isConnected) scroller.scrollTop = newest.offsetTop;
      });
  }

  dismiss.onclick = () => close(false);
  source.onclick = () => close(true);
  compose.onclick = startWriting;
  read.onclick = readAnswer;
  input.addEventListener('input', () => {
    note.draft = input.value;
    send.disabled = !input.value.trim() || !!note.pending;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (readFirst && editing) readAnswer();
    else close(false);
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || note.pending || note.turns.length >= 20) return;
    if (readFirst) readAnswer();
    submit(question);
  };
  return {
    element,
    cancelSearch,
    render,
    layout,
    setLabel,
    revealEditor,
    focus(wantsToWrite) {
      if (wantsToWrite && !compact && !input.readOnly) startWriting();
      else heading.focus({ preventScroll: true });
    },
  };
}
