self.addEventListener('push', (event) => {
  const data = event.data?.json() || {};
  event.waitUntil(
    self.registration.showNotification('看山同桌', {
      body: data.body || '到约定的学习时间了。',
      icon: '/assets/kanshan.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL('/companion.html#study', self.location.origin).href;
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const openDesk = pages.find((page) => page.url.split('#')[0] === url.split('#')[0]);
      if (openDesk) {
        openDesk.postMessage({ openStudy: true });
        return openDesk.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});
