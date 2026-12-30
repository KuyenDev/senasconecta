/**
 * Sistema de notificaciones de asignaciones (Señas Osorno):
 * - 4 momentos automáticos por asignación: al ingresarse, 1 semana antes (si aplica),
 *   el día antes y 1 hora antes.
 * - Web Push real en segundo plano (Android APK/TWA, Chrome, Edge, Firefox, Safari)
 *   mediante ./push-sw.js (sin caché PWA) + VAPID + cifrado RFC 8291.
 * - Respaldo de notificación nativa de escritorio (Notification API) y bandeja interna
 *   en D1 para cualquier dispositivo (Windows .exe, Linux Flatpak, navegador).
 */

import { getUiMode, renderVisualScheduleStrip } from './accessibility.js';
import {
  detectClientPlatform,
  isIpadDevice,
  isRunningInsideInstalledApp,
  openIosInstallModal,
} from './appDownloads.js';
import {
  fetchUserNotifications,
  fetchVapidPublicKey,
  isCloudBackendEnabled,
  markUserNotificationsRead,
  sendTestPushNotification,
  subscribePushDevice,
  unsubscribePushDevice,
} from './cloudApi.js';
import { closeModal, openModal, showToast } from './components.js';
import { icon } from './icons.js';
import { state } from './state.js';
import { clearNode, el } from './utils.js';

const OPTIN_DISMISSED_KEY = 'senas_osorno_notif_optin_dismissed_v1';
const SEEN_LOCAL_IDS_KEY = 'senas_osorno_notif_seen_ids_v1';
const PUSH_SW_PATH = './push-sw.js';
const POLL_INTERVAL_MS = 4 * 60 * 1000; // 4 minutos mientras la app está abierta
const PERMISSION_TIMEOUT_MS = 12000;
const SW_ACTIVATE_TIMEOUT_MS = 10000;
const PUSH_SUB_TIMEOUT_MS = 14000;
const API_STEP_TIMEOUT_MS = 12000;

function withTimeout(promise, ms, timeoutMessage) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(timeoutMessage || 'La operación tardó demasiado en responder.');
      err.code = 'TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timerId !== null) clearTimeout(timerId);
    }),
    timeoutPromise,
  ]);
}

