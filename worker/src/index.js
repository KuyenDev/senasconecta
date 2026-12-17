/**
 * Cloudflare Worker API seguro para Señas Osorno (https://api.senasosorno.cl)
 * - Persistencia en Cloudflare D1 (SQLite en el borde, sin repositorios públicos con PII).
 * - Acceso de consulta protegido por código del grupo (PBKDF2-SHA256 + rate-limiting por IP).
 * - Acceso de administración exclusivo para @KuyenDev verificado contra GitHub API.
 * - Tokens de sesión firmados con HMAC-SHA256 (Web Crypto + timingSafeEqual).
 */

const ALLOWED_ORIGINS = new Set([
  'https://senasosorno.cl',
  'https://www.senasosorno.cl',
  'https://kuyendev.github.io',
]);

const MEMBER_TTL_SEC = 90 * 24 * 60 * 60; // 90 días para teléfonos de los hermanos
const ADMIN_TTL_SEC = 30 * 24 * 60 * 60;  // 30 días para sesión admin
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const RATE_LIMIT_WINDOW_SEC = 15 * 60;    // 15 minutos
const PBKDF2_ITERATIONS = 100000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;   // 4 MB máx por request

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function buildHeaders(origin, extra = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, private',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Origin',
    ...extra,
  });
  if (origin && isAllowedOrigin(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-None-Match');
    headers.set('Access-Control-Expose-Headers', 'ETag');
    headers.set('Access-Control-Max-Age', '86400');
  }
  return headers;
}

function jsonResponse(data, status = 200, origin = '', extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildHeaders(origin, extraHeaders),
  });
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const normalized = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const bin = atob(normalized + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function constantTimeEqualStr(a, b) {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(String(a ?? ''))),
    crypto.subtle.digest('SHA-256', textEncoder.encode(String(b ?? ''))),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function hashGroupCode(code, saltBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(code ?? '')),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signSessionToken(payload, secret) {
  const headerB64 = toBase64Url(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

async function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const signingInput = `${parts[0]}.${parts[1]}`;
    const key = await importHmacKey(secret);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput))
    );
    const providedSig = fromBase64Url(parts[2]);
    const [hExp, hProv] = await Promise.all([
      crypto.subtle.digest('SHA-256', expectedSig),
      crypto.subtle.digest('SHA-256', providedSig),
    ]);
    if (!crypto.subtle.timingSafeEqual(hExp, hProv)) return null;
    const payload = JSON.parse(textDecoder.decode(fromBase64Url(parts[1])));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp < nowSec) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function getSecurityConfig(env) {
  const { results } = await env.DB.prepare(
    "SELECT key, value, updated_at FROM config_seguridad WHERE key IN ('group_code_salt', 'group_code_hash', 'session_version')"
  ).all();
  const map = new Map();
  for (const row of results || []) {
    map.set(row.key, row.value);
  }
  return {
    saltHex: map.get('group_code_salt') || '',
    hashHex: map.get('group_code_hash') || '',
    sessionVersion: Number(map.get('session_version') || '1') || 1,
  };
}

async function getAuthenticatedSession(request, env) {
  if (!env.SESSION_SIGNING_SECRET) return null;
  const auth = request.headers.get('Authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return null;
  const payload = await verifySessionToken(m[1].trim(), env.SESSION_SIGNING_SECRET);
  if (!payload) return null;
  if (payload.role === 'member') {
    const cfg = await getSecurityConfig(env);
    if (Number(payload.sv || 0) !== cfg.sessionVersion) {
      return null;
    }
  }
  return payload;
}

async function getClientIpHash(request) {
  const ip =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown';
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(`senas-osorno-rl:${ip}`));
  return bytesToHex(new Uint8Array(digest));
}

async function checkRateLimit(env, ipHash) {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT attempts, window_start FROM rate_limits WHERE ip_hash = ?')
    .bind(ipHash)
    .first();
  if (!row) return { limited: false, remaining: RATE_LIMIT_MAX_ATTEMPTS };
  if (nowSec - Number(row.window_start) >= RATE_LIMIT_WINDOW_SEC) {
    return { limited: false, remaining: RATE_LIMIT_MAX_ATTEMPTS };
  }
  const attempts = Number(row.attempts || 0);
  if (attempts >= RATE_LIMIT_MAX_ATTEMPTS) {
    const retryAfter = Math.max(30, RATE_LIMIT_WINDOW_SEC - (nowSec - Number(row.window_start)));
    return { limited: true, retryAfter };
  }
  return { limited: false, remaining: RATE_LIMIT_MAX_ATTEMPTS - attempts };
}

