const kinds = {
  project: { label: '项目', action: 'renameProject', field: 'projectId' },
  folder: { label: '文件夹', action: 'renameFolder', field: 'folderId' },
  chat: { label: '对话', action: 'renameChat', field: 'id' },
};
const dialog = document.getElementById('rename-dialog');
const form = document.getElementById('rename-form');
const input = document.getElementById('rename-name');
const error = document.getElementById('rename-error');
let editing;

export function renameButton(kind, id, name) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'rename-trigger';
  button.dataset.renameKey = kind + ':' + id;
  button.title = '重命名' + kinds[kind].label + '「' + name + '」';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-haspopup', 'dialog');
  button.innerHTML =
    '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12.5 8.6-8.6a1.8 1.8 0 0 1 2.5 2.5L6.5 15 3 16l1-3.5Z M11 5.5l2.5 2.5"/></svg>';
  button.onclick = () => {
    editing = {
      kind,
      id,
      name,
      button,
      area: button.closest('#project-sidebar, #threads, #projects-view'),
    };
    document.getElementById('rename-heading').textContent = '重命名' + kinds[kind].label;
    input.value = name;
    error.hidden = true;
    dialog.showModal();
    input.focus();
    input.select();
  };
  return button;
}

export function setupRenameDialog(save) {
  const submit = form.querySelector('[type="submit"]');
  const cancel = document.getElementById('rename-cancel');
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => {
    if (submit.disabled) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!editing) return;
    const key = CSS.escape(editing.button.dataset.renameKey);
    editing.area?.querySelector('[data-rename-key="' + key + '"]')?.focus({ preventScroll: true });
    editing = null;
  });
  input.oninput = () => {
    error.hidden = true;
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!editing || submit.disabled) return;
    const name = input.value.trim();
    if (!name) {
      error.textContent = '请输入名称。';
      error.hidden = false;
      input.focus();
      return;
    }
    if (name === editing.name) return dialog.close();
    const { action, field } = kinds[editing.kind];
    submit.disabled = cancel.disabled = input.readOnly = true;
    try {
      await save({ action, [field]: editing.id, name });
      dialog.close();
    } catch (cause) {
      error.textContent = cause.message || '暂时无法保存，请重试。';
      error.hidden = false;
      input.focus();
    } finally {
      submit.disabled = cancel.disabled = input.readOnly = false;
    }
  };
}
