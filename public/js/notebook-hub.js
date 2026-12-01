import { switchView } from './workspace.js';
import { renderNotebook } from './notebook-reader.js';
import { parseMarkdownNote, isObsidianNoteLink } from './note-import.js';
import { renderExploration } from './notebook-scene.js';
import { showFolderSync } from './obsidian-sync.js';

const pane = document.getElementById('hub-view');
const reader = document.getElementById('notebook-view');
const endpoint = '/api/companion/notebooks';
const sample =
  '# 网络面试基础\n\n## 域名解析\nDNS 把域名解析为 IP 地址。浏览器需要知道目标服务器的地址，才能向它建立连接。缓存里有仍然有效的地址时，可以直接复用。\n\n## 请求与响应\n浏览器通过 HTTP 向服务器请求资源。服务器返回状态码和响应内容，浏览器再处理页面。';
let generation = 0;
const names = { read: '读笔记', quiz: '小测验', cards: '抽认卡', explore: '沉浸式探索' };
const modes = Object.keys(names);
const announce = () => {
  document.dispatchEvent(new Event('kanshan:notebooks-changed'));
  document.dispatchEvent(new Event('kanshan:resources-changed'));
};
function element(tag, value, className) {
  const n = document.createElement(tag);
  if (value) n.textContent = value;
  if (className) n.className = className;
  return n;
}
function actionButton(text, fn, className = 'nh-button') {
  const b = element('button', text, className);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
async function api(path, body) {
  const options = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }
    : { cache: 'no-store' };
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '读取失败，请重试。');
  return data;
}
function sectionHash(id, section, mode, item) {
  const p = new URLSearchParams({ notebook: id });
  if (section) p.set('section', section);
  if (mode) p.set('mode', mode);
  if (item) p.set('item', item);
  return '#' + p;
}
function goHome() {
  document.getElementById('home-nav').click();
}
function shell(title, subtitle) {
  const main = element('div', null, 'nh-page');
  main.append(actionButton('‹ 学习工作台', goHome, 'nh-back'), element('h1', title));
  if (subtitle) main.append(element('p', subtitle, 'nh-sub'));
  pane.replaceChildren(main);
  pane.scrollTop = 0;
  return main;
}
function errorBox(target, err, retry) {
  const box = element('div', null, 'nh-message');
  box.setAttribute('role', 'alert');
  box.append(element('p', err.message || '暂时无法连接。'), actionButton('再试一次', retry));
  target.replaceChildren(box);
}
function openAction(detail) {
  document.dispatchEvent(new CustomEvent('kanshan:hub-action', { detail }));
}
function locationDropdown(select, model, preferred) {
  const byId = new Map(model.folders.map((f) => [f.id, f]));
  const opt = (name, pid, fid) => {
    const o = element('option', name);
    o.value = JSON.stringify({ projectId: pid, folderId: fid });
    if (preferred?.projectId === pid && (preferred.folderId || null) === fid) o.selected = true;
    select.append(o);
  };
  for (const p of model.projects) {
    opt(p.name, p.id, null);
    for (const f of model.folders.filter((f) => f.projectId === p.id)) {
      const path = [],
        seen = new Set();
      for (let cur = f; cur && !seen.has(cur.id); cur = byId.get(cur.parentId)) {
        seen.add(cur.id);
        path.unshift(cur.name);
      }
      opt([p.name, ...path].join(' / '), p.id, f.id);
    }
  }
}

