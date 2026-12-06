const el = (id) => document.getElementById(id);
const dialog = el('model-dialog');
const picker = el('model-provider');
const name = el('model-name');
const key = el('model-key');
const apply = el('model-apply');
const remove = el('model-remove');
const error = el('model-error');
let catalog;
let version = 0;
let saving = false;

function showStatus(status) {
  const label = status.configured
    ? [status.company, status.modelName].filter(Boolean).join(' · ') || '模型已配置'
    : '本地工具模式';
  const trigger = el('model-status');
  trigger.textContent = label;
  trigger.title = '选择或配置模型 · ' + label;
  trigger.setAttribute('aria-label', trigger.title);
  trigger.dataset.configured = String(status.configured);
  el('study-model-status').textContent = label + ' ›';
  el('model-current').textContent = '当前使用 · ' + label;
  el('chat-thinking').hidden = !status.deepThinkingAvailable;
  el('chat-web-search').hidden = !status.webSearchAvailable;
}

// A delayed chat history response must not undo a switch made in the settings dialog.
export function showInitialModel(data) {
  if (!catalog)
    showStatus(
      data.modelStatus || {
        configured: data.model,
        deepThinkingAvailable: data.deepThinkingAvailable,
      },
    );
}
async function request(change) {
  const reply = await fetch(
    '/api/companion/models',
    change
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(change),
        }
      : { cache: 'no-store' },
  );
  const result = await reply.json();
  if (!reply.ok) throw new Error(result.error || '暂时无法读取模型设置。');
  return result;
}
function selectedProvider() {
  return catalog.providers.find((p) => p.id === picker.value);
}
function needsVerification() {
  const provider = selectedProvider();
  return provider && (!provider.model || name.value.trim() !== provider.model || key.value !== '');
}
function updateAction() {
  const verify = needsVerification();
  apply.textContent = saving ? '正在保存…' : verify ? '验证并使用' : '使用此模型';
  apply.disabled = saving || (!verify && picker.value === catalog.active);
}
function fillProvider() {
  const provider = selectedProvider();
  key.value = '';
  name.value = provider?.model || provider?.example || '';
  key.placeholder = provider?.model ? '已保存，留空沿用' : '输入服务商的 API 密钥';
  name.required = Boolean(provider);
  key.required = Boolean(provider && !provider.model);
  el('model-credentials').hidden = !provider;
  remove.hidden = !provider?.model;
  error.hidden = true;
  updateAction();
}
function fill(data) {
  catalog = data;
  showStatus(data);
  picker.replaceChildren(new Option('服务器默认 · ' + data.defaultName, 'default'));
  for (const p of data.providers)
    picker.add(new Option(p.label + (p.model ? ' · ' + p.model : ''), p.id));
  picker.value = data.active;
  el('model-fields').disabled = false;
  fillProvider();
}
async function open() {
  const ticket = ++version;
  el('model-fields').disabled = apply.disabled = true;
  remove.hidden = error.hidden = true;
  dialog.showModal();
  try {
    const data = await request();
    if (ticket === version && dialog.open) fill(data);
  } catch {
    if (ticket === version) {
      error.textContent = '模型设置暂时无法读取，请关闭后再试。';
      error.hidden = false;
    }
  }
}
async function save(change) {
  if (saving) return;
  version++;
  saving = true;
  el('model-fields').disabled = remove.disabled = el('model-close').disabled = true;
  error.hidden = true;
  updateAction();
  try {
    const data = await request(change);
    catalog = data;
    showStatus(data);
    document.dispatchEvent(new CustomEvent('kanshan:model-changed', { detail: data }));
    dialog.close();
  } catch (cause) {
    error.textContent = cause.message;
    error.hidden = false;
  } finally {
    saving = false;
    el('model-fields').disabled = remove.disabled = el('model-close').disabled = false;
    updateAction();
  }
}
picker.onchange = fillProvider;
name.oninput = key.oninput = updateAction;
el('model-form').onsubmit = (event) => {
  event.preventDefault();
  if (apply.disabled) return;
  const provider = picker.value;
  save(
    needsVerification()
      ? {
          action: 'configure',
          provider,
          model: name.value.trim(),
          ...(key.value ? { key: key.value.trim() } : {}),
        }
      : { action: 'select', provider },
  );
};
remove.onclick = () => save({ action: 'remove', provider: picker.value });
el('model-status').onclick = el('study-model-status').onclick = open;
el('model-close').onclick = () => dialog.close();
dialog.addEventListener('cancel', (event) => {
  if (saving) event.preventDefault();
});
dialog.addEventListener('close', () => {
  version++;
  key.value = '';
});

async function syncOnReturn() {
  if (document.hidden || dialog.open || saving) return;
  const ticket = ++version;
  try {
    const data = await request();
    if (ticket !== version) return;
    const changed =
      !catalog ||
      catalog.configured !== data.configured ||
      catalog.active !== data.active ||
      catalog.modelName !== data.modelName;
    catalog = data;
    showStatus(data);
    if (changed) document.dispatchEvent(new CustomEvent('kanshan:model-changed', { detail: data }));
  } catch {
    /* Keep the last known status until the connection returns. */
  }
}
document.addEventListener('visibilitychange', syncOnReturn);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) syncOnReturn();
});
