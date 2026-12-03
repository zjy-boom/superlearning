import {
  advance,
  dueEvent,
  finish,
  initialState,
  localDay,
  message,
  pause,
  remaining,
  resume,
  start,
  STORAGE_KEY,
  task,
} from './study.js';
import { readState, updateState } from './store.js';
import { enableDialogMotion, revealPanel } from './panel-motion.js';
import {
  $,
  chatRows,
  esc,
  glyph,
  icon,
  prettyTime,
  starterList,
  starters,
  taskRows,
} from './ui.js';

const views = {
  desk: ['我的自习桌', 'STUDY DESK'],
  plan: ['学习计划', 'STUDY PLAN'],
  journal: ['学习手记', 'STUDY JOURNAL'],
};
const dialog = $('#dialog');
enableDialogMotion(dialog);
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let state = initialState();
let view = 'desk';
let sending = false;
let ticking = false;
let mode = 'local';
let toastTimeout;
let renderedDay;

function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    $('#toast').hidden = true;
  }, 4800);
}

async function change(fn) {
  const update = await updateState(fn);
  state = update.state;
  render();
  return update.result;
}

function navigate(target) {
  const previous = view;
  view = Object.hasOwn(views, target) ? target : 'desk';
  for (const key of Object.keys(views)) $('#' + key).hidden = key !== view;
  if (view !== previous && !reduced.matches) {
    $('#' + view).animate?.([{ opacity: 0.45 }, { opacity: 1 }], {
      duration: 250,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
  }
  document.querySelectorAll('[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === view);
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $('#page-title').textContent = views[view][0];
  $('#section-en').textContent = views[view][1];
  document.title = '看山同桌 · ' + views[view][0];
  history.replaceState(null, '', '#/' + view);
  window.scrollTo(0, 0);
}

function drawTimer() {
  const timer = state.timer;
  const secs = Math.ceil((timer ? remaining(timer) : state.minutes * 60_000) / 1000);
  const display =
    String(Math.floor(secs / 60)).padStart(2, '0') +
    '<span>:</span>' +
    String(secs % 60).padStart(2, '0');
  if ($('#timer-face').innerHTML !== display) $('#timer-face').innerHTML = display;
  const label = timer
    ? (timer.end === null ? '已暂停 · ' : '正在专注 · ') + timer.title
    : '准备开始专注';
  if ($('#timer-label').textContent !== label) $('#timer-label').textContent = label;
  const actionLabel = timer ? (timer.end === null ? '继续专注' : '暂停专注') : '开始专注';
  if ($('#timer-main').textContent !== actionLabel)
    $('#timer-main').innerHTML =
      glyph(timer && timer.end !== null ? 'pause' : 'play') + actionLabel;
  $('#stop').hidden = !timer;
  $('#duration').disabled = Boolean(timer);
}

function render() {
  renderedDay = localDay();
  $('#today').textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
  const todays = state.tasks.filter(
    (t) => t.day === renderedDay || (!t.done && t.day < renderedDay),
  );
  const done = todays.filter((t) => t.done).length;
  $('#progress-count').textContent = done + ' / ' + todays.length;
  $('#progress-fill').style.transform =
    'scaleX(' + (todays.length ? done / todays.length : 0) + ')';
  $('#desk-tasks').innerHTML = todays.length
    ? taskRows(todays.slice(0, 4), !!state.timer) +
      (todays.length > 4 ? '<button class="more" data-open-plan>查看全部任务 →</button>' : '')
    : starterList();
  $('#all-tasks').innerHTML = state.tasks.length
    ? taskRows(
        [...state.tasks].sort(
          (a, b) => Number(a.done) - Number(b.done) || a.day.localeCompare(b.day),
        ),
        !!state.timer,
        true,
      )
    : starterList();
  $('#totals').textContent =
    state.sessions.length +
    ' 轮 · ' +
    prettyTime(state.sessions.reduce((sum, s) => sum + s.elapsed, 0));
  $('#records').innerHTML = state.sessions.length
    ? state.sessions
        .map(
          (s) =>
            '<div class="record"><small class="muted">' +
            esc(
              new Date(s.ended).toLocaleString('zh-CN', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              }),
            ) +
            ' · ' +
            prettyTime(s.elapsed) +
            '</small><h3>' +
            esc(s.title) +
            '</h3><p>' +
            esc(s.note || '还没留下复盘。') +
            '</p><button class="text-btn" data-review="' +
            esc(s.id) +
            '">' +
            (s.reviewed ? '编辑手记' : '写下复盘') +
            ' →</button></div>',
        )
        .join('')
    : '<p class="empty">完成第一轮专注后，这里会留下用时、学习收获和下次的起点。</p>';
  const log = $('#chat-log');
  const output = chatRows(state.messages) + (sending ? '<div class="muted">看山正在想…</div>' : '');
  if (log.innerHTML !== output) {
    log.innerHTML = output;
    log.scrollTop = log.scrollHeight;
  }
  $('#mode').textContent =
    mode === 'model' ? '模型陪伴' : mode === 'fallback' ? '本地接续' : '本地陪伴';
  $('#hero-copy').textContent = state.timer
    ? '这轮在学「' +
      (state.timer.title.length > 20 ? state.timer.title.slice(0, 19) + '…' : state.timer.title) +
      '」。我在这里。'
    : state.sessions.some((s) => s.note)
      ? '上次的复盘还在，今天从那里接着学吧。'
      : '今天想学点什么？我陪你迈出第一步。';
  $('#chat-form button').disabled = sending;
  document.querySelectorAll('[data-prompt]').forEach((b) => {
    b.disabled = sending;
  });
  drawTimer();
}

function openForm(title, markup, submit) {
  $('#dialog-title').textContent = title;
  $('#dialog-content').innerHTML = '<form>' + markup + '</form>';
  const form = $('#dialog-content form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = e.submitter;
    if (button) button.disabled = true;
    try {
      const after = await submit(new FormData(form));
      await revealPanel(dialog, false);
      if (typeof after === 'function') after();
    } catch (err) {
      toast(err.message || '保存失败，请重试。');
    } finally {
      if (button) button.disabled = false;
    }
  };
  revealPanel(dialog, true);
  (form.querySelector('input,textarea,select') || form.querySelector('button'))?.focus();
}

const submitButton = (label) => '<button class="btn primary" type="submit">' + label + '</button>';
const titleField = (label, value = '') =>
  '<label>' +
  label +
  '<input name="title" required maxlength="100" placeholder="例如：独立完成一道导数题" value="' +
  esc(value) +
  '"></label>';
const minutesField = (value) =>
  '<label>专注时长（分钟）<input name="minutes" type="number" min="1" max="180" step="1" value="' +
  value +
  '" required></label>';
function getTitle(form) {
  const title = String(form.get('title') || '').trim();
  if (!title) throw new Error('给这次学习写一个具体目标吧。');
  return title;
}

function addTaskForm() {
  openForm(
    '添加学习任务',
    titleField('想完成什么？') +
      minutesField(state.minutes) +
      '<label>计划日期<input type="date" name="day" required value="' +
      localDay() +
      '"></label>' +
      submitButton('加入学习计划'),
    async (form) => {
      const item = task(getTitle(form), Number(form.get('minutes')), String(form.get('day')));
      await change((s) => s.tasks.push(item));
      toast('已加入学习计划');
    },
  );
}

function review(id) {
  const session = state.sessions.find((s) => s.id === id);
  if (!session) return;
  const linked = state.tasks.find((t) => t.id === session.taskId);
  openForm(
    '留一条学习手记',
    '<p>「' +
      esc(session.title) +
      '」 · ' +
      prettyTime(session.elapsed) +
      '</p>' +
      '<label>学会了什么？下次从哪里接着来？<textarea name="note" maxlength="600" required>' +
      esc(session.note) +
      '</textarea></label>' +
      (linked && !linked.done
        ? '<label class="check-label"><input name="done" type="checkbox">这项任务已经完成</label>'
        : '') +
      submitButton('保存手记'),
    async (form) => {
      const note = String(form.get('note')).trim();
      if (!note) throw new Error('请写下一句想留给自己的话。');
      await change((s) => {
        const entry = s.sessions.find((entry) => entry.id === id);
        entry.note = note;
        entry.reviewed = true;
        const item = s.tasks.find((t) => t.id === entry.taskId);
        if (form.has('done') && item) item.done = true;
      });
      toast('手记已保存，下次可以从这里继续');
    },
  );
}

function startForm(demo = false) {
  const next = state.tasks.find((t) => !t.done && t.day <= localDay());
  openForm(
    demo ? '30 秒陪伴演示' : '约定这一轮的目标',
    titleField(
      '这轮结束时，想完成什么？',
      next?.title || (demo ? '用一句话解释今天学到的概念' : ''),
    ) +
      (demo
        ? '<p class="dialog-help">第 15 秒看山会主动询问进度，第 30 秒进入复盘。演示会留下一条真实的专注记录。</p>'
        : minutesField(state.minutes)) +
      submitButton('和看山一起开始'),
    async (form) => {
      const title = getTitle(form);
      await change((s) => {
        if (s.timer) throw new Error('已有一轮专注正在进行。');
        const linked = s.tasks.find((t) => t.title === title && !t.done && t.day <= localDay());
        start(
          s,
          title,
          linked?.id || null,
          Date.now(),
          demo ? 30_000 : Number(form.get('minutes')) * 60_000,
          demo,
        );
      });
      navigate('desk');
    },
  );
}

function settings() {
  const canNotify =
    'Notification' in window && window.isSecureContext && Notification.permission !== 'denied';
  openForm(
    '陪伴设置',
    '<label class="check-label"><input type="checkbox" name="reminders" ' +
      (state.reminders ? 'checked' : '') +
      '>开启主动跟进</label><p class="dialog-help">打开自习桌时，看山会在专注过半时询问进度。有待办却迟迟没开始，也会收到轻提醒。</p>' +
      '<label class="check-label"><input type="checkbox" name="desktop" ' +
      (canNotify && state.desktopAlerts ? 'checked ' : '') +
      (canNotify ? '' : 'disabled') +
      '>切到其他页面时，显示桌面通知</label>' +
      (canNotify
        ? ''
        : '<p class="dialog-help">当前浏览器未开放桌面通知，提醒会显示在自习桌内。</p>') +
      '<p class="dialog-help">' +
      (mode === 'local'
        ? '当前使用本地陪伴策略，学习记录保存在此浏览器。'
        : '模型对话会向配置的服务发送近期对话、当前目标和最近复盘。记录保存在此浏览器。') +
      '</p>' +
      submitButton('保存设置') +
      '<button type="button" class="btn secondary" id="demo" ' +
      (state.timer ? 'disabled' : '') +
      '>体验 30 秒陪伴演示</button>',
    async (form) => {
      let alerts = form.has('desktop');
      if (alerts && Notification.permission !== 'granted')
        alerts = (await Notification.requestPermission()) === 'granted';
      await change((s) => {
        s.reminders = form.has('reminders');
        s.desktopAlerts = alerts;
        s.nextNudge = Date.now() + 300_000;
      });
      toast(form.has('desktop') && !alerts ? '设置已保存，浏览器将使用页内提醒' : '陪伴设置已保存');
    },
  );
  $('#demo').onclick = () => startForm(true);
}

async function sendChat(input) {
  if (sending || !input.trim()) return;
  sending = true;
  const history = state.messages.slice(-8);
  const goal =
    state.timer?.title || state.tasks.find((t) => !t.done && t.day <= localDay())?.title || '';
  const lastNote = state.sessions.find((s) => s.note)?.note || '';
  try {
    await change((s) => {
      s.messages.push(message('user', input));
      s.nextNudge = Date.now() + 300_000;
    });
    $('#chat-input').value = '';
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input,
        goal,
        lastNote,
        history: history.map(({ role, text }) => ({ role, text })),
      }),
      signal: AbortSignal.timeout(22_000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '连接中断。');
    mode = result.mode;
    await change((s) =>
      s.messages.push(message('assistant', result.text, { proposal: result.proposal })),
    );
  } catch (error) {
    $('#chat-input').value = input;
    toast((error.message || '连接中断') + ' 消息已放回输入框，可以重试。');
  } finally {
    sending = false;
    render();
  }
}

