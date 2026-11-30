import { setTimeout as delay } from 'node:timers/promises';

const pollSeconds = 25;

export function createTelegramChannel({
  token,
  chatId,
  fetchImpl = fetch,
  onReply,
  readOffset,
  saveOffset,
  onError = () => {},
}) {
  const privateChat = String(chatId ?? '').trim();
  if (
    typeof token !== 'string' ||
    !/^[A-Za-z0-9:_-]+$/.test(token) ||
    !/^[1-9]\d*$/.test(privateChat)
  )
    throw new Error('请配置 Telegram 机器人和已绑定的私聊 ID。');

  let controller;
  let run;

  async function request(method, payload, timeout, parentSignal) {
    const requestController = new AbortController();
    const abort = () => requestController.abort();
    if (parentSignal?.aborted) abort();
    parentSignal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeout);
    try {
      let response, body;
      try {
        response = await fetchImpl('https://api.telegram.org/bot' + token + '/' + method, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: requestController.signal,
        });
        body = await response.json();
      } catch {
        // Network errors can contain the request URL, which includes the bot token.
        throw new Error('Telegram 请求结果未知。');
      }
      if (!response.ok || body?.ok !== true) {
        const error = new Error('Telegram 服务未接受请求。');
        error.telegramStatus = response.status;
        if (Number.isSafeInteger(body?.parameters?.retry_after))
          error.retryAfterMs = Math.min(
            Math.max(0, body.parameters.retry_after * 1000),
            2_147_483_647,
          );
        throw error;
      }
      return body.result;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', abort);
    }
  }

  async function poll(signal) {
    let backoff = 1000;
    while (!signal.aborted) {
      let wait = 0;
      try {
        const stored = (await readOffset()) ?? 0;
        if (!Number.isSafeInteger(stored) || stored < 0) throw new Error('无效的消息位置。');
        let offset = stored;
        const updates = await request(
          'getUpdates',
          {
            offset,
            timeout: pollSeconds,
            allowed_updates: ['message'],
          },
          (pollSeconds + 10) * 1000,
          signal,
        );
        if (!Array.isArray(updates)) throw new Error('无效的 Telegram 批次。');
        for (const update of updates) {
          if (signal.aborted) return;
          if (!Number.isSafeInteger(update?.update_id) || update.update_id < offset) continue;
          const msg = update.message;
          if (
            msg?.chat?.type === 'private' &&
            String(msg.chat.id) === privateChat &&
            !msg.from?.is_bot &&
            typeof msg.text === 'string' &&
            msg.text.trim() &&
            !/^\/start(?:\s|$)/.test(msg.text)
          ) {
            await onReply({ id: 'telegram:' + update.update_id, text: msg.text });
          }
          offset = update.update_id + 1;
          await saveOffset(offset);
        }
        backoff = 1000;
        if (!updates.length) {
          // A successful poll has acknowledged the saved cursor. After a quiet week
          // Telegram may choose a new, lower update ID, so release the old cursor.
          if (offset) await saveOffset(0);
          wait = 100;
        }
      } catch (error) {
        if (signal.aborted) return;
        let reason = 'Telegram 收件暂未完成，稍后重试。';
        if (error?.telegramStatus === 401) reason = 'Telegram 拒绝了机器人凭据。';
        if (error?.telegramStatus === 409)
          reason = 'Telegram 收件冲突，请核对 webhook 和其他轮询实例。';
        try {
          await onError(new Error(reason));
        } catch {
          // A failing observer must not interrupt the pending update's retry.
        }
        wait = Math.max(backoff, error?.retryAfterMs || 0);
        backoff = Math.min(backoff * 2, 30_000);
      }
      if (wait) await delay(wait, undefined, { signal }).catch(() => {});
    }
  }

  return {
    start() {
      if (run) return;
      controller = new AbortController();
      run = poll(controller.signal).finally(() => {
        controller = undefined;
        run = undefined;
      });
    },
    async stop() {
      controller?.abort();
      await run;
    },
    async send(text) {
      if (typeof text !== 'string' || !text.trim() || [...text].length > 4096)
        throw new Error('Telegram 消息长度应在 1 到 4096 个字符之间。');
      const message = await request(
        'sendMessage',
        { chat_id: privateChat, text },
        12_000,
        controller?.signal,
      );
      if (!Number.isSafeInteger(message?.message_id)) throw new Error('Telegram 请求结果未知。');
      return { accepted: true };
    },
  };
}
