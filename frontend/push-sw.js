/**
 * Service Worker dedicado exclusivamente a notificaciones Push de Señas Osorno.
 * No intercepta solicitudes fetch ni administra caché PWA; únicamente recibe
 * avisos Web Push (al asignar, 1 semana antes, 1 día antes y 1 hora antes)
 * y abre la sección correspondiente al tocar la notificación.
 */

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', () => {
    self.skipWaiting();
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim().catch(() => {}));
  });

  self.addEventListener('push', (event) => {
    let payload = {};
    try {
      payload = event.data ? event.data.json() : {};
    } catch {
      const text = event.data ? event.data.text() : '';
      payload = { title: 'Señas Osorno', body: text || 'Tienes una actualización en tus asignaciones.' };
    }

    const title = String(payload.title || 'Señas Osorno');
    const body = String(payload.body || 'Revisa tus próximas asignaciones.');
    const route = String(payload.route || 'predicacion:reuniones');
    const targetUrl = String(
      payload.url ||
        (route === 'predicacion:reuniones'
          ? './#predicacion?section=reuniones'
          : './#predicacion')
    );

    const options = {
      body,
      icon: './assets/icon-192.png',
      badge: './assets/badge-96.png',
      tag: String(payload.tag || `senas-osorno-${Date.now()}`),
      renotify: true,
      vibrate: [160, 80, 160],
      data: {
        url: targetUrl,
        route,
        sourceType: String(payload.sourceType || ''),
        sourceId: String(payload.sourceId || ''),
        momento: String(payload.momento || ''),
      },
    };

    event.waitUntil(self.registration.showNotification(title, options));
  });

  self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const data = event.notification?.data || {};
    const targetUrl = data.url || './#predicacion';

    event.waitUntil(
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            if (client.url && client.url.startsWith(self.location.origin)) {
              try {
                client.postMessage({
                  type: 'SENAS_NOTIFICATION_CLICK',
                  route: data.route || 'predicacion',
                  sourceType: data.sourceType || '',
                  sourceId: data.sourceId || '',
                  url: targetUrl,
                });
              } catch {
                // Ignorar error de mensajería
              }
              if ('focus' in client) {
                return client.focus();
              }
            }
          }
          if (self.clients.openWindow) {
            return self.clients.openWindow(targetUrl);
          }
          return undefined;
        })
        .catch(() => {})
    );
  });
}
