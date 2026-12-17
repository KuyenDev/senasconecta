/**
 * Cloudflare Worker API seguro para Señas Osorno (https://api.senasosorno.cl)
 * - Persistencia en Cloudflare D1 (SQLite en el borde, sin datos personales en GitHub).
 * - Acceso de Invitado protegido por código del grupo (PBKDF2-SHA256 + rate-limiting por IP).
 * - Cuentas personales con Nombre, Apellido y contraseña (PBKDF2-SHA256 + bóveda AES-256-GCM
 *   para consulta segura desde Opciones, foto de perfil, cambio de contraseña y gestión de usuarios).
 * - Sesiones firmadas con HMAC-SHA256 (Web Crypto + timingSafeEqual).
 */

const ALLOWED_ORIGINS = new Set([
  'https://senasosorno.cl',
  'https://www.senasosorno.cl',
  'https://kuyendev.github.io',
]);

const GUEST_TTL_SEC = 4 * 60 * 60;                 // 4 horas (acceso temporal de invitado)
const USER_REMEMBER_TTL_SEC = 365 * 24 * 60 * 60;  // 1 año (sesión definitiva en el dispositivo)
const USER_SESSION_TTL_SEC = 24 * 60 * 60;         // 24 horas para sesiones temporales
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const RATE_LIMIT_WINDOW_SEC = 15 * 60;            // 15 minutos
const PBKDF2_ITERATIONS = 100000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;           // 4 MB máx por request
const MAX_AVATAR_DATA_CHARS = 220000;             // ~160 KB máx para avatar base64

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

function normalizeNamePart(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function buildLoginKey(nombre, apellido) {
  const combined = `${normalizeNamePart(nombre)} ${normalizeNamePart(apellido)}`.trim();
  return combined
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function computeInitials(nombre, apellido) {
  const n = normalizeNamePart(nombre);
  const a = normalizeNamePart(apellido);
  const first = n ? n[0] : '';
  const second = a ? a[0] : n.length > 1 ? n[1] : '';
  return `${first}${second}`.toUpperCase() || 'SO';
}

function normalizeGender(value) {
  const v = String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (v === 'f' || v === 'mujer' || v === 'femenino' || v === 'hermana') {
    return 'F';
  }
  return 'M';
}

function genderLabelEs(genero) {
  return normalizeGender(genero) === 'F' ? 'Mujer' : 'Hombre';
}

function serializeUser(row) {
  if (!row) return null;
  const nombre = normalizeNamePart(row.nombre);
  const apellido = normalizeNamePart(row.apellido);
  return {
    id: Number(row.id),
    nombre,
    apellido,
    fullName: `${nombre} ${apellido}`.trim(),
    initials: computeInitials(nombre, apellido),
    role: row.role === 'admin' ? 'admin' : 'member',
    genero: normalizeGender(row.genero),
    avatar_data: String(row.avatar_data || ''),
  };
}

function validateAvatarData(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str.length > MAX_AVATAR_DATA_CHARS) {
    throw Object.assign(new Error('La imagen de perfil es demasiado grande (máximo ~150 KB).'), { status: 400 });
  }
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(str)) {
    throw Object.assign(new Error('Formato de imagen no válido. Usa JPG, PNG o WebP.'), { status: 400 });
  }
  return str;
}

async function constantTimeEqualStr(a, b) {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(String(a ?? ''))),
    crypto.subtle.digest('SHA-256', textEncoder.encode(String(b ?? ''))),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function hashSecretPbkdf2(secretText, saltBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(secretText ?? '')),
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

async function importVaultAesKey(signingSecret) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`senas-osorno-pwd-vault:v1:${signingSecret}`)
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptVaultSecret(plaintext, signingSecret) {
  const key = await importVaultAesKey(signingSecret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    textEncoder.encode(String(plaintext ?? ''))
  );
  return {
    encHex: bytesToHex(new Uint8Array(encrypted)),
    ivHex: bytesToHex(iv),
  };
}

