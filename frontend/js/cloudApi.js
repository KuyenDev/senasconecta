/**
 * Cliente HTTP seguro para el backend Cloudflare Workers + D1 de Señas Osorno
 * (https://api.senasosorno.cl):
 * - Acceso como Invitado mediante clave del grupo (sesión firmada 90 días).
 * - Inicio de sesión de cuentas personales (Nombre, Apellido y contraseña).
 * - Perfil de usuario (foto de perfil, nombre, ver y cambiar contraseña).
 * - Administración de clave de invitado, cuentas y bitácora de auditoría.
 * - Lectura de dataset con ETag (304 Not Modified) y caché local offline.
 * - Guardado incremental automático en Cloudflare D1.
 */

export const CLOUD_API_BASE = 'https://api.senasosorno.cl';

const SESSION_LOCAL_KEY = 'senas_osorno_cloud_session_v1';
const SESSION_TEMP_KEY = 'senas_osorno_cloud_session_temp_v1';
const DATASET_CACHE_KEY = 'senas_osorno_cloud_dataset_v1';
const REQUEST_TIMEOUT_MS = 18000;

// Sesión de invitado estrictamente en memoria (se pierde al recargar o volver a entrar)
let ephemeralGuestSession = null;

export function isCloudBackendEnabled() {
  if (typeof window === 'undefined' || !window.location) return false;
  const { protocol, hostname, search } = window.location;
  if (protocol === 'file:') return false;
  if (/[?&]cloud=1\b/i.test(search || '')) return true;
  if (/[?&]cloud=0\b/i.test(search || '')) return false;
  const host = String(hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
    return false;
  }
  return true;
}

function getStorage(kind = 'local') {
  try {
    if (typeof window === 'undefined') return null;
    return kind === 'session' ? window.sessionStorage || null : window.localStorage || null;
  } catch {
    return null;
  }
}

export function loadCloudSession() {
  const nowSec = Math.floor(Date.now() / 1000);
  const sources = [
    { store: getStorage('session'), key: SESSION_TEMP_KEY, remember: false },
    { store: getStorage('local'), key: SESSION_LOCAL_KEY, remember: true },
  ];
  for (const src of sources) {
    if (!src.store) continue;
    try {
      const raw = src.store.getItem(src.key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) continue;
      const isGuest = parsed.isGuest === true || (!parsed.user && parsed.role !== 'admin');
      // Las sesiones de invitado nunca deben quedar recordadas entre visitas
      if (isGuest) {
        src.store.removeItem(src.key);
        getStorage('local')?.removeItem(DATASET_CACHE_KEY);
        continue;
      }
      if (parsed.exp && Number(parsed.exp) <= nowSec) {
        src.store.removeItem(src.key);
        continue;
      }
      return {
        token: parsed.token,
        role: parsed.role === 'admin' ? 'admin' : 'member',
        isGuest: false,
        user: parsed.user || null,
        exp: Number(parsed.exp || 0),
        remember: src.remember,
      };
    } catch {
      // Ignorar sesión corrupta
    }
  }
  if (ephemeralGuestSession) {
    if (ephemeralGuestSession.exp && Number(ephemeralGuestSession.exp) <= nowSec) {
      ephemeralGuestSession = null;
      return null;
    }
    return ephemeralGuestSession;
  }
  return null;
}

export function saveCloudSession({
  token,
  role,
  isGuest = false,
  user = null,
  expiresIn = 0,
  exp = 0,
  remember = true,
}) {
  const local = getStorage('local');
  const session = getStorage('session');
  const finalExp = exp || (expiresIn ? Math.floor(Date.now() / 1000) + Number(expiresIn) : 0);

  if (isGuest) {
    // Invitado vive solo en memoria durante esta visita y borra cualquier caché local
    ephemeralGuestSession = {
      token,
      role: 'guest',
      isGuest: true,
      user: null,
      exp: finalExp,
      remember: false,
    };
    try {
      local?.removeItem(SESSION_LOCAL_KEY);
      session?.removeItem(SESSION_TEMP_KEY);
      local?.removeItem(DATASET_CACHE_KEY);
    } catch {
      // Ignorar
    }
    return;
  }

  ephemeralGuestSession = null;
  const record = JSON.stringify({
    token,
    role: role === 'admin' ? 'admin' : 'member',
    isGuest: false,
    user: user || null,
    exp: finalExp,
    savedAt: new Date().toISOString(),
  });
  try {
    if (remember && local) {
      local.setItem(SESSION_LOCAL_KEY, record);
      session?.removeItem(SESSION_TEMP_KEY);
    } else if (session) {
      session.setItem(SESSION_TEMP_KEY, record);
      local?.removeItem(SESSION_LOCAL_KEY);
    }
  } catch {
    // Ignorar cuota de almacenamiento
  }
}

