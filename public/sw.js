// Shows push notifications (e.g. "New signup") and opens the right page when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(data.title || '$100M Minds', {
    body: data.body || '',
    icon: '/brand/icon-192.png',
    badge: '/brand/favicon.png',
    tag: data.tag || undefined,
    data: { url: data.url || '/admin' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/admin', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const win of windows) {
      if (win.url === url && 'focus' in win) return win.focus();
    }
    return self.clients.openWindow(url);
  })());
});
