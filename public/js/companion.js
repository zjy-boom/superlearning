import { showPhoneSettings } from './phone.js';
import { wakeReceipt } from './study-wake-receipt.js';
import { enableDialogMotion, enableDisclosureMotion, revealPanel } from './panel-motion.js';
import { switchView } from './workspace.js';
import { documentHash } from './course-documents.js';
import { mountReflection } from './study-continuation.js';
import { mountCompanionDot } from './companion-dot.js';
const byId = (id) => document.getElementById(id);
const updateDot = mountCompanionDot({
  openStudy: () => switchView('study'),
  openOriginal: () => openAgreedMaterial(),
  formatTime,
});
mountReflection(byId('study-reflection'));
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const clockTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const calendarDay = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const labelTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const statuses = {
  scheduled: '约定已排好',
  invited: '有一条新的学习邀请',
  engaged: '按你的进度继续',
  paused: '提醒已暂停',
  closed: '本次约定已结束',
  quiet: '同桌已收住提醒',
};
const glanceCards = [...document.querySelectorAll('[data-study-glance]')];
for (const card of glanceCards) {
  card.append(byId('study-glance-template').content.cloneNode(true));
  card.querySelector('button').addEventListener('click', () => {
    switchView('study');
    if (card.dataset.stage === 'invited') byId('reply-text').focus();
    else if (card.dataset.stage === 'empty') byId('goal').focus();
  });
}
const studyDates = document.querySelectorAll('[data-study-date]');
const dayLabel = new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'long',
});
function updateStudyDate() {
  const date = new Date();
  for (const field of studyDates) {
    const label = dayLabel.format(date);
    if (field.textContent !== label) {
      field.textContent = label;
      field.dateTime = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
      ].join('-');
    }
  }
}
updateStudyDate();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updateStudyDate();
});
document.addEventListener('kanshan:view-changed', (event) => {
  if (event.detail.view === 'chat') updateStudyDate();
});
function showGlance(stage, label, goal, detail, action, exercise, source) {
  for (const card of glanceCards) {
    card.dataset.stage = stage;
    const values = [
      ['.glance-label span', label],
      ['[data-glance-goal]', goal],
      ['[data-glance-detail]', detail],
      ['[data-glance-action]', action],
    ];
    for (const [selector, text] of values) {
      const field = card.querySelector(selector);
      if (field.textContent !== text) field.textContent = text;
    }
    const practice = card.querySelector('[data-glance-exercise]');
    practice.hidden = !exercise && !source;
    if (exercise || source) {
      const href = source
        ? documentHash(source.documentId, source.index)
        : '#' +
          new URLSearchParams({
            notebook: exercise.notebookId,
            section: exercise.sectionId,
            mode: 'quiz',
          });
      if (practice.getAttribute('href') !== href) practice.setAttribute('href', href);
      practice.textContent = source ? '回到课件原文' : '回到本节练习';
    } else practice.removeAttribute('href');
  }
}

function renderGlance(agreement, state, channelName) {
  if (!agreement || agreement.status === 'closed') {
    showGlance(
      'empty',
      '学习约定',
      '下次想学哪件事？',
      '和同桌约个时间。到点时，同桌会参考最近的进展，决定要不要提醒你。',
      '约个学习时间',
    );
    return;
  }
  const stage = agreement.status;
  const lastMessage = (role) => state.messages?.findLast((item) => item.role === role)?.text;
  const quietReason = stage === 'quiet' ? state.events?.at(-1)?.label : '';
  const details = {
    scheduled: formatTime(agreement.wakeAt) + ' · ' + channelName,
    invited: stage === 'invited' && (lastMessage('companion') || '同桌的学习邀请已经到了。'),
    paused: '同桌已暂停联系。准备好时，可以在约定里重新选时间。',
    quiet: quietReason || '这一轮已结束。想继续学的话，可以和同桌再约一个时间。',
    engaged:
      stage === 'engaged' &&
      (lastMessage('student')
        ? '上次你说「' + lastMessage('student') + '」'
        : '同桌已经收到你的回复，可以从上次停下的地方继续。'),
  };
  showGlance(
    stage,
    { scheduled: '下一次学习约定', invited: '同桌的学习邀请', quiet: '本轮提醒已结束' }[stage] ||
      statuses[stage] ||
      '学习约定',
    agreement.goal,
    details[stage] || '',
    stage === 'invited' ? '回复同桌' : stage === 'paused' ? '调整约定' : '查看约定',
    agreement.exercise,
    agreement.source,
  );
}

