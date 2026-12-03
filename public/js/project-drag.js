// Only a drag started in this workspace can move one of its records.
let active = null;
const format = 'application/x-kanshan-resource';
let hovered = null;
let painted = null;
let hoverFrame = 0;

function highlight(target) {
  if (hovered === target) return;
  hovered = target;
  if (hoverFrame) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = 0;
    if (painted === hovered) return;
    painted?.classList.remove('proj-drop-target');
    painted = hovered?.isConnected ? hovered : null;
    painted?.classList.add('proj-drop-target');
  });
}

export function makeResourceDraggable(element, kind, id) {
  element.draggable = true;
  element.addEventListener('dragstart', (event) => {
    active = { kind, id };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(format, id);
  });
  element.addEventListener('dragend', () => {
    active = null;
    highlight(null);
  });
}

export function makeResourceDropTarget(element, move) {
  element.addEventListener('dragover', (event) => {
    if (!active || !event.dataTransfer.types.includes(format)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    highlight(element);
  });
  element.addEventListener('dragleave', (event) => {
    if (hovered === element && !element.contains(event.relatedTarget)) highlight(null);
  });
  element.addEventListener('drop', (event) => {
    highlight(null);
    if (!active || event.dataTransfer.getData(format) !== active.id) return;
    event.preventDefault();
    const record = active;
    active = null;
    move(record);
  });
}