async function decryptVaultSecret(encHex, ivHex, signingSecret) {
  if (!encHex || !ivHex) return '';
  const key = await importVaultAesKey(signingSecret);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: hexToBytes(ivHex) },
    key,
    hexToBytes(encHex)
  );
  return textDecoder.decode(decrypted);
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

  // Sesión de cuenta registrada en tabla `usuarios`
  if (payload.uid) {
    const row = await env.DB.prepare(
      'SELECT id, nombre, apellido, login_key, role, genero, avatar_data, token_version, activo FROM usuarios WHERE id = ?'
    )
      .bind(Number(payload.uid))
      .first();
    if (!row || !Number(row.activo)) return null;
    if (Number(payload.tv || 0) !== Number(row.token_version || 1)) return null;
    const user = serializeUser(row);
    return {
      uid: user.id,
      role: user.role,
      isGuest: false,
      user,
      exp: payload.exp,
    };
  }

  // Sesión de Invitado mediante código del grupo (compatible con tokens previos role='member')
  if (payload.role === 'guest' || payload.role === 'member') {
    const cfg = await getSecurityConfig(env);
    if (Number(payload.sv || 0) !== cfg.sessionVersion) {
      return null;
    }
    return {
      uid: null,
      role: 'guest',
      isGuest: true,
      user: null,
      exp: payload.exp,
    };
  }

  return null;
}

async function getClientIpHash(request, scope = 'auth') {
  const ip =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown';
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(`senas-osorno-rl:${scope}:${ip}`));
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
    .bind(String(actor || 'Sistema'), String(action || ''), String(details || '').slice(0, 500), new Date().toISOString())
    .run();
}

async function bumpDatasetRevision(env) {
  const now = new Date().toISOString();
  const existingMetaRow = await env.DB.prepare("SELECT value_json FROM kv_store WHERE key = 'meta'").first();
  const prevMeta = existingMetaRow
    ? JSON.parse(existingMetaRow.value_json)
    : { app: 'senasconecta', grupo: 'Grupo Señas Osorno', revision: 0 };
  const nextRevision = Number(prevMeta.revision || 0) + 1;
  const nextMeta = {
    ...prevMeta,
    revision: nextRevision,
    ultima_actualizacion: now,
    actualizado_en: now,
    almacenamiento: 'cloudflare-d1',
  };
  await env.DB.prepare("INSERT OR REPLACE INTO kv_store (key, value_json, updated_at) VALUES ('meta', ?, ?)")
    .bind(JSON.stringify(nextMeta), now)
    .run();
  return nextRevision;
}

async function readFullDataset(env) {
  const [kvRes, locRes, perRes, terRes, congRes, salRes, reuRes, usrRes] = await env.DB.batch([
    env.DB.prepare("SELECT key, value_json FROM kv_store WHERE key IN ('categorias', 'meta')"),
    env.DB.prepare('SELECT data_json FROM localidades ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM personas ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM territorios ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM congregaciones ORDER BY LOWER(nombre) ASC'),
    env.DB.prepare('SELECT data_json FROM salidas ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM reuniones ORDER BY fecha ASC'),
    env.DB.prepare(
      'SELECT id, nombre, apellido, role, genero, avatar_data FROM usuarios WHERE activo = 1 ORDER BY LOWER(nombre) ASC, LOWER(apellido) ASC'
    ),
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
  const usuarios = (usrRes.results || []).map((r) => serializeUser(r));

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
      usuarios,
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
          usuarios: usuarios.length,
        },
      },
    },
  };
}

// ============================================================================
// Autenticación: Invitado (código del grupo) y Cuentas (Nombre, Apellido, clave)
// ============================================================================

async function handleUnlockGuest(request, env, origin) {
  const ipHash = await getClientIpHash(request, 'guest');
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
    return jsonResponse({ error: 'Ingresa la clave de invitado del grupo.' }, 400, origin);
  }

  const cfg = await getSecurityConfig(env);
  if (!cfg.saltHex || !cfg.hashHex) {
    return jsonResponse({ error: 'La clave de invitado aún no ha sido inicializada.' }, 503, origin);
  }

  const computedHash = await hashSecretPbkdf2(code, hexToBytes(cfg.saltHex));
  const valid = await constantTimeEqualStr(computedHash, cfg.hashHex);
  if (!valid) {
    await recordFailedAttempt(env, ipHash);
    return jsonResponse({ error: 'Clave de invitado incorrecta.' }, 401, origin);
  }

  if (!env.SESSION_SIGNING_SECRET) {
    return jsonResponse({ error: 'Servidor de sesiones no configurado.' }, 503, origin);
  }
  await clearRateLimit(env, ipHash);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signSessionToken(
    {
      role: 'guest',
      sv: cfg.sessionVersion,
      iat: nowSec,
      exp: nowSec + GUEST_TTL_SEC,
      jti: crypto.randomUUID(),
    },
    env.SESSION_SIGNING_SECRET
  );

  return jsonResponse({ ok: true, role: 'guest', isGuest: true, user: null, token, expiresIn: GUEST_TTL_SEC }, 200, origin);
}