function textNode(tag, content) {
  const node = document.createElement(tag);
  node.textContent = content;
  return node;
}

function formatTime(value, formatter = labelTime) {
  const date = new Date(value);
  return value != null && Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function agreementTime(agreement) {
  const due = new Date(agreement.wakeAt);
  if (!Number.isFinite(due.getTime())) return statuses[agreement.status] || '';
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  let day = '';
  if (due.toDateString() === tomorrow.toDateString()) day = '明天 ';
  else if (due.toDateString() !== now.toDateString()) {
    const year = due.getFullYear() !== now.getFullYear() ? due.getFullYear() + '年' : '';
    day = year + calendarDay.format(due) + ' ';
  }
  const stage = {
    scheduled: due <= now ? '约定已至' : '约定将至',
    invited: '约定已至',
    engaged: '按你的进度继续',
    paused: '提醒已暂停',
    quiet: '这一轮已收住',
  };
  return day + clockTime.format(due) + ' · ' + (stage[agreement.status] || '学习约定');
}

function localInputValue(timestamp) {
  const date = new Date(timestamp);
  const adjusted = new Date(timestamp - date.getTimezoneOffset() * 60_000);
  return adjusted.toISOString().slice(0, 19);
}

function futureInput(id) {
  const field = byId(id);
  const value = new Date(field.value);
  if (!Number.isFinite(value.getTime()) || value.getTime() <= Date.now()) {
    field.setCustomValidity('请选择将来的时间。');
    field.reportValidity();
    return null;
  }
  return value.toISOString();
}

const createForm = byId('create');
const editForm = byId('reschedule');
const replyForm = byId('reply');
const settingsSheet = byId('study-settings-sheet');
const settingsButton = byId('study-settings-open');
enableDialogMotion(settingsSheet);
enableDisclosureMotion(document);
function openSettings(focusTarget) {
  revealPanel(settingsSheet, true);
  settingsButton.setAttribute('aria-expanded', 'true');
  focusTarget.focus();
}
settingsButton.addEventListener('click', () => openSettings(byId('study-settings-close')));
byId('study-wake-record').addEventListener('click', () => {
  byId('journal-panel').open = true;
  openSettings(byId('journal-title'));
});
byId('gap').addEventListener('invalid', (event) => openSettings(event.target));
byId('study-settings-close').addEventListener('click', () => revealPanel(settingsSheet, false));
settingsSheet.addEventListener('close', () => {
  settingsButton.setAttribute('aria-expanded', 'false');
  if (!settingsButton.hidden) settingsButton.focus({ preventScroll: true });
});
settingsSheet.addEventListener('click', (event) => {
  if (event.target !== settingsSheet) return;
  const { left, right, top, bottom } = settingsSheet.getBoundingClientRect();
  if (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  )
    revealPanel(settingsSheet, false);
});
function syncStudySettings(view) {
  settingsButton.hidden = view !== 'study';
  if (settingsButton.hidden && settingsSheet.open) revealPanel(settingsSheet, false);
}
syncStudySettings(document.body.dataset.view);
const draft = byId('draft-name');
let messageSignature = null;
let eventSignature = null;
let refreshing = null;
let changing = false;
let generation = 0;
let noticeType = '';
const writing = byId('writing-text');
let editingId = null;
let baseRevision = 0;
let baseWriting = '';
let latestAgreement = null;
let lastStudyState;
let renderedSnapshot = '';
let exerciseDraft = null;
let exerciseIntent = 0;
const exerciseHint = textNode('p', '');
exerciseHint.className = 'muted';
exerciseHint.hidden = true;
byId('goal').after(exerciseHint);

function detachExercise() {
  if (exerciseDraft && byId('material').value === exerciseDraft.material)
    byId('material').value = '';
  exerciseDraft = null;
  exerciseHint.hidden = true;
}
byId('goal').addEventListener('input', () => {
  if (exerciseDraft?.source) exerciseDraft.goal = byId('goal').value.trim();
  else if (exerciseDraft && byId('goal').value.trim() !== exerciseDraft.goal) detachExercise();
});

async function prepareStudyReview(detail, source) {
  if (!source && (!detail?.notebookId || !detail.sectionId)) return;
  const intent = ++exerciseIntent;
  switchView('study');
  try {
    const state = await request('state');
    if (intent !== exerciseIntent || document.body.dataset.view !== 'study') return;
    render(state);
    if (state.agreement && state.agreement.status !== 'closed') {
      notice(
        '已有学习约定「' +
          state.agreement.goal +
          '」。一次只跟进一个目标；完成该约定后，可以回到本节另约时间。',
        'action',
      );
      return;
    }
    const goal = (
      source ? '复习「' + detail.name + '」' + detail.label : '练习「' + detail.title + '」'
    ).slice(0, 200);
    const material = source ? '' : String(detail.body || '').slice(0, 20000);
    exerciseDraft = source
      ? { source, goal, material }
      : { notebookId: detail.notebookId, sectionId: detail.sectionId, goal, material };
    byId('goal').value = goal;
    byId('material').value = material;
    byId('wake').value = localInputValue(Date.now() + 30 * 60_000);
    exerciseHint.replaceChildren(
      document.createTextNode(
        source ? '已关联课件原文 · ' + detail.label + ' ' : '手机通知将打开本节小测。 ',
      ),
    );
    const clear = textNode('button', '解除关联');
    clear.type = 'button';
    clear.className = 'plain';
    clear.onclick = detachExercise;
    exerciseHint.append(clear);
    exerciseHint.hidden = false;
    notice();
    byId('wake').focus();
  } catch (error) {
    if (intent === exerciseIntent && document.body.dataset.view === 'study')
      notice(error.message, 'action');
  }
}
document.addEventListener('kanshan:remind-section', ({ detail }) => prepareStudyReview(detail));
document.addEventListener('kanshan:remind-source', ({ detail }) =>
  prepareStudyReview(detail, { documentId: detail.documentId, index: detail.index }),
);

byId('study-to-course').onclick = openAgreedMaterial;
function openAgreedMaterial() {
  if (!latestAgreement) return;
  if (latestAgreement.annotation) {
    const { chatId, documentId, unit, annotationId } = latestAgreement.annotation;
    location.hash = new URLSearchParams({
      ...(documentId ? { document: documentId, unit } : { chat: chatId }),
      annotation: annotationId,
    }).toString();
    return;
  }
  if (latestAgreement.source) {
    location.hash = documentHash(latestAgreement.source.documentId, latestAgreement.source.index);
    return;
  }
  if (latestAgreement.exercise) {
    const { notebookId, sectionId } = latestAgreement.exercise;
    document.dispatchEvent(
      new CustomEvent('kanshan:hub-action', { detail: { action: 'quiz', notebookId, sectionId } }),
    );
    return;
  }
  window.dispatchEvent(
    new CustomEvent('kanshan:study-lesson', {
      detail: { topic: latestAgreement.goal, source: latestAgreement.material || '' },
    }),
  );
}
function updateWritingState() {
  const a = latestAgreement;
  if (!a) return;
  const conflict = editingId !== a.id || baseRevision !== (a.writingRevision || 0);
  byId('writing-conflict').hidden = !conflict;
  byId('writing-merge').hidden = editingId !== a.id;
  if (conflict) byId('writing-latest').textContent = a.writing || '最新版本目前为空。';
  const closed = a.status === 'closed';
  const dirty = writing.value !== baseWriting;
  byId('writing-save').disabled = closed || conflict || !dirty || !writing.value.trim();
  byId('writing-status').textContent = closed
    ? '约定已结束'
    : dirty
      ? '尚未保存'
      : a.writing
        ? '已保存'
        : '';
}

function syncWriting(agreement) {
  latestAgreement = agreement;
  byId('writing').hidden = !agreement;
  if (!agreement) return;
  const saved = agreement.writing || '';
  // Polling never replaces a local edit. A matching acknowledgement may safely advance its version.
  if (
    writing.value === baseWriting ||
    (editingId === agreement.id && writing.value.trim() === saved)
  ) {
    baseWriting = saved;
    writing.value = saved;
    editingId = agreement.id;
    baseRevision = agreement.writingRevision || 0;
  }
  updateWritingState();
}

byId('writing-load').addEventListener('click', () => {
  writing.value = baseWriting;
  syncWriting(latestAgreement);
  writing.focus();
});
byId('writing-merge').addEventListener('click', () => {
  baseWriting = latestAgreement.writing || '';
  baseRevision = latestAgreement.writingRevision || 0;
  updateWritingState();
  writing.focus();
});
writing.addEventListener('input', updateWritingState);

function notice(message = '', type = '') {
  noticeType = type;
  for (const id of ['notice', 'study-settings-notice']) {
    byId(id).textContent = message;
    byId(id).hidden = !message;
  }
}

function renderMessages(messages, agreement, lastEvent) {
  const list = byId('messages');
  const recent = messages.slice(-35);
  const latest = recent.findLast((item) => item.role === 'companion');
  const prompts = {
    scheduled: '等到约好的时间，我会来找你。想提前开始也可以。',
    invited: '到我们约好的时间了。先从一个小问题开始吧。',
    engaged: '顺着刚才的思路，再写下一句吧。',
    paused: '先按你的节奏来。想接着学时，我在这里。',
    quiet: '这次就到这里。准备好时，再从手边这一笔接着学。',
    closed: '这一回先到这里。',
  };
  const stage = agreement?.status;
  // A pause, reschedule or saved draft can supersede an older invitation without sending a reply.
  const learnerReply = recent.findLast((item) => item.role === 'student');
  const responding = ['quiet', 'engaged'].includes(stage) && learnerReply?.at === latest?.at;
  const guideIsCurrent =
    latest &&
    (stage === 'invited' ||
      responding ||
      !lastEvent ||
      new Date(latest.at) >= new Date(lastEvent.at));
  const guide = guideIsCurrent ? latest.text : prompts[stage] || '';
  const guidance = byId('study-guidance');
  if (guidance.textContent !== guide) guidance.textContent = guide;
  byId('messages-history').hidden = recent.length === 0;
  const signature = JSON.stringify(recent);
  if (signature === messageSignature) return;
  const stayAtEnd =
    messageSignature === null || list.scrollHeight - list.scrollTop - list.clientHeight < 24;
  messageSignature = signature;
  list.replaceChildren();
  for (const item of recent) {
    const box = document.createElement('div');
    const student = item.role === 'student';
    box.className = 'study-note-entry';
    const author = textNode(
      'small',
      [student ? '你' : '看山', formatTime(item.at)].filter(Boolean).join(' · '),
    );
    author.className = 'study-note-author';
    box.append(author);
    box.append(textNode('p', item.text));
    list.append(box);
  }
  if (stayAtEnd) list.scrollTop = list.scrollHeight;
}

function renderEvents(events) {
  const list = byId('events');
  const recent = events.slice(-12).reverse();
  const signature = JSON.stringify(recent);
  if (signature === eventSignature) return;
  eventSignature = signature;
  list.replaceChildren();
  if (!recent.length) {
    list.append(textNode('li', '备稿、联系和暂停等动作会记在这里。'));
    return;
  }
  for (const item of recent) {
    const row = document.createElement('li');
    row.append(textNode('time', formatTime(item.at)), textNode('span', item.label));
    if (item.wake?.mode === 'model') {
      const inputs = ['学习目标', '约定时间'];
      if (item.wake.memories) inputs.push(item.wake.memories + ' 条相关学习记忆');
      if (item.wake.noteEdits) inputs.push(item.wake.noteEdits + ' 条近期笔记改动');
      row.lastElementChild.append(textNode('small', '判断时参考了' + inputs.join('、')));
    }
    list.append(row);
  }
}

function showReceiptTarget(agreement) {
  const id = new URLSearchParams(location.hash.slice(1)).get('agreement');
  const waiting = agreement === undefined;
  const unavailable = Boolean(id && (agreement?.id !== id || agreement.status === 'closed'));
  byId('study-thread').hidden = unavailable;
  byId('study-archive').hidden = !agreement || unavailable;
  byId('study-receipt-status').hidden = !unavailable;
  if (!unavailable) return;
  const message = waiting ? '正在读取这次约定…' : '这次约定已结束或在当前工作区中找不到。';
  if (byId('receipt-message').textContent !== message)
    byId('receipt-message').textContent = message;
  byId('receipt-current').hidden = waiting;
}

function render(state, force = false) {
  updateStudyDate();
  const agreement = state.agreement;
  lastStudyState = state;
  // Polling must still notice local midnight, a due time and changed receipt links
  // even when the server returns the exact same stored agreement.
  const snapshot =
    JSON.stringify(state) +
    new Date().toDateString() +
    location.hash +
    (agreement ? agreementTime(agreement) : '');
  if (!force && renderedSnapshot === snapshot) return;
  renderedSnapshot = snapshot;
  updateDot(state);
  showReceiptTarget(agreement ?? null);
  const active = Boolean(agreement && agreement.status !== 'closed');
  const telegram = state.channel?.type === 'telegram';
  const webpush = state.channel?.type === 'webpush';
  if (state.reviewMode) showPhoneSettings();
  const channelName = webpush
    ? '已绑定设备的系统通知'
    : telegram
      ? 'Telegram 私聊和本页'
      : '网页收件箱';
  document.body.dataset.stage = active ? 'active' : 'setup';
  for (const id of ['inbox-panel', 'draft-panel', 'journal-panel']) {
    const panel = byId(id);
    if (panel) panel.hidden = !agreement;
  }
  byId('loading').hidden = true;
  byId('status').textContent = agreement
    ? statuses[agreement.status] || '已有学习约定'
    : '尚未约定';
  byId('context').textContent = active ? agreement.goal : '下次想学什么？我帮你记着。';
  byId('channel').textContent = webpush
    ? '设备通知已绑定'
    : telegram
      ? 'Telegram 私聊已配置'
      : '手机提醒未连接';
  byId('channel-help').textContent = webpush
    ? '关页后也可以收到系统通知。点开邀请即可回复。'
    : telegram
      ? '后台在线时会向绑定的私聊发送邀请，你可以直接回复。'
      : '这次提醒只会留在网页里。';
  renderGlance(agreement, state, channelName);
  createForm.hidden = active;
  byId('study-wake-intro').hidden = !state.wakeModelConfigured;
  byId('current').hidden = !active;
  byId('agreement-title').hidden = active;
  byId('study-settings-current').hidden = !active;
  byId('study-settings-create').hidden = active;
  byId('reply-text').disabled = !active;
  replyForm.querySelector('button').disabled = !active;
  if (active) {
    byId('study-to-course').textContent = agreement.annotation
      ? '回到这句旁批 →'
      : agreement.source
        ? '回到课件原文 →'
        : agreement.exercise
          ? '回到本节练习 →'
          : '进入课堂，开始学习 →';
    byId('current-goal').textContent = agreement.goal;
    const wakeDate = new Date(agreement.wakeAt);
    if (Number.isFinite(wakeDate.getTime())) byId('current-time').dateTime = wakeDate.toISOString();
    else byId('current-time').removeAttribute('datetime');
    byId('current-time').textContent = agreementTime(agreement);
    const receipt = wakeReceipt(agreement, state);
    byId('study-wake-record').textContent =
      [formatTime(receipt.at, clockTime), receipt.label].filter(Boolean).join(' · ') + ' ›';
    byId('current-channel').textContent = channelName;
    const tone = agreement.tone === 'firm' ? '拖延时直接一点' : '温和提醒';
    const follow = agreement.maxFollowUps
      ? '未回可在 ' + agreement.followUpMinutes + ' 分钟后再问一次'
      : '只联系一次';
    byId('current-follow').textContent = tone + ' · ' + follow;
    byId('pause').hidden = agreement.status === 'paused';
  } else {
    editForm.hidden = true;
    byId('edit-time').setAttribute('aria-expanded', 'false');
  }
  draft.hidden = !state.draft;
  draft.textContent = state.draft?.title || '';
  byId('draft-body').textContent = state.draft?.body || '约定生效后，准备好的材料会留在这里。';
  byId('draft-time').textContent = formatTime(state.draft?.createdAt);
  syncWriting(agreement);
  renderMessages(state.messages || [], agreement, state.events?.at(-1));
  renderEvents(state.events || []);
}

async function request(route, body) {
  const options =
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        };
  const response = await fetch('/api/companion/' + route, options);
  if (response.status === 401) location.replace('/review.html' + location.hash);
  const state = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(state.error || '请求未完成，请稍后再试。'), {
      status: response.status,
    });
  return state;
}

