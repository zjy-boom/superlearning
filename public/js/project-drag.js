// Only a drag started in this workspace can move one of its records.
let active = null;
const format = 'application/x-kanshan-resource';

export function makeResourceDraggable(element, kind, id) {
  element.draggable = true;
  element.addEventListener('dragstart', (event) => {
    active = { kind, id };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(format, id);
  });
  element.addEventListener('dragend', () => {
    active = null;
    document.querySelectorAll('.proj-drop-target').forEach((target) => {
      target.classList.remove('proj-drop-target');
    });
  });
}

export function makeResourceDropTarget(element, move) {
  element.addEventListener('dragover', (event) => {
    if (!active || !event.dataTransfer.types.includes(format)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    element.classList.add('proj-drop-target');
  });
  element.addEventListener('dragleave', (event) => {
    if (!element.contains(event.relatedTarget)) element.classList.remove('proj-drop-target');
  });
  element.addEventListener('drop', (event) => {
    element.classList.remove('proj-drop-target');
    if (!active || event.dataTransfer.getData(format) !== active.id) return;
    event.preventDefault();
    const record = active;
    active = null;
    move(record);
  });
}
