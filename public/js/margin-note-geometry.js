import { noteWidthBounds } from './margin-note-placement.js';

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

// A reader's desktop size and mobile position belong to this open workspace.
// Switching to a new passage releases only the desktop anchor.
export function enableMarginNoteGeometry(canvas, panel, requestAlign) {
  const workspace = canvas.closest('.chat-space');
  const grips = new Map();
  const labels = {
    top: '从上边缘调整旁批高度',
    bottom: '从下边缘调整旁批高度',
    width: '左右调整旁批宽度',
    move: '上下移动旁批',
  };
  for (const [mode, label] of Object.entries(labels)) {
    const grip = document.createElement('span');
    grip.dataset.noteHandle = mode;
    grip.className = 'note-grip';
    grip.tabIndex = 0;
    grip.setAttribute('role', mode === 'move' ? 'slider' : 'separator');
    grip.setAttribute(
      'aria-orientation',
      mode === 'width' || mode === 'move' ? 'vertical' : 'horizontal',
    );
    grip.setAttribute('aria-label', label);
    grip.setAttribute('aria-controls', panel.id);
    grip.title = label + '（可用方向键）';
    if (mode === 'move') panel.prepend(grip);
    else panel.append(grip);
    grips.set(mode, grip);
  }

  let liftFraction = 0;
  let drag = null;
  let drawFrame = 0;
  const touchDevice = matchMedia('(hover: none) and (pointer: coarse)');
  const isCompact = () =>
    getComputedStyle(panel).getPropertyValue('--margin-compact').trim() === '1';
  const followAnchor = () => panel.style.removeProperty('--margin-pinned-y');

  function measure(mode) {
    // offsetTop for the compact card excludes both the drag transform and entrance motion.
    if (mode === 'move') {
      const max = Math.max(0, panel.offsetTop - 8);
      return { min: 0, max, value: Math.round(liftFraction * max) };
    }
    if (mode === 'width') {
      return {
        ...noteWidthBounds(workspace.clientWidth, canvas.dataset.noteRails),
        value: panel.offsetWidth,
      };
    }
    const top = Math.max(0, panel.getBoundingClientRect().top - canvas.getBoundingClientRect().top);
    const value = panel.offsetHeight;
    const max = Math.max(value, mode === 'top' ? top + value - 12 : canvas.clientHeight - top - 12);
    const minimum = panel.classList.contains('has-multiple') ? 360 : 225;
    return { min: Math.min(value, max, minimum), max, value, top };
  }

  function describe(mode, bounds, value) {
    const grip = grips.get(mode);
    grip.setAttribute('aria-valuemin', Math.round(bounds.min));
    grip.setAttribute('aria-valuemax', Math.round(bounds.max));
    grip.setAttribute('aria-valuenow', Math.round(value));
    grip.setAttribute(
      'aria-valuetext',
      mode === 'move' ? '距底部 ' + Math.round(value) + ' 像素' : Math.round(value) + ' 像素',
    );
  }

  function change(mode, bounds, requested) {
    const value = clamp(Math.round(requested), bounds.min, bounds.max);
    if (mode === 'move') {
      liftFraction = bounds.max ? value / bounds.max : 0;
      panel.style.setProperty('--mobile-note-shift', -value + 'px');
    } else if (mode === 'width') {
      canvas.style.setProperty('--margin-user-' + panel.dataset.noteSide + '-width', value + 'px');
      requestAlign();
    } else {
      const y = mode === 'top' ? bounds.top + bounds.value - value : bounds.top;
      panel.style.setProperty('--margin-pinned-y', y + 'px');
      panel.style.setProperty('--margin-user-height', value + 'px');
      panel.toggleAttribute('data-custom-height', true);
    }
    describe(mode, bounds, value);
  }

  function updateBounds() {
    canvas.classList.toggle('compact-margin-layout', isCompact());
    if (panel.hidden || !panel.getClientRects().length) return;
    if (isCompact()) {
      const bounds = measure('move');
      panel.style.setProperty('--mobile-note-shift', -bounds.value + 'px');
      describe('move', bounds, bounds.value);
    } else {
      panel.style.setProperty(
        '--margin-max-y',
        Math.max(0, canvas.clientHeight - panel.offsetHeight - 12) + 'px',
      );
      for (const mode of ['top', 'bottom', 'width']) {
        const bounds = measure(mode);
        describe(mode, bounds, bounds.value);
      }
    }
  }

  function draw() {
    drawFrame = 0;
    if (!drag) return;
    const { mode, bounds, start, latest } = drag;
    const growsForward =
      mode === 'bottom' || (mode === 'width' && panel.dataset.noteSide === 'left');
    const changeInValue = growsForward ? latest - start : start - latest;
    change(mode, bounds, bounds.value + changeInValue);
  }

  // Chromium can consume the next tap to stop a native fling even though the
  // grip is already moving via pointer capture. Keep this guard off the
  // reading surface, text inputs, and genuine header buttons.
  panel.addEventListener(
    'touchstart',
    (event) => {
      if (drag?.mode === 'move' && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );

  panel.addEventListener('pointerdown', (event) => {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const grip = event.target.closest('[data-note-handle]');
    const movingHeader =
      event.target.closest('.margin-note-head') && !event.target.closest('button, a, input');
    const mode = grip?.dataset.noteHandle ?? (movingHeader && isCompact() ? 'move' : null);
    if (!mode) return;
    const start = mode === 'width' ? event.clientX : event.clientY;
    drag = { id: event.pointerId, mode, start, latest: start, bounds: measure(mode) };
    panel.setPointerCapture(event.pointerId);
    panel.classList.add('is-adjusting');
    event.preventDefault();
  });

  panel.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.latest = drag.mode === 'width' ? event.clientX : event.clientY;
    if (!drawFrame) drawFrame = requestAnimationFrame(draw);
  });

  function finish(event) {
    if (!drag || event.pointerId !== drag.id) return;
    cancelAnimationFrame(drawFrame);
    if (event.type === 'pointerup') {
      drag.latest = drag.mode === 'width' ? event.clientX : event.clientY;
      draw();
    }
    drawFrame = 0;
    drag = null;
    panel.classList.remove('is-adjusting');
    if (panel.hasPointerCapture(event.pointerId)) panel.releasePointerCapture(event.pointerId);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    panel.addEventListener(type, finish);

  panel.addEventListener('keydown', (event) => {
    const mode = event.target.dataset.noteHandle;
    if (!mode) return;
    const [increment, decrement] =
      mode === 'width'
        ? panel.dataset.noteSide === 'left'
          ? ['ArrowRight', 'ArrowLeft']
          : ['ArrowLeft', 'ArrowRight']
        : mode === 'bottom'
          ? ['ArrowDown', 'ArrowUp']
          : ['ArrowUp', 'ArrowDown'];
    if (![increment, decrement, 'Home', 'End'].includes(event.key)) return;
    const bounds = measure(mode);
    const steps = {
      [increment]: event.shiftKey ? 48 : 16,
      [decrement]: event.shiftKey ? -48 : -16,
    };
    const target =
      event.key === 'Home'
        ? bounds.min
        : event.key === 'End'
          ? bounds.max
          : bounds.value + steps[event.key];
    change(mode, bounds, target);
    event.preventDefault();
  });

  // Rotating a phone or opening its keyboard changes the usable canvas.
  // Preserve the chosen position as a proportion of the remaining travel.
  const observer = new ResizeObserver(updateBounds);
  observer.observe(workspace);
  observer.observe(canvas);
  observer.observe(panel);
  touchDevice.addEventListener('change', updateBounds);
  updateBounds();
  canvas.querySelector('#transcript')?.addEventListener(
    'scroll',
    () => {
      if (!drag) followAnchor();
    },
    { passive: true },
  );
  return { followAnchor };
}