async function refresh(force = false) {
  if ((refreshing && !force) || changing) return;
  const currentGeneration = ++generation;
  refreshing = currentGeneration;
  try {
    const state = await request('state');
    if (generation !== currentGeneration) return;
    render(state, force || noticeType === 'connection');
    if (noticeType === 'connection') notice();
  } catch {
    if (generation === currentGeneration) {
      notice('暂时连不上工作台，正在重新连接。', 'connection');
      updateDot(null);
      showGlance(
        'offline',
        '学习约定',
        '暂时读不到约定',
        '连接恢复后，这里会显示最新安排。',
        '打开学习约定',
      );
    }
  } finally {
    if (refreshing === currentGeneration) refreshing = null;
  }
}

async function submit(route, body, button) {
  if (changing) return false;
  generation++;
  changing = true;
  button.disabled = true;
  const previous = lastStudyState;
  if (previous?.agreement && (route === 'pause' || route === 'reschedule')) {
    const update =
      route === 'pause' ? { status: 'paused' } : { status: 'scheduled', wakeAt: body.wakeAt };
    render({ ...previous, agreement: { ...previous.agreement, ...update } });
  }
  notice(route === 'reply' ? '同桌正在读你的回复…' : '正在保存…', 'pending');
  try {
    const state = await request(route, body);
    button.disabled = false;
    render(state, true);
    notice();
    return true;
  } catch (error) {
    button.disabled = false;
    if (previous && lastStudyState !== previous) render(previous, true);
    notice(error.message || '未能保存，请重试。', 'action');
    if (error.status === 409) setTimeout(refresh, 0);
    return false;
  } finally {
    changing = false;
  }
}

