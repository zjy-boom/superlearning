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

function render() {
  const expanded = compact.matches ? mobileOpen : !desktopCollapsed;
  if (!expanded && sidebar.contains(document.activeElement)) toggle.focus({ preventScroll: true });
  sidebar.hidden = !expanded;
  document.body.classList.toggle('sidebar-collapsed', !compact.matches && desktopCollapsed);
  document.body.classList.toggle('show-sidebar', compact.matches && mobileOpen);
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.title = expanded ? '收起侧栏' : '展开侧栏';
  toggle.setAttribute('aria-label', toggle.title);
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
  render();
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
  if (event.key === 'Escape' && mobileOpen) {
    event.preventDefault();
    closeMobile();
    toggle.focus();
  }
});
for (const event of ['pointerdown', 'focusin']) {
  document.addEventListener(event, ({ target }) => {
    if (mobileOpen && !sidebar.contains(target) && !toggle.contains(target)) closeMobile();
  });
}
render();
