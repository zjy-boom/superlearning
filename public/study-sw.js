self.addEventListener('push', (event) => {
  const data = event.data?.json() || {};
  event.waitUntil(
    self.registration.showNotification('看山同桌', {
      body: data.body || '到约定的学习时间了。',
      icon: '/assets/kanshan.png',
      data: { exercise: data.exercise, source: data.source, agreementId: data.agreementId },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL('/companion.html', self.location.origin);
      const exercise = event.notification.data?.exercise;
      const source = event.notification.data?.source;
      const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
      url.hash =
        exercise && uuid.test(exercise.notebookId) && uuid.test(exercise.sectionId)
          ? new URLSearchParams({
              notebook: exercise.notebookId,
              section: exercise.sectionId,
              mode: 'quiz',
            }).toString()
          : source &&
              /^[a-f0-9]{64}$/.test(source.documentId) &&
              Number.isSafeInteger(source.index) &&
              source.index > 0
            ? new URLSearchParams({ document: source.documentId, unit: source.index }).toString()
            : uuid.test(event.notification.data?.agreementId)
              ? new URLSearchParams({ agreement: event.notification.data.agreementId }).toString()
              : 'study';
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const openDesk = pages.find((page) => {
        const current = new URL(page.url);
        return current.origin === url.origin && current.pathname === url.pathname;
      });
      if (openDesk) {
        const opened =
          openDesk.url === url.href
            ? openDesk
            : await openDesk.navigate(url.href).catch(() => null);
        if (opened) return opened.focus();
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});