function toggleFollow() {
  const enabled = byId('follow').checked;
  byId('gap-field').hidden = !enabled;
  byId('gap').disabled = !enabled;
}

byId('wake').value = localInputValue(Date.now() + 30 * 60_000);
const todayLabel = byId('today-label');
if (todayLabel) {
  todayLabel.textContent = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date());
}
for (const id of ['wake', 'new-wake', 'goal', 'reply-text'])
  byId(id).addEventListener('input', (event) => event.target.setCustomValidity(''));
byId('follow').addEventListener('change', toggleFollow);
toggleFollow();

byId('quick').addEventListener('click', () => {
  if (!byId('goal').value.trim()) byId('goal').value = '用一句话写下我想讲清的观点';
  byId('wake').value = localInputValue(Date.now() + 60_000);
  byId('wake').setCustomValidity('');
  byId('goal').setCustomValidity('');
  createForm.requestSubmit();
});

createForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const goal = byId('goal').value.trim();
  if (!goal) {
    byId('goal').setCustomValidity('请写下想推进的事。');
    byId('goal').reportValidity();
    return;
  }
  const wakeAt = futureInput('wake');
  if (!wakeAt) return;
  const submitted = await submit(
    'agreements',
    {
      goal,
      ...(exerciseDraft?.goal === goal
        ? exerciseDraft.source
          ? { source: exerciseDraft.source }
          : {
              exercise: {
                notebookId: exerciseDraft.notebookId,
                sectionId: exerciseDraft.sectionId,
              },
            }
        : {}),
      material: byId('material').value.trim(),
      timeZone: zone,
      wakeAt,
      tone: byId('tone').value,
      maxFollowUps: byId('follow').checked ? 1 : 0,
      followUpMinutes: byId('follow').checked ? Number(byId('gap').value) : 10,
    },
    createForm.querySelector('[type="submit"]'),
  );
  if (submitted && exerciseDraft) {
    detachExercise();
    byId('goal').value = '';
  }
});

