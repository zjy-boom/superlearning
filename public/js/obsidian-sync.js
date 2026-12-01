const endpoint = '/api/companion/obsidian';
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatTime(value) {
  const time = new Date(value);
  return value && Number.isFinite(time.valueOf()) ? dateFormat.format(time) : '';
}

function noteRow(file, api) {
  const row = document.createElement('details');
  row.className = 'sync-note';
  const summary = document.createElement('summary');
  const title = document.createElement('strong');
  title.textContent = file.title || file.path;
  const detail = document.createElement('small');
  detail.textContent = [file.path, formatTime(file.mtime)].filter(Boolean).join(' · ');
  summary.append(title, detail);
  const preview = document.createElement('pre');
  const study = document.createElement('a');
  study.href = '#' + new URLSearchParams({ hub: 'create', syncPath: file.path });
  study.textContent = '用这版笔记选章节学习';
  row.append(summary, preview, study);
  let loaded = false;
  row.ontoggle = async () => {
    if (!row.open || loaded) return;
    loaded = true;
    preview.textContent = '正在读取云端副本…';
    try {
      const note = await api(endpoint + '?' + new URLSearchParams({ path: file.path }));
      preview.textContent = note.markdown || '这篇笔记还没有正文。';
    } catch (error) {
      loaded = false;
      preview.textContent = error.message + ' 收起后再展开可重试。';
    }
  };
  return row;
}

