self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

const actionToken = /^[A-Za-z0-9_-]{43}$/u;
const icon = '/icons/tabletochki-192.png';

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* neutral fallback */ }
  if (!data || typeof data !== 'object') data = {};
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : '';
  const route = `/#/today${date ? `?date=${date}` : ''}`;
  const tag = typeof data.tag === 'string' && /^[a-z0-9:-]{1,60}$/.test(data.tag) ? data.tag : 'intake';
  const dose = data.dose;
  const detailed = data.test !== true && dose && typeof dose.name === 'string' && dose.name.length > 0
    && typeof dose.instructions === 'string' && typeof dose.time === 'string' && /^\d{2}:\d{2}$/u.test(dose.time);
  const canTake = detailed && typeof dose.token === 'string' && actionToken.test(dose.token);
  const demo = data.test === true && data.demoAction === true;
  const options = detailed ? {
    body: `${dose.time} · ${dose.instructions}`,
    ...(canTake ? {actions: [{action: 'take', title: dose.injection ? 'Введено' : 'Принял'}]} : {}),
    data: canTake ? {route, token: dose.token} : {route},
  } : demo ? {
    body: 'Проверка кнопки. Ничего принимать не нужно.',
    actions: [{action: 'demo-take', title: 'Принял'}],
    data: {route, demo: true},
  } : {
    body: data.test === true ? 'Проверка уведомлений.' : 'Открой расписание приёма.',
    data: {route},
  };
  event.waitUntil(self.registration.showNotification(detailed ? dose.name : demo ? 'Тестовый приём' : 'Таблеточки', {icon, tag, ...options}));
});

self.addEventListener('notificationclick', event => {
  const {notification} = event;
  const route = notification.data?.route;
  const path = typeof route === 'string' && /^\/#\/today(?:\?date=\d{4}-\d{2}-\d{2})?$/.test(route) ? route : '/#/today';
  event.waitUntil((async () => {
    if (event.action === 'demo-take' && notification.data?.demo === true) {
      notification.close();
      await self.registration.showNotification('Таблеточки', {
        body: 'Кнопка работает. Расписание не изменилось.', icon, tag: notification.tag, silent: true, data: {route: path},
      });
      return;
    }
    const token = notification.data?.token;
    if (event.action === 'take' && typeof token === 'string' && actionToken.test(token)) {
      let confirmed = false;
      try {
        const response = await fetch('/api/push/action/take', {
          method: 'POST', mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
          headers: {'Content-Type': 'application/json'}, body: JSON.stringify({token}),
          signal: AbortSignal.timeout(8000),
        });
        confirmed = response.status === 204;
      } catch { /* No offline mark, and a lost response does not imply failure. */ }
      notification.close();
      if (confirmed) {
        const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
        for (const client of windows) client.postMessage({type: 'dose-marked'});
      } else {
        await self.registration.showNotification('Таблеточки', {
          body: 'Отметка не подтверждена. Открой расписание и проверь её.',
          icon, tag: notification.tag, data: {route: path},
        });
      }
      return;
    }
    notification.close();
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
