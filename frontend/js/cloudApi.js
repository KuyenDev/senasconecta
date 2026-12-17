/**
 * Cliente HTTP seguro para el backend Cloudflare Workers + D1 de Señas Osorno
 * (https://api.senasosorno.cl):
 * - Desbloqueo con código del grupo (sesión firmada 90 días).
 * - Inicio de sesión de administrador (@KuyenDev) verificado contra GitHub API.
 * - Lectura de dataset con ETag (304 Not Modified) y caché local segura offline.
 * - Guardado incremental en Cloudflare D1 (solo colecciones / congregaciones modificadas).
 * - Rotación de código del grupo y consulta de bitácora de auditoría.
 */

export const CLOUD_API_BASE = 'https://api.senasosorno.cl';

const SESSION_LOCAL_KEY = 'senas_osorno_cloud_session_v1';
const SESSION_TEMP_KEY = 'senas_osorno_cloud_session_temp_v1';
const DATASET_CACHE_KEY = 'senas_osorno_cloud_dataset_v1';
const REQUEST_TIMEOUT_MS = 18000;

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
  const sources = [
    { store: getStorage('session'), key: SESSION_TEMP_KEY, remember: false },
    { store: getStorage('local'), key: SESSION_LOCAL_KEY, remember: true },
  ];
  const nowSec = Math.floor(Date.now() / 1000);
  for (const src of sources) {
    if (!src.store) continue;
    try {
      const raw = src.store.getItem(src.key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) continue;
      if (parsed.exp && Number(parsed.exp) <= nowSec) {
        src.store.removeItem(src.key);
        continue;
      }
      return {
        token: parsed.token,
        role: parsed.role === 'admin' ? 'admin' : 'member',
        user: parsed.user || null,
        exp: Number(parsed.exp || 0),
        remember: src.remember,
      };
    } catch {
      // Ignorar sesión corrupta
    }
  }
  return null;
}

export function saveCloudSession({ token, role, user = null, expiresIn = 0, exp = 0, remember = true }) {
  const local = getStorage('local');
  const session = getStorage('session');
  const finalExp = exp || (expiresIn ? Math.floor(Date.now() / 1000) + Number(expiresIn) : 0);
  const record = JSON.stringify({
    token,
    role: role === 'admin' ? 'admin' : 'member',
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

export function clearCloudSession({ keepCachedDataset = false } = {}) {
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
    // Ignorar cuota de almacenamiento en teléfonos con espacio muy limitado
  }
}

async function cloudFetch(path, { method = 'GET', token = null, body = null, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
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
    throw new Error('Ingresa el código de acceso del grupo.');
  }
  const { data } = await cloudFetch('/api/auth/unlock', {
    method: 'POST',
    body: { code: clean },
  });
  saveCloudSession({
    token: data.token,
    role: 'member',
    user: null,
    expiresIn: data.expiresIn,
    remember: true,
  });
  return {
    token: data.token,
    role: 'member',
    user: null,
    expiresIn: data.expiresIn,
  };
}

export async function loginAdminWithGitHubCloud(githubToken, remember = true) {
  const clean = String(githubToken ?? '').trim();
  if (!clean) {
    throw new Error('Pega tu token personal de GitHub para continuar.');
  }
  const { data } = await cloudFetch('/api/auth/admin-github', {
    method: 'POST',
    body: { githubToken: clean },
  });
  saveCloudSession({
    token: data.token,
    role: 'admin',
    user: data.user,
    expiresIn: data.expiresIn,
    remember,
  });
  return {
    token: data.token,
    role: 'admin',
    user: data.user,
    expiresIn: data.expiresIn,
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

export async function fetchCloudDataset({ token, forceReload = false } = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  if (!sessionToken) {
    const err = new Error('Ingresa el código del grupo para acceder a los datos.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const cached = loadCachedCloudDataset();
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
      saveCachedCloudDataset(res.data, res.etag);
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
  message = '',
} = {}) {
  const sessionToken = token || loadCloudSession()?.token;
  if (!sessionToken) {
    const err = new Error('Tu sesión expiró. Vuelve a iniciar sesión como @KuyenDev.');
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
