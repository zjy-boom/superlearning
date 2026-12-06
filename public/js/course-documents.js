import { switchView } from './workspace.js';
import { documentSizeError, maxDocumentBytes, maxDocumentMiB } from './document-limits.js';
import { mountDocumentNotes } from './document-notes.js';
import { mountDocumentPreview } from './document-preview.js';

const endpoint = '/api/companion/documents';
const formats = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint' };
const measures = { pdf: '页', docx: '段', pptx: '张' };
const pane = document.getElementById('documents-view');
let revision = 0;
let previousView = 'desk';
let readerSession;
let pendingSelection;

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function button(text, fn, className = 'course-button') {
  const b = node('button', text, className);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function link(text, href) {
  const a = node('a', text);
  a.href = href;
  return a;
}
export function documentHash(id, index = 1) {
  return '#' + new URLSearchParams({ document: id, unit: String(index) });
}
function url(query = {}) {
  return endpoint + '?' + new URLSearchParams(query);
}
async function request(query, options = {}) {
  const response = await fetch(url(query), { cache: 'no-store', ...options });
  if (response.status === 401) location.replace('/review.html' + location.hash);
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(Error(data.error || '课件请求失败，请重试。'), { status: response.status });
  return data;
}
export function uploadCourseFile(file) {
  if (!/\.(pdf|docx|pptx)$/i.test(file.name)) throw Error('请选择 PDF、DOCX 或 PPTX 文件。');
  if (file.size > maxDocumentBytes) throw Error(documentSizeError(file.size));
  return request(
    { name: file.name },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    },
  );
}
export function appendToolsAndSources(parent, message) {
  if (message.attachments?.length) {
    const files = node('div', '', 'course-chips');
    for (const file of message.attachments) files.append(link(file.name, documentHash(file.id)));
    parent.append(files);
  }
  if (message.toolCalls?.length) {
    const trace = node('details', '', 'course-trace');
    trace.append(node('summary', '工具记录 · ' + message.toolCalls.length));
    const lines = node('ul');
    const kinds = { document: '课件', web: '网页', mcp: 'MCP', cli: 'CLI', agreement: '约定' };
    for (const call of message.toolCalls) {
      const item = node('li');
      item.append(
        node('code', kinds[call.kind] || '工具'),
        node('span', call.label || call.name),
        node('small', call.status === 'ok' ? '已完成' : '执行失败'),
      );
      lines.append(item);
    }
    trace.append(lines);
    parent.append(trace);
  }
  if (message.sources?.length) {
    const disclosure = node('details', '', 'course-source-list');
    disclosure.append(node('summary', '查阅原文 · ' + message.sources.length + ' 处'));
    const refs = node('div', '', 'course-refs');
    for (const source of message.sources) {
      refs.append(
        link(source.name + ' · ' + source.label, documentHash(source.documentId, source.index)),
      );
    }
    disclosure.append(refs);
    parent.append(disclosure);
  }
  if (message.webSources?.length) {
    const disclosure = node('details', '', 'course-source-list');
    const refs = node('div', '', 'course-refs');
    for (const { url, title } of message.webSources) {
      if (!/^https?:\/\//i.test(url)) continue;
      const ref = link(title || url, url);
      ref.target = '_blank';
      ref.rel = 'noopener noreferrer';
      refs.append(ref);
    }
    if (refs.childElementCount) {
      disclosure.append(node('summary', '网页来源 · ' + refs.childElementCount + ' 处'), refs);
      parent.append(disclosure);
    }
  }
}

function useInChat(file) {
  document.dispatchEvent(
    new CustomEvent('kanshan:attach-document', {
      detail: { file, reuse: previousView === 'chat', fromDesk: previousView === 'desk' },
    }),
  );
}
function back() {
  if (previousView === 'chat') document.dispatchEvent(new Event('kanshan:return-chat'));
  else switchView(previousView);
}
function summary(file) {
  return (
    (formats[file.kind] || file.kind) + ' · ' + file.unitCount + ' ' + (measures[file.kind] || '段')
  );
}
function active(token) {
  return revision === token && document.body.dataset.view === 'documents';
}
function errorBox(target, err) {
  const error = node('div', '', 'course-error');
  error.setAttribute('role', 'alert');
  error.append(node('p', err.message), button('重新读取', render));
  target.replaceChildren(error);
}
async function library(root, token) {
  const backLabel = { chat: '返回对话', study: '返回学习约定', desk: '学习工作台' }[previousView];
  root.append(button('‹ ' + backLabel, back, 'course-back'));
  const heading = node('header', '', 'course-heading');
  heading.append(node('h1', '我的课件'));
  const picker = node('input');
  picker.type = 'file';
  picker.accept = '.pdf,.docx,.pptx';
  picker.hidden = true;
  const upload = button('上传课件', () => picker.click(), 'course-primary');
  heading.append(upload);
  const hint = node(
    'p',
    `上传到当前工作区，可以在对话中引用。支持 PDF、DOCX、PPTX，单个文件最多 ${maxDocumentMiB} MiB。`,
    'course-muted',
  );
  const status = node('p', '', 'course-status');
  status.setAttribute('role', 'status');
  const list = node('div', '正在读取课件…', 'course-list');
  root.append(heading, picker, hint, status, list);
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    upload.disabled = true;
    status.textContent = '正在上传并提取「' + file.name + '」…';
    try {
      const saved = await uploadCourseFile(file);
      if (active(token)) location.hash = documentHash(saved.id);
    } catch (err) {
      if (active(token)) status.textContent = file.name + '：' + err.message;
    } finally {
      upload.disabled = false;
    }
  };
  try {
    const { documents } = await request();
    if (!active(token)) return;
    list.replaceChildren();
    if (!documents.length) list.textContent = '还没有课件。';
    for (const file of documents) {
      const row = node('div', '', 'course-row');
      const title = link(file.name, documentHash(file.id));
      const info = node('div');
      info.append(title, node('small', summary(file)));
      row.append(
        info,
        button('用于对话', () => useInChat(file)),
      );
      list.append(row);
    }
  } catch (err) {
    if (active(token)) errorBox(list, err);
  }
}
async function reader(root, id, index, token) {
  const backLabel =
    previousView === 'chat'
      ? '‹ 返回对话'
      : '‹ 返回' + (previousView === 'study' ? '学习约定' : '工作台');
  const backNav = node('nav', '', 'document-back-nav');
  backNav.append(button(backLabel, back, 'course-back'), link('所有文件', '#documents'));
  root.classList.add('document-page');
  root.append(backNav);
  const content = node('article', '正在读取课件…', 'course-reader');
  root.append(content);
  try {
    const [file, firstPart] = await Promise.all([request({ id }), request({ id, unit: index })]);
    if (!active(token)) return;
    let part = firstPart;
    const title = node('h1', file.name);
    const tools = node('div', '', 'course-controls');
    const original = link('下载原文件', url({ id, download: 1 }));
    original.download = file.name;
    const confirm = node('div', '', 'course-confirm');
    confirm.hidden = true;
    const keep = button('保留课件', () => {
      confirm.hidden = true;
      remove.focus();
    });
    const remove = button('删除课件', () => {
      confirm.hidden = false;
      keep.focus();
    });
    const removeError = node('p');
    removeError.setAttribute('role', 'status');
    const commit = button('确认删除', async () => {
      commit.disabled = true;
      try {
        await request({ id }, { method: 'DELETE' });
        document.dispatchEvent(new CustomEvent('kanshan:deleted-document', { detail: { id } }));
        if (active(token)) location.hash = '#documents';
      } catch (error) {
        removeError.textContent = error.message;
        commit.disabled = false;
      }
    });
    confirm.append(
      node('p', '删除后，已有对话和学习记录会保留，指向这份课件的原文链接将失效。'),
      keep,
      commit,
      removeError,
    );
    tools.append(
      original,
      button('用于对话', () => useInChat(file)),
      remove,
    );
    const page = node('label', '定位原文', 'course-locator');
    const select = node('select');
    for (const unit of file.units) {
      const option = node('option', unit.label);
      option.value = String(unit.index);
      select.append(option);
    }
    select.value = String(part.index);
    select.onchange = () => {
      location.hash = documentHash(id, Number(select.value));
    };
    page.append(select);
    const toolbar = node('div', '', 'document-toolbar');
    const prev = button('上一' + measures[file.kind], () => {
      location.hash = documentHash(id, part.index - 1);
    });
    const next = button('下一' + measures[file.kind], () => {
      location.hash = documentHash(id, part.index + 1);
    });
    prev.disabled = part.index <= 1;
    next.disabled = part.index >= file.unitCount;
    const modes = node('div', '', 'document-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', '阅读方式');
    const visualButton = button('原版', () => changeMode(false));
    const textButton = button('文字', () => changeMode(true));
    visualButton.setAttribute('aria-pressed', 'true');
    textButton.setAttribute('aria-pressed', 'false');
    textButton.disabled = !part.text.trim();
    modes.append(visualButton, textButton);
    toolbar.append(page, prev, next, modes);
    const layout = node('div', '', 'document-layout');
    const reading = node('section', '', 'document-surface');
    reading.tabIndex = -1;
    reading.setAttribute('aria-label', part.label + '原文');
    const visual = node('div', '', 'document-visual');
    const raw = node('div', part.text, 'document-transcript');
    raw.hidden = true;
    const rail = node('aside', '', 'document-margin margin-note');
    rail.hidden = true;
    rail.setAttribute('aria-label', '原文旁批');
    const links = node('div', '', 'margin-note-links document-note-links');
    const previewStatus = node('p', '', 'course-status');
    previewStatus.setAttribute('role', 'status');
    const retryOcr = button('重试识别', () => recognizeScan());
    retryOcr.hidden = true;
    reading.append(visual, raw);
    layout.append(reading, rail);
    const actions = node('div', '', 'course-controls');
    const remind = button(
      '和同桌约时间复习这里',
      () => {
        document.dispatchEvent(new CustomEvent('kanshan:remind-source', { detail: part }));
      },
      'course-primary',
    );
    remind.disabled = !part.text?.trim();
    actions.append(remind);
    content.replaceChildren(
      title,
      node('p', summary(file), 'course-muted'),
      tools,
      confirm,
      toolbar,
      previewStatus,
      retryOcr,
      links,
      layout,
      actions,
    );
    const controller = new AbortController();
    let unitController, notes, preview;
    let scanningPart;
    async function recognizeScan() {
      const scan = part;
      const signal = unitController.signal;
      if (scan.kind !== 'pdf' || scan.text || scan.ocr || scanningPart === scan) return;
      scanningPart = scan;
      retryOcr.hidden = true;
      previewStatus.textContent = '正在识别这一页的文字，可以先看原页。';
      try {
        const updated = await request({ id, unit: scan.index, ocr: 1 }, { method: 'POST', signal });
        if (signal.aborted || part !== scan) return;
        Object.assign(scan, updated);
        raw.textContent = part.text;
        textButton.disabled = remind.disabled = !part.text;
        preview.applyOcr(part);
      } catch (err) {
        if (signal.aborted || part !== scan) return;
        if (err.status === 429) {
          previewStatus.textContent = '正在识别另一页，本页会自动接着识别。';
          const retry = setTimeout(() => {
            if (!signal.aborted) recognizeScan();
          }, 3500);
          signal.addEventListener('abort', () => clearTimeout(retry), { once: true });
          return;
        }
        previewStatus.textContent = err.message || '这一页识别失败。';
        retryOcr.hidden = false;
      } finally {
        if (scanningPart === scan) scanningPart = null;
      }
    }
    async function markAnnotatedUnits() {
      try {
        const res = await fetch(
          '/api/companion/annotations?' + new URLSearchParams({ documentId: id }),
          {
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        if (!res.ok) return;
        const { units } = await res.json();
        const counts = new Map(units.map((item) => [item.unit, item.count]));
        for (const [i, unit] of file.units.entries()) {
          const count = counts.get(unit.index);
          select.options[i].textContent = unit.label + (count ? ' · ' + count + ' 处旁批' : '');
        }
      } catch {
        /* The page selector remains usable if the annotation index is offline. */
      }
    }
    markAnnotatedUnits();
    document.addEventListener(
      'kanshan:document-note-saved',
      ({ detail }) => {
        if (detail.documentId === id) markAnnotatedUnits();
      },
      { signal: controller.signal },
    );
    function showNotes() {
      unitController?.abort();
      retryOcr.hidden = true;
      previewStatus.textContent = '';
      unitController = new AbortController();
      rail.replaceChildren();
      rail.hidden = true;
      links.replaceChildren();
      notes = mountDocumentNotes({
        file,
        part,
        raw,
        rail,
        links,
        signal: unitController.signal,
        initialId: new URLSearchParams(location.hash.slice(1)).get('annotation'),
        selectUnit: (anchor) => {
          pendingSelection = { ...anchor, documentId: id };
          location.hash = documentHash(id, anchor.index);
        },
      });
      if (pendingSelection?.documentId === id && pendingSelection.index === part.index)
        notes.askSelection(pendingSelection);
      pendingSelection = null;
    }
    function changeMode(textOnly) {
      visual.hidden = textOnly;
      raw.hidden = !textOnly;
      visualButton.setAttribute('aria-pressed', String(!textOnly));
      textButton.setAttribute('aria-pressed', String(textOnly));
      notes.select(null);
      notes.refresh();
    }
    showNotes();
    preview = mountDocumentPreview(visual, {
      file,
      part,
      onReady: (resolveRange, info) => {
        if (controller.signal.aborted) return;
        notes.ready(resolveRange);
        if (info?.rendered === false && part.text.trim()) {
          changeMode(true);
          previewStatus.textContent = '这处原版暂时无法显示，已打开可划线的文字。';
        } else if (info?.rendered && part.kind === 'pdf' && !part.text && !part.ocr) {
          recognizeScan();
        } else if (part.ocr) {
          previewStatus.textContent = part.text
            ? '已识别文字，可在原页划线提问。'
            : '这一页没有识别到清晰的文字。';
        } else {
          previewStatus.textContent = '';
        }
      },
      onSelect: (anchor) => {
        if (!controller.signal.aborted && !visual.hidden) notes.select(anchor);
      },
    });
    readerSession = {
      id,
      abort() {
        unitController.abort();
        controller.abort();
        preview();
      },
      async go(unit, epoch) {
        token = epoch;
        layout.inert = true;
        try {
          const nextPart = await request({ id, unit }, { signal: controller.signal });
          if (!active(epoch) || controller.signal.aborted) return;
          part = nextPart;
          select.value = String(part.index);
          prev.disabled = part.index <= 1;
          next.disabled = part.index >= file.unitCount;
          textButton.disabled = !part.text.trim();
          remind.disabled = textButton.disabled;
          raw.textContent = part.text;
          reading.setAttribute('aria-label', part.label + '原文');
          showNotes();
          if (textButton.disabled) changeMode(false);
          preview.show(part);
        } catch (err) {
          if (active(epoch) && !controller.signal.aborted) {
            readerSession.abort();
            readerSession = null;
            errorBox(content, err);
          }
        } finally {
          if (active(epoch)) layout.inert = false;
        }
      },
    };
  } catch (err) {
    if (active(token)) errorBox(content, err);
  }
}
function render() {
  const token = ++revision;
  const params = new URLSearchParams(location.hash.slice(1));
  if (readerSession && readerSession.id === params.get('document')) {
    readerSession.go(params.get('unit') ?? 1, token);
    return;
  }
  readerSession?.abort();
  readerSession = null;
  const view = document.body.dataset.view;
  if (view !== 'documents') previousView = ['chat', 'study'].includes(view) ? view : 'desk';
  switchView('documents', location.hash);
  const root = node('div', '', 'course-page');
  pane.replaceChildren(root);
  pane.scrollTop = 0;
  if (params.has('document')) reader(root, params.get('document'), params.get('unit') ?? 1, token);
  else library(root, token);
}
document.addEventListener('kanshan:open-documents', render);
document.addEventListener('kanshan:view-changed', ({ detail }) => {
  if (detail.view !== 'documents') {
    readerSession?.abort();
    readerSession = null;
    pendingSelection = null;
  }
});
