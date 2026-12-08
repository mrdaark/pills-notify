self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* neutral fallback */ }
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : '';
  const route = `/#/today${date ? `?date=${date}` : ''}`;
  const tag = typeof data.tag === 'string' && /^[a-z0-9:-]{1,60}$/.test(data.tag) ? data.tag : 'intake';
  event.waitUntil(self.registration.showNotification('Таблеточки', {
    body: data.test === true ? 'Проверка уведомлений.' : 'Открой расписание приёма.',
    icon: '/icons/tabletochki-192.png', tag, data: {route}
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const route = event.notification.data?.route;
  const path = typeof route === 'string' && /^\/#\/today(?:\?date=\d{4}-\d{2}-\d{2})?$/.test(route) ? route : '/#/today';
  event.waitUntil((async () => {
    const url = new URL(path, self.location.origin).href;
    const windows = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try {
        const navigated = await client.navigate(url);
        if (navigated) return await navigated.focus();
      } catch { /* try a fresh app window */ }
    }
    return self.clients.openWindow(url);
  })());
});