function showImport(query) {
  const after = ['quiz', 'cards'].includes(query.get('after')) ? query.get('after') : 'read';
  const previousId = query.get('from');
  let previousBook = null;
  const root = shell(
    previousId ? '从新版文件建立笔记本' : '根据大纲建笔记本',
    previousId
      ? '选中新版材料后会另外保存一份笔记本，原来的作答可以随时回看。'
      : '从自己的课程材料开始，先挑出这次想学的章节。',
  );
  const form = element('form', null, 'nh-form');
  form.innerHTML = `<label class="nh-upload"><strong>从 Obsidian 导入</strong><span>选择本机仓库里的一篇 .md 笔记</span><input id="nb-file" type="file" aria-describedby="nb-local-hint" accept=".md,.markdown,text/markdown,text/plain"></label>
  <p class="nh-help" id="nb-local-hint">选文件或粘贴后，正文先留在这台设备上供你预览。想让后续修改自动更新？<a href="#hub=sync">连接 Obsidian 文件夹</a></p>
  <label for="nb-source">或粘贴大纲、讲义</label>
  <textarea id="nb-source" rows="5" placeholder="## 第一章&#10;粘贴这一章的内容…" maxlength="200000"></textarea>
  <div class="nh-actions"><button type="button" class="nh-button" id="nb-preview">预览章节</button><button type="button" class="nh-link" id="nb-example">用示例试试</button></div>
  <div id="nb-confirm" hidden>
    <label for="nb-title">笔记本名称</label><input id="nb-title" maxlength="120" required>
    <div class="nh-field-head"><strong>导入章节</strong><small id="nb-selected"></small></div><div id="nb-sections" class="nh-sections"></div>
    <label for="nb-folder">收录位置</label><select id="nb-folder"><option value="">未归档</option></select>
    <details class="nh-details"><summary>关联 Obsidian 原笔记（可选）</summary><label for="nb-uri">在 Obsidian 复制当前笔记的 URL，粘贴在这里</label><input id="nb-uri" type="text" aria-describedby="nb-uri-hint" placeholder="obsidian://open?vault=…&amp;file=…" maxlength="2000"><p class="nh-help" id="nb-uri-hint">链接会随笔记本保存，可能包含库名和文件路径。你可以在装有对应仓库的设备上用它打开原文。</p></details>
    <button type="submit" id="nb-create" class="nh-primary" aria-describedby="nb-save-hint">上传所选章节并创建笔记本</button>
    <p class="nh-help" id="nb-save-hint">看山会把勾选的章节保存到你的云端工作区。以后改了原文，可以在笔记本里点「导入新版笔记」。</p>
  </div><p class="nh-note" role="status" id="nb-note"></p>`;
  root.append(form);
  const get = (id) => form.querySelector('#nb-' + id);
  let sourceFile = '',
    sections = [],
    requestId = null,
    formVersion = '',
    readingFile = 0,
    submitting = false;
  const selectionCount = () =>
    (get('selected').textContent =
      '已选 ' + sections.filter((s) => s.on).length + ' / ' + sections.length);
  function drawSections() {
    get('sections').replaceChildren(
      ...sections.map((s, index) => {
        const row = element('div', null, 'nh-chapter');
        const check = element('input');
        check.type = 'checkbox';
        check.checked = s.on;
        check.setAttribute('aria-label', '导入 ' + s.title);
        check.onchange = () => {
          s.on = check.checked;
          selectionCount();
        };
        const title = element('input');
        title.value = s.title;
        title.maxLength = 120;
        title.setAttribute('aria-label', '章节 ' + (index + 1) + ' 标题');
        title.oninput = () => {
          s.title = title.value;
        };
        const preview = element('details', null, 'nh-source-peek');
        preview.append(element('summary', '查看原文'), element('pre', s.text));
        const move = (label, offset) => {
          const b = actionButton(
            label,
            () => {
              [sections[index], sections[index + offset]] = [
                sections[index + offset],
                sections[index],
              ];
              drawSections();
            },
            'nh-order',
          );
          b.setAttribute('aria-label', label + s.title);
          b.disabled = !sections[index + offset];
          return b;
        };
        row.append(check, title, move('上移', -1), move('下移', 1), preview);
        return row;
      }),
    );
    selectionCount();
  }
  function preview() {
    const parsed = parseMarkdownNote(get('source').value, sourceFile);
    get('note').textContent = '';
    if (!parsed.sections.length) {
      get('note').textContent = '请先选择笔记或粘贴材料。';
      return;
    }
    sections = parsed.sections.map((s) => ({ ...s, on: true }));
    get('title').value = previousId
      ? (previousBook?.title || parsed.title).slice(0, 108) + ' · 新版'
      : parsed.title;
    drawSections();
    get('confirm').hidden = false;
  }
  get('source').oninput = () => {
    readingFile++;
    sourceFile = '';
    get('confirm').hidden = true;
    get('file').value = '';
    get('note').textContent = '';
  };
  get('preview').onclick = preview;
  get('example').onclick = () => {
    readingFile++;
    sourceFile = '网络面试基础.md';
    get('file').value = '';
    get('source').value = sample;
    preview();
  };
  get('file').onchange = async () => {
    const file = get('file').files[0];
    if (!file) return;
    const epoch = ++readingFile;
    get('confirm').hidden = true;
    if (file.size > 512 * 1024) {
      get('note').textContent = '请选择小于 512 KB 的 Markdown 文件。';
      return;
    }
    try {
      const value = await file.text();
      if (epoch !== readingFile) return;
      sourceFile = file.name;
      get('source').value = value;
      preview();
    } catch {
      get('note').textContent = '无法读取文件，可直接粘贴原文。';
    }
  };
  let preferred = query.has('project')
    ? { projectId: query.get('project'), folderId: query.get('folder') }
    : null;
  const foldersReady = api('/api/companion/projects')
    .then((data) => {
      if (previousId && !preferred)
        preferred = data.items.find((i) => i.kind === 'notebook' && i.id === previousId) || null;
      locationDropdown(get('folder'), data, preferred);
    })
    .catch(() => {
      if (preferred) get('note').textContent = '暂时无法读取原文件夹，提交时将用创建时选定的位置。';
    });
  const sourceReady = previousId
    ? api(endpoint + '?id=' + encodeURIComponent(previousId))
        .then((book) => {
          previousBook = book;
          if (!get('uri').value) get('uri').value = book.sourceUrl || '';
        })
        .catch(() => {
          get('note').textContent = '无法读取上一版笔记本。请返回工作台后重试。';
        })
    : Promise.resolve();
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submitting || get('confirm').hidden) return;
    const active = sections
      .filter((s) => s.on)
      .map((s) => ({ title: s.title.trim(), text: s.text, sourceHeading: s.sourceHeading }));
    const title = get('title').value.trim();
    if (!title || !active.length || active.some((s) => !s.title)) {
      get('note').textContent = '请填写名称，并至少选择一个有标题的章节。';
      return;
    }
    if (active.length > 64 || active.reduce((a, s) => a + s.text.length, 0) > 60000) {
      get('note').textContent = '每次最多导入 64 章、共 6 万字，请减少选中的章节。';
      return;
    }
    submitting = true;
    get('create').disabled = true;
    get('note').textContent = '正在收录选中的章节…';
    try {
      await Promise.all([foldersReady, sourceReady]);
      if (previousId && !previousBook) throw Error('上一版笔记本暂时无法读取，请重新打开。');
      const sourceUrl = get('uri').value.trim();
      if (sourceUrl && !isObsidianNoteLink(sourceUrl))
        throw Error('请粘贴 Obsidian 的“复制当前文件的 URL”链接。');
      const select = get('folder');
      const location = select.value
        ? JSON.parse(select.value)
        : preferred && select.options.length === 1
          ? preferred
          : null;
      const body = {
        action: 'create',
        title,
        sections: active,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(location ? { location } : {}),
        ...(previousId ? { previousNotebookId: previousId } : {}),
      };
      const version = JSON.stringify(body);
      if (version !== formVersion) {
        requestId = crypto.randomUUID();
        formVersion = version;
      }
      const saved = await api(endpoint, { ...body, requestId });
      announce();
      if (form.isConnected && !pane.hidden)
        openAction({ action: after === 'read' ? 'resume' : after, notebookId: saved.id });
    } catch (err) {
      get('note').textContent = err.message;
    } finally {
      submitting = false;
      get('create').disabled = false;
    }
  };
  if (query.get('sample') === '1') get('example').click();
  else if (query.has('syncPath')) {
    const path = query.get('syncPath');
    const epoch = ++readingFile;
    get('note').textContent = '正在打开已同步的笔记…';
    api('/api/companion/obsidian?' + new URLSearchParams({ path }))
      .then((note) => {
        if (epoch !== readingFile || !form.isConnected) return;
        sourceFile = path.split('/').pop();
        get('source').value = note.markdown;
        get('save-hint').textContent =
          '学习笔记本会保留这次选定的内容和后续作答。文件夹里的同步副本会继续更新。';
        preview();
      })
      .catch((error) => {
        if (epoch === readingFile && form.isConnected) get('note').textContent = error.message;
      });
  }
}