function requestNotificationPermissionCompat() {
  return new Promise((resolve, reject) => {
    try {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const ret = window.Notification.requestPermission((cbResult) => done(cbResult));
      if (ret && typeof ret.then === 'function') {
        ret.then(done, (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      }
    } catch (err) {
      reject(err);
    }
  });
}

function waitForServiceWorkerActive(reg, timeoutMs = SW_ACTIVATE_TIMEOUT_MS) {
  if (!reg) return Promise.resolve(null);
  if (reg.active && reg.active.state === 'activated') return Promise.resolve(reg);
  if (reg.active && reg.active.state === 'activating') {
    const sw = reg.active;
    return withTimeout(
      new Promise((resolve) => {
        const onChange = () => {
          if (sw.state === 'activated' || sw.state === 'redundant') {
            sw.removeEventListener('statechange', onChange);
            resolve(reg);
          }
        };
        sw.addEventListener('statechange', onChange);
        if (sw.state === 'activated') {
          sw.removeEventListener('statechange', onChange);
          resolve(reg);
        }
      }),
      timeoutMs,
      'El servicio de notificaciones tardó demasiado en activarse.'
    );
  }
  const pending = reg.installing || reg.waiting;
  if (!pending) return Promise.resolve(reg);
  return withTimeout(
    new Promise((resolve, reject) => {
      const onChange = () => {
        if (pending.state === 'activated' || reg.active) {
          pending.removeEventListener('statechange', onChange);
          resolve(reg);
        } else if (pending.state === 'redundant') {
          pending.removeEventListener('statechange', onChange);
          reject(new Error('El servicio de notificaciones no pudo activarse en este navegador.'));
        }
      };
      pending.addEventListener('statechange', onChange);
      if (pending.state === 'activated' || reg.active) {
        pending.removeEventListener('statechange', onChange);
        resolve(reg);
      }
    }),
    timeoutMs,
    'El servicio de notificaciones tardó demasiado en activarse.'
  );
}

const MOMENTO_META = {
  assigned: {
    label: 'Nueva asignación',
    shortLabel: 'Al asignar',
    badgeClass: 'badge-info',
    iconName: 'bell',
    symbol: '!',
  },
  week_before: {
    label: 'En 1 semana',
    shortLabel: '1 semana',
    badgeClass: 'badge-neutral',
    iconName: 'calendar',
    symbol: '7D',
  },
  day_before: {
    label: 'Mañana',
    shortLabel: '1 día',
    badgeClass: 'badge-warning',
    iconName: 'calendar',
    symbol: '1D',
  },
  hour_before: {
    label: 'En 1 hora',
    shortLabel: '1 hora',
    badgeClass: 'badge-success',
    iconName: 'clock',
    symbol: '1H',
  },
  test: {
    label: 'Prueba',
    shortLabel: 'Prueba',
    badgeClass: 'badge-success',
    iconName: 'checkCircle',
    symbol: '✓',
  },
};

const listeners = new Set();
let pollTimer = null;
let focusBound = false;
let swMessageBound = false;
let lastPollAt = 0;
let lastSwUpdateCheckAt = 0;
let syncPushInFlight = false;
const SW_UPDATE_THROTTLE_MS = 10 * 60 * 1000;

const notifState = {
  items: [],
  unreadCount: 0,
  subscriptionCount: 0,
  vapidPublicKey: '',
  deviceSubscribed: false,
  permission: 'default',
  loading: false,
  initialized: false,
};

function emitChange() {
  const snap = getNotificationsSnapshot();
  for (const fn of Array.from(listeners)) {
    try {
      fn(snap);
    } catch {
      // Ignorar errores de suscriptores
    }
  }
}

export function getNotificationsSnapshot() {
  return {
    ...notifState,
    items: [...notifState.items],
  };
}

export function subscribeNotificationsState(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function hasPersonalCloudAccount() {
  return Boolean(
    isCloudBackendEnabled() &&
      state.auth?.token &&
      state.auth?.user?.id &&
      !state.auth?.isGuest
  );
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const out = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    out[i] = rawData.charCodeAt(i);
  }
  return out;
}

function detectDeviceLabel() {
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/SenasOsornoDesktop/i.test(ua) && /Windows/i.test(ua)) return 'App Windows';
  if (/SenasOsornoDesktop/i.test(ua)) return 'App Linux';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Navegador';
}

export function getPushSupportInfo() {
  const hasWindow = typeof window !== 'undefined';
  const hasNotification = hasWindow && 'Notification' in window;
  const hasServiceWorker = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const hasPushManager = hasWindow && 'PushManager' in window;
  const isSecure =
    hasWindow &&
    (window.isSecureContext ||
      window.location?.protocol === 'https:' ||
      window.location?.hostname === 'localhost' ||
      window.location?.hostname === '127.0.0.1');
  const permission = hasNotification ? window.Notification.permission : 'unsupported';
  return {
    hasNotification,
    hasServiceWorker,
    hasPushManager,
    canWebPush: Boolean(hasNotification && hasServiceWorker && hasPushManager && isSecure),
    canLocalNotify: Boolean(hasNotification && isSecure),
    permission,
  };
}

async function getPushServiceWorkerRegistration({ registerIfMissing = false } = {}) {
  const info = getPushSupportInfo();
  if (!info.canWebPush) return null;

  const regs = await withTimeout(
    navigator.serviceWorker.getRegistrations(),
    6000,
    'No se pudo consultar el servicio de notificaciones del navegador.'
  ).catch(() => []);
  const existing = regs.find((r) => {
    const scriptUrl = r.active?.scriptURL || r.waiting?.scriptURL || r.installing?.scriptURL || '';
    return /\/push-sw\.js(?:\?.*)?$/i.test(scriptUrl);
  });
  if (existing) {
    const now = Date.now();
    if (now - lastSwUpdateCheckAt > SW_UPDATE_THROTTLE_MS) {
      lastSwUpdateCheckAt = now;
      existing.update().catch(() => {});
    }
    if (existing.active) return existing;
    if (registerIfMissing) {
      try {
        await waitForServiceWorkerActive(existing, SW_ACTIVATE_TIMEOUT_MS);
        if (existing.active) return existing;
      } catch {
        // Re-registrar limpiamente si quedó atascado en installing/waiting
        await existing.unregister().catch(() => {});
      }
    } else {
      return existing;
    }
  }
  if (!registerIfMissing) return null;
  const reg = await withTimeout(
    navigator.serviceWorker.register(PUSH_SW_PATH, { scope: './', updateViaCache: 'none' }),
    SW_ACTIVATE_TIMEOUT_MS,
    'No se pudo registrar el servicio de notificaciones (push-sw.js).'
  );
  await waitForServiceWorkerActive(reg, SW_ACTIVATE_TIMEOUT_MS);
  return reg;
}

export async function getLocalPushSubscription() {
  try {
    const reg = await getPushServiceWorkerRegistration({ registerIfMissing: false });
    if (!reg || !reg.pushManager) return null;
    return await withTimeout(reg.pushManager.getSubscription(), 5000, 'Timeout leyendo suscripción local.');
  } catch {
    return null;
  }
}

function loadSeenLocalIds() {
  try {
    const raw = localStorage.getItem(SEEN_LOCAL_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.map(Number).filter(Boolean) : []);
  } catch {
    return new Set();
  }
}

function saveSeenLocalIds(set) {
  try {
    const list = Array.from(set).slice(-120);
    localStorage.setItem(SEEN_LOCAL_IDS_KEY, JSON.stringify(list));
  } catch {
    // Ignorar cuota de almacenamiento
  }
}

function maybeNotifyLocallyForNewUnread(items, hadPreviousSnapshot) {
  const info = getPushSupportInfo();
  const seen = loadSeenLocalIds();
  const unread = (items || []).filter((it) => !it.leida);

  // En la primera carga del dispositivo, registrar existentes para no inundar con historial
  if (!hadPreviousSnapshot && seen.size === 0) {
    for (const it of items || []) seen.add(Number(it.id));
    saveSeenLocalIds(seen);
    return;
  }

  const fresh = unread.filter((it) => !seen.has(Number(it.id)));
  if (!fresh.length) return;

  for (const it of items || []) seen.add(Number(it.id));
  saveSeenLocalIds(seen);

  // Si este dispositivo NO usa Web Push (p. ej. Windows .exe / Linux Flatpak), disparar Notification API nativa
  const latest = fresh[0];
  if (!notifState.deviceSubscribed && info.canLocalNotify && info.permission === 'granted') {
    try {
      const n = new window.Notification(latest.titulo || 'Señas Osorno', {
        body: latest.cuerpo || '',
        icon: './assets/icon-192.png',
        badge: './assets/badge-96.png',
        tag: `so-local-${latest.id}`,
      });
      n.onclick = () => {
        try {
          window.focus();
          navigateFromNotificationItem(latest);
        } catch {}
      };
    } catch {
      // Algunos webviews restringen new Notification directamente
    }
  } else if (hadPreviousSnapshot) {
    // Aviso discreto en pantalla si llega una asignación mientras está usando la app
    showToast(`${latest.titulo}: ${latest.cuerpo}`, 'info', 5200);
  }
}

let activeNavigateFn = null;

function navigateFromNotificationItem(item) {
  const isReunion = item?.route === 'predicacion:reuniones' || item?.source_type === 'reunion';
  state.predicacionPreset = { section: isReunion ? 'reuniones' : 'predicacion' };
  if (typeof activeNavigateFn === 'function') {
    activeNavigateFn('predicacion', true);
  } else if (typeof window !== 'undefined') {
    window.location.hash = '#predicacion';
  }
}

export async function refreshNotificationsInbox({ silent = true } = {}) {
  const info = getPushSupportInfo();
  notifState.permission = info.permission;

  if (!hasPersonalCloudAccount()) {
    notifState.items = [];
    notifState.unreadCount = 0;
    notifState.subscriptionCount = 0;
    notifState.deviceSubscribed = false;
    notifState.initialized = false;
    emitChange();
    return getNotificationsSnapshot();
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return getNotificationsSnapshot();
  }

  const hadPrevious = notifState.initialized;
  notifState.loading = true;
  if (!silent) emitChange();

  try {
    const [res, localSub] = await Promise.all([
      fetchUserNotifications(state.auth.token),
      getLocalPushSubscription(),
    ]);
    notifState.items = res.items || [];
    notifState.unreadCount = Number(res.unreadCount || 0);
    notifState.subscriptionCount = Number(res.subscriptionCount || 0);
    if (res.vapidPublicKey) notifState.vapidPublicKey = res.vapidPublicKey;
    const subscribedNow = Boolean(localSub && info.permission === 'granted');
    if (subscribedNow || !syncPushInFlight) {
      notifState.deviceSubscribed = subscribedNow;
    }
    if (subscribedNow) {
      try {
        localStorage.setItem(OPTIN_DISMISSED_KEY, '1');
      } catch {}
    }
    notifState.initialized = true;
    lastPollAt = Date.now();

    maybeNotifyLocallyForNewUnread(notifState.items, hadPrevious);
  } catch (err) {
    if (!silent) {
      showToast(err.message || 'No se pudieron cargar las notificaciones.', 'error');
    }
  } finally {
    notifState.loading = false;
    emitChange();
  }
  return getNotificationsSnapshot();
}

export async function syncPushSubscriptionIfGranted() {
  if (!hasPersonalCloudAccount()) return false;
  const info = getPushSupportInfo();
  notifState.permission = info.permission;
  if (!info.canWebPush || info.permission !== 'granted') return false;

  syncPushInFlight = true;
  try {
    const reg = await getPushServiceWorkerRegistration({ registerIfMissing: true });
    if (!reg || !reg.pushManager) return false;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const publicKey = notifState.vapidPublicKey || (await fetchVapidPublicKey(state.auth.token));
      if (!publicKey) return false;
      notifState.vapidPublicKey = publicKey;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const subJson = typeof sub.toJSON === 'function' ? sub.toJSON() : null;
    if (!subJson?.endpoint || !subJson?.keys?.p256dh || !subJson?.keys?.auth) return false;
    const res = await subscribePushDevice({
      token: state.auth.token,
      subscription: subJson,
      deviceLabel: detectDeviceLabel(),
    });
    notifState.deviceSubscribed = true;
    notifState.subscriptionCount = Number(res?.subscriptionCount || notifState.subscriptionCount || 1);
    try {
      localStorage.setItem(OPTIN_DISMISSED_KEY, '1');
    } catch {}
    emitChange();
    return true;
  } catch {
    return false;
  } finally {
    syncPushInFlight = false;
  }
}

export async function enablePushNotifications({ onStage } = {}) {
  const reportStage = (label) => {
    if (typeof onStage === 'function') {
      try {
        onStage(label);
      } catch {}
    }
  };

  if (!hasPersonalCloudAccount()) {
    throw new Error('Inicia sesión con tu cuenta personal para activar notificaciones.');
  }
  const info = getPushSupportInfo();
  if (!info.canLocalNotify) {
    throw new Error('Este navegador no admite notificaciones del sistema. Igual podrás ver tus avisos aquí en la campana.');
  }

  let permission = window.Notification.permission;
  if (permission === 'default') {
    reportStage('Pidiendo permiso…');
    try {
      permission = await withTimeout(
        requestNotificationPermissionCompat(),
        PERMISSION_TIMEOUT_MS,
        'PERMISSION_TIMEOUT'
      );
    } catch (err) {
      if (err?.message === 'PERMISSION_TIMEOUT' || err?.code === 'TIMEOUT') {
        const isAndroid = /Android/i.test(String(navigator?.userAgent || ''));
        throw new Error(
          isAndroid
            ? 'El teléfono no mostró el cuadro de permiso. En Android ve a Ajustes → Aplicaciones → Señas Osorno → Notificaciones (actívalas) o actualiza la app .apk, y vuelve a tocar Activar.'
            : 'El navegador no respondió al permiso de notificaciones. Actívalas en los permisos del sitio y vuelve a intentar.'
        );
      }
      throw err;
    }
  }
  notifState.permission = permission;
  emitChange();

  if (permission !== 'granted') {
    throw new Error(
      'Las notificaciones están bloqueadas. Actívalas en Ajustes del navegador o de la app Señas Osorno y vuelve a intentarlo.'
    );
  }

  try {
    localStorage.setItem(OPTIN_DISMISSED_KEY, '1');
  } catch {}

  if (!info.canWebPush) {
    // Dispositivo con Notification API pero sin PushManager (ej. app de escritorio WebKit/WebView)
    emitChange();
    return { mode: 'local', subscribed: false };
  }

  reportStage('Conectando…');
  const publicKey =
    notifState.vapidPublicKey ||
    (await withTimeout(
      fetchVapidPublicKey(state.auth.token),
      API_STEP_TIMEOUT_MS,
      'El servidor tardó demasiado en responder al preparar notificaciones.'
    ));
  if (!publicKey) {
    throw new Error('El servidor no entregó la clave pública de notificaciones.');
  }
  notifState.vapidPublicKey = publicKey;

  reportStage('Preparando servicio…');
  let reg = null;
  try {
    reg = await getPushServiceWorkerRegistration({ registerIfMissing: true });
  } catch {
    // Si el Service Worker no logra activarse en este teléfono, mantenemos avisos locales al abrir la app
    emitChange();
    return {
      mode: 'local',
      subscribed: false,
      fallbackReason: 'El servicio en segundo plano no respondió; recibirás avisos al abrir la app y en la campana.',
    };
  }
  if (!reg || !reg.pushManager) {
    return { mode: 'local', subscribed: false };
  }

  reportStage('Suscribiendo teléfono…');
  let sub = await withTimeout(
    reg.pushManager.getSubscription(),
    6000,
    'Timeout al revisar suscripción push.'
  ).catch(() => null);

  if (!sub) {
    try {
      sub = await withTimeout(
        reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }),
        PUSH_SUB_TIMEOUT_MS,
        'PUSH_SUBSCRIBE_TIMEOUT'
      );
    } catch (subErr) {
      // Caso típico en teléfonos sin servicios push de Google (HMS/Huawei), VPN/DNS bloqueando FCM o ahorro extremo
      const isTimeout = subErr?.message === 'PUSH_SUBSCRIBE_TIMEOUT' || subErr?.code === 'TIMEOUT';
      emitChange();
      return {
        mode: 'local',
        subscribed: false,
        fallbackReason: isTimeout
          ? 'Tu teléfono bloqueó el servicio push en segundo plano (servicios de Google/batería). Quedaron activos los avisos al abrir la app y en la campana.'
          : 'No fue posible registrar push en segundo plano en este teléfono; quedaron activos los avisos al abrir la app y en la campana.',
      };
    }
  }

  const subJson = typeof sub.toJSON === 'function' ? sub.toJSON() : null;
  if (!subJson?.endpoint || !subJson?.keys?.p256dh || !subJson?.keys?.auth) {
    throw new Error('No se pudieron obtener las claves de suscripción push del dispositivo.');
  }

  reportStage('Guardando…');
  const res = await withTimeout(
    subscribePushDevice({
      token: state.auth.token,
      subscription: subJson,
      deviceLabel: detectDeviceLabel(),
    }),
    API_STEP_TIMEOUT_MS,
    'No se pudo guardar la suscripción en el servidor. Revisa tu conexión e intenta de nuevo.'
  );
  notifState.deviceSubscribed = true;
  notifState.subscriptionCount = Number(res?.subscriptionCount || 1);
  emitChange();
  return { mode: 'push', subscribed: true, subscriptionCount: notifState.subscriptionCount };
}

