const phaseLabels = {
  sending: '正在发送',
  accepted: '看山收到消息了',
  reading: '正在读你的材料',
  thinking: '正在深度思考',
  composing: '正在组织回答',
  continuing: '正在接着写',
  recovering: '正在找回这条回复',
};

export function phaseLabel(stage) {
  return phaseLabels[stage] || phaseLabels.accepted;
}

export function thinkingDetails(thinking) {
  if (!thinking || typeof thinking.text !== 'string' || !thinking.text.trim()) return null;
  const details = document.createElement('details');
  details.className = 'chat-thinking-details';
  const summary = document.createElement('summary');
  summary.textContent = '思考过程';
  if (Number.isFinite(thinking.elapsedMs) && thinking.elapsedMs >= 0) {
    const timing = document.createElement('small');
    timing.className = 'thinking-time';
    const elapsed =
      thinking.elapsedMs < 1000 ? '不足 1 秒' : Math.round(thinking.elapsedMs / 1000) + ' 秒';
    timing.textContent = '模型用时 ' + elapsed;
    summary.append(timing);
  }
  const text = document.createElement('div');
  text.className = 'thinking-text';
  text.textContent = thinking.text;
  details.append(summary, text);
  if (thinking.truncated) {
    const note = document.createElement('small');
    note.textContent = '思考记录较长，仅保留部分内容。';
    details.append(note);
  }
  return details;
}

export function pendingReply(turn, onRetry) {
  const row = document.createElement('div');
  row.className = 'turn assistant';
  if (turn.error) {
    row.textContent = turn.error;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'chat-retry';
    retry.textContent = '重新发送';
    retry.onclick = onRetry;
    row.append(retry);
    return row;
  }
  row.id = 'chat-pending';
  row.classList.add('chat-feedback');
  row.setAttribute('role', 'status');
  const mark = document.createElement('img');
  mark.src = '/assets/mark.svg';
  mark.alt = '';
  const label = document.createElement('span');
  label.dataset.phase = '';
  label.textContent = phaseLabel(turn.stage);
  const ink = document.createElement('span');
  ink.className = 'chat-ink';
  ink.setAttribute('aria-hidden', 'true');
  ink.append(...Array.from({ length: 3 }, () => document.createElement('i')));
  row.append(mark, label, ink);
  return row;
}

// Keep the parsed structure intact as the validated text appears.
export function revealReply(body) {
  if (document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const parts = [];
  let length = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.length) continue;
    parts.push({ node, text: node.data, start: length });
    length += node.length;
    node.data = '';
  }
  if (!length) return;
  const start = performance.now();
  const duration = Math.min(1050, Math.max(220, length * 4));
  let cursor = 0;
  function paint(now) {
    if (!body.isConnected) return;
    const fraction = document.hidden ? 1 : Math.min(1, (now - start) / duration);
    const visible = Math.ceil(length * fraction);
    while (cursor < parts.length && parts[cursor].start < visible) {
      const part = parts[cursor];
      part.node.data = part.text.slice(0, visible - part.start);
      if (part.node.length < part.text.length) break;
      cursor++;
    }
    if (cursor < parts.length) requestAnimationFrame(paint);
  }
  requestAnimationFrame(paint);
}

export async function sendChat(body, onStatus) {
  const response = await fetch('/api/companion/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}));
    throw Error(failure.error || '消息未送达，请重新发送。');
  }
  if (!response.headers.get('Content-Type')?.includes('application/x-ndjson'))
    return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      if (done && buffer.trim()) lines.push(buffer);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event.type === 'status') onStatus(event.stage);
        if (event.type === 'error') throw Error(event.error || '回复未能完成。');
        if (event.type === 'done' && event.thread?.id && Array.isArray(event.thread.messages))
          return event.thread;
      }
      if (done) throw Error('回复连接中断。可以重新发送这条消息。');
    }
  } finally {
    reader.releaseLock();
  }
}