export function updateStoredCloudSession({ token, expiresIn, user } = {}) {
  const current = loadCloudSession();
  if (!current || current.isGuest) return;
  saveCloudSession({
    token: token || current.token,
    role: user?.role || current.role,
    isGuest: false,
    user: user !== undefined ? user : current.user,
    expiresIn: expiresIn || 0,
    exp: expiresIn ? 0 : current.exp,
    remember: current.remember,
  });
}

export function clearCloudSession({ keepCachedDataset = false } = {}) {
  ephemeralGuestSession = null;
  try {
    getStorage('local')?.removeItem(SESSION_LOCAL_KEY);
    getStorage('session')?.removeItem(SESSION_TEMP_KEY);
    if (!keepCachedDataset) {
      getStorage('local')?.removeItem(DATASET_CACHE_KEY);
    }
  } catch {
    // Ignorar
  }
}

export function loadCachedCloudDataset() {
  const local = getStorage('local');
  if (!local) return null;
  try {
    const raw = local.getItem(DATASET_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.dataset && typeof parsed.dataset === 'object') {
      return {
        etag: parsed.etag || '',
        savedAt: parsed.savedAt || '',
        dataset: parsed.dataset,
      };
    }
  } catch {
    // Ignorar caché corrupta
  }
  return null;
}

export function saveCachedCloudDataset(dataset, etag = '') {
  const local = getStorage('local');
  if (!local || !dataset) return;
  try {
    local.setItem(
      DATASET_CACHE_KEY,
      JSON.stringify({
        etag: String(etag || ''),
        savedAt: new Date().toISOString(),
        dataset,
      })
    );
  } catch {
    // Ignorar cuota de almacenamiento
  }
}

async function cloudFetch(
  path,
  { method = 'GET', token = null, body = null, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS } = {}
) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }
  if (body !== null && body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(`${CLOUD_API_BASE}${path}`, {
      method,
      headers: reqHeaders,
      body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    const e = new Error(
      err?.name === 'AbortError'
        ? 'Tiempo de espera agotado al conectar con el servidor de Señas Osorno.'
        : 'Sin conexión con el servidor de Señas Osorno.'
    );
    e.code = 'NETWORK_ERROR';
    throw e;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  if (response.status === 304) {
    return { status: 304, data: null, etag: response.headers.get('ETag') || '' };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const err = new Error(data?.error || `Error del servidor (HTTP ${response.status}).`);
    err.status = response.status;
    err.code = response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : 'API_ERROR';
    throw err;
  }

  return {
    status: response.status,
    data,
    etag: response.headers.get('ETag') || '',
  };
}

export async function unlockWithGroupCode(code) {
  const clean = String(code ?? '').trim();
  if (!clean) {
    throw new Error('Ingresa la clave de invitado del grupo.');
  }
  const { data } = await cloudFetch('/api/auth/unlock', {
    method: 'POST',
    body: { code: clean },
  });
  saveCloudSession({
    token: data.token,
    role: 'guest',
    isGuest: true,
    user: null,
    expiresIn: data.expiresIn,
    remember: false,
  });
  return {
    token: data.token,
    role: 'guest',
    isGuest: true,
    user: null,
    expiresIn: data.expiresIn,
  };
}

export async function signInWithAccount({ nombre, apellido, password, remember = true } = {}) {
  const cleanNombre = String(nombre ?? '').trim();
  const cleanApellido = String(apellido ?? '').trim();
  const cleanPassword = String(password ?? '');
  if (!cleanNombre || !cleanPassword) {
    throw new Error('Ingresa tu nombre, apellido y contraseña.');
  }
  const { data } = await cloudFetch('/api/auth/signin', {
    method: 'POST',
    body: {
      nombre: cleanNombre,
      apellido: cleanApellido,
      password: cleanPassword,
      remember: Boolean(remember),
    },
  });
  saveCloudSession({
    token: data.token,
    role: data.role,
    isGuest: false,
    user: data.user,
    expiresIn: data.expiresIn,
    remember: Boolean(remember),
  });
  return {
    token: data.token,
    role: data.role,
    isGuest: false,
    user: data.user,
    expiresIn: data.expiresIn,
    remember: Boolean(remember),
  };
}

export async function verifyCloudSession(token) {
  const { data } = await cloudFetch('/api/auth/me', {
    method: 'GET',
    token,
    timeoutMs: 10000,
  });
  return data;
}

export async function updateOwnProfile({ token, nombre, apellido, avatar_data } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const payload = { nombre, apellido };
  if (avatar_data !== undefined) {
    payload.avatar_data = avatar_data;
  }
  const { data } = await cloudFetch('/api/account/profile', {
    method: 'PUT',
    token: sessionToken,
    body: payload,
  });
  if (data?.user) {
    updateStoredCloudSession({ user: data.user });
  }
  return data.user;
}

export async function revealOwnPassword(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/account/secret', {
    method: 'GET',
    token: sessionToken,
  });
  return String(data?.password ?? '');
}