export async function disablePushNotifications() {
  const sub = await getLocalPushSubscription();
  const endpoint = sub?.endpoint || '';
  if (sub) {
    await sub.unsubscribe().catch(() => {});
  }
  if (hasPersonalCloudAccount() && endpoint) {
    const res = await unsubscribePushDevice({ token: state.auth.token, endpoint }).catch(() => null);
    if (res) notifState.subscriptionCount = Number(res.subscriptionCount || 0);
  }
  notifState.deviceSubscribed = false;
  emitChange();
  return true;
}

export async function unsubscribePushOnLogout(tokenOverride = '') {
  try {
    const sub = await getLocalPushSubscription();
    const endpoint = sub?.endpoint || '';
    const tok = tokenOverride || state.auth?.token || '';
    if (endpoint && tok && isCloudBackendEnabled()) {
      await unsubscribePushDevice({ token: tok, endpoint }).catch(() => {});
    }
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    // Ignorar al cerrar sesión
  } finally {
    notifState.items = [];
    notifState.unreadCount = 0;
    notifState.subscriptionCount = 0;
    notifState.deviceSubscribed = false;
    notifState.initialized = false;
    emitChange();
  }
}

export function stopNotificationsPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export function startNotificationsPolling({ navigateTo } = {}) {
  if (typeof navigateTo === 'function') {
    activeNavigateFn = navigateTo;
  }
  stopNotificationsPolling();

  if (!swMessageBound && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    swMessageBound = true;
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'SENAS_NOTIFICATION_CLICK') {
        navigateFromNotificationItem({
          route: msg.route,
          source_type: msg.sourceType,
          source_id: msg.sourceId,
        });
      }
    });
  }

  if (!focusBound && typeof window !== 'undefined' && typeof document !== 'undefined') {
    focusBound = true;
    const onResume = () => {
      if (document.visibilityState === 'hidden') return;
      if (!hasPersonalCloudAccount()) return;
      if (Date.now() - lastPollAt < 45000) return;
      refreshNotificationsInbox({ silent: true }).catch(() => {});
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', onResume);
  }

  if (!hasPersonalCloudAccount()) {
    notifState.items = [];
    notifState.unreadCount = 0;
    notifState.deviceSubscribed = false;
    notifState.initialized = false;
    emitChange();
    return;
  }

  // Sincronizar suscripción si el permiso ya fue concedido y cargar bandeja
  syncPushSubscriptionIfGranted().catch(() => {});
  refreshNotificationsInbox({ silent: true }).catch(() => {});

  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!hasPersonalCloudAccount()) return;
    refreshNotificationsInbox({ silent: true }).catch(() => {});
  }, POLL_INTERVAL_MS);
}