async function handleAccountSignIn(request, env, origin) {
  const ipHash = await getClientIpHash(request, 'signin');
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
  const nombre = normalizeNamePart(body.nombre);
  const apellido = normalizeNamePart(body.apellido);
  const password = String(body.password ?? '');
  const remember = body.remember !== false;

  if (!nombre || !password) {
    return jsonResponse({ error: 'Ingresa tu nombre, apellido y contraseña.' }, 400, origin);
  }
  if (password.length > 128) {
    return jsonResponse({ error: 'Contraseña demasiado larga.' }, 400, origin);
  }

  const loginKey = buildLoginKey(nombre, apellido);
  const row = await env.DB.prepare(
    'SELECT id, nombre, apellido, login_key, role, genero, password_salt, password_hash, password_enc, password_iv, initial_password_enc, initial_password_iv, avatar_data, token_version, activo FROM usuarios WHERE login_key = ? AND activo = 1'
  )
    .bind(loginKey)
    .first();

  if (!row) {
    // Trabajo PBKDF2 dummy para evitar enumeración por tiempo de respuesta
    await hashSecretPbkdf2(password, new Uint8Array(16));
    await recordFailedAttempt(env, ipHash);
    return jsonResponse({ error: 'Nombre, apellido o contraseña incorrectos.' }, 401, origin);
  }

  const computedHash = await hashSecretPbkdf2(password, hexToBytes(row.password_salt));
  const valid = await constantTimeEqualStr(computedHash, row.password_hash);
  if (!valid) {
    await recordFailedAttempt(env, ipHash);
    return jsonResponse({ error: 'Nombre, apellido o contraseña incorrectos.' }, 401, origin);
  }

  if (!env.SESSION_SIGNING_SECRET) {
    return jsonResponse({ error: 'Servidor de sesiones no configurado.' }, 503, origin);
  }

  // Si la cuenta recién creada aún no tiene la bóveda AES-256-GCM poblada, cifrarla ahora
  if (!row.password_enc || !row.password_iv) {
    const vault = await encryptVaultSecret(password, env.SESSION_SIGNING_SECRET);
    if (row.role === 'member' && (!row.initial_password_enc || !row.initial_password_iv)) {
      const initVault = await encryptVaultSecret(password, env.SESSION_SIGNING_SECRET);
      await env.DB.prepare(
        'UPDATE usuarios SET password_enc = ?, password_iv = ?, initial_password_enc = ?, initial_password_iv = ?, updated_at = ? WHERE id = ?'
      )
        .bind(vault.encHex, vault.ivHex, initVault.encHex, initVault.ivHex, new Date().toISOString(), Number(row.id))
        .run();
    } else {
      await env.DB.prepare('UPDATE usuarios SET password_enc = ?, password_iv = ?, updated_at = ? WHERE id = ?')
        .bind(vault.encHex, vault.ivHex, new Date().toISOString(), Number(row.id))
        .run();
    }
  }

  await clearRateLimit(env, ipHash);
  const user = serializeUser(row);
  const ttl = remember ? USER_REMEMBER_TTL_SEC : USER_SESSION_TTL_SEC;
  const nowSec = Math.floor(Date.now() / 1000);
  const token = await signSessionToken(
    {
      uid: user.id,
      role: user.role,
      tv: Number(row.token_version || 1),
      iat: nowSec,
      exp: nowSec + ttl,
      jti: crypto.randomUUID(),
    },
    env.SESSION_SIGNING_SECRET
  );

  await logAudit(env, user.fullName, 'user_signin', `Inicio de sesión (${user.role === 'admin' ? 'Administrador' : 'Usuario'})`);
  return jsonResponse({ ok: true, role: user.role, isGuest: false, user, token, expiresIn: ttl }, 200, origin);
}

// ============================================================================
// Perfil y seguridad de la cuenta propia (foto, nombre, ver/cambiar contraseña)
// ============================================================================