export async function changeOwnPassword({
  token,
  currentPassword,
  newPassword,
  revokeOtherSessions = true,
} = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/account/password', {
    method: 'POST',
    token: sessionToken,
    body: {
      currentPassword: String(currentPassword ?? ''),
      newPassword: String(newPassword ?? ''),
      revokeOtherSessions: Boolean(revokeOtherSessions),
    },
  });
  if (data?.token) {
    updateStoredCloudSession({
      token: data.token,
      expiresIn: data.expiresIn,
      user: data.user,
    });
  }
  return data;
}

export async function listAdminUsers(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/admin/users', {
    method: 'GET',
    token: sessionToken,
  });
  return Array.isArray(data?.items) ? data.items : [];
}

function sanitizePermisosPayload(permisos, genero = 'M') {
  const isF = String(genero || 'M').trim().toUpperCase() === 'F';
  const obj = permisos && typeof permisos === 'object' ? permisos : {};
  return {
    territorios: !isF && Boolean(obj.territorios),
    reuniones: !isF && Boolean(obj.reuniones),
    predicacion: !isF && Boolean(obj.predicacion),
    anuncios: !isF && Boolean(obj.anuncios),
    personas: Boolean(obj.personas),
  };
}

export async function createAdminUser({
  token,
  nombre,
  apellido,
  password,
  genero = 'M',
  permisos = null,
} = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const cleanGenero = String(genero || 'M').trim().toUpperCase() === 'F' ? 'F' : 'M';
  const { data } = await cloudFetch('/api/admin/users', {
    method: 'POST',
    token: sessionToken,
    body: {
      nombre: String(nombre ?? '').trim(),
      apellido: String(apellido ?? '').trim(),
      password: String(password ?? ''),
      genero: cleanGenero,
      permisos: sanitizePermisosPayload(permisos, cleanGenero),
    },
  });
  return data.user;
}

export async function updateAdminUser({ token, userId, genero, permisos } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const body = {};
  const cleanGenero =
    genero !== undefined ? (String(genero).trim().toUpperCase() === 'F' ? 'F' : 'M') : undefined;
  if (cleanGenero !== undefined) {
    body.genero = cleanGenero;
  }
  if (permisos !== undefined) {
    body.permisos = sanitizePermisosPayload(permisos, cleanGenero || 'M');
  }
  const { data } = await cloudFetch(`/api/admin/users/${Number(userId)}`, {
    method: 'PUT',
    token: sessionToken,
    body,
  });
  return data.user;
}

export async function deleteAdminUser({ token, userId } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch(`/api/admin/users/${Number(userId)}`, {
    method: 'DELETE',
    token: sessionToken,
  });
  return data;
}

export async function resetAdminUserPassword({ token, userId } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch(`/api/admin/users/${Number(userId)}/reset-password`, {
    method: 'POST',
    token: sessionToken,
  });
  return data;
}

