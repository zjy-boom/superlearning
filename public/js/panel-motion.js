const active = new WeakMap();
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// Keep native dialog focus, Escape and form semantics. Only the visual exit is delayed.
export function revealPanel(element, open) {
  const dialog = element instanceof HTMLDialogElement;
  const setVisible = (visible) => {
    if (!dialog) element.hidden = !visible;
    else if (visible && !element.open) element.showModal();
    else if (!visible && element.open) element.close();
  };
  const running = active.get(element);
  if (running?.open === open) return running.finished;
  if (!running && (dialog ? element.open : !element.hidden) === open) return;

  if (!dialog) element.inert = !open;
  if (open) setVisible(true);
  if (reduced.matches || !element.animate) {
    active.delete(element);
    running?.animation.cancel();
    delete element.dataset.panelMotion;
    setVisible(open);
    return;
  }
  element.dataset.panelMotion = open ? 'opening' : 'closing';
  if (running) {
    running.open = open;
    running.animation.reverse();
    return running.finished;
  }

  const rest = { transform: 'translateY(0)', opacity: 1 };
  const away = { transform: dialog ? 'translateY(12px)' : 'translateY(5px)', opacity: 0 };
  const animation = element.animate(open ? [away, rest] : [rest, away], {
    duration: 280,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    fill: 'both',
  });
  const entry = { open, animation };
  active.set(element, entry);
  const honorReducedMotion = () => {
    if (reduced.matches) animation.finish();
  };
  reduced.addEventListener('change', honorReducedMotion);
  entry.finished = animation.finished
    .catch(() => {})
    .then(() => {
      reduced.removeEventListener('change', honorReducedMotion);
      if (active.get(element) !== entry) return;
      active.delete(element);
      setVisible(entry.open);
      delete element.dataset.panelMotion;
      animation.cancel();
    });
  return entry.finished;
}

export function enableDialogMotion(dialog) {
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    revealPanel(dialog, false);
  });
}

export function enableDisclosureMotion(container) {
  const transitions = new WeakMap();
  container.addEventListener('click', (event) => {
    const summary = event.target.closest?.('summary');
    const details = summary?.parentElement;
    if (
      !(details instanceof HTMLDetailsElement) ||
      event.defaultPrevented ||
      reduced.matches ||
      !details.animate ||
      event.target.closest('a, button, input, select, textarea')
    )
      return;
    const content = [...details.children].filter((child) => child !== summary && !child.hidden);
    if (!content.length) return;
    event.preventDefault();
    const running = transitions.get(details);
    if (running) {
      running.open = !running.open;
      running.animations.forEach((anim) => anim.reverse());
      return;
    }
    const open = !details.open;
    if (open) details.open = true;
    const off = { opacity: 0, transform: 'translateY(-3px)' };
    const on = { opacity: 1, transform: 'none' };
    const animations = content.map((child) =>
      child.animate(open ? [off, on] : [on, off], {
        duration: 250,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'both',
      }),
    );
    const state = { open, animations };
    transitions.set(details, state);
    const stop = () => {
      if (reduced.matches) animations.forEach((anim) => anim.finish());
    };
    reduced.addEventListener('change', stop);
    Promise.allSettled(animations.map((anim) => anim.finished)).then(() => {
      if (!state.open) details.open = false;
      animations.forEach((anim) => anim.cancel());
      transitions.delete(details);
      reduced.removeEventListener('change', stop);
    });
  });
}