byId('edit-time').addEventListener('click', () => {
  editForm.hidden = !editForm.hidden;
  byId('edit-time').setAttribute('aria-expanded', String(!editForm.hidden));
  if (!editForm.hidden) {
    byId('new-wake').value = localInputValue(Date.now() + 30 * 60_000);
    byId('new-wake').setCustomValidity('');
    byId('new-wake').focus();
  }
});

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const wakeAt = futureInput('new-wake');
  if (!wakeAt) return;
  if (await submit('reschedule', { wakeAt }, editForm.querySelector('button'))) {
    editForm.hidden = true;
    byId('edit-time').setAttribute('aria-expanded', 'false');
    byId('edit-time').focus();
  }
});

byId('pause').addEventListener('click', (event) => submit('pause', {}, event.currentTarget));
byId('writing').addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = byId('writing-save');
  if (changing || save.disabled) return;
  writing.readOnly = true;
  try {
    await submit(
      'writing',
      { text: writing.value, agreementId: editingId, writingRevision: baseRevision },
      save,
    );
  } finally {
    writing.readOnly = false;
    updateWritingState();
  }
});
replyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const field = byId('reply-text');
  const text = field.value.trim();
  if (!text) {
    field.setCustomValidity('请写一句话。');
    field.reportValidity();
    return;
  }
  if (await submit('reply', { text }, replyForm.querySelector('button'))) {
    if (field.value.trim() === text) field.value = '';
    byId('messages').scrollTop = byId('messages').scrollHeight;
  }
});

replyForm.querySelector('button').disabled = true;
byId('reply-text').disabled = true;
document.addEventListener('kanshan:agreement-saved', () => refresh(true));
document.addEventListener('kanshan:view-changed', ({ detail }) => {
  syncStudySettings(detail.view);
  if (detail.view === 'study') {
    showReceiptTarget();
    refresh(true);
  }
});
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 2500);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh(true);
});