function formatRelativeTimeEs(iso) {
  const ts = Date.parse(iso || '');
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.round((Date.now() - ts) / 60000);
  if (diffMin < 1) return 'Ahora';
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHrs = Math.round(diffMin / 60);
  if (diffHrs < 24) return `Hace ${diffHrs} h`;
  const diffDays = Math.round(diffHrs / 24);
  if (diffDays === 1) return 'Ayer';
  if (diffDays < 14) return `Hace ${diffDays} días`;
  return String(iso || '').slice(0, 10);
}

// ============================================================================
// Tarjeta reutilizable de estado/activación (para Modal, Mi cuenta e Inicio)
// ============================================================================

export function createNotificationsControlCard({ compact = false, onChanged } = {}) {
  const wrap = el('div', { className: `notif-control-card ${compact ? 'is-compact' : ''}`.trim() });

  function renderCard() {
    clearNode(wrap);
    const info = getPushSupportInfo();
    const isPushActive = notifState.deviceSubscribed && info.permission === 'granted';
    const isLocalActive = !isPushActive && info.canLocalNotify && info.permission === 'granted';
    const isDenied = info.permission === 'denied';
    const iosNeedsHomeScreen =
      detectClientPlatform() === 'ios' && !isRunningInsideInstalledApp() && !info.canWebPush;
    const iosDeviceName = isIpadDevice() ? 'iPad' : 'iPhone';
    const isVisual = getUiMode() === 'visual';

    const statusBadge = isPushActive
      ? el('span', { className: 'status-chip badge-success' }, icon('checkCircle', { size: 12 }), el('span', { text: isVisual ? '✓' : 'Activas en este dispositivo' }))
      : isLocalActive
        ? el('span', { className: 'status-chip badge-success' }, icon('checkCircle', { size: 12 }), el('span', { text: isVisual ? '✓' : 'Avisos activos al abrir la app' }))
        : isDenied
          ? el('span', { className: 'status-chip badge-warning' }, icon('bellOff', { size: 12 }), el('span', { text: isVisual ? '✕' : 'Bloqueadas en el navegador' }))
          : iosNeedsHomeScreen
            ? el('span', { className: 'status-chip badge-info' }, icon('smartphone', { size: 12 }), el('span', { text: isVisual ? 'iOS' : `Instalar en ${iosDeviceName}` }))
            : el('span', { className: 'status-chip badge-info' }, icon('bell', { size: 12 }), el('span', { text: isVisual ? '!' : 'Desactivadas en este dispositivo' }));

    const head = el(
      'div',
      { className: 'notif-control-head' },
      el(
        'div',
        { className: 'notif-control-title' },
        icon(isPushActive || isLocalActive ? 'bell' : 'bellOff', { size: 18 }),
        el('strong', { text: isVisual ? '🔔' : 'Alertas de asignaciones' })
      ),
      statusBadge
    );

    const momentsRow = el(
      'div',
      { className: 'notif-moments-strip', ariaLabel: 'Momentos de aviso' },
      el('span', { className: 'notif-moment-pill' }, icon('bell', { size: 12 }), el('span', { text: isVisual ? '!' : 'Al asignar' })),
      el('span', { className: 'notif-moment-pill' }, icon('calendar', { size: 12 }), el('span', { text: isVisual ? '7D' : '1 semana antes' })),
      el('span', { className: 'notif-moment-pill' }, icon('calendar', { size: 12 }), el('span', { text: isVisual ? '1D' : '1 día antes' })),
      el('span', { className: 'notif-moment-pill' }, icon('clock', { size: 12 }), el('span', { text: isVisual ? '1H' : '1 hora antes' }))
    );

    let descText =
      'Actívalas para recibir avisos automáticos en tu teléfono o PC incluso cuando la app esté cerrada.';
    if (isPushActive) {
      descText =
        notifState.subscriptionCount > 1
          ? `Recibirás avisos automáticos aquí y en tus ${notifState.subscriptionCount} dispositivos conectados.`
          : 'Este dispositivo recibirá avisos automáticos para tus partes de reunión y salidas de predicación.';
    } else if (isLocalActive) {
      descText = info.canWebPush
        ? 'Permiso concedido: verás avisos al abrir la app y en la campana. Toca "Reintentar push" si deseas activar alertas con la app cerrada.'
        : 'Este entorno no admite push en segundo plano, pero verás avisos nativos al abrir la app y en la campana.';
    } else if (isDenied) {
      descText =
        'Tienes las notificaciones bloqueadas para senasosorno.cl. Habilítalas en Ajustes del navegador o del teléfono y vuelve a pulsar activar.';
    } else if (iosNeedsHomeScreen) {
      descText = `En ${iosDeviceName}, Apple solo permite notificaciones push cuando agregas Señas Osorno a tu pantalla de inicio y la abres desde ese ícono.`;
    } else if (!info.canLocalNotify) {
      descText =
        'Este navegador no admite alertas del sistema, pero todas tus notificaciones aparecerán en esta campana.';
    }

    const actions = el('div', { className: 'notif-control-actions' });

    if (iosNeedsHomeScreen) {
      actions.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => openIosInstallModal({ fromNotifications: true }),
          },
          icon('smartphone', { size: 15 }),
          el('span', { text: isVisual ? 'iOS' : `Instalar en ${iosDeviceName}` })
        )
      );
    } else if (!isPushActive && info.canLocalNotify) {
      const enableLabel = isLocalActive
        ? isVisual
          ? '↻'
          : 'Reintentar push'
        : isVisual
          ? '✓'
          : 'Activar notificaciones';
      const enableSpan = el('span', { text: enableLabel });
      const btnEnable = el(
        'button',
        {
          type: 'button',
          className: isLocalActive ? 'btn btn-outline btn-sm' : 'btn btn-primary btn-sm',
          onClick: async () => {
            btnEnable.disabled = true;
            enableSpan.textContent = 'Activando…';
            try {
              const res = await enablePushNotifications({
                onStage: (stage) => {
                  if (!isVisual) enableSpan.textContent = stage;
                },
              });
              if (res.mode === 'push') {
                showToast('Notificaciones activadas en este dispositivo.', 'success');
              } else {
                showToast(
                  res.fallbackReason || 'Avisos activados cuando la app esté abierta.',
                  res.fallbackReason ? 'info' : 'success',
                  6000
                );
              }
              if (onChanged) onChanged();
            } catch (err) {
              showToast(err.message || 'No se pudieron activar las notificaciones.', 'error', 6500);
            } finally {
              renderCard();
            }
          },
        },
        icon('bell', { size: 15 }),
        enableSpan
      );
      actions.appendChild(btnEnable);
    }

    if (isPushActive || isLocalActive) {
      const testSpan = el('span', { text: isVisual ? '🔔' : 'Probar aviso' });
      const btnTest = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: async () => {
            btnTest.disabled = true;
            const prevLabel = testSpan.textContent;
            testSpan.textContent = 'Enviando…';
            try {
              const res = await sendTestPushNotification(state.auth.token);
              await refreshNotificationsInbox({ silent: true });
              if (res?.sent > 0) {
                showToast('Notificación de prueba enviada a tu dispositivo.', 'success');
              } else {
                showToast('Aviso de prueba guardado en tu campana.', 'info');
              }
              if (onChanged) onChanged();
            } catch (err) {
              showToast(err.message || 'No se pudo enviar la notificación de prueba.', 'error');
            } finally {
              btnTest.disabled = false;
              testSpan.textContent = prevLabel;
            }
          },
        },
        icon('checkCircle', { size: 14 }),
        testSpan
      );
      actions.appendChild(btnTest);
    }

    if (isPushActive) {
      const btnDisable = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          onClick: async () => {
            btnDisable.disabled = true;
            try {
              await disablePushNotifications();
              showToast('Notificaciones desactivadas en este dispositivo.', 'info');
              renderCard();
              if (onChanged) onChanged();
            } catch (err) {
              showToast(err.message || 'No se pudo desactivar.', 'error');
              btnDisable.disabled = false;
            }
          },
        },
        el('span', { text: isVisual ? '✕' : 'Desactivar aquí' })
      );
      actions.appendChild(btnDisable);
    }

    wrap.appendChild(head);
    wrap.appendChild(momentsRow);
    if (!isVisual) {
      wrap.appendChild(el('p', { className: 'notif-control-desc', text: descText }));
    }
    if (actions.childNodes.length) {
      wrap.appendChild(actions);
    }
  }

  renderCard();
  return { node: wrap, refresh: renderCard };
}