async function handleUpdateOwnProfile(request, env, session, origin) {
  const body = await readJsonBody(request);
  const nombre = normalizeNamePart(body.nombre);
  const apellido = normalizeNamePart(body.apellido);
  if (!nombre || !apellido) {
    return jsonResponse({ error: 'Nombre y apellido son obligatorios.' }, 400, origin);
  }
  if (nombre.length > 60 || apellido.length > 60) {
    return jsonResponse({ error: 'Nombre y apellido deben tener máximo 60 caracteres.' }, 400, origin);
  }

  const nextLoginKey = buildLoginKey(nombre, apellido);
  const conflict = await env.DB.prepare('SELECT id FROM usuarios WHERE login_key = ? AND id != ?')
    .bind(nextLoginKey, Number(session.uid))
    .first();
  if (conflict) {
    return jsonResponse({ error: 'Ya existe otra cuenta registrada con ese nombre y apellido.' }, 409, origin);
  }

  let avatarData = session.user.avatar_data || '';
  if ('avatar_data' in body) {
    avatarData = validateAvatarData(body.avatar_data);
  }

  const now = new Date().toISOString();
  await env.DB.prepare(
    'UPDATE usuarios SET nombre = ?, apellido = ?, login_key = ?, avatar_data = ?, updated_at = ? WHERE id = ?'
  )
    .bind(nombre, apellido, nextLoginKey, avatarData, now, Number(session.uid))
    .run();

  const updatedRow = await env.DB.prepare(
    'SELECT id, nombre, apellido, login_key, role, genero, avatar_data, token_version, activo FROM usuarios WHERE id = ?'
  )
    .bind(Number(session.uid))
    .first();
  const user = serializeUser(updatedRow);
  await bumpDatasetRevision(env);
  await logAudit(env, user.fullName, 'update_profile', 'Actualizó perfil / foto de usuario');
  return jsonResponse({ ok: true, user }, 200, origin);
}

async function handleRevealOwnPassword(env, session, origin) {
  const row = await env.DB.prepare('SELECT password_enc, password_iv FROM usuarios WHERE id = ?')
    .bind(Number(session.uid))
    .first();
  if (!row || !row.password_enc || !row.password_iv) {
    return jsonResponse(
      { error: 'Cierra sesión y vuelve a entrar una vez (o cambia tu contraseña) para activar la vista protegida.' },
      404,
      origin
    );
  }
  const password = await decryptVaultSecret(row.password_enc, row.password_iv, env.SESSION_SIGNING_SECRET);
  return jsonResponse({ ok: true, password }, 200, origin);
}

async function handleChangeOwnPassword(request, env, session, origin) {
  const body = await readJsonBody(request);
  const currentPassword = String(body.currentPassword ?? '');
  const newPassword = String(body.newPassword ?? '');
  const revokeOtherSessions = body.revokeOtherSessions !== false;

  if (!currentPassword || !newPassword) {
    return jsonResponse({ error: 'Completa tu contraseña actual y la nueva contraseña.' }, 400, origin);
  }
  if (newPassword.length < 6 || newPassword.length > 64) {
    return jsonResponse({ error: 'La nueva contraseña debe tener entre 6 y 64 caracteres.' }, 400, origin);
  }

  const row = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, password_salt, password_hash, avatar_data, token_version FROM usuarios WHERE id = ? AND activo = 1'
  )
    .bind(Number(session.uid))
    .first();
  if (!row) {
    return jsonResponse({ error: 'Cuenta no encontrada.' }, 404, origin);
  }

  const checkHash = await hashSecretPbkdf2(currentPassword, hexToBytes(row.password_salt));
  const validCurrent = await constantTimeEqualStr(checkHash, row.password_hash);
  if (!validCurrent) {
    return jsonResponse({ error: 'La contraseña actual es incorrecta.' }, 401, origin);
  }

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await hashSecretPbkdf2(newPassword, saltBytes);
  const vault = await encryptVaultSecret(newPassword, env.SESSION_SIGNING_SECRET);
  const nextTv = revokeOtherSessions ? Number(row.token_version || 1) + 1 : Number(row.token_version || 1);
  const now = new Date().toISOString();

  await env.DB.prepare(
    'UPDATE usuarios SET password_salt = ?, password_hash = ?, password_enc = ?, password_iv = ?, token_version = ?, updated_at = ? WHERE id = ?'
  )
    .bind(saltHex, hashHex, vault.encHex, vault.ivHex, nextTv, now, Number(row.id))
    .run();

  const user = serializeUser(row);
  const nowSec = Math.floor(Date.now() / 1000);
  const newToken = await signSessionToken(
    {
      uid: user.id,
      role: user.role,
      tv: nextTv,
      iat: nowSec,
      exp: nowSec + USER_REMEMBER_TTL_SEC,
      jti: crypto.randomUUID(),
    },
    env.SESSION_SIGNING_SECRET
  );

  await logAudit(
    env,
    user.fullName,
    'change_password',
    revokeOtherSessions ? 'Contraseña cambiada · otras sesiones cerradas' : 'Contraseña cambiada'
  );
  return jsonResponse(
    {
      ok: true,
      token: newToken,
      expiresIn: USER_REMEMBER_TTL_SEC,
      user,
      revoked: revokeOtherSessions,
    },
    200,
    origin
  );
}

