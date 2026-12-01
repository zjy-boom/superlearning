const { Plugin, PluginSettingTab, Setting, TFolder, Notice, requestUrl } = require('obsidian');

const STORAGE = 'kanshan-folder-sync-v1';
const DEFAULT_SITE = 'https://kanshan-production.up.railway.app';
const MAX_BYTES = 128 * 1024;

function siteOrigin(value) {
  const url = new URL(value.trim());
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    !(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('请填写看山站点的 HTTPS 地址。');
  return url.origin;
}

function visiblePath(path) {
  return (
    typeof path === 'string' &&
    !path.includes('\\') &&
    path
      .split('/')
      .every((part) => part.length > 0 && !part.startsWith('.') && !/[\u0000-\u001f]/.test(part))
  );
}

function selectable(vault, path) {
  return visiblePath(path) && path !== vault.configDir && !path.startsWith(vault.configDir + '/');
}

function scopedPath(folder, path) {
  if (!visiblePath(folder) || !visiblePath(path) || !path.startsWith(folder + '/')) return null;
  return /\.(md|markdown)$/i.test(path) ? path.slice(folder.length + 1) : null;
}

function bodyOf(raw) {
  const source = raw.replace(/^\uFEFF/, '');
  const header = /^---[ \t]*\r?\n/.exec(source);
  if (!header) return source;
  const rest = source.slice(header[0].length);
  const end = /^(?:---|\.\.\.)[ \t]*\r?$(?:\n|$)/m.exec(rest);
  return end ? rest.slice(end.index + end[0].length) : null;
}

async function request(site, route, token, data) {
  let response;
  try {
    response = await requestUrl({
      url: site + '/api/obsidian/' + route,
      method: data ? 'POST' : 'GET',
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      ...(data ? { contentType: 'application/json', body: JSON.stringify(data) } : {}),
      throw: false,
    });
  } catch {
    throw Error('无法连接看山，联网后会自动重试。');
  }
  if (response.status < 200 || response.status >= 300) {
    const error = new Error(
      response.status === 401 || response.status === 403
        ? '连接已失效，请重新配对。'
        : response.status === 413
          ? '已达到云端容量限制。'
          : route === 'pair'
            ? '配对未完成，请检查站点和配对码。'
            : '同步暂未完成，稍后会自动重试。',
    );
    error.status = response.status;
    throw error;
  }
  return response.json;
}

function collect(vault, folder) {
  const files = new Map();
  if (!selectable(vault, folder)) return files;
  const root = vault.getFolderByPath(folder);
  if (!root) return files;
  const pending = [...root.children];
  while (pending.length) {
    const item = pending.pop();
    if (!selectable(vault, item.path) || !item.path.startsWith(folder + '/')) continue;
    if (item instanceof TFolder) {
      pending.push(...item.children);
    } else {
      const path = scopedPath(folder, item.path);
      if (path) files.set(path, item);
    }
  }
  return files;
}

function settle(state, change) {
  if (change.op === 'upsert') state.files[change.path] = change.stat;
  else delete state.files[change.path];
  state.nextSeq = change.seq + 1;
  state.pending = null;
}

// The journal stores only paths and stats. A lost acknowledgement is recovered
// before inspecting current files, so a note moved outside scope is never re-sent.
async function reconcile({ vault, state, save, send, alive, dirty, verifyContents }) {
  const { nextSeq } = await send();
  if (!alive()) return;
  if (state.pending) {
    if (nextSeq === state.pending.seq + 1) settle(state, state.pending);
    else if (nextSeq === state.pending.seq) state.pending = null;
    else throw Error('同步序号不一致，请从看山重新配对。');
    save();
  }
  if (nextSeq !== state.nextSeq) throw Error('同步序号不一致，请从看山重新配对。');
  const files = collect(vault, state.folder);
  let skipped = 0;
  const movedStats = new Set();
  const stamp = (stat) => stat.mtime + '/' + stat.size;
  const apply = async (op, path, stat, extra) => {
    const seq = state.nextSeq;
    const change = { op, path, stat, seq };
    state.pending = change;
    save();
    try {
      const reply = await send({ seq, op, path, ...extra });
      if (!alive()) return;
      if (reply.nextSeq !== seq + 1) throw Error('看山返回的同步序号不一致，请重试。');
      settle(state, change);
    } catch (error) {
      if (!alive()) return;
      if (error.status !== 413 && error.status !== 400) throw error;
      // A rejected record doesn't consume a sequence or block other notes.
      state.pending = null;
      skipped++;
    }
    save();
  };
  for (const [path, stat] of Object.entries(state.files)) {
    if (!alive()) return;
    const file = files.get(path);
    if (!file || file.stat.size > MAX_BYTES) {
      movedStats.add(stamp(stat));
      await apply('delete', path, null);
    }
  }
  for (const [path, file] of files) {
    if (!alive()) return;
    const prior = state.files[path];
    if (file.stat.size > MAX_BYTES || (!prior && Object.keys(state.files).length >= 500)) {
      skipped++;
      continue;
    }
    const stat = { mtime: file.stat.mtime, size: file.stat.size };
    if (prior && stamp(prior) === stamp(stat) && !dirty.has(path) && !verifyContents) continue;
    const current = () =>
      scopedPath(state.folder, file.path) === path &&
      vault.getFileByPath(file.path) === file &&
      stamp(stat) === stamp(file.stat);
    if (!current()) continue;
    let raw;
    try {
      raw = await vault.read(file);
    } catch {
      skipped++;
      continue;
    }
    const markdown = bodyOf(raw);
    if (markdown === null) {
      skipped++;
      continue;
    }
    const bytes = new TextEncoder().encode(markdown);
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    if (!alive()) return;
    if (!current()) continue;
    stat.digest = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    stat.bodyBytes = bytes.length;
    if (prior?.digest === stat.digest) {
      state.files[path] = stat;
      continue;
    }
    const storedBytes = Object.values(state.files).reduce(
      (total, item) => total + item.bodyBytes,
      0,
    );
    if (storedBytes + bytes.length - (prior?.bodyBytes || 0) > 8 * 1024 * 1024) {
      skipped++;
      continue;
    }
    const baseline =
      state.initial || (!prior && (stat.mtime <= state.pairedAt || movedStats.has(stamp(stat))));
    await apply('upsert', path, stat, { markdown, mtime: stat.mtime, baseline });
  }
  if (!alive()) return;
  state.initial = false;
  state.checkedAt = Date.now();
  save();
  return skipped;
}

class KanshanFolderSync extends Plugin {
  onload() {
    this.state = this.app.loadLocalStorage(STORAGE);
    this.dirty = new Set();
    this.active = true;
    this.ready = false;
    this.running = false;
    this.verifyContents = true;
    this.timer = 0;
    this.status = '';
    this.settingsTab = new FolderSyncSettings(this.app, this);
    this.addSettingTab(this.settingsTab);
    this.app.workspace.onLayoutReady(() => {
      if (!this.active) return;
      this.ready = true;
      const changed = (file, oldPath) => {
        const folder = this.state?.folder;
        if (
          !folder ||
          ![file.path, oldPath].some(
            (path) =>
              typeof path === 'string' &&
              (path === folder || path.startsWith(folder + '/') || folder.startsWith(path + '/')),
          )
        )
          return;
        const path = scopedPath(folder, file.path);
        if (path) this.dirty.add(path);
        this.schedule();
      };
      for (const event of ['create', 'modify', 'delete', 'rename']) {
        this.registerEvent(this.app.vault.on(event, changed));
      }
      this.registerDomEvent(window, 'online', () => {
        this.verifyContents = true;
        this.schedule(0);
      });
      this.registerInterval(window.setInterval(() => this.schedule(), 60000));
      this.schedule(0);
    });
  }

  onunload() {
    this.active = false;
    window.clearTimeout(this.timer);
  }

  save() {
    this.app.saveLocalStorage(STORAGE, this.state);
  }

  schedule(delay = 650) {
    if (!this.ready || !this.state || this.state.paused || !this.active) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.sync(), delay);
  }

  async sync() {
    if (this.running) {
      this.again = true;
      return;
    }
    const state = this.state;
    const alive = () => this.state === state && this.active && !state.paused;
    if (!state || !alive()) return;
    this.running = true;
    const dirty = this.dirty;
    this.dirty = new Set();
    try {
      const skipped = await reconcile({
        vault: this.app.vault,
        state,
        dirty,
        alive,
        verifyContents: this.verifyContents,
        save: () => this.save(),
        send: (data) => request(state.site, 'sync', state.token, data),
      });
      if (alive()) {
        this.verifyContents = false;
        this.status = skipped
          ? '有 ' + skipped + ' 篇未能同步，请检查文件可读性、YAML 属性或容量。'
          : '';
      }
    } catch (error) {
      if (alive()) {
        for (const path of dirty) this.dirty.add(path);
        this.status = error.message;
        if (error.status === 401 || error.status === 403) {
          state.paused = true;
          this.save();
        }
      }
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule();
      }
      this.settingsTab.refreshStatus();
    }
  }

  async pair(site, code, folder) {
    if (!selectable(this.app.vault, folder) || !this.app.vault.getFolderByPath(folder))
      throw Error('请先选择一个学习文件夹。');
    if (!code.trim()) throw Error('请先填写看山网页上的配对码。');
    const result = await request(site, 'pair', '', {
      code: code.trim(),
      folder: folder.split('/').pop(),
    });
    if (typeof result.token !== 'string' || result.nextSeq !== 1)
      throw Error('配对响应无效，请重新生成配对码。');
    if (!this.active) return;
    this.state = {
      site,
      token: result.token,
      folder,
      nextSeq: 1,
      files: {},
      pending: null,
      initial: true,
      pairedAt: Date.now(),
    };
    this.status = '';
    this.dirty.clear();
    this.save();
    this.schedule(0);
  }
}

class FolderSyncSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  refreshStatus() {
    if (!this.statusEl?.isConnected) return;
    const { state, status } = this.plugin;
    const last = state?.checkedAt ? new Date(state.checkedAt).toLocaleString() : '等待首次同步';
    this.statusEl.textContent = [
      state ? state.folder + ' · ' + last : '尚未连接',
      state?.paused ? '本机已暂停' : '',
      status,
    ]
      .filter(Boolean)
      .join('。');
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    let folder = plugin.state?.folder || '';
    let code = '';
    let site = plugin.state?.site || DEFAULT_SITE;
    this.statusEl = containerEl.createEl('p');
    this.refreshStatus();
    if (plugin.state) {
      new Setting(containerEl)
        .setName('本机同步')
        .setDesc('暂停后保留云端笔记。要移除云端副本，请在看山网页断开连接。')
        .addToggle((toggle) =>
          toggle.setValue(!plugin.state.paused).onChange((on) => {
            plugin.state.paused = !on;
            plugin.save();
            if (on) {
              plugin.verifyContents = true;
              plugin.schedule(0);
            }
            this.refreshStatus();
          }),
        );
    }
    new Setting(containerEl)
      .setName('学习文件夹')
      .setDesc(
        '所选目录及子目录中的 Markdown 正文和相对路径会发往看山。隐藏目录和开头的 YAML 属性会跳过。',
      )
      .addDropdown((select) => {
        select.addOption('', '选择文件夹');
        for (const path of this.app.vault
          .getAllFolders(false)
          .map((item) => item.path)
          .filter((path) => selectable(this.app.vault, path))
          .sort())
          select.addOption(path, path);
        select.setValue(folder).onChange((value) => {
          folder = value;
        });
      });
    new Setting(containerEl).setName('看山站点').addText((input) =>
      input.setValue(site).onChange((value) => {
        site = value;
      }),
    );
    new Setting(containerEl)
      .setName('一次性配对码')
      .setDesc(
        '在看山的 Obsidian 文件夹同步页生成。更换文件夹时，重新配对会替换云端的旧文件夹副本。',
      )
      .addText((input) => {
        input.inputEl.type = 'password';
        input.inputEl.autocomplete = 'off';
        input.onChange((value) => {
          code = value;
        });
      });
    new Setting(containerEl).addButton((button) =>
      button
        .setButtonText(plugin.state ? '重新配对并同步' : '开始同步')
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            await plugin.pair(siteOrigin(site), code, folder);
            this.display();
            new Notice('已连接看山，正在同步学习文件夹。');
          } catch (error) {
            new Notice(error.message);
          } finally {
            button.setDisabled(false);
          }
        }),
    );
  }
}

module.exports = KanshanFolderSync;