export function renderNotificationsOptInBanner({ onActivated } = {}) {
  if (!hasPersonalCloudAccount()) return null;
  const info = getPushSupportInfo();
  const iosNeedsHomeScreen =
    detectClientPlatform() === 'ios' && !isRunningInsideInstalledApp() && !info.canWebPush;
  if (!info.canWebPush && !iosNeedsHomeScreen) return null;
  if (info.permission === 'granted' || notifState.deviceSubscribed) return null;
  if (info.permission === 'denied') return null;

  try {
    if (localStorage.getItem(OPTIN_DISMISSED_KEY) === '1') return null;
  } catch {}

  const isVisual = getUiMode() === 'visual';
  const iosDeviceName = isIpadDevice() ? 'iPad' : 'iPhone';
  const banner = el('section', {
    className: 'card notif-optin-banner',
    ariaLabel: iosNeedsHomeScreen
      ? `Instalar en ${iosDeviceName} para activar notificaciones`
      : 'Activar notificaciones de asignaciones',
  });

  let unsubscribeBanner = null;
  let everConnected = false;
  const cleanupBannerListener = () => {
    if (typeof unsubscribeBanner === 'function') {
      const fn = unsubscribeBanner;
      unsubscribeBanner = null;
      fn();
    }
  };
  const removeBanner = () => {
    cleanupBannerListener();
    banner.remove();
  };

  unsubscribeBanner = subscribeNotificationsState((snap) => {
    if (banner.isConnected) {
      everConnected = true;
    } else if (everConnected) {
      cleanupBannerListener();
      return;
    }
    const liveInfo = getPushSupportInfo();
    if (
      liveInfo.permission === 'granted' ||
      liveInfo.permission === 'denied' ||
      snap?.permission === 'granted' ||
      snap?.deviceSubscribed
    ) {
      removeBanner();
    }
  });

  const activateSpan = el('span', {
    text: isVisual ? (iosNeedsHomeScreen ? 'iOS' : '✓') : iosNeedsHomeScreen ? `Instalar en ${iosDeviceName}` : 'Activar avisos',
  });
  const btnActivate = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      onClick: async () => {
        if (iosNeedsHomeScreen) {
          openIosInstallModal({ fromNotifications: true });
          return;
        }
        btnActivate.disabled = true;
        activateSpan.textContent = 'Activando…';
        try {
          const res = await enablePushNotifications({
            onStage: (stage) => {
              if (!isVisual) activateSpan.textContent = stage;
            },
          });
          if (res.mode === 'push') {
            showToast('Listo. Recibirás avisos automáticos para tus asignaciones.', 'success');
          } else {
            showToast(
              res.fallbackReason || 'Avisos activados al abrir la app y en la campana.',
              'info',
              6000
            );
          }
          try {
            localStorage.setItem(OPTIN_DISMISSED_KEY, '1');
          } catch {}
          removeBanner();
          if (onActivated) onActivated();
        } catch (err) {
          showToast(err.message || 'No se pudieron activar las notificaciones.', 'error', 6500);
          btnActivate.disabled = false;
          activateSpan.textContent = isVisual ? '✓' : 'Activar avisos';
        }
      },
    },
    icon(iosNeedsHomeScreen ? 'smartphone' : 'bell', { size: 15 }),
    activateSpan
  );

  const btnDismiss = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-sm',
    text: isVisual ? '✕' : 'Ahora no',
    onClick: () => {
      try {
        localStorage.setItem(OPTIN_DISMISSED_KEY, '1');
      } catch {}
      removeBanner();
    },
  });

  banner.appendChild(
    el(
      'div',
      { className: 'notif-optin-body' },
      el('span', { className: 'notif-optin-icon' }, icon('bell', { size: 20 })),
      isVisual
        ? el(
            'div',
            { className: 'notif-optin-copy' },
            el(
              'div',
              { className: 'notif-moments-strip' },
              el('span', { className: 'notif-moment-pill' }, icon('bell', { size: 12 }), el('span', { text: '!' })),
              el('span', { className: 'notif-moment-pill' }, icon('calendar', { size: 12 }), el('span', { text: '7D' })),
              el('span', { className: 'notif-moment-pill' }, icon('calendar', { size: 12 }), el('span', { text: '1D' })),
              el('span', { className: 'notif-moment-pill' }, icon('clock', { size: 12 }), el('span', { text: '1H' }))
            )
          )
        : el(
            'div',
            { className: 'notif-optin-copy' },
            el('strong', {
              text: iosNeedsHomeScreen
                ? `Instala Señas Osorno en tu ${iosDeviceName} para recibir avisos`
                : 'Recibe avisos de tus asignaciones',
            }),
            el('p', {
              text: iosNeedsHomeScreen
                ? `Agrégala en 3 toques a tu pantalla de inicio para abrirla en pantalla completa y activar los avisos de tus asignaciones.`
                : 'Te avisamos al instante al asignarte una parte, 1 semana antes, el día antes y 1 hora antes.',
            })
          ),
      el('div', { className: 'notif-optin-actions' }, btnActivate, btnDismiss)
    )
  );

  return banner;
}