export async function fetchCloudDataset({ token, forceReload = false } = {}) {
  const session = loadCloudSession();
  const sessionToken = token || session?.token;
  const isGuestSession = Boolean(session?.isGuest);
  if (!sessionToken) {
    const err = new Error('Inicia sesión o ingresa la clave de invitado para ver los datos.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const cached = isGuestSession ? null : loadCachedCloudDataset();
  const headers = {};
  if (!forceReload && cached?.etag) {
    headers['If-None-Match'] = cached.etag;
  }

  try {
    const res = await cloudFetch('/api/dataset', {
      method: 'GET',
      token: sessionToken,
      headers,
    });
    if (res.status === 304 && cached?.dataset) {
      return { dataset: cached.dataset, etag: res.etag || cached.etag, fromCache: true };
    }
    if (res.data) {
      if (!isGuestSession) {
        saveCachedCloudDataset(res.data, res.etag);
      }
      return { dataset: res.data, etag: res.etag, fromCache: false };
    }
  } catch (err) {
    if (err.status === 401) {
      clearCloudSession({ keepCachedDataset: false });
      throw err;
    }
    if (cached?.dataset) {
      return { dataset: cached.dataset, etag: cached.etag, fromCache: true, offlineFallback: true };
    }
    throw err;
  }

  throw new Error('No se recibió respuesta válida del servidor.');
}

export async function saveCloudDataset({
  token,
  data,
  changedCollections,
  congregacionesUpsert = null,
  congregacionesDelete = null,
  silentNotificationIds = null,
  message = '',
} = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  if (!sessionToken) {
    const err = new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const payload = {
    data,
    changedCollections,
    message,
  };
  if (Array.isArray(congregacionesUpsert) && congregacionesUpsert.length) {
    payload.congregacionesUpsert = congregacionesUpsert;
  }
  if (Array.isArray(congregacionesDelete) && congregacionesDelete.length) {
    payload.congregacionesDelete = congregacionesDelete;
  }
  if (silentNotificationIds && typeof silentNotificationIds === 'object') {
    payload.silentNotificationIds = silentNotificationIds;
  }

  const { data: res } = await cloudFetch('/api/dataset', {
    method: 'PUT',
    token: sessionToken,
    body: payload,
    timeoutMs: 25000,
  });
  return res;
}

export async function changeGroupAccessCode({ token, newCode, revokeSessions = true } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/admin/group-code', {
    method: 'POST',
    token: sessionToken,
    body: {
      newCode: String(newCode ?? '').trim(),
      revokeSessions: Boolean(revokeSessions),
    },
  });
  return data;
}

export async function fetchAdminAuditLog(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/admin/audit', {
    method: 'GET',
    token: sessionToken,
  });
  return Array.isArray(data?.items) ? data.items : [];
}

export async function fetchProposals(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/proposals', {
    method: 'GET',
    token: sessionToken,
  });
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    pendingCount: Number(data?.pendingCount || 0),
  };
}

export async function submitProposal({ token, tipo, payload } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/proposals', {
    method: 'POST',
    token: sessionToken,
    body: { tipo, payload },
    timeoutMs: 20000,
  });
  return data.proposal;
}

export async function approveProposal({ token, proposalId, comentario = '', notifyAssigned = true } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch(`/api/admin/proposals/${Number(proposalId)}/approve`, {
    method: 'POST',
    token: sessionToken,
    body: {
      comentario: String(comentario ?? '').trim(),
      notifyAssigned: Boolean(notifyAssigned),
    },
    timeoutMs: 20000,
  });
  return data;
}

export async function rejectProposal({ token, proposalId, comentario = '' } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch(`/api/admin/proposals/${Number(proposalId)}/reject`, {
    method: 'POST',
    token: sessionToken,
    body: { comentario: String(comentario ?? '').trim() },
  });
  return data;
}

export async function fetchVapidPublicKey(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications/vapid-public-key', {
    method: 'GET',
    token: sessionToken,
  });
  return String(data?.publicKey || '');
}

export async function subscribePushDevice({ token, subscription, deviceLabel = '' } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications/subscribe', {
    method: 'POST',
    token: sessionToken,
    body: {
      subscription,
      deviceLabel: String(deviceLabel || '').slice(0, 120),
    },
  });
  return data;
}

export async function unsubscribePushDevice({ token, endpoint = '' } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications/unsubscribe', {
    method: 'POST',
    token: sessionToken,
    body: { endpoint: String(endpoint || '') },
  });
  return data;
}

export async function fetchUserNotifications(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications', {
    method: 'GET',
    token: sessionToken,
  });
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    unreadCount: Number(data?.unreadCount || 0),
    subscriptionCount: Number(data?.subscriptionCount || 0),
    vapidPublicKey: String(data?.vapidPublicKey || ''),
  };
}

export async function markUserNotificationsRead({ token, id = null, all = false } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications/read', {
    method: 'POST',
    token: sessionToken,
    body: all ? { all: true } : { id: Number(id) },
  });
  return data;
}

export async function sendTestPushNotification(token) {
  const sessionToken = token || loadCloudSession()?.token;
  const { data } = await cloudFetch('/api/notifications/test', {
    method: 'POST',
    token: sessionToken,
    body: {},
  });
  return data;
}
