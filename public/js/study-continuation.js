async function request(route, body) {
  const response = await fetch(
    '/api/companion/' + route,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' },
  );
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(result.error || '没能保存，可以再试一次。'), {
      status: response.status,
    });
  return result;
}

export function mountReflection(container) {
  const content = document.querySelector('#teaching-reflection-template').content.cloneNode(true);
  const form = content.querySelector('form');
  const status = form.querySelector('[role=status]');
  const input = form.elements.explanation;
  let retry;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || form.elements.save.disabled) return;
    if (retry?.text !== text) retry = { text, requestId: crypto.randomUUID() };
    form.elements.save.disabled = true;
    try {
      const { item } = await request('teaching-reflection', retry);
      retry = null;
      status.textContent =
        item?.text === text
          ? '记下了。下次讲题就照这个来。'
          : '讲法已在别处更新，可到学习记忆查看。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      form.elements.save.disabled = false;
    }
  };
  input.oninput = () => {
    status.textContent = '';
  };
  container.append(content);
}

export function mountContinuation(element, chatId, note, saved) {
  const details = element.querySelector('.continue-tomorrow');
  const form = details.querySelector('form');
  const { wake, stuck, save } = form.elements;
  const status = form.querySelector('[role=status]');
  const result = element.querySelector('.continuation-record');
  const link = result.querySelector('a');
  let replacement = null;
  let requestId = crypto.randomUUID();
  function resetConfirmation() {
    replacement = null;
    save.textContent = '约好时间';
    status.textContent = '';
  }
  form.oninput = () => {
    requestId = crypto.randomUUID();
    resetConfirmation();
  };
  details.ontoggle = () => {
    if (!details.open || wake.value) return;
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(15, 0, 0, 0);
    const two = (n) => String(n).padStart(2, '0');
    wake.value =
      tomorrow.getFullYear() +
      '-' +
      two(tomorrow.getMonth() + 1) +
      '-' +
      two(tomorrow.getDate()) +
      'T15:00';
    stuck.value = note.draft?.trim() || note.turns.at(-1)?.question || '';
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const wakeAt = new Date(wake.value).getTime();
    if (!Number.isFinite(wakeAt) || wakeAt <= Date.now()) {
      status.textContent = '选一个还没到的时间吧。';
      return;
    }
    save.disabled = true;
    try {
      const { agreement } = await request('agreements', {
        requestId,
        annotation: {
          ...(note.documentId
            ? { documentId: note.documentId, unit: note.unit }
            : { chatId, messageIndex: note.messageIndex }),
          start: note.start,
          end: note.end,
          quote: note.quote,
          ...(note.id ? { annotationId: note.id } : {}),
          stuck: stuck.value.trim(),
        },
        wakeAt,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        ...(replacement ? { replace: replacement } : {}),
      });
      note.id = agreement.annotation.annotationId;
      note.continuation = {
        agreementId: agreement.id,
        wakeAt,
        status: agreement.status,
        stuck: agreement.annotation.stuck,
      };
      resetConfirmation();
      requestId = crypto.randomUUID();
      details.open = false;
      render();
      saved();
      document.dispatchEvent(new Event('kanshan:agreement-saved'));
    } catch (error) {
      resetConfirmation();
      status.textContent = error.message;
      if (error.status === 409 && error.message.includes('约定')) {
        try {
          const { agreement } = await request('state');
          if (agreement && agreement.status !== 'closed') {
            replacement = { id: agreement.id, version: agreement.version };
            status.textContent = '已经约了「' + agreement.goal + '」。要换成这句吗？';
            save.textContent = '替换原约定';
          }
        } catch (readError) {
          status.textContent = readError.message;
        }
      }
    } finally {
      save.disabled = false;
    }
  };
  function render() {
    const record = note.continuation;
    result.hidden = !record;
    if (!record) return;
    link.href = '#' + new URLSearchParams({ agreement: record.agreementId });
    link.textContent =
      record.status === 'scheduled'
        ? '约在 ' +
          new Date(record.wakeAt).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '查看学习约定';
    link.hidden = record.status === 'closed';
    result.querySelector('.continuation-stuck').textContent = record.stuck
      ? '当时想问　' + record.stuck
      : '';
    result.querySelector('.continuation-invite').textContent = record.invitation || '';
    result.querySelector('.continuation-reply').textContent = record.firstReply
      ? '你接着写　' + record.firstReply
      : '';
  }
  render();
  return render;
}