// ============================================================================
// Administración de cuentas de usuario (solo role === 'admin')
// ============================================================================

async function handleListUsers(env, origin) {
  const { results } = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, CASE WHEN LENGTH(avatar_data) > 0 THEN 1 ELSE 0 END AS has_avatar, CASE WHEN LENGTH(initial_password_enc) > 0 THEN 1 ELSE 0 END AS has_initial_pwd, activo, created_at, updated_at FROM usuarios ORDER BY id ASC'
  ).all();
  const items = (results || []).map((r) => ({
    id: Number(r.id),
    nombre: r.nombre,
    apellido: r.apellido,
    fullName: `${r.nombre} ${r.apellido}`.trim(),
    initials: computeInitials(r.nombre, r.apellido),
    role: r.role === 'admin' ? 'admin' : 'member',
    genero: normalizeGender(r.genero),
    hasAvatar: Boolean(r.has_avatar),
    canResetOriginal: Boolean(r.has_initial_pwd),
    activo: Boolean(r.activo),
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
  return jsonResponse({ items }, 200, origin);
}

async function handleCreateUser(request, env, session, origin) {
  const body = await readJsonBody(request);
  const nombre = normalizeNamePart(body.nombre);
  const apellido = normalizeNamePart(body.apellido);
  const password = String(body.password ?? '');
  const genero = normalizeGender(body.genero);
  const requestedRole = body.role === 'admin' ? 'admin' : 'member';
  if (genero === 'F' && requestedRole === 'admin') {
    return jsonResponse(
      { error: 'Los permisos de organización y administración corresponden solo a cuentas de hermanos (hombres).' },
      400,
      origin
    );
  }
  const role = genero === 'F' ? 'member' : requestedRole;

  if (!nombre || !apellido) {
    return jsonResponse({ error: 'Ingresa nombre y apellido.' }, 400, origin);
  }
  if (password.length < 6 || password.length > 64) {
    return jsonResponse({ error: 'La contraseña debe tener entre 6 y 64 caracteres.' }, 400, origin);
  }

  const loginKey = buildLoginKey(nombre, apellido);
  const existing = await env.DB.prepare('SELECT id FROM usuarios WHERE login_key = ?').bind(loginKey).first();
  if (existing) {
    return jsonResponse({ error: 'Ya existe un usuario con ese nombre y apellido.' }, 409, origin);
  }

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await hashSecretPbkdf2(password, saltBytes);
  const vault = await encryptVaultSecret(password, env.SESSION_SIGNING_SECRET);
  const initVault = await encryptVaultSecret(password, env.SESSION_SIGNING_SECRET);
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO usuarios (nombre, apellido, login_key, role, genero, password_salt, password_hash, password_enc, password_iv, initial_password_enc, initial_password_iv, avatar_data, token_version, activo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, 1, ?, ?)`
  )
    .bind(
      nombre,
      apellido,
      loginKey,
      role,
      genero,
      saltHex,
      hashHex,
      vault.encHex,
      vault.ivHex,
      initVault.encHex,
      initVault.ivHex,
      now,
      now
    )
    .run();

  const created = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, avatar_data FROM usuarios WHERE login_key = ?'
  )
    .bind(loginKey)
    .first();

  await bumpDatasetRevision(env);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'create_user',
    `Creó cuenta: ${nombre} ${apellido} (${genderLabelEs(genero)} · ${role === 'admin' ? 'Administrador' : 'Consulta'})`
  );
  return jsonResponse({ ok: true, user: serializeUser(created) }, 201, origin);
}

async function handleUpdateUser(userId, request, env, session, origin) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return jsonResponse({ error: 'ID de usuario inválido.' }, 400, origin);
  }
  const target = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, avatar_data, token_version FROM usuarios WHERE id = ?'
  )
    .bind(targetId)
    .first();
  if (!target) {
    return jsonResponse({ error: 'Usuario no encontrado.' }, 404, origin);
  }

  const body = await readJsonBody(request);
  const nextGenero = body.genero !== undefined ? normalizeGender(body.genero) : normalizeGender(target.genero);
  let nextRole = body.role !== undefined ? (body.role === 'admin' ? 'admin' : 'member') : target.role === 'admin' ? 'admin' : 'member';

  if (targetId === Number(session.uid)) {
    if (nextRole !== 'admin') {
      return jsonResponse({ error: 'No puedes quitarte el rol de administrador a tu propia cuenta.' }, 400, origin);
    }
    if (nextGenero === 'F') {
      return jsonResponse({ error: 'Tu cuenta activa es administradora; no puede cambiar a Mujer.' }, 400, origin);
    }
  }

  if (nextGenero === 'F' && nextRole === 'admin') {
    if (body.role === 'admin') {
      return jsonResponse(
        { error: 'Los permisos de organización y administración corresponden solo a cuentas de hermanos (hombres).' },
        400,
        origin
      );
    }
    nextRole = 'member';
  }

  const roleChanged = nextRole !== (target.role === 'admin' ? 'admin' : 'member');
  const nextTv = roleChanged ? Number(target.token_version || 1) + 1 : Number(target.token_version || 1);
  const now = new Date().toISOString();

  await env.DB.prepare(
    'UPDATE usuarios SET genero = ?, role = ?, token_version = ?, updated_at = ? WHERE id = ?'
  )
    .bind(nextGenero, nextRole, nextTv, now, targetId)
    .run();

  const updated = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, avatar_data FROM usuarios WHERE id = ?'
  )
    .bind(targetId)
    .first();
  const user = serializeUser(updated);

  await bumpDatasetRevision(env);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'update_user',
    `Actualizó cuenta: ${user.fullName} (${genderLabelEs(user.genero)} · ${user.role === 'admin' ? 'Administrador' : 'Consulta'})`
  );
  return jsonResponse({ ok: true, user }, 200, origin);
}

async function handleResetUserPassword(userId, env, session, origin) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return jsonResponse({ error: 'ID de usuario inválido.' }, 400, origin);
  }
  if (targetId === Number(session.uid)) {
    return jsonResponse({ error: 'Para cambiar tu propia contraseña usa Mi cuenta y opciones.' }, 400, origin);
  }
  const target = await env.DB.prepare(
    'SELECT id, nombre, apellido, initial_password_enc, initial_password_iv, token_version FROM usuarios WHERE id = ?'
  )
    .bind(targetId)
    .first();
  if (!target) {
    return jsonResponse({ error: 'Usuario no encontrado.' }, 404, origin);
  }
  if (!target.initial_password_enc || !target.initial_password_iv) {
    return jsonResponse(
      { error: 'Esta cuenta no tiene una contraseña inicial guardada para restablecer.' },
      400,
      origin
    );
  }

  const originalPassword = await decryptVaultSecret(
    target.initial_password_enc,
    target.initial_password_iv,
    env.SESSION_SIGNING_SECRET
  );
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await hashSecretPbkdf2(originalPassword, saltBytes);
  const vault = await encryptVaultSecret(originalPassword, env.SESSION_SIGNING_SECRET);
  const nextTv = Number(target.token_version || 1) + 1;
  const now = new Date().toISOString();

  await env.DB.prepare(
    'UPDATE usuarios SET password_salt = ?, password_hash = ?, password_enc = ?, password_iv = ?, token_version = ?, updated_at = ? WHERE id = ?'
  )
    .bind(saltHex, hashHex, vault.encHex, vault.ivHex, nextTv, now, targetId)
    .run();

  const fullName = `${target.nombre} ${target.apellido}`.trim();
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'reset_user_password',
    `Restableció contraseña original de ${fullName} (sesiones cerradas)`
  );
  return jsonResponse(
    {
      ok: true,
      userId: targetId,
      fullName,
      restoredPassword: originalPassword,
      revoked: true,
    },
    200,
    origin
  );
}

async function handleDeleteUser(userId, env, session, origin) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return jsonResponse({ error: 'ID de usuario inválido.' }, 400, origin);
  }
  if (targetId === Number(session.uid)) {
    return jsonResponse({ error: 'No puedes eliminar tu propia cuenta activa.' }, 400, origin);
  }
  const target = await env.DB.prepare('SELECT id, nombre, apellido FROM usuarios WHERE id = ?').bind(targetId).first();
  if (!target) {
    return jsonResponse({ error: 'Usuario no encontrado.' }, 404, origin);
  }
  await env.DB.prepare('DELETE FROM usuarios WHERE id = ?').bind(targetId).run();
  await bumpDatasetRevision(env);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'delete_user',
    `Eliminó cuenta: ${target.nombre} ${target.apellido}`
  );
  return jsonResponse({ ok: true, deletedId: targetId }, 200, origin);
}

// ============================================================================
// Persistencia del dataset en D1
// ============================================================================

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
  await logAudit(env, session.user?.fullName || 'Administrador', 'save_dataset', `rev=${nextRevision} · ${summaryMsg}`);

  return jsonResponse({ ok: true, revision: nextRevision, meta: nextMeta }, 200, origin);
}

async function handleChangeGroupCode(request, env, session, origin) {
  const body = await readJsonBody(request);
  const newCode = String(body.newCode ?? '').trim();
  const revokeSessions = body.revokeSessions !== false;

  if (newCode.length < 4 || newCode.length > 32) {
    return jsonResponse({ error: 'La clave de invitado debe tener entre 4 y 32 caracteres.' }, 400, origin);
  }

  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await hashSecretPbkdf2(newCode, saltBytes);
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
    session.user?.fullName || 'Administrador',
    'change_group_code',
    revokeSessions ? `Clave de invitado actualizada · sesiones invitadas cerradas (v${nextVersion})` : 'Clave de invitado actualizada'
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
            authMode: 'accounts+guest-code',
            revision: Number(meta?.revision || 0),
          },
          200,
          origin
        );
      }

      if (request.method === 'POST' && path === '/api/auth/unlock') {
        return await handleUnlockGuest(request, env, origin);
      }

      if (request.method === 'POST' && path === '/api/auth/signin') {
        return await handleAccountSignIn(request, env, origin);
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
            isGuest: Boolean(session.isGuest),
            user: session.user || null,
            exp: session.exp,
          },
          200,
          origin
        );
      }

      if (request.method === 'PUT' && path === '/api/account/profile') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta para editar tu perfil.' }, 401, origin);
        }
        return await handleUpdateOwnProfile(request, env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/account/secret') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta para ver tu contraseña.' }, 401, origin);
        }
        return await handleRevealOwnPassword(env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/account/password') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta para cambiar tu contraseña.' }, 401, origin);
        }
        return await handleChangeOwnPassword(request, env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/dataset') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) {
          return jsonResponse({ error: 'Acceso restringido. Ingresa como invitado o inicia sesión.' }, 401, origin);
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
          return jsonResponse({ error: 'Solo los administradores pueden modificar los datos.' }, 403, origin);
        }
        return await handleSaveDataset(request, env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/admin/group-code') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Solo los administradores pueden cambiar la clave de invitado.' }, 403, origin);
        }
        return await handleChangeGroupCode(request, env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/admin/users') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
        }
        return await handleListUsers(env, origin);
      }

      if (request.method === 'POST' && path === '/api/admin/users') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
        }
        return await handleCreateUser(request, env, session, origin);
      }

      const resetUserMatch = /^\/api\/admin\/users\/(\d+)\/reset-password$/.exec(path);
      if (request.method === 'POST' && resetUserMatch) {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
        }
        return await handleResetUserPassword(resetUserMatch[1], env, session, origin);
      }

      const userItemMatch = /^\/api\/admin\/users\/(\d+)$/.exec(path);
      if (request.method === 'PUT' && userItemMatch) {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
        }
        return await handleUpdateUser(userItemMatch[1], request, env, session, origin);
      }

      if (request.method === 'DELETE' && userItemMatch) {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
        }
        return await handleDeleteUser(userItemMatch[1], env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/admin/audit') {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Acceso exclusivo de administradores.' }, 403, origin);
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
