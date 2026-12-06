const seenKey = 'kanshan.dot.seen-invites.v1';

function readSeen() {
  try {
    const ids = JSON.parse(localStorage.getItem(seenKey));
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

export function mountCompanionDot({ openStudy, openOriginal, formatTime }) {
  const byId = (id) => document.getElementById(id);
  const trigger = byId('dot-trigger'),
    panel = byId('dot-panel');
  const message = byId('dot-message'),
    quote = byId('dot-quote');
  const study = byId('dot-study'),
    original = byId('dot-original');
  const companion = byId('dot-companion'),
    bubble = byId('dot-bubble'),
    announcement = byId('dot-announcement'),
    bubbleQuote = byId('dot-invite-quote'),
    resume = byId('dot-continue');
  const composers = [byId('ask-form'), byId('hub-chat-form')];
  let seen = readSeen(),
    showing = '',
    frame = 0;
  function position() {
    frame = 0;
    const viewport = window.visualViewport;
    const bottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
    const dock = trigger.getBoundingClientRect();
    let floor = bottom;
    for (const form of composers) {
      const box = form.getBoundingClientRect();
      if (box.height && box.right > dock.left - 8 && box.bottom >= bottom - 48)
        floor = Math.min(floor, box.top);
    }
    companion.style.setProperty('--dot-clearance', Math.max(0, innerHeight - floor) + 'px');
    const room = Math.max(60, floor - (viewport?.offsetTop || 0) - dock.height - 44);
    companion.style.setProperty('--dot-room', room + 'px');
    panel.style.setProperty('--dot-room', room + 'px');
    panel.style.setProperty(
      '--dot-panel-bottom',
      Math.max(0, innerHeight - floor) + dock.height + 22 + 'px',
    );
  }
  function schedulePosition() {
    if (!frame) frame = requestAnimationFrame(position);
  }
  const sizes = new ResizeObserver(schedulePosition);
  for (const form of composers) sizes.observe(form);
  window.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('scroll', schedulePosition);
  schedulePosition();
  function hideBubble() {
    bubble.hidden = true;
    showing = '';
    announcement.textContent = '';
  }
  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') {
      hideBubble();
      schedulePosition();
    }
    trigger.setAttribute('aria-expanded', String(event.newState === 'open'));
  });
  trigger.setAttribute('aria-expanded', 'false');
  byId('dot-dismiss').onclick = () => {
    hideBubble();
    trigger.focus({ preventScroll: true });
  };
  resume.onclick = () => {
    hideBubble();
    if (original.hidden) openStudy();
    else openOriginal();
  };
  document.addEventListener('kanshan:view-changed', () => {
    panel.hidePopover();
    schedulePosition();
  });
  study.onclick = () => {
    panel.hidePopover();
    openStudy();
  };
  original.onclick = () => {
    panel.hidePopover();
    openOriginal();
  };
  return function update(state) {
    const a = state?.agreement;
    const status = a?.status;
    const invited = status === 'invited';
    trigger.toggleAttribute('data-invited', invited);
    trigger.setAttribute('aria-label', invited ? '打开 Dot 同桌，有学习邀请' : '打开 Dot 同桌');
    const active = !!a && status !== 'closed';
    const wake =
      invited &&
      state.events?.findLast((e) => e.wake?.action === 'invite' && e.wake.version === a.version);
    const lastInvite =
      invited &&
      state.messages?.findLast((m) => m.role === 'companion' && (!wake || m.at <= wake.at));
    let text,
      action = '查看约定';
    if (!state) text = '暂时读不到学习约定，连上后我再看看。';
    else if (!active) {
      text = '下次想从哪儿接着学？我们约个时间吧。';
      action = '约个时间';
    } else if (invited) {
      text = lastInvite?.text || '到我们约好的时间了，要接着学吗？';
      action = '回复同桌';
    } else if (status === 'scheduled') {
      text = '记下了，' + formatTime(a.wakeAt) + '，一起学「' + a.goal + '」。';
    } else if (status === 'engaged') {
      text = a.annotation?.stuck
        ? '上次你说，' + a.annotation.stuck
        : '我们接着学「' + a.goal + '」吧。';
    } else {
      text =
        status === 'paused'
          ? '提醒暂停了。想继续时，我们再约。'
          : '这次先不打扰。想继续学，随时来找我。';
    }
    message.textContent = text;
    study.hidden = !state;
    study.textContent = action;
    quote.textContent = active ? a.annotation?.quote || '' : '';
    quote.hidden = !quote.textContent;
    original.hidden = !(active && (a.annotation || a.source));
    original.textContent = a?.annotation ? '回到这句旁批' : '回到课件原文';
    if (!invited) {
      if (showing) hideBubble();
      return;
    }
    const key = a.id + '/' + (wake?.at ?? lastInvite?.id ?? a.wakeAt);
    if (showing === key) return;
    if (showing) hideBubble();
    if (document.hidden || seen.includes(key)) return;
    const saved = readSeen();
    if (saved.includes(key)) return;
    seen = [...new Set([...seen, ...saved, key])].slice(-32);
    try {
      localStorage.setItem(seenKey, JSON.stringify(seen));
    } catch {
      // Storage can be unavailable in private browsing. Keep this visit's receipt in memory.
    }
    if (panel.matches(':popover-open')) return;
    byId('dot-invite-text').textContent = text;
    bubbleQuote.textContent = quote.textContent;
    bubbleQuote.hidden = !bubbleQuote.textContent;
    resume.textContent = a.annotation ? '接着看这句' : a.source ? '回到课件原文' : '回复同桌';
    showing = key;
    bubble.hidden = false;
    announcement.textContent = ['Dot 同桌', text, bubbleQuote.textContent]
      .filter(Boolean)
      .join('。');
  };
}