export function showFolderSync(root, api) {
  const panel = document.createElement('section');
  panel.className = 'sync-panel';
  panel.innerHTML = `
    <p role="status" data-sync="feedback">正在读取连接状态…</p>
    <div data-sync="setup" hidden>
      <h2>连接一个文件夹</h2>
      <ol class="sync-steps">
        <li><strong>在 Obsidian 启用看山插件</strong>
          <p><a href="/downloads/kanshan-folder-sync.zip" download>下载插件 (.zip)</a>，将压缩包里的 <code>kanshan-folder-sync</code> 文件夹放进仓库的 <code>.obsidian/plugins/</code>。重新打开 Obsidian，在「设置 → 第三方插件」的已安装列表中启用 <strong>Kanshan Folder Sync</strong>。</p></li>
        <li><strong>在插件设置里选择学习文件夹</strong>
          <p>这个文件夹及子文件夹里的 Markdown 正文和相对路径会同步到看山。同桌在提醒前可参考笔记标题和最近改动的小节名。</p>
          <small>每个工作区可连接一个文件夹，最多 500 篇、共 8 MiB 正文，每篇文件上限 128 KiB。</small></li>
        <li><strong>配对一次</strong>
          <p>在插件里填入看山网址 <code data-sync="origin"></code> 和下面的配对码，然后开始同步。使用同一体验码的人可查看这个工作区的笔记。</p>
          <button type="button" class="nh-primary" data-sync="pair">生成配对码</button>
          <div data-sync="credentials" hidden><output data-sync="code"></output>
            <button type="button" class="nh-button" data-sync="copy">复制配对码</button>
            <small data-sync="expiry"></small>
          </div></li>
      </ol>
    </div>
    <div data-sync="connected" hidden>
      <header class="sync-head"><div><h2 data-sync="folder"></h2><p data-sync="last"></p></div>
        <button type="button" class="nh-button" data-sync="disconnect">断开连接</button></header>
      <div class="sync-confirm" data-sync="confirm" hidden><p>断开后会删除这个文件夹在看山的同步副本，本地原文会保留。</p>
        <button type="button" class="nh-button" data-sync="cancel">保留连接</button>
        <button type="button" class="nh-button" data-sync="revoke">断开并删除云端副本</button></div>
      <div class="sync-files" data-sync="files"></div>
    </div>
    <p class="sync-foot">Obsidian 运行并联网时会同步。设备离线期间，同桌仍按云端已有记录判断是否提醒。编辑笔记不会自动计入学习时长。</p>
    <button type="button" class="nh-link" data-sync="refresh">刷新连接状态</button>`;
  root.append(panel);
  const get = (name) => panel.querySelector('[data-sync="' + name + '"]');
  const message = (text) => (get('feedback').textContent = text);
  let generation = 0;
  let expires = 0;
  let timer;
  let connected = false;
  let listVersion = '';
  const active = () => panel.isConnected && !panel.closest('[hidden]');
  function clearCode() {
    expires = 0;
    get('code').value = '';
    get('credentials').hidden = true;
  }
  function draw(state) {
    connected = state.connected;
    get('setup').hidden = state.connected;
    get('connected').hidden = !state.connected;
    if (state.connected) {
      clearCode();
      get('folder').textContent = state.folder;
      const files = state.files;
      get('last').textContent =
        files.length +
        ' 篇笔记 · ' +
        (state.lastSyncAt ? '最近同步于 ' + formatTime(state.lastSyncAt) : '等待首次同步');
      const version = JSON.stringify([state.lastSyncAt, files]);
      if (version !== listVersion) {
        const openPaths = new Set(
          [...get('files').querySelectorAll('details[open]')].map((row) => row.dataset.path),
        );
        get('files').replaceChildren(
          ...files.map((file) => {
            const row = noteRow(file, api);
            row.dataset.path = file.path;
            row.open = openPaths.has(file.path);
            return row;
          }),
        );
        if (!files.length) get('files').textContent = '同步的笔记会出现在这里。';
        listVersion = version;
      }
    }
  }
  function scheduleRefresh() {
    clearTimeout(timer);
    if (!active() || (!connected && !expires)) return;
    timer = setTimeout(
      async () => {
        if (!active()) return clearCode();
        if (expires && Date.now() >= expires) {
          clearCode();
          message('配对码已过期，可以重新生成。');
        } else if (document.visibilityState === 'visible') {
          await refresh();
          return;
        }
        scheduleRefresh();
      },
      expires ? 4000 : 12000,
    );
  }
  async function refresh() {
    const version = ++generation;
    try {
      const state = await api(endpoint);
      if (!active() || version !== generation) return;
      draw(state);
      message('');
    } catch (error) {
      if (active() && version === generation) message(error.message);
    } finally {
      if (version === generation) scheduleRefresh();
    }
  }
  get('origin').textContent = location.origin;
  get('pair').onclick = async () => {
    clearCode();
    ++generation;
    get('pair').disabled = true;
    try {
      const { code, expiresAt } = await api(endpoint, { action: 'pair' });
      if (!active()) return;
      expires = new Date(expiresAt).valueOf();
      get('code').value = code;
      get('credentials').hidden = false;
      get('expiry').textContent = '单次有效，有效至 ' + formatTime(expiresAt);
      get('pair').textContent = '重新生成配对码';
      message('');
      scheduleRefresh();
    } catch (error) {
      message(error.message);
    } finally {
      get('pair').disabled = false;
    }
  };
  get('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(get('code').value);
      message('已复制配对码。');
    } catch {
      message('请选中配对码并手动复制。');
    }
  };
  get('disconnect').onclick = () => {
    get('confirm').hidden = false;
    get('cancel').focus();
  };
  get('cancel').onclick = () => (get('confirm').hidden = true);
  get('revoke').onclick = async () => {
    ++generation;
    clearTimeout(timer);
    get('revoke').disabled = true;
    get('refresh').disabled = true;
    try {
      const state = await api(endpoint, { action: 'revoke' });
      if (!active()) return;
      get('confirm').hidden = true;
      get('files').replaceChildren();
      listVersion = '';
      get('pair').textContent = '生成配对码';
      clearCode();
      draw(state);
      message('已断开并删除同步副本。');
    } catch (error) {
      message(error.message);
    } finally {
      get('revoke').disabled = false;
      get('refresh').disabled = false;
      scheduleRefresh();
    }
  };
  get('refresh').onclick = refresh;
  refresh();
}
