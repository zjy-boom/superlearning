export function mountCompanionDot({ openStudy, openOriginal, formatTime }) {
  const byId = (id) => document.getElementById(id);
  const trigger = byId('dot-trigger'),
    panel = byId('dot-panel');
  const message = byId('dot-message'),
    quote = byId('dot-quote');
  const study = byId('dot-study'),
    original = byId('dot-original');
  const position = () =>
    panel.style.setProperty(
      '--dot-panel-top',
      Math.round(trigger.getBoundingClientRect().bottom + 6) + 'px',
    );
  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') position();
    trigger.setAttribute('aria-expanded', String(event.newState === 'open'));
  });
  trigger.setAttribute('aria-expanded', 'false');
  window.addEventListener('resize', () => {
    if (panel.matches(':popover-open')) position();
  });
  document.addEventListener('kanshan:view-changed', () => panel.hidePopover());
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
    const lastInvite = invited && state.messages?.findLast((m) => m.role === 'companion')?.text;
    let text,
      action = '查看约定';
    if (!state) text = '暂时读不到学习约定，连上后我再看看。';
    else if (!active) {
      text = '下次想从哪儿接着学？我们约个时间吧。';
      action = '约个时间';
    } else if (invited) {
      text = lastInvite || '到我们约好的时间了，要接着学吗？';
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
  };
}