// ============================================================================
// Modal Centro de Notificaciones (al pulsar la campana del encabezado)
// ============================================================================

export async function openNotificationsModal({ navigateTo } = {}) {
  if (!hasPersonalCloudAccount()) {
    showToast('Inicia sesión con tu cuenta personal para ver tus notificaciones.', 'info');
    return;
  }
  if (typeof navigateTo === 'function') {
    activeNavigateFn = navigateTo;
  }

  const isVisual = getUiMode() === 'visual';
  const body = el('div', { className: 'notif-modal-body' });
  const listWrap = el('div', { className: 'notif-list-wrap' });
  const headerBar = el('div', { className: 'notif-list-head' });

  const controlCard = createNotificationsControlCard({
    onChanged: () => renderList(),
  });

  function renderList() {
    clearNode(headerBar);
    clearNode(listWrap);

    const items = notifState.items || [];
    const unread = items.filter((it) => !it.leida).length;

    headerBar.appendChild(
      el(
        'div',
        { className: 'notif-list-title' },
        el('strong', { text: isVisual ? `🔔 ${items.length}` : 'Tus avisos recientes' }),
        unread > 0
          ? el('span', { className: 'status-chip badge-info', text: isVisual ? String(unread) : `${unread} sin leer` })
          : null
      )
    );

    if (unread > 0) {
      const btnReadAll = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: isVisual ? '✓' : 'Marcar todas como leídas',
          onClick: async () => {
            btnReadAll.disabled = true;
            try {
              await markUserNotificationsRead({ token: state.auth.token, all: true });
              notifState.items = notifState.items.map((it) => ({ ...it, leida: true }));
              notifState.unreadCount = 0;
              emitChange();
              renderList();
            } catch (err) {
              showToast(err.message || 'No se pudieron marcar como leídas.', 'error');
              btnReadAll.disabled = false;
            }
          },
        }
      );
      headerBar.appendChild(btnReadAll);
    }

    if (notifState.loading && !items.length) {
      listWrap.appendChild(el('p', { className: 'text-muted', text: isVisual ? '…' : 'Cargando notificaciones…' }));
      return;
    }

    if (!items.length) {
      listWrap.appendChild(
        el(
          'div',
          { className: 'notif-empty-box' },
          icon('bell', { size: 28 }),
          el('p', {
            text: isVisual
              ? '—'
              : 'Todavía no tienes notificaciones. Cuando te asignen una parte o salida aparecerán aquí automáticamente.',
          })
        )
      );
      return;
    }

    for (const item of items) {
      const meta = MOMENTO_META[item.momento] || MOMENTO_META.assigned;
      const card = el(
        'button',
        {
          type: 'button',
          className: `notif-item-card ${item.leida ? 'is-read' : 'is-unread'}`.trim(),
          onClick: async () => {
            if (!item.leida) {
              item.leida = true;
              notifState.unreadCount = Math.max(0, notifState.unreadCount - 1);
              emitChange();
              markUserNotificationsRead({ token: state.auth.token, id: item.id }).catch(() => {});
            }
            closeModal();
            navigateFromNotificationItem(item);
          },
        },
        el(
          'div',
          { className: 'notif-item-top' },
          el(
            'span',
            { className: `status-chip ${meta.badgeClass}` },
            icon(meta.iconName, { size: 12 }),
            el('span', { text: isVisual ? meta.symbol : meta.label })
          ),
          el('span', { className: 'notif-item-time', text: formatRelativeTimeEs(item.created_at) })
        ),
        isVisual && item.fecha_evento
          ? renderVisualScheduleStrip(item.fecha_evento, item.hora_evento || '', { pureVisual: true })
          : el('strong', { className: 'notif-item-title', text: item.titulo }),
        !isVisual ? el('p', { className: 'notif-item-body', text: item.cuerpo }) : null
      );
      listWrap.appendChild(card);
    }
  }

  body.appendChild(controlCard.node);
  body.appendChild(headerBar);
  body.appendChild(listWrap);

  openModal({
    title: isVisual ? '🔔' : 'Notificaciones',
    size: 'md',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-primary', text: isVisual ? '✓' : 'Cerrar', onClick: closeModal }),
    ],
  });

  renderList();
  await refreshNotificationsInbox({ silent: true });
  controlCard.refresh();
  renderList();
}