async function tick() {
  if (ticking) return;
  if (localDay() !== renderedDay) render();
  const event = dueEvent(state);
  if (!event) {
    if (state.timer) drawTimer();
    return;
  }
  ticking = true;
  try {
    const result = await change((s) => advance(s));
    if (
      result &&
      document.hidden &&
      state.desktopAlerts &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      try {
        const alert = new Notification('看山同桌', {
          body: state.messages.at(-1).text,
          tag: 'study-mate',
          icon: '/assets/mark.svg',
        });
        alert.onclick = () => {
          window.focus();
          navigate(result === 'finish' ? 'journal' : 'desk');
          alert.close();
        };
      } catch {
        /* Browsers without desktop notification support retain the in-page reminder. */
      }
    }
    if (result === 'finish') {
      if (!dialog.open && !document.hidden) review(state.sessions[0].id);
      else toast('这轮已结束，可以到学习手记里复盘。');
    }
    if (result === 'check' || result === 'nudge') toast(state.messages.at(-1).text);
  } catch (error) {
    toast(error.message);
  } finally {
    ticking = false;
  }
}

async function handleClick(event) {
  const b = event.target.closest('button');
  if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.view || 'openPlan' in d) return navigate(d.view || 'plan');
  if (d.action === 'add') return addTaskForm();
  if (d.seed !== undefined) {
    const seed = starters[Number(d.seed)];
    await change((s) => {
      if (!s.tasks.some((t) => t.title === seed.title && !t.done && t.day === localDay()))
        s.tasks.push(task(seed.title, seed.minutes));
    });
    return toast('已加入今日计划');
  }
  if (d.check)
    return change((s) => {
      const t = s.tasks.find((t) => t.id === d.check);
      if (t) t.done = !t.done;
    });
  if (d.start) {
    await change((s) => {
      const t = s.tasks.find((t) => t.id === d.start);
      if (t && !t.done) start(s, t.title, t.id, Date.now(), t.minutes * 60_000);
    });
    return navigate('desk');
  }
  if (d.review) return review(d.review);
  if (d.prompt) {
    if (
      d.prompt.includes('拆解') &&
      !state.timer &&
      !state.tasks.some((t) => !t.done && t.day <= localDay())
    ) {
      $('#chat-input').focus();
      return toast('写下你想学的内容，例如「我想复习导数」，我来帮你拆。');
    }
    return sendChat(d.prompt);
  }
  if (d.proposal)
    return change((s) => {
      const msg = s.messages.find((m) => m.id === d.proposal);
      if (msg?.proposal && !msg.accepted) {
        s.tasks.push(task(msg.proposal, 5));
        msg.accepted = true;
      }
    });
  switch (b.id) {
    case 'settings':
      return settings();
    case 'close':
      return revealPanel(dialog, false);
    case 'talk':
      $('#chat-panel').scrollIntoView({
        behavior: reduced.matches ? 'instant' : 'smooth',
        block: 'nearest',
      });
      return $('#chat-input').focus({ preventScroll: true });
    case 'duration':
      return openForm(
        '调整专注时长',
        minutesField(state.minutes) + submitButton('保存时长'),
        async (form) => {
          await change((s) => {
            s.minutes = Number(form.get('minutes'));
          });
        },
      );
    case 'timer-main': {
      if (!state.timer) return startForm();
      const id = state.timer.id;
      const toggle = state.timer.end === null ? resume : pause;
      return change((s) => {
        if (s.timer?.id === id) toggle(s);
      });
    }
    case 'stop': {
      const id = state.timer?.id;
      return openForm(
        '结束这一轮？',
        '<p>已投入的时间会记入学习手记，你也可以写下这轮的收获。</p>' + submitButton('结束并复盘'),
        async () => {
          await change((s) => {
            if (s.timer?.id === id) finish(s);
          });
          return () => review(id);
        },
      );
    }
  }
}

document.querySelectorAll('[data-icon]').forEach((el) => {
  el.innerHTML = icon(el.dataset.icon);
});
document.addEventListener('click', (e) => {
  handleClick(e).catch((err) => toast(err.message));
});
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  sendChat($('#chat-input').value.trim());
});
window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY) {
    state = readState();
    render();
  }
});
const currentView = () => location.hash.replace(/^#\/?/, '');
window.addEventListener('hashchange', () => navigate(currentView()));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick();
});
try {
  state = readState();
  navigate(currentView());
  render();
  tick();
  setInterval(tick, 500);
  fetch('/api/status')
    .then((r) => r.json())
    .then((status) => {
      mode = status.mode;
      render();
    })
    .catch(() => toast('服务尚未连接，请刷新重试。'));
} catch (error) {
  toast('无法读取本机学习空间：' + error.message);
}
