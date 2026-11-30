const panel = document.querySelector('#phone-settings');
const button = document.querySelector('#phone-enable');
const hint = document.querySelector('#phone-hint');
let registration;
let key;
let initialized = false;
let subscribed = false;

async function phoneSettings(body) {
  const response = await fetch(
    '/api/review/phone',
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '设置未完成。');
  return result;
}

export async function showPhoneSettings() {
  if (initialized) return;
  initialized = true;
  panel.hidden = false;
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    hint.textContent =
      '此入口暂不支持系统通知。iPhone 请通过 Safari 添加到主屏幕，从图标重新打开。';
    return;
  }
  try {
    await navigator.serviceWorker.register('/study-sw.js');
    registration = await navigator.serviceWorker.ready;
    const info = await phoneSettings();
    key = info.key;
    const current = await registration.pushManager.getSubscription();
    if (current && Notification.permission === 'granted') {
      const hash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(current.endpoint)),
      );
      subscribed = info.device === [...hash].map((n) => n.toString(16).padStart(2, '0')).join('');
    }
    button.textContent = subscribed ? '关闭本机通知' : '在这台设备接收通知';
    button.hidden = false;
  } catch {
    initialized = false;
    hint.textContent = '通知服务暂时不可用，可稍后重试。';
  }
}

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    if (subscribed) {
      const current = await registration.pushManager.getSubscription();
      await phoneSettings({ subscription: null, endpoint: current?.endpoint });
      await current?.unsubscribe();
      subscribed = false;
      hint.textContent = '本机通知已关闭。';
    } else {
      const granted = await Notification.requestPermission();
      if (granted !== 'granted')
        throw new Error('当前没有通知权限。可在设备设置里允许看山同桌发送通知。');
      const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
      const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
      const sub =
        (await registration.pushManager.getSubscription()) ||
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: bytes,
        }));
      await phoneSettings({ subscription: sub.toJSON() });
      subscribed = true;
      hint.textContent = '已登记这台设备。现在可以约一分钟，再锁屏等邀请。';
    }
  } catch (error) {
    hint.textContent = error.message || '未能连接通知。';
  } finally {
    button.disabled = false;
    button.textContent = subscribed ? '关闭本机通知' : '在这台设备接收通知';
  }
});
