// iOS can pan the visual viewport as well as shrink it when the keyboard opens.
// Match both measurements; keep the reading layout steady during pinch zoom.
const viewport = window.visualViewport;
if (viewport) {
  const compact = matchMedia('(max-width: 820px), (hover: none) and (pointer: coarse)');
  const style = document.documentElement.style;
  let frame = 0;

  function measure() {
    frame = 0;
    if (!compact.matches) {
      for (const name of ['height', 'top', 'bottom-gap']) {
        style.removeProperty('--workspace-vv-' + name);
      }
      return;
    }
    if (Math.abs(viewport.scale - 1) > 0.01) return;
    const top = Math.max(0, viewport.offsetTop);
    const height = viewport.height;
    // A keyboard can cover the home indicator while Safari keeps its safe-area inset.
    const gap = Math.max(0, document.documentElement.clientHeight - top - height);
    for (const [name, value] of [
      ['height', height],
      ['top', top],
      ['bottom-gap', gap],
    ]) {
      const key = '--workspace-vv-' + name;
      const pixels = Math.round(value) + 'px';
      if (style.getPropertyValue(key) !== pixels) style.setProperty(key, pixels);
    }
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(measure);
  }

  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  compact.addEventListener('change', schedule);
  measure();
}