async function recordFailedAttempt(env, ipHash) {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare('SELECT attempts, window_start FROM rate_limits WHERE ip_hash = ?')
    .bind(ipHash)
    .first();
  if (!row || nowSec - Number(row.window_start) >= RATE_LIMIT_WINDOW_SEC) {
    await env.DB.prepare(
      'INSERT OR REPLACE INTO rate_limits (ip_hash, attempts, window_start) VALUES (?, 1, ?)'
    )
      .bind(ipHash, nowSec)
      .run();
  } else {
    await env.DB.prepare('UPDATE rate_limits SET attempts = attempts + 1 WHERE ip_hash = ?')
      .bind(ipHash)
      .run();
  }
}

async function clearRateLimit(env, ipHash) {
  await env.DB.prepare('DELETE FROM rate_limits WHERE ip_hash = ?').bind(ipHash).run();
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Carga demasiado grande.'), { status: 413 });
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Carga demasiado grande.'), { status: 413 });
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Cuerpo JSON inválido.'), { status: 400 });
  }
}

async function runBatchedStatements(db, statements, chunkSize = 40) {
  for (let i = 0; i < statements.length; i += chunkSize) {
    await db.batch(statements.slice(i, i + chunkSize));
  }
}

async function logAudit(env, actor, action, details = '') {
  await env.DB.prepare('INSERT INTO audit_log (actor, action, details, created_at) VALUES (?, ?, ?, ?)')
    .bind(String(actor || 'system'), String(action || ''), String(details || '').slice(0, 500), new Date().toISOString())
    .run();
}

async function readFullDataset(env) {
  const [kvRes, locRes, perRes, terRes, congRes, salRes, reuRes] = await env.DB.batch([
    env.DB.prepare("SELECT key, value_json FROM kv_store WHERE key IN ('categorias', 'meta')"),
    env.DB.prepare('SELECT data_json FROM localidades ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM personas ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM territorios ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM congregaciones ORDER BY LOWER(nombre) ASC'),
    env.DB.prepare('SELECT data_json FROM salidas ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM reuniones ORDER BY fecha ASC'),
  ]);

  let categorias = {};
  let meta = null;
  for (const row of kvRes.results || []) {
    if (row.key === 'categorias') categorias = JSON.parse(row.value_json);
    if (row.key === 'meta') meta = JSON.parse(row.value_json);
  }

  const localidades = (locRes.results || []).map((r) => JSON.parse(r.data_json));
  const personas = (perRes.results || []).map((r) => JSON.parse(r.data_json));
  const territorios = (terRes.results || []).map((r) => JSON.parse(r.data_json));
  const congregaciones = (congRes.results || []).map((r) => JSON.parse(r.data_json));
  const salidas = (salRes.results || []).map((r) => JSON.parse(r.data_json));
  const reuniones = (reuRes.results || []).map((r) => JSON.parse(r.data_json));

  const revision = Number(meta?.revision || 1);
  return {
    revision,
    dataset: {
      categorias,
      localidades,
      personas,
      territorios,
      congregaciones,
      salidas,
      reuniones,
      meta: {
        ...(meta || { app: 'senasconecta', grupo: 'Grupo Señas Osorno' }),
        revision,
        almacenamiento: 'cloudflare-d1',
        totales: {
          localidades: localidades.length,
          personas: personas.length,
          territorios: territorios.length,
          congregaciones: congregaciones.length,
          territorios_congregaciones: congregaciones.reduce((s, c) => s + (Array.isArray(c.territorios) ? c.territorios.length : 0), 0),
          salidas: salidas.length,
          reuniones: reuniones.length,
        },
      },
    },
  };
}

async function handleUnlock(request, env, origin) {
  const ipHash = await getClientIpHash(request);
  const rl = await checkRateLimit(env, ipHash);
  if (rl.limited) {
    return jsonResponse(
      { error: `Demasiados intentos incorrectos. Intenta nuevamente en ${Math.ceil(rl.retryAfter / 60)} minuto(s).` },
      429,
      origin,
      { 'Retry-After': String(rl.retryAfter) }
    );
  }

  const body = await readJsonBody(request);
  const code = String(body.code ?? '').trim();
  if (!code || code.length > 64) {
    return jsonResponse({ error: 'Ingresa el código de acceso del grupo.' }, 400, origin);
  }

  const cfg = await getSecurityConfig(env);
  if (!cfg.saltHex || !cfg.hashHex) {
    return jsonResponse({ error: 'El código de acceso del grupo aún no ha sido inicializado.' }, 503, origin);
  }

  const computedHash = await hashGroupCode(code, hexToBytes(cfg.saltHex));
  const valid = await constantTimeEqualStr(computedHash, cfg.hashHex);
  if (!valid) {
    await recordFailedAttempt(env, ipHash);
    return jsonResponse({ error: 'Código de acceso incorrecto.' }, 401, origin);
  }

  if (!env.SESSION_SIGNING_SECRET) {
    return jsonResponse({ error: 'Servidor de sesiones no configurado.' }, 503, origin);
  }
  await clearRateLimit(env, ipHash);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signSessionToken(
    {
      role: 'member',
      sv: cfg.sessionVersion,
      iat: nowSec,
      exp: nowSec + MEMBER_TTL_SEC,
      jti: crypto.randomUUID(),
    },
    env.SESSION_SIGNING_SECRET
  );

  return jsonResponse({ ok: true, role: 'member', token, expiresIn: MEMBER_TTL_SEC }, 200, origin);
}

