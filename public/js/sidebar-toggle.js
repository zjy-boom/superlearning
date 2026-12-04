const sidebar = document.getElementById('sidebar');
const toggle = document.getElementById('toggle-side');
const compact = matchMedia('(max-width: 720px)');
const storageKey = 'kanshan.sidebar.collapsed';

let desktopCollapsed = false;
let mobileOpen = false;
try {
  desktopCollapsed = localStorage.getItem(storageKey) === '1';
} catch {
  // The in-memory preference still works when browser storage is unavailable.
}

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const moving = new Map();
// Sample a critically damped spring once. WAAPI interpolates the segments on the
// compositor; there is no animation loop or geometry read during the movement.
const slideMs = 280;
const stiffness = 900;
const omega = Math.sqrt(stiffness); // unit mass, damping = 2 * sqrt(stiffness)
const decay = (omega * slideMs) / 1000;
const remaining = (t) => (1 + decay * t) * Math.exp(-decay * t);
const velocity = (t) => -decay * decay * t * Math.exp(-decay * t);
const spring = [0, 0.25, 0.5, 0.75, 1].map((t) => {
  const fraction = (remaining(t) - remaining(1)) / (1 - remaining(1));
  if (t === 1) return { offset: t, fraction };
  const interval = 0.25;
  const distance = remaining(t + interval) - remaining(t);
  const startSlope = (velocity(t) * interval) / (3 * distance);
  const endSlope = (velocity(t + interval) * interval) / (3 * distance);
  return {
    offset: t,
    fraction,
    easing: 'cubic-bezier(0.3333,' + startSlope + ',0.6667,' + (1 - endSlope) + ')',
  };
});
function stopShifts() {
  for (const animation of moving.values()) animation.cancel();
  moving.clear();
}
reduced.addEventListener('change', stopShifts);

function render(animate = false) {
  const expanded = compact.matches ? mobileOpen : !desktopCollapsed;
  // Commit the new column width once. Move the reading surface into place without
  // scaling its text or creating a containing block for the floating annotation.
  const shift = animate && !compact.matches && !reduced.matches && sidebar.animate;
  const targets = shift
    ? [
        ...document.querySelectorAll(
          '.agent-bar, #chat-view:not([hidden]) > :is(#welcome, #ask-form, #transcript):not([hidden]), .chat-space > section:not([hidden]) > :first-child',
        ),
      ].filter((element) => element.getClientRects().length)
    : [];
  const before = targets.map((element) => element.getBoundingClientRect().left);
  stopShifts();
  if (!expanded && sidebar.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  sidebar.inert = !expanded;
  sidebar.setAttribute('aria-hidden', String(!expanded));
  document.body.classList.toggle('sidebar-collapsed', !compact.matches && desktopCollapsed);
  document.body.classList.toggle('show-sidebar', compact.matches && mobileOpen);
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.title = expanded ? '收起侧栏' : '展开侧栏';
  toggle.setAttribute('aria-label', toggle.title);
  const after = targets.map((element) => element.getBoundingClientRect().left);
  targets.forEach((element, index) => {
    const dx = before[index] - after[index];
    if (Math.abs(dx) < 1) return;
    const frames = spring.map(({ fraction, ...timing }) => ({
      ...timing,
      transform: 'translateX(' + dx * fraction + 'px)',
    }));
    const animation = element.animate(frames, slideMs);
    moving.set(element, animation);
    animation.finished.then(
      () => {
        if (moving.get(element) === animation) moving.delete(element);
      },
      () => {},
    );
  });
}

function closeMobile() {
  if (!mobileOpen) return;
  mobileOpen = false;
  render();
}

toggle.addEventListener('click', () => {
  if (compact.matches) {
    mobileOpen = !mobileOpen;
  } else {
    desktopCollapsed = !desktopCollapsed;
    try {
      localStorage.setItem(storageKey, desktopCollapsed ? '1' : '0');
    } catch {
      // Keep the current tab usable with restricted storage.
    }
  }
  render(true);
  if (mobileOpen) {
    (sidebar.querySelector('[aria-current="page"]') || sidebar.querySelector('button'))?.focus();
  }
});

compact.addEventListener('change', () => {
  mobileOpen = false;
  render();
});
document.addEventListener('kanshan:view-changed', closeMobile);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && mobileOpen && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    closeMobile();
    toggle.focus();
  }
});
for (const event of ['pointerdown', 'focusin']) {
  document.addEventListener(event, ({ target }) => {
    if (
      mobileOpen &&
      !sidebar.contains(target) &&
      !toggle.contains(target) &&
      !target.closest('dialog[open]')
    )
      closeMobile();
  });
}
render();
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('side-ready')));