// ============================================================================
// Control reutilizable "Informar ahora a los asignados / involucrados"
// ============================================================================

export function createNotifyAssignedToggle({
  id = `chk-notify-assigned-${Date.now()}`,
  checked = true,
  label = 'Informar ahora a los asignados',
  compact = false,
} = {}) {
  const chk = el('input', {
    id,
    type: 'checkbox',
    checked: Boolean(checked),
  });
  const iconHost = el('span', { className: 'notify-toggle-icon', ariaHidden: 'true' });
  const hintNode = el('span', { className: 'notify-toggle-hint' });
  const wrap = el(
    'label',
    {
      className: `notify-toggle-card ${compact ? 'is-compact' : ''}`.trim(),
      for: id,
    },
    chk,
    iconHost,
    el(
      'span',
      { className: 'notify-toggle-copy' },
      el('strong', { text: label }),
      hintNode
    )
  );

  function syncUi() {
    const on = Boolean(chk.checked);
    wrap.classList.toggle('is-muted', !on);
    clearNode(iconHost);
    iconHost.appendChild(icon(on ? 'bell' : 'bellOff', { size: compact ? 15 : 17 }));
    hintNode.textContent = on
      ? 'Enviará el aviso inmediato al guardar, además de los recordatorios de 1 semana, 1 día y 1 hora antes.'
      : 'Sin aviso inmediato (ideal si editas tarde). Igual llegarán los recordatorios de 1 semana, 1 día y 1 hora antes.';
  }

  chk.addEventListener('change', syncUi);
  syncUi();

  return {
    node: wrap,
    input: chk,
    isChecked: () => Boolean(chk.checked),
    setChecked: (v) => {
      chk.checked = Boolean(v);
      syncUi();
    },
  };
}