async function chooseBook(mode, token) {
  const root = shell(names[mode], '选择一份材料开始。');
  const list = element('div', null, 'nh-choices');
  root.append(list);
  list.textContent = '正在读取笔记本…';
  try {
    const { notebooks } = await api(endpoint);
    if (token !== generation) return;
    list.replaceChildren(
      ...notebooks.map((n) =>
        actionButton(n.title, () => openAction({ action: mode, notebookId: n.id }), 'nh-choice'),
      ),
    );
    if (!notebooks.length)
      list.append(element('p', '还没有学习笔记本。可以导入自己的材料，也可以先体验示例。'));
    root.append(
      actionButton(
        '导入自己的材料',
        () => openAction({ action: 'create', after: mode }),
        'nh-primary',
      ),
      actionButton(
        '用示例开始',
        () => openAction({ action: 'create', after: mode, sample: true }),
        'nh-link',
      ),
    );
  } catch (err) {
    if (token === generation) errorBox(list, err, () => chooseBook(mode, token));
  }
}
async function loadBook(q, token) {
  const id = q.get('notebook');
  reader.replaceChildren(element('p', '正在打开笔记本…', 'nh-message'));
  try {
    let book = await api(endpoint + '?id=' + encodeURIComponent(id));
    if (token !== generation) return;
    const sectionId = q.get('section') || book.cursor.sectionId;
    if (!book.sections.some((s) => s.id === sectionId))
      throw Error('该章节不存在，返回工作台可重新选择。');
    const mode = q.get('mode') || book.cursor.activity || 'read';
    if (!modes.includes(mode)) throw Error('无法识别这项学习活动。');
    if (book.cursor.sectionId !== sectionId || book.cursor.activity !== mode) {
      book = await api(endpoint, {
        action: 'visit',
        id,
        sectionId,
        activity: mode,
        requestId: crypto.randomUUID(),
      });
      if (token !== generation) return;
      document.dispatchEvent(new Event('kanshan:notebooks-changed'));
    }
    let canonical = sectionHash(id, sectionId, mode, q.get('item'));
    if (mode === 'explore' && q.has('step')) {
      canonical += '&step=' + encodeURIComponent(q.get('step'));
      if (q.get('cache') === 'yes') canonical += '&cache=yes';
    }
    history.replaceState(history.state, '', location.pathname + location.search + canonical);
    if (mode === 'explore') renderExploration(reader, { book, sectionId, openAction });
    else renderNotebook(book, mode, sectionId, q.get('item'));
    reader.scrollTop = 0;
  } catch (err) {
    if (token === generation) errorBox(reader, err, () => route(location.hash));
  }
}
function route(hash) {
  const q = new URLSearchParams(hash.slice(1));
  const token = ++generation;
  if (q.has('notebook')) {
    switchView('notebook', hash);
    loadBook(q, token);
    return;
  }
  switchView('hub', hash);
  const mode = q.get('hub');
  if (mode === 'create') showImport(q);
  else if (mode === 'sync')
    showFolderSync(
      shell(
        'Obsidian 文件夹',
        '把一个学习文件夹连到看山。下次约定到点时，同桌就能参考你最近改过的笔记。',
      ),
      api,
    );
  else if (mode === 'explore') renderExploration(pane, { openAction });
  else if (['quiz', 'cards'].includes(mode)) chooseBook(mode, token);
  else goHome();
}
document.addEventListener('kanshan:restore-hub', () => route(location.hash));
document.addEventListener('kanshan:view-changed', (e) => {
  if (!['hub', 'notebook'].includes(e.detail.view)) generation++;
});
document.addEventListener('kanshan:hub-action', (e) => {
  const { action, notebookId, sectionId, itemId, after, sample, projectId, folderId } = e.detail;
  if (action === 'home') {
    goHome();
    return;
  }
  if (action === 'revise' && notebookId) {
    route('#' + new URLSearchParams({ hub: 'create', from: notebookId }));
    return;
  }
  if (notebookId) {
    route(
      sectionHash(
        notebookId,
        sectionId,
        action === 'resume' ? (sectionId ? 'read' : null) : action,
        itemId,
      ),
    );
    return;
  }
  const q = new URLSearchParams({ hub: action });
  if (after) q.set('after', after);
  if (sample) q.set('sample', '1');
  if (projectId) q.set('project', projectId);
  if (folderId) q.set('folder', folderId);
  route('#' + q);
});
document.addEventListener('kanshan:new-project-resource', (e) => {
  if (e.detail.type === 'notebook') openAction({ action: 'create', ...e.detail });
});
document.addEventListener('kanshan:open-resource', (e) => {
  if (e.detail.type === 'notebook') openAction({ action: 'resume', notebookId: e.detail.id });
});
document.addEventListener('kanshan:teach-section', async (e) => {
  const { sectionId, title, body } = e.detail;
  const link = location.hash;
  try {
    const lesson = await api('/api/companion/lessons', {
      topic: title.slice(0, 160),
      source: body.slice(0, 16000),
      requestId: 'notebook-teach-' + sectionId,
    });
    announce();
    if (location.hash === link)
      document.dispatchEvent(
        new CustomEvent('kanshan:open-resource', { detail: { type: 'lesson', id: lesson.id } }),
      );
  } catch (err) {
    if (location.hash === link) {
      const msg = element('p', err.message, 'nh-message');
      msg.setAttribute('role', 'alert');
      reader.prepend(msg);
    }
  }
});