async function handleAdminGithubLogin(request, env, origin) {
  const body = await readJsonBody(request);
  const githubToken = String(body.githubToken ?? '').trim();
  if (!githubToken || githubToken.length < 10) {
    return jsonResponse({ error: 'Ingresa un token personal de GitHub válido.' }, 400, origin);
  }

  const ghRes = await fetch('https://api.github.com/user', {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${githubToken}`,
      'User-Agent': 'SenasOsorno-API/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (ghRes.status === 401 || ghRes.status === 403) {
    return jsonResponse({ error: 'El token de GitHub fue rechazado o venció.' }, 401, origin);
  }
  if (!ghRes.ok) {
    return jsonResponse({ error: `No se pudo validar tu cuenta en GitHub (HTTP ${ghRes.status}).` }, 502, origin);
  }

  const ghUser = await ghRes.json();
  const allowedLogin = String(env.ALLOWED_ADMIN_LOGIN || 'kuyendev').trim().toLowerCase();
  const actualLogin = String(ghUser.login || '').trim().toLowerCase();
  const isAllowed = await constantTimeEqualStr(actualLogin, allowedLogin);

  if (!isAllowed) {
    return jsonResponse(
      { error: `La cuenta @${ghUser.login || 'desconocida'} no tiene permisos de administrador.` },
      403,
      origin
    );
  }

  if (!env.SESSION_SIGNING_SECRET) {
    return jsonResponse({ error: 'Servidor de sesiones no configurado.' }, 503, origin);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const user = {
    login: ghUser.login,
    name: ghUser.name || ghUser.login,
    avatar_url: ghUser.avatar_url || '',
  };
  const token = await signSessionToken(
    {
      role: 'admin',
      user,
      iat: nowSec,
      exp: nowSec + ADMIN_TTL_SEC,
      jti: crypto.randomUUID(),
    },
    env.SESSION_SIGNING_SECRET
  );

  await logAudit(env, `@${user.login}`, 'admin_login', 'Inicio de sesión administrador');
  return jsonResponse({ ok: true, role: 'admin', user, token, expiresIn: ADMIN_TTL_SEC }, 200, origin);
}

async function syncTableByIds(db, tableName, idColumn, ids) {
  const keepSet = new Set(ids.filter((v) => v !== null && v !== undefined).map((v) => String(v)));
  if (!keepSet.size) {
    await db.prepare(`DELETE FROM ${tableName}`).run();
    return;
  }
  const { results } = await db.prepare(`SELECT ${idColumn} AS id FROM ${tableName}`).all();
  const toDelete = (results || []).map((r) => r.id).filter((id) => !keepSet.has(String(id)));
  if (!toDelete.length) return;
  const stmts = toDelete.map((id) => db.prepare(`DELETE FROM ${tableName} WHERE ${idColumn} = ?`).bind(id));
  await runBatchedStatements(db, stmts, 40);
}

async function handleSaveDataset(request, env, session, origin) {
  const body = await readJsonBody(request);
  const data = body.data && typeof body.data === 'object' ? body.data : body;
  const changed = Array.isArray(body.changedCollections) && body.changedCollections.length
    ? new Set(body.changedCollections)
    : new Set(['categorias', 'localidades', 'personas', 'territorios', 'congregaciones', 'salidas', 'reuniones', 'meta']);

  const now = new Date().toISOString();

  if (changed.has('categorias') && data.categorias && typeof data.categorias === 'object') {
    await env.DB.prepare("INSERT OR REPLACE INTO kv_store (key, value_json, updated_at) VALUES ('categorias', ?, ?)")
      .bind(JSON.stringify(data.categorias), now)
      .run();
  }

  if (changed.has('localidades') && Array.isArray(data.localidades)) {
    const stmts = data.localidades.map((loc) =>
      env.DB.prepare('INSERT OR REPLACE INTO localidades (id, nombre, activa, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(Number(loc.id), String(loc.nombre || ''), Number(loc.activa ? 1 : 0), JSON.stringify(loc), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'localidades', 'id', data.localidades.map((loc) => Number(loc.id)));
  }

  if (changed.has('personas') && Array.isArray(data.personas)) {
    const stmts = data.personas.map((p) =>
      env.DB.prepare(
        'INSERT OR REPLACE INTO personas (id, codigo_interno, nombre, apellido, localidad_id, sector, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(
        Number(p.id),
        String(p.codigo_interno || ''),
        String(p.nombre || ''),
        String(p.apellido || ''),
        p.localidad_id === null || p.localidad_id === undefined ? null : Number(p.localidad_id),
        String(p.sector || ''),
        String(p.estado || 'por_confirmar'),
        JSON.stringify(p),
        now
      )
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'personas', 'id', data.personas.map((p) => Number(p.id)));
  }

  if (changed.has('territorios') && Array.isArray(data.territorios)) {
    const stmts = data.territorios.map((t) =>
      env.DB.prepare('INSERT OR REPLACE INTO territorios (id, nombre, activo, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(Number(t.id), String(t.nombre || ''), Number(t.activo ? 1 : 0), JSON.stringify(t), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'territorios', 'id', data.territorios.map((t) => Number(t.id)));
  }

  if (changed.has('congregaciones')) {
    if (Array.isArray(body.congregacionesUpsert) && body.congregacionesUpsert.length) {
      for (const c of body.congregacionesUpsert) {
        await env.DB.prepare('INSERT OR REPLACE INTO congregaciones (id, nombre, data_json, updated_at) VALUES (?, ?, ?, ?)')
          .bind(String(c.id), String(c.nombre || ''), JSON.stringify(c), now)
          .run();
      }
      for (const delId of Array.isArray(body.congregacionesDelete) ? body.congregacionesDelete : []) {
        await env.DB.prepare('DELETE FROM congregaciones WHERE id = ?').bind(String(delId)).run();
      }
    } else if (Array.isArray(data.congregaciones)) {
      for (const c of data.congregaciones) {
        await env.DB.prepare('INSERT OR REPLACE INTO congregaciones (id, nombre, data_json, updated_at) VALUES (?, ?, ?, ?)')
          .bind(String(c.id), String(c.nombre || ''), JSON.stringify(c), now)
          .run();
      }
      await syncTableByIds(env.DB, 'congregaciones', 'id', data.congregaciones.map((c) => String(c.id)));
    }
  }

  if (changed.has('salidas') && Array.isArray(data.salidas)) {
    const stmts = data.salidas.map((s) =>
      env.DB.prepare('INSERT OR REPLACE INTO salidas (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(s.id), String(s.fecha || ''), String(s.estado || 'programada'), JSON.stringify(s), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'salidas', 'id', data.salidas.map((s) => String(s.id)));
  }

  if (changed.has('reuniones') && Array.isArray(data.reuniones)) {
    const stmts = data.reuniones.map((r) =>
      env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(r.id), String(r.fecha || ''), String(r.estado || 'programada'), JSON.stringify(r), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'reuniones', 'id', data.reuniones.map((r) => String(r.id)));
  }

  // Leer meta actual para incrementar revision de forma atómica y consistente
  const existingMetaRow = await env.DB.prepare("SELECT value_json FROM kv_store WHERE key = 'meta'").first();
  const prevMeta = existingMetaRow ? JSON.parse(existingMetaRow.value_json) : { app: 'senasconecta', grupo: 'Grupo Señas Osorno', revision: 0 };
  const nextRevision = Number(prevMeta.revision || 0) + 1;
  const incomingMeta = data.meta && typeof data.meta === 'object' ? data.meta : {};

  const nextMeta = {
    ...prevMeta,
    ...incomingMeta,
    app: 'senasconecta',
    grupo: String(incomingMeta.grupo || prevMeta.grupo || 'Grupo Señas Osorno').trim(),
    revision: nextRevision,
    ultima_actualizacion: now,
    actualizado_en: now,
    almacenamiento: 'cloudflare-d1',
  };
  delete nextMeta.es_vista_previa;

  await env.DB.prepare("INSERT OR REPLACE INTO kv_store (key, value_json, updated_at) VALUES ('meta', ?, ?)")
    .bind(JSON.stringify(nextMeta), now)
    .run();

  const summaryMsg = String(body.message || `Actualizó: ${Array.from(changed).join(', ')}`).slice(0, 300);
  await logAudit(env, `@${session.user?.login || 'admin'}`, 'save_dataset', `rev=${nextRevision} · ${summaryMsg}`);

  return jsonResponse({ ok: true, revision: nextRevision, meta: nextMeta }, 200, origin);
}

async function handleChangeGroupCode(request, env, session, origin) {
  const body = await readJsonBody(request);
  const newCode = String(body.newCode ?? '').trim();
  const revokeSessions = body.revokeSessions !== false;

  if (newCode.length < 4 || newCode.length > 32) {
    return jsonResponse({ error: 'El código del grupo debe tener entre 4 y 32 caracteres.' }, 400, origin);
  }

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await hashGroupCode(newCode, saltBytes);
  const now = new Date().toISOString();

  const cfg = await getSecurityConfig(env);
  const nextVersion = revokeSessions ? cfg.sessionVersion + 1 : cfg.sessionVersion;

  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('group_code_salt', ?, ?)").bind(saltHex, now),
    env.DB.prepare("INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('group_code_hash', ?, ?)").bind(hashHex, now),
    env.DB.prepare("INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('session_version', ?, ?)").bind(String(nextVersion), now),
    env.DB.prepare('DELETE FROM rate_limits'),
  ]);

  await logAudit(
    env,
    `@${session.user?.login || 'admin'}`,
    'change_group_code',
    revokeSessions ? `Código actualizado · sesiones anteriores cerradas (v${nextVersion})` : 'Código actualizado'
  );

  return jsonResponse({ ok: true, sessionVersion: nextVersion, revoked: revokeSessions }, 200, origin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildHeaders(origin) });
    }

    try {
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (request.method === 'GET' && (path === '/' || path === '/api/health')) {
        const metaRow = await env.DB.prepare("SELECT value_json FROM kv_store WHERE key = 'meta'").first();
        const meta = metaRow ? JSON.parse(metaRow.value_json) : null;
        return jsonResponse(
          {
            ok: true,
            service: 'senas-osorno-api',
            storage: 'cloudflare-d1',
            revision: Number(meta?.revision || 0),
          },
          200,
          origin
        );
      }

      if (request.method === 'POST' && path === '/api/auth/unlock') {
        return await handleUnlock(request, env, origin);
      }

      if (request.method === 'POST' && path === '/api/auth/admin-github') {
        return await handleAdminGithubLogin(request, env, origin);
      }

      if (request.method === 'GET' && path === '/api/auth/me') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) {
          return jsonResponse({ authenticated: false }, 401, origin);
        }
        return jsonResponse(
          {
            authenticated: true,
            role: session.role,
            user: session.user || null,
            exp: session.exp,
          },
          200,
          origin
        );
      }

      if (request.method === 'GET' && path === '/api/dataset') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) {
          return jsonResponse({ error: 'Acceso restringido. Ingresa el código del grupo.' }, 401, origin);
        }
        const metaRow = await env.DB.prepare("SELECT value_json FROM kv_store WHERE key = 'meta'").first();
        const curRev = metaRow ? Number(JSON.parse(metaRow.value_json)?.revision || 1) : 0;
        const etag = `"d1-rev-${curRev}"`;
        if (curRev > 0 && request.headers.get('If-None-Match') === etag) {
          return new Response(null, { status: 304, headers: buildHeaders(origin, { ETag: etag }) });
        }
        const { dataset } = await readFullDataset(env);
        return jsonResponse(dataset, 200, origin, { ETag: etag });
      }

      if (request.method === 'PUT' && path === '/api/dataset') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Solo el administrador (@KuyenDev) puede modificar los datos.' }, 403, origin);
        }
        return await handleSaveDataset(request, env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/admin/group-code') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Solo el administrador puede cambiar el código del grupo.' }, 403, origin);
        }
        return await handleChangeGroupCode(request, env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/admin/audit') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo del administrador.' }, 403, origin);
        }
        const { results } = await env.DB.prepare(
          'SELECT id, actor, action, details, created_at FROM audit_log ORDER BY id DESC LIMIT 30'
        ).all();
        return jsonResponse({ items: results || [] }, 200, origin);
      }

      return jsonResponse({ error: 'Ruta no encontrada.' }, 404, origin);
    } catch (err) {
      const status = Number(err?.status) || 500;
      const message = status < 500 ? err.message : 'Error interno en el servidor.';
      console.error(
        JSON.stringify({
          message: 'worker_request_error',
          path: url.pathname,
          method: request.method,
          status,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return jsonResponse({ error: message }, status, origin);
    }
  },
};
