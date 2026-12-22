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
const MAX_OUTING_PHOTO_CHARS = 480000;            // ~340 KB máx para foto del grupo de predicación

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

const ALL_PRIVILEGE_KEYS = ['territorios', 'reuniones', 'predicacion', 'anuncios', 'personas'];
const BROTHER_ONLY_PRIVILEGES = new Set(['territorios', 'reuniones', 'predicacion', 'anuncios']);
const PRIVILEGE_LABELS_ES = {
  territorios: 'Encargado de territorios',
  reuniones: 'Organizar reuniones',
  predicacion: 'Organizar predicación',
  anuncios: 'Publicar anuncios',
  personas: 'Actualizar fichas sordas',
};

function normalizePermissions(raw, genero = 'M', role = 'member') {
  const g = normalizeGender(genero);
  if (role === 'admin') {
    return {
      territorios: true,
      reuniones: true,
      predicacion: true,
      anuncios: true,
      personas: true,
    };
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      parsed = {};
    }
  }
  const obj = parsed && typeof parsed === 'object' ? parsed : {};
  const out = {};
  for (const key of ALL_PRIVILEGE_KEYS) {
    if (g === 'F' && BROTHER_ONLY_PRIVILEGES.has(key)) {
      out[key] = false;
    } else {
      out[key] = Boolean(obj[key]);
    }
  }
  return out;
}

function formatPermissionsSummary(permisos, role = 'member') {
  if (role === 'admin') return 'Administrador principal';
  const active = ALL_PRIVILEGE_KEYS.filter((k) => Boolean(permisos?.[k])).map((k) => PRIVILEGE_LABELS_ES[k]);
  return active.length ? active.join(', ') : 'Solo consulta';
}

function serializeUser(row) {
  if (!row) return null;
  const nombre = normalizeNamePart(row.nombre);
  const apellido = normalizeNamePart(row.apellido);
  const role = row.role === 'admin' ? 'admin' : 'member';
  const genero = normalizeGender(row.genero);
  return {
    id: Number(row.id),
    nombre,
    apellido,
    fullName: `${nombre} ${apellido}`.trim(),
    initials: computeInitials(nombre, apellido),
    role,
    genero,
    permisos: normalizePermissions(row.permisos_json ?? row.permisos, genero, role),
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

function validateOutingPhotoData(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str.length > MAX_OUTING_PHOTO_CHARS) {
    throw Object.assign(new Error('La foto de la salida es demasiado grande (máximo ~340 KB tras compresión).'), { status: 400 });
  }
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(str)) {
    throw Object.assign(new Error('Formato de foto no válido. Usa JPG, PNG o WebP.'), { status: 400 });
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
      'SELECT id, nombre, apellido, login_key, role, genero, permisos_json, avatar_data, token_version, activo FROM usuarios WHERE id = ?'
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

function todayChileIsoDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function readFullDataset(env, session = null) {
  const [kvRes, locRes, perRes, terRes, congRes, salRes, reuRes, anuRes, usrRes] = await env.DB.batch([
    env.DB.prepare("SELECT key, value_json FROM kv_store WHERE key IN ('categorias', 'meta')"),
    env.DB.prepare('SELECT data_json FROM localidades ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM personas ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM territorios ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM congregaciones ORDER BY LOWER(nombre) ASC'),
    env.DB.prepare('SELECT data_json FROM salidas ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM reuniones ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM anuncios ORDER BY fijado DESC, updated_at DESC'),
    env.DB.prepare(
      'SELECT id, nombre, apellido, role, genero, permisos_json, avatar_data FROM usuarios WHERE activo = 1 ORDER BY LOWER(nombre) ASC, LOWER(apellido) ASC'
    ),
  ]);

  let pendingProposals = 0;
  if (session?.uid) {
    if (session.role === 'admin') {
      const cntRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM propuestas_cambios WHERE estado = 'pendiente'").first();
      pendingProposals = Number(cntRow?.cnt || 0);
    } else {
      const cntRow = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM propuestas_cambios WHERE estado = 'pendiente' AND autor_usuario_id = ?"
      )
        .bind(Number(session.uid))
        .first();
      pendingProposals = Number(cntRow?.cnt || 0);
    }
  }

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
  const anuncios = (anuRes.results || []).map((r) => JSON.parse(r.data_json));
  const usuarios = (usrRes.results || []).map((r) => serializeUser(r));

  // Auto-marcar reuniones pasadas (fecha < hoy en Chile) como realizadas en D1
  const todayCl = todayChileIsoDate();
  const autoCompleteStmts = [];
  const autoNow = new Date().toISOString();
  for (const r of reuniones) {
    if (r && r.estado === 'programada' && /^\d{4}-\d{2}-\d{2}$/.test(String(r.fecha || '')) && r.fecha < todayCl) {
      r.estado = 'realizada';
      r.fecha_actualizacion = autoNow;
      autoCompleteStmts.push(
        env.DB.prepare('UPDATE reuniones SET estado = ?, data_json = ?, updated_at = ? WHERE id = ?').bind(
          'realizada',
          JSON.stringify(r),
          autoNow,
          String(r.id)
        )
      );
    }
  }
  if (autoCompleteStmts.length) {
    await runBatchedStatements(env.DB, autoCompleteStmts, 40);
  }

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
      anuncios,
      usuarios,
      meta: {
        ...(meta || { app: 'senasconecta', grupo: 'Grupo Señas Osorno' }),
        revision,
        almacenamiento: 'cloudflare-d1',
        pending_proposals: pendingProposals,
        totales: {
          localidades: localidades.length,
          personas: personas.length,
          territorios: territorios.length,
          congregaciones: congregaciones.length,
          territorios_congregaciones: congregaciones.reduce((s, c) => s + (Array.isArray(c.territorios) ? c.territorios.length : 0), 0),
          salidas: salidas.length,
          reuniones: reuniones.length,
          anuncios: anuncios.length,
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
    'SELECT id, nombre, apellido, login_key, role, genero, permisos_json, password_salt, password_hash, password_enc, password_iv, initial_password_enc, initial_password_iv, avatar_data, token_version, activo FROM usuarios WHERE login_key = ? AND activo = 1'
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
    'SELECT id, nombre, apellido, login_key, role, genero, permisos_json, avatar_data, token_version, activo FROM usuarios WHERE id = ?'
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
    'SELECT id, nombre, apellido, role, genero, permisos_json, password_salt, password_hash, avatar_data, token_version FROM usuarios WHERE id = ? AND activo = 1'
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
    'SELECT id, nombre, apellido, role, genero, permisos_json, CASE WHEN LENGTH(avatar_data) > 0 THEN 1 ELSE 0 END AS has_avatar, CASE WHEN LENGTH(initial_password_enc) > 0 THEN 1 ELSE 0 END AS has_initial_pwd, activo, created_at, updated_at FROM usuarios ORDER BY id ASC'
  ).all();
  const items = (results || []).map((r) => {
    const role = r.role === 'admin' ? 'admin' : 'member';
    const genero = normalizeGender(r.genero);
    return {
      id: Number(r.id),
      nombre: r.nombre,
      apellido: r.apellido,
      fullName: `${r.nombre} ${r.apellido}`.trim(),
      initials: computeInitials(r.nombre, r.apellido),
      role,
      genero,
      permisos: normalizePermissions(r.permisos_json, genero, role),
      hasAvatar: Boolean(r.has_avatar),
      canResetOriginal: Boolean(r.has_initial_pwd),
      activo: Boolean(r.activo),
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });
  return jsonResponse({ items }, 200, origin);
}

async function handleCreateUser(request, env, session, origin) {
  const body = await readJsonBody(request);
  const nombre = normalizeNamePart(body.nombre);
  const apellido = normalizeNamePart(body.apellido);
  const password = String(body.password ?? '');
  const genero = normalizeGender(body.genero);
  // Solo el administrador principal controla toda la plataforma; las cuentas creadas son usuarios con privilegios asignables.
  const role = 'member';
  const permisos = normalizePermissions(body.permisos, genero, role);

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
    `INSERT INTO usuarios (nombre, apellido, login_key, role, genero, permisos_json, password_salt, password_hash, password_enc, password_iv, initial_password_enc, initial_password_iv, avatar_data, token_version, activo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 1, 1, ?, ?)`
  )
    .bind(
      nombre,
      apellido,
      loginKey,
      role,
      genero,
      JSON.stringify(permisos),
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
    'SELECT id, nombre, apellido, role, genero, permisos_json, avatar_data FROM usuarios WHERE login_key = ?'
  )
    .bind(loginKey)
    .first();

  await bumpDatasetRevision(env);
  const permDesc = formatPermissionsSummary(permisos, role);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'create_user',
    `Creó cuenta: ${nombre} ${apellido} (${genderLabelEs(genero)} · ${permDesc})`
  );
  return jsonResponse({ ok: true, user: serializeUser(created) }, 201, origin);
}

async function handleUpdateUser(userId, request, env, session, origin) {
  const targetId = Number(userId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return jsonResponse({ error: 'ID de usuario inválido.' }, 400, origin);
  }
  const target = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, permisos_json, avatar_data, token_version FROM usuarios WHERE id = ?'
  )
    .bind(targetId)
    .first();
  if (!target) {
    return jsonResponse({ error: 'Usuario no encontrado.' }, 404, origin);
  }

  const body = await readJsonBody(request);
  const nextGenero = body.genero !== undefined ? normalizeGender(body.genero) : normalizeGender(target.genero);
  // Mantener intacto el rol de la cuenta (solo el administrador principal tiene rol admin).
  const nextRole = target.role === 'admin' ? 'admin' : 'member';

  if (targetId === Number(session.uid) && nextGenero === 'F') {
    return jsonResponse({ error: 'Tu cuenta principal administradora debe mantenerse como Hombre.' }, 400, origin);
  }

  const nextPermisos = normalizePermissions(
    body.permisos !== undefined ? body.permisos : target.permisos_json,
    nextGenero,
    nextRole
  );

  const nextTv = Number(target.token_version || 1);
  const now = new Date().toISOString();

  await env.DB.prepare(
    'UPDATE usuarios SET genero = ?, role = ?, permisos_json = ?, token_version = ?, updated_at = ? WHERE id = ?'
  )
    .bind(nextGenero, nextRole, JSON.stringify(nextPermisos), nextTv, now, targetId)
    .run();

  const updated = await env.DB.prepare(
    'SELECT id, nombre, apellido, role, genero, permisos_json, avatar_data FROM usuarios WHERE id = ?'
  )
    .bind(targetId)
    .first();
  const user = serializeUser(updated);

  await bumpDatasetRevision(env);
  const permDesc = formatPermissionsSummary(user.permisos, user.role);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'update_user',
    `Actualizó cuenta: ${user.fullName} (${genderLabelEs(user.genero)} · ${permDesc})`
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
// Propuestas de cambios pendientes de confirmación del administrador
// ============================================================================

function asPositiveIntOrNull(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sanitizeSafeUrl(val) {
  const s = String(val ?? '').trim();
  return /^https?:\/\/\S+$/i.test(s) ? s.slice(0, 500) : '';
}

function sanitizeReunionRows(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object')
    .slice(0, 30)
    .map((item) => ({
      parte: String(item.parte ?? '').trim().slice(0, 140),
      persona: String(item.persona ?? '').trim().slice(0, 120),
      usuario_id: asPositiveIntOrNull(item.usuario_id),
      ayudante: String(item.ayudante ?? '').trim().slice(0, 120),
      ayudante_usuario_id: asPositiveIntOrNull(item.ayudante_usuario_id),
    }))
    .filter((item) => item.parte || item.persona || item.usuario_id || item.ayudante || item.ayudante_usuario_id);
}

function sanitizeReunionPayload(raw, fallbackId = '', nowIso = new Date().toISOString()) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fecha = String(r.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw Object.assign(new Error('Cada reunión debe incluir una fecha válida (AAAA-MM-DD).'), { status: 400 });
  }
  const rawHora = String(r.hora ?? '').trim();
  const hm = /^(\d{1,2}):(\d{2})/.exec(rawHora);
  const hora = hm ? `${hm[1].padStart(2, '0')}:${hm[2]}` : '';
  const rawTipo = String(r.tipo_reunion ?? 'fin_de_semana').trim().toLowerCase();
  const tipo_reunion = ['entre_semana', 'fin_de_semana', 'especial'].includes(rawTipo) ? rawTipo : 'fin_de_semana';
  const rawMod = String(r.modalidad ?? 'interpretada_los_notros').trim().toLowerCase();
  const modalidad = ['interpretada_los_notros', 'completa_senas', 'otra'].includes(rawMod)
    ? rawMod
    : 'interpretada_los_notros';
  const rawDisc = String(r.discurso_tipo ?? '').trim().toLowerCase();
  const discurso_tipo = ['', 'video_grabado', 'invitado', 'local'].includes(rawDisc) ? rawDisc : '';
  const rawEstado = String(r.estado ?? 'programada').trim().toLowerCase();
  const estado = ['programada', 'realizada', 'cancelada'].includes(rawEstado) ? rawEstado : 'programada';
  const eq = r.equipo_tecnico && typeof r.equipo_tecnico === 'object' ? r.equipo_tecnico : {};
  const id = String(r.id || fallbackId || `reu-${fecha}-${crypto.randomUUID().slice(0, 6)}`).trim().slice(0, 80);

  return {
    id,
    fecha,
    hora,
    tipo_reunion,
    modalidad,
    modalidad_detalle: String(r.modalidad_detalle ?? '').trim().slice(0, 180),
    lugar: String(r.lugar ?? '').trim().slice(0, 180) || 'Por definir',
    zoom_url: sanitizeSafeUrl(r.zoom_url),
    zoom_id: String(r.zoom_id ?? '').trim().slice(0, 60),
    zoom_clave: String(r.zoom_clave ?? '').trim().slice(0, 60),
    discurso_tipo: tipo_reunion === 'entre_semana' ? '' : discurso_tipo,
    discurso_orador: tipo_reunion === 'entre_semana' ? '' : String(r.discurso_orador ?? '').trim().slice(0, 140),
    discurso_orador_usuario_id: tipo_reunion === 'entre_semana' ? null : asPositiveIntOrNull(r.discurso_orador_usuario_id),
    discurso_titulo: tipo_reunion === 'entre_semana' ? '' : String(r.discurso_titulo ?? '').trim().slice(0, 200),
    interpretes: modalidad === 'completa_senas' ? [] : sanitizeReunionRows(r.interpretes),
    equipo_tecnico: {
      video: (String(eq.video ?? '').trim() || String(eq.audio_zoom ?? '').trim()).slice(0, 120),
      video_usuario_id: asPositiveIntOrNull(eq.video_usuario_id) || asPositiveIntOrNull(eq.audio_zoom_usuario_id),
      audio_zoom: '',
      audio_zoom_usuario_id: null,
      acomodador: String(eq.acomodador ?? '').trim().slice(0, 120),
      acomodador_usuario_id: asPositiveIntOrNull(eq.acomodador_usuario_id),
    },
    asignaciones: sanitizeReunionRows(r.asignaciones),
    notas: String(r.notas ?? '').trim().slice(0, 800),
    estado,
    fecha_creacion: String(r.fecha_creacion || nowIso),
    fecha_actualizacion: nowIso,
  };
}

function sanitizeSalidaPayload(raw, fallbackId, nowIso) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const fecha = String(s.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error('La fecha de la salida debe tener formato AAAA-MM-DD.');
  }
  const hm = /^(\d{1,2}):(\d{2})/.exec(String(s.hora ?? '').trim());
  const hora = hm ? `${hm[1].padStart(2, '0')}:${hm[2]}` : '16:00';
  const rawTipo = String(s.tipo ?? '').trim().toLowerCase();
  const tipo = rawTipo === 'datos_sordos' ? 'datos_sordos' : rawTipo === 'zoom_cartas' ? 'zoom_cartas' : 'territorio';
  const rawEstado = String(s.estado ?? 'programada').trim().toLowerCase();
  const estado = ['programada', 'realizada', 'cancelada'].includes(rawEstado) ? rawEstado : 'programada';
  const rand = crypto.randomUUID().slice(0, 6);
  const id = String(fallbackId || s.id || `sal-${fecha.replace(/-/g, '')}-${hora.replace(':', '')}-${rand}`).trim();
  const puntoUrl = String(s.punto_mapa_url ?? '').trim();
  const safeUrl = /^https?:\/\//i.test(puntoUrl) ? puntoUrl.slice(0, 500) : '';
  const puntoLat = Number.isFinite(Number(s.punto_lat)) && s.punto_lat !== null && s.punto_lat !== '' ? Number(s.punto_lat) : null;
  const puntoLng = Number.isFinite(Number(s.punto_lng)) && s.punto_lng !== null && s.punto_lng !== '' ? Number(s.punto_lng) : null;
  const personas_ids =
    tipo === 'datos_sordos' && Array.isArray(s.personas_ids)
      ? Array.from(new Set(s.personas_ids.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)))
      : [];
  return {
    id,
    fecha,
    hora,
    tipo,
    punto_encuentro: String(s.punto_encuentro ?? '').trim().slice(0, 180) || (tipo === 'zoom_cartas' ? 'Zoom' : 'Por definir'),
    punto_lat: puntoLat,
    punto_lng: puntoLng,
    punto_mapa_url: safeUrl,
    congregacion_id: tipo === 'territorio' ? String(s.congregacion_id ?? '').trim().slice(0, 100) : '',
    territorio_id: tipo === 'territorio' ? String(s.territorio_id ?? '').trim().slice(0, 100) : '',
    personas_ids,
    encargado: String(s.encargado ?? '').trim().slice(0, 120),
    encargado_usuario_id: asPositiveIntOrNull(s.encargado_usuario_id),
    foto_grupo_data: validateOutingPhotoData(s.foto_grupo_data),
    notas: String(s.notas ?? '').trim().slice(0, 800),
    estado,
    fecha_creacion: String(s.fecha_creacion || nowIso),
    fecha_actualizacion: nowIso,
  };
}

function sanitizeAnuncioPayload(raw, fallbackId, autorUser, nowIso) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const titulo = String(a.titulo ?? '').trim().slice(0, 140);
  const mensaje = String(a.mensaje ?? '').trim().slice(0, 2000);
  if (!titulo && !mensaje) {
    throw new Error('Escribe al menos un título o mensaje para el anuncio.');
  }
  const rawPrio = String(a.prioridad ?? 'informativo').trim().toLowerCase();
  const prioridad = ['informativo', 'importante', 'urgente'].includes(rawPrio) ? rawPrio : 'informativo';
  const expRaw = String(a.expira_en ?? '').slice(0, 10);
  const expira_en = /^\d{4}-\d{2}-\d{2}$/.test(expRaw) ? expRaw : '';
  const urlRaw = String(a.enlace_url ?? '').trim();
  const enlace_url = /^https?:\/\//i.test(urlRaw) ? urlRaw.slice(0, 500) : '';
  const rand = crypto.randomUUID().slice(0, 6);
  const id = String(fallbackId || a.id || `anu-${nowIso.slice(0, 10).replace(/-/g, '')}-${rand}`).trim();
  return {
    id,
    titulo: titulo || 'Anuncio importante',
    mensaje,
    prioridad,
    fijado: Boolean(a.fijado),
    activo: a.activo === false ? false : true,
    expira_en,
    enlace_url,
    enlace_texto: String(a.enlace_texto ?? '').trim().slice(0, 80),
    autor: String(a.autor || autorUser?.fullName || '').trim().slice(0, 100),
    autor_usuario_id: asPositiveIntOrNull(a.autor_usuario_id) || asPositiveIntOrNull(autorUser?.id),
    fecha_creacion: String(a.fecha_creacion || nowIso),
    fecha_actualizacion: nowIso,
  };
}

function sanitizeTriFlag(v) {
  if (v === 1 || v === '1' || v === true) return 1;
  if (v === 0 || v === '0' || v === false) return 0;
  return null;
}

function sanitizePersonaFields(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const lat = p.latitud !== null && p.latitud !== undefined && p.latitud !== '' && Number.isFinite(Number(p.latitud)) ? Number(p.latitud) : null;
  const lng = p.longitud !== null && p.longitud !== undefined && p.longitud !== '' && Number.isFinite(Number(p.longitud)) ? Number(p.longitud) : null;
  const rawMapUrl = String(p.mapa_url ?? p.google_maps_url ?? '').trim();
  const safeMapUrl = /^https?:\/\//i.test(rawMapUrl) ? rawMapUrl.slice(0, 500) : '';
  const etiquetas = Array.isArray(p.etiquetas)
    ? Array.from(new Set(p.etiquetas.map((t) => String(t ?? '').trim().slice(0, 40)).filter(Boolean))).slice(0, 20)
    : [];
  return {
    nombre: String(p.nombre ?? '').trim().slice(0, 120),
    apellido: String(p.apellido ?? '').trim().slice(0, 120),
    localidad_id: asPositiveIntOrNull(p.localidad_id),
    sector: String(p.sector ?? '').trim().slice(0, 140),
    direccion: String(p.direccion ?? '').trim().slice(0, 260),
    referencia_acceso: String(p.referencia_acceso ?? '').trim().slice(0, 300),
    telefono: String(p.telefono ?? '').trim().slice(0, 100),
    disponibilidad: String(p.disponibilidad ?? '').trim().slice(0, 180),
    latitud: lat,
    longitud: lng,
    mapa_url: safeMapUrl,
    usa_lsch: sanitizeTriFlag(p.usa_lsch),
    nivel_lsch: String(p.nivel_lsch ?? 'por_confirmar').trim().slice(0, 60) || 'por_confirmar',
    medio_comunicacion: String(p.medio_comunicacion ?? 'por_confirmar').trim().slice(0, 60) || 'por_confirmar',
    prefiere_escrita: sanitizeTriFlag(p.prefiere_escrita),
    necesita_interpretacion: sanitizeTriFlag(p.necesita_interpretacion),
    observaciones_comunicacion: String(p.observaciones_comunicacion ?? '').trim().slice(0, 600),
    estado: String(p.estado ?? 'por_confirmar').trim().slice(0, 60) || 'por_confirmar',
    fecha_incorporacion: /^\d{4}-\d{2}-\d{2}/.test(String(p.fecha_incorporacion ?? '')) ? String(p.fecha_incorporacion).slice(0, 10) : '',
    fecha_ultima_visita: /^\d{4}-\d{2}-\d{2}/.test(String(p.fecha_ultima_visita ?? '')) ? String(p.fecha_ultima_visita).slice(0, 10) : '',
    proxima_accion: String(p.proxima_accion ?? '').trim().slice(0, 300),
    etiquetas,
    observaciones: String(p.observaciones ?? '').trim().slice(0, 2500),
    consentimiento_registrado: p.consentimiento_registrado ? 1 : 0,
  };
}

function serializeProposalRow(row) {
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    id: Number(row.id),
    tipo: row.tipo,
    autor_usuario_id: Number(row.autor_usuario_id),
    autor_nombre: row.autor_nombre,
    titulo: row.titulo,
    resumen: row.resumen || '',
    payload,
    estado: row.estado,
    revisado_por: row.revisado_por || '',
    comentario_admin: row.comentario_admin || '',
    created_at: row.created_at,
    reviewed_at: row.reviewed_at || '',
  };
}

async function handleListProposals(env, session, origin) {
  let rows = [];
  if (session.role === 'admin') {
    const [pendRes, revRes] = await env.DB.batch([
      env.DB.prepare("SELECT * FROM propuestas_cambios WHERE estado = 'pendiente' ORDER BY id DESC LIMIT 80"),
      env.DB.prepare("SELECT * FROM propuestas_cambios WHERE estado != 'pendiente' ORDER BY id DESC LIMIT 25"),
    ]);
    rows = [...(pendRes.results || []), ...(revRes.results || [])];
  } else {
    const res = await env.DB.prepare(
      'SELECT * FROM propuestas_cambios WHERE autor_usuario_id = ? ORDER BY id DESC LIMIT 40'
    )
      .bind(Number(session.uid))
      .all();
    rows = res.results || [];
  }
  const items = rows.map(serializeProposalRow);
  const pendingCount = items.filter((p) => p.estado === 'pendiente').length;
  return jsonResponse({ items, pendingCount }, 200, origin);
}

async function handleCreateProposal(request, env, session, origin) {
  const body = await readJsonBody(request);
  const tipo = String(body.tipo ?? '').trim();
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
  const user = session.user;
  const now = new Date().toISOString();

  if (!user || !session.uid) {
    return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para enviar cambios.' }, 401, origin);
  }

  let cleanPayload = null;
  let titulo = '';
  let resumen = '';

  if (tipo === 'reporte_territorio') {
    const salidaId = String(payload.salida_id ?? '').trim();
    const congId = String(payload.congregacion_id ?? '').trim();
    const terrId = String(payload.territorio_id ?? '').trim();
    if (!congId || !terrId) {
      return jsonResponse({ error: 'Falta indicar la congregación y el territorio.' }, 400, origin);
    }

    const congRow = await env.DB.prepare('SELECT id, nombre, data_json FROM congregaciones WHERE id = ?')
      .bind(congId)
      .first();
    if (!congRow) {
      return jsonResponse({ error: 'La congregación indicada no existe.' }, 404, origin);
    }
    const congObj = JSON.parse(congRow.data_json);
    const terrObj = (congObj.territorios || []).find((t) => t.id === terrId);
    if (!terrObj) {
      return jsonResponse({ error: 'El territorio indicado no existe en esta congregación.' }, 404, origin);
    }

    let salidaObj = null;
    if (salidaId) {
      const salRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?').bind(salidaId).first();
      if (salRow) salidaObj = JSON.parse(salRow.data_json);
    }

    // Verificar autorización: admin, encargado de territorios, capitán de la salida o encargado asignado del territorio
    const userKey = buildLoginKey(user.nombre, user.apellido);
    const isOutingCaptain =
      salidaObj &&
      (Number(salidaObj.encargado_usuario_id) === Number(user.id) ||
        (salidaObj.encargado && buildLoginKey(salidaObj.encargado, '') === userKey));
    const isTerrCaptain =
      Number(terrObj.encargado_usuario_id) === Number(user.id) ||
      (terrObj.encargado && buildLoginKey(terrObj.encargado, '') === userKey);
    const hasTerrPrivilege = user.genero === 'M' && Boolean(user.permisos?.territorios);

    if (session.role !== 'admin' && !hasTerrPrivilege && !isOutingCaptain && !isTerrCaptain) {
      return jsonResponse(
        { error: 'Solo el encargado de territorios o el hermano asignado para capitanear esta salida puede reportar su avance.' },
        403,
        origin
      );
    }

    const accion = payload.accion === 'reabrir' ? 'reabrir' : 'reportar';
    const estadoTerr =
      accion === 'reabrir'
        ? 'pendiente'
        : payload.estado_territorio === 'completado'
          ? 'completado'
          : 'en_progreso';
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.fecha ?? '').slice(0, 10))
      ? String(payload.fecha).slice(0, 10)
      : now.slice(0, 10);
    const marcarSalida = accion === 'reabrir' ? false : Boolean(payload.marcar_salida_realizada);
    const notas = String(payload.notas ?? '').trim().slice(0, 800);
    const fotoGrupoData = payload.foto_grupo_data ? validateOutingPhotoData(payload.foto_grupo_data) : '';

    const existingMzs = Array.isArray(terrObj.manzanas) ? terrObj.manzanas : [];
    const validNums = new Set(existingMzs.map((m) => String(m.numero)));
    let doneList =
      accion === 'reabrir'
        ? []
        : Array.isArray(payload.manzanas_completadas)
          ? Array.from(new Set(payload.manzanas_completadas.map((n) => String(n).trim()).filter((n) => validNums.has(n))))
          : [];
    if (accion !== 'reabrir' && estadoTerr === 'completado' && existingMzs.length) {
      doneList = existingMzs.map((m) => String(m.numero));
    }
    const doneSet = new Set(doneList);
    const pendingList = existingMzs.map((m) => String(m.numero)).filter((n) => !doneSet.has(n));

    cleanPayload = {
      accion,
      salida_id: salidaObj ? salidaObj.id : '',
      salida_fecha: salidaObj ? salidaObj.fecha : fecha,
      congregacion_id: congObj.id,
      congregacion_nombre: congObj.nombre,
      territorio_id: terrObj.id,
      territorio_nombre: terrObj.nombre || `Territorio N° ${terrObj.numero}`,
      territorio_sector: terrObj.sector || '',
      estado_territorio: estadoTerr,
      marcar_salida_realizada: marcarSalida,
      fecha,
      manzanas_total: existingMzs.length,
      manzanas_completadas: doneList,
      manzanas_pendientes: pendingList,
      notas,
      ...(fotoGrupoData ? { foto_grupo_data: fotoGrupoData } : {}),
    };

    const statusLabel = accion === 'reabrir' ? 'Reabrir nueva vuelta' : estadoTerr === 'completado' ? 'Finalizado' : 'Parcial';
    titulo = `${cleanPayload.territorio_nombre} · ${congObj.nombre} (${statusLabel})`;
    const mzSummary =
      accion === 'reabrir'
        ? 'Reiniciar manzanas para nueva vuelta conservando última fecha'
        : existingMzs.length
          ? pendingList.length
            ? `${doneList.length}/${existingMzs.length} manzanas completadas · Faltaron: ${pendingList.join(', ')}`
            : `Todas las manzanas completadas (${existingMzs.length}/${existingMzs.length})`
          : estadoTerr === 'completado'
            ? 'Marcado como finalizado'
            : 'Marcado con trabajo pendiente';
    resumen = [mzSummary, notas ? `Notas: ${notas}` : ''].filter(Boolean).join(' · ');
  } else if (['reunion_crear', 'reunion_editar', 'reunion_eliminar', 'reuniones_lote'].includes(tipo)) {
    const canManageMeetings =
      session.role === 'admin' || (user.genero === 'M' && Boolean(user.permisos?.reuniones));
    if (!canManageMeetings) {
      return jsonResponse(
        { error: 'No tienes permiso habilitado para proponer asignaciones de reuniones.' },
        403,
        origin
      );
    }

    if (tipo === 'reunion_crear') {
      const reu = sanitizeReunionPayload(payload.reunion || payload, '', now);
      cleanPayload = { reunion: reu };
      titulo = `Nueva reunión · ${reu.fecha}${reu.hora ? ` (${reu.hora})` : ''}`;
      resumen = `${reu.modalidad === 'completa_senas' ? '100% en Señas' : 'Interpretada · Los Notros'} · ${reu.lugar}`;
    } else if (tipo === 'reunion_editar') {
      const targetId = String(payload.reunion_id || payload.reunion?.id || '').trim();
      if (!targetId) {
        return jsonResponse({ error: 'Falta el identificador de la reunión a editar.' }, 400, origin);
      }
      const existingRow = await env.DB.prepare('SELECT id FROM reuniones WHERE id = ?').bind(targetId).first();
      if (!existingRow) {
        return jsonResponse({ error: 'La reunión indicada no existe.' }, 404, origin);
      }
      const reu = sanitizeReunionPayload(payload.reunion || payload, targetId, now);
      cleanPayload = { reunion_id: targetId, reunion: reu };
      titulo = `Editar reunión · ${reu.fecha}${reu.hora ? ` (${reu.hora})` : ''}`;
      resumen = `${reu.modalidad === 'completa_senas' ? '100% en Señas' : 'Interpretada · Los Notros'} · ${reu.lugar}`;
    } else if (tipo === 'reunion_eliminar') {
      const targetId = String(payload.reunion_id || '').trim();
      if (!targetId) {
        return jsonResponse({ error: 'Falta el identificador de la reunión a eliminar.' }, 400, origin);
      }
      const existingRow = await env.DB.prepare('SELECT id, fecha, data_json FROM reuniones WHERE id = ?')
        .bind(targetId)
        .first();
      if (!existingRow) {
        return jsonResponse({ error: 'La reunión indicada no existe.' }, 404, origin);
      }
      const prevReu = JSON.parse(existingRow.data_json);
      cleanPayload = { reunion_id: targetId, fecha: prevReu.fecha, lugar: prevReu.lugar || '' };
      titulo = `Eliminar reunión · ${prevReu.fecha}`;
      resumen = prevReu.lugar || 'Reunión programada';
    } else if (tipo === 'reuniones_lote') {
      const rawList = Array.isArray(payload.reuniones) ? payload.reuniones : [];
      if (!rawList.length) {
        return jsonResponse({ error: 'La planilla no contiene reuniones válidas para enviar.' }, 400, origin);
      }
      if (rawList.length > 60) {
        return jsonResponse({ error: 'Máximo 60 reuniones por carga de planilla.' }, 400, origin);
      }
      const reuniones = rawList.map((item) => sanitizeReunionPayload(item, '', now));
      const fileName = String(payload.archivo || 'Planilla Excel').trim().slice(0, 120);
      cleanPayload = { archivo: fileName, reuniones };
      const fechas = reuniones.map((r) => r.fecha).sort();
      titulo = `Planilla de reuniones (${reuniones.length})`;
      resumen = `${fileName} · Del ${fechas[0]} al ${fechas[fechas.length - 1]}`;
    }
  } else if (['salida_crear', 'salida_editar', 'salida_eliminar'].includes(tipo)) {
    const canManagePredicacion =
      session.role === 'admin' || (user.genero === 'M' && Boolean(user.permisos?.predicacion));
    const modeLabel = (t) => (t === 'zoom_cartas' ? 'Cartas / llamadas Zoom' : t === 'datos_sordos' ? 'Datos sordos' : 'Censo en auto');
    if (tipo === 'salida_crear') {
      if (!canManagePredicacion) {
        return jsonResponse({ error: 'No tienes privilegio habilitado para organizar predicaciones.' }, 403, origin);
      }
      const sal = sanitizeSalidaPayload(payload.salida || payload, '', now);
      cleanPayload = { salida: sal };
      titulo = `Nueva predicación · ${sal.fecha} (${sal.hora})`;
      resumen = [modeLabel(sal.tipo), sal.punto_encuentro, sal.encargado].filter(Boolean).join(' · ');
    } else if (tipo === 'salida_editar') {
      const targetId = String(payload.salida_id || payload.salida?.id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador de la salida.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'La salida indicada no existe.' }, 404, origin);
      const prevSal = JSON.parse(existingRow.data_json);
      const isCaptainOfSalida =
        Number(prevSal.encargado_usuario_id) === Number(user.id) ||
        normalizeLoginText(prevSal.encargado) === normalizeLoginText(user.fullName);
      if (!canManagePredicacion && !isCaptainOfSalida) {
        return jsonResponse(
          { error: 'Solo el capitán asignado o quien tenga privilegio de predicación puede actualizar esta salida.' },
          403,
          origin
        );
      }
      const incoming = payload.salida || payload || {};
      const reportNote = String(payload.notas_reporte || '').trim().slice(0, 600);
      const isSoloFoto = Boolean(payload.solo_foto);
      const hasPhotoUpdate = incoming.foto_grupo_data !== undefined || payload.foto_grupo_data !== undefined;
      const incomingPhoto = hasPhotoUpdate
        ? validateOutingPhotoData(
            incoming.foto_grupo_data !== undefined ? incoming.foto_grupo_data : payload.foto_grupo_data
          )
        : undefined;
      let nextSource;
      if (canManagePredicacion) {
        nextSource = {
          ...prevSal,
          ...incoming,
          ...(hasPhotoUpdate ? { foto_grupo_data: incomingPhoto } : {}),
        };
      } else if (isSoloFoto) {
        nextSource = {
          ...prevSal,
          foto_grupo_data: incomingPhoto ?? '',
        };
      } else {
        const mergedNotes = reportNote
          ? prevSal.notas && !prevSal.notas.includes(reportNote)
            ? `${prevSal.notas} · ${reportNote}`
            : reportNote
          : prevSal.notas || '';
        nextSource = {
          ...prevSal,
          estado: 'realizada',
          notas: mergedNotes,
          ...(hasPhotoUpdate ? { foto_grupo_data: incomingPhoto } : {}),
        };
      }
      const sal = sanitizeSalidaPayload(nextSource, targetId, now);
      cleanPayload = {
        salida_id: targetId,
        salida: sal,
        ...(reportNote ? { notas_reporte: reportNote } : {}),
        ...(isSoloFoto ? { solo_foto: true } : {}),
      };
      titulo = isSoloFoto
        ? `Foto del grupo · ${sal.fecha} (${sal.hora})`
        : !canManagePredicacion || (prevSal.estado !== 'realizada' && sal.estado === 'realizada')
          ? `Salida realizada · ${sal.fecha} (${sal.hora})`
          : `Editar predicación · ${sal.fecha} (${sal.hora})`;
      resumen = [
        modeLabel(sal.tipo),
        sal.punto_encuentro,
        isSoloFoto
          ? sal.foto_grupo_data
            ? 'Foto del grupo adjunta'
            : 'Quitar foto del grupo'
          : reportNote || (sal.estado !== 'programada' ? `Estado: ${sal.estado}` : ''),
        !isSoloFoto && hasPhotoUpdate && sal.foto_grupo_data ? 'Incluye foto del grupo' : '',
        sal.encargado,
      ]
        .filter(Boolean)
        .join(' · ');
    } else if (tipo === 'salida_eliminar') {
      if (!canManagePredicacion) {
        return jsonResponse({ error: 'No tienes privilegio habilitado para organizar predicaciones.' }, 403, origin);
      }
      const targetId = String(payload.salida_id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador de la salida.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'La salida indicada no existe.' }, 404, origin);
      const prevSal = JSON.parse(existingRow.data_json);
      cleanPayload = { salida_id: targetId, fecha: prevSal.fecha, hora: prevSal.hora, punto_encuentro: prevSal.punto_encuentro || '' };
      titulo = `Eliminar predicación · ${prevSal.fecha} (${prevSal.hora})`;
      resumen = prevSal.punto_encuentro || 'Salida programada';
    }
  } else if (['anuncio_crear', 'anuncio_editar', 'anuncio_eliminar'].includes(tipo)) {
    const canManageAnuncios =
      session.role === 'admin' || (user.genero === 'M' && Boolean(user.permisos?.anuncios));
    if (!canManageAnuncios) {
      return jsonResponse({ error: 'No tienes privilegio habilitado para publicar anuncios en el mural.' }, 403, origin);
    }
    if (tipo === 'anuncio_crear') {
      const anu = sanitizeAnuncioPayload(payload.anuncio || payload, '', user, now);
      cleanPayload = { anuncio: anu };
      titulo = `Nuevo anuncio · ${anu.titulo}`;
      resumen = anu.mensaje.slice(0, 220) || 'Aviso para el mural de Inicio';
    } else if (tipo === 'anuncio_editar') {
      const targetId = String(payload.anuncio_id || payload.anuncio?.id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador del anuncio.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM anuncios WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'El anuncio indicado no existe.' }, 404, origin);
      const prevAnu = JSON.parse(existingRow.data_json);
      const anu = sanitizeAnuncioPayload({ ...prevAnu, ...(payload.anuncio || payload) }, targetId, user, now);
      cleanPayload = { anuncio_id: targetId, anuncio: anu };
      titulo = `Editar anuncio · ${anu.titulo}`;
      resumen = anu.mensaje.slice(0, 220) || 'Actualización en el mural';
    } else if (tipo === 'anuncio_eliminar') {
      const targetId = String(payload.anuncio_id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador del anuncio.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM anuncios WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'El anuncio indicado no existe.' }, 404, origin);
      const prevAnu = JSON.parse(existingRow.data_json);
      cleanPayload = { anuncio_id: targetId, titulo: prevAnu.titulo || 'Anuncio' };
      titulo = `Eliminar anuncio · ${prevAnu.titulo || 'Mural'}`;
      resumen = (prevAnu.mensaje || '').slice(0, 200);
    }
  } else if (['persona_crear', 'persona_editar', 'persona_visita'].includes(tipo)) {
    const canManagePersonas = session.role === 'admin' || Boolean(user.permisos?.personas);
    if (!canManagePersonas) {
      return jsonResponse({ error: 'No tienes privilegio habilitado para actualizar fichas de personas sordas.' }, 403, origin);
    }
    if (tipo === 'persona_crear') {
      const fields = sanitizePersonaFields(payload.persona || payload);
      if (!fields.nombre) {
        return jsonResponse({ error: 'El nombre de la persona es obligatorio.' }, 400, origin);
      }
      cleanPayload = { persona: fields };
      const full = `${fields.nombre} ${fields.apellido}`.trim();
      titulo = `Nueva ficha sorda · ${full}`;
      resumen = [fields.sector, fields.direccion, fields.observaciones?.slice(0, 120)].filter(Boolean).join(' · ') || 'Nueva persona sorda';
    } else if (tipo === 'persona_editar') {
      const targetId = Number(payload.persona_id || payload.persona?.id || 0);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        return jsonResponse({ error: 'Falta el identificador de la persona.' }, 400, origin);
      }
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM personas WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'La persona indicada no existe.' }, 404, origin);
      const prevPer = JSON.parse(existingRow.data_json);
      const fields = sanitizePersonaFields({ ...prevPer, ...(payload.persona || payload) });
      if (!fields.nombre) return jsonResponse({ error: 'El nombre de la persona es obligatorio.' }, 400, origin);
      cleanPayload = { persona_id: targetId, codigo_interno: prevPer.codigo_interno || '', persona: fields };
      const full = `${fields.nombre} ${fields.apellido}`.trim();
      titulo = `Actualizar ficha · ${full}${prevPer.codigo_interno ? ` (${prevPer.codigo_interno})` : ''}`;
      resumen = [fields.sector, fields.direccion, fields.observaciones?.slice(0, 120)].filter(Boolean).join(' · ') || 'Actualización de ficha';
    } else if (tipo === 'persona_visita') {
      const targetId = Number(payload.persona_id || 0);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        return jsonResponse({ error: 'Falta el identificador de la persona.' }, 400, origin);
      }
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM personas WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'La persona indicada no existe.' }, 404, origin);
      const prevPer = JSON.parse(existingRow.data_json);
      const fecha = /^\d{4}-\d{2}-\d{2}/.test(String(payload.fecha_visita || payload.fecha || ''))
        ? String(payload.fecha_visita || payload.fecha).slice(0, 10)
        : now.slice(0, 10);
      const tipoVisita = String(payload.tipo_visita || payload.tipo || 'visita_presencial').trim().slice(0, 40);
      const estado = String(payload.estado || prevPer.estado || 'por_confirmar').trim().slice(0, 60);
      const nota = String(payload.nota ?? payload.notas ?? '').trim().slice(0, 800);
      const proximaAccion = String(payload.proxima_accion ?? '').trim().slice(0, 300);
      const full = `${prevPer.nombre || ''} ${prevPer.apellido || ''}`.trim();
      cleanPayload = {
        persona_id: targetId,
        persona_nombre: full,
        codigo_interno: prevPer.codigo_interno || '',
        fecha_visita: fecha,
        tipo_visita: tipoVisita,
        estado,
        nota,
        proxima_accion: proximaAccion,
      };
      titulo = `Registrar visita · ${full}`;
      resumen = [fecha, nota || 'Sin notas adicionales'].filter(Boolean).join(' · ');
    }
  } else {
    return jsonResponse({ error: 'Tipo de propuesta no soportado.' }, 400, origin);
  }

  const insertRes = await env.DB.prepare(
    `INSERT INTO propuestas_cambios (tipo, autor_usuario_id, autor_nombre, titulo, resumen, payload_json, estado, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pendiente', ?)`
  )
    .bind(tipo, Number(user.id), user.fullName, titulo, resumen.slice(0, 500), JSON.stringify(cleanPayload), now)
    .run();

  const newId = Number(insertRes?.meta?.last_row_id || 0);
  const createdRow = await env.DB.prepare('SELECT * FROM propuestas_cambios WHERE id = ?').bind(newId).first();

  await bumpDatasetRevision(env);
  await logAudit(env, user.fullName, 'create_proposal', `Propuesta #${newId} (${tipo}): ${titulo}`);
  return jsonResponse({ ok: true, proposal: serializeProposalRow(createdRow) }, 201, origin);
}

async function handleApproveProposal(proposalId, request, env, session, origin) {
  const pid = Number(proposalId);
  if (!Number.isInteger(pid) || pid <= 0) {
    return jsonResponse({ error: 'ID de propuesta inválido.' }, 400, origin);
  }
  const row = await env.DB.prepare('SELECT * FROM propuestas_cambios WHERE id = ?').bind(pid).first();
  if (!row) {
    return jsonResponse({ error: 'Propuesta no encontrada.' }, 404, origin);
  }
  if (row.estado !== 'pendiente') {
    return jsonResponse({ error: `Esta propuesta ya fue ${row.estado}.` }, 409, origin);
  }

  const body = await readJsonBody(request);
  const comentario = String(body.comentario ?? '').trim().slice(0, 400);
  const payload = JSON.parse(row.payload_json || '{}');
  const now = new Date().toISOString();

  if (row.tipo === 'reporte_territorio') {
    const congRow = await env.DB.prepare('SELECT id, nombre, data_json FROM congregaciones WHERE id = ?')
      .bind(String(payload.congregacion_id || ''))
      .first();
    if (!congRow) {
      return jsonResponse({ error: 'La congregación asociada ya no existe.' }, 404, origin);
    }
    const cong = JSON.parse(congRow.data_json);
    const terr = (cong.territorios || []).find((t) => t.id === payload.territorio_id);
    if (!terr) {
      return jsonResponse({ error: 'El territorio asociado ya no existe.' }, 404, origin);
    }

    const reportFecha = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.fecha || '')) ? payload.fecha : now.slice(0, 10);
    const mzs = Array.isArray(terr.manzanas) ? terr.manzanas : [];
    const isReopen = payload.accion === 'reabrir';

    if (isReopen) {
      for (const m of mzs) {
        m.completada = false;
        m.fecha = '';
      }
      terr.estado = 'pendiente';
    } else {
      const doneSet = new Set((payload.manzanas_completadas || []).map((n) => String(n)));
      const isCompleted = payload.estado_territorio === 'completado';
      for (const m of mzs) {
        const done = isCompleted || doneSet.has(String(m.numero));
        m.completada = done;
        if (done && !m.fecha) {
          m.fecha = reportFecha;
        }
        if (!done) {
          m.fecha = '';
        }
      }
      const doneCount = mzs.filter((m) => m.completada).length;
      terr.estado = isCompleted || (mzs.length > 0 && doneCount === mzs.length) ? 'completado' : 'en_progreso';
      terr.fecha_ultimo_trabajo = reportFecha;
      terr.encargado = row.autor_nombre;
      terr.encargado_usuario_id = Number(row.autor_usuario_id);

      const reportNote = String(payload.notas || '').trim();
      const pendingList = mzs.filter((m) => !m.completada).map((m) => String(m.numero));
      const histNoteParts = [];
      if (pendingList.length) histNoteParts.push(`Faltaron Mz: ${pendingList.join(', ')}`);
      if (reportNote) histNoteParts.push(reportNote);
      const histNotes = histNoteParts.join(' · ');

      if (reportNote) {
        const prevNotes = String(terr.notas || '').trim();
        const stamp = `Reporte ${reportFecha} (${row.autor_nombre}): ${reportNote}`;
        terr.notas = prevNotes && !prevNotes.includes(reportNote) ? `${prevNotes}\n${stamp}` : prevNotes || stamp;
      }

      if (!Array.isArray(terr.historial_trabajo)) terr.historial_trabajo = [];
      terr.historial_trabajo.unshift({
        fecha: reportFecha,
        tipo: terr.estado === 'completado' ? 'completado' : 'parcial',
        encargado: row.autor_nombre,
        encargado_usuario_id: Number(row.autor_usuario_id),
        notas: histNotes,
        ...(mzs.length ? { manzanas_completadas: doneCount, manzanas_total: mzs.length } : {}),
      });
      terr.historial_trabajo = terr.historial_trabajo.slice(0, 30);
    }
    cong.fecha_actualizacion = now;

    await env.DB.prepare('UPDATE congregaciones SET data_json = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(cong), now, cong.id)
      .run();

    if (!isReopen && payload.salida_id && (payload.marcar_salida_realizada || payload.foto_grupo_data)) {
      const salRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?')
        .bind(String(payload.salida_id))
        .first();
      if (salRow) {
        const sal = JSON.parse(salRow.data_json);
        if (payload.marcar_salida_realizada) {
          sal.estado = 'realizada';
        }
        if (payload.foto_grupo_data) {
          sal.foto_grupo_data = validateOutingPhotoData(payload.foto_grupo_data);
        }
        sal.fecha_actualizacion = now;
        await env.DB.prepare('UPDATE salidas SET estado = ?, data_json = ?, updated_at = ? WHERE id = ?')
          .bind(sal.estado || 'programada', JSON.stringify(sal), now, sal.id)
          .run();
      }
    }
  } else if (row.tipo === 'reunion_crear') {
    const reu = sanitizeReunionPayload(payload.reunion, '', now);
    await env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(reu.id, reu.fecha, reu.estado, JSON.stringify(reu), now)
      .run();
  } else if (row.tipo === 'reunion_editar') {
    const targetId = String(payload.reunion_id || payload.reunion?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM reuniones WHERE id = ?').bind(targetId).first();
    const prevCreated = existingRow ? JSON.parse(existingRow.data_json)?.fecha_creacion : now;
    const reu = sanitizeReunionPayload({ ...payload.reunion, fecha_creacion: prevCreated }, targetId, now);
    await env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(reu.id, reu.fecha, reu.estado, JSON.stringify(reu), now)
      .run();
  } else if (row.tipo === 'reunion_eliminar') {
    await env.DB.prepare('DELETE FROM reuniones WHERE id = ?').bind(String(payload.reunion_id || '')).run();
  } else if (row.tipo === 'reuniones_lote') {
    const { results: existingRows } = await env.DB.prepare('SELECT id, data_json FROM reuniones').all();
    const byDateType = new Map();
    for (const er of existingRows || []) {
      const obj = JSON.parse(er.data_json);
      byDateType.set(`${obj.fecha}::${obj.tipo_reunion}`, obj);
    }
    const stmts = [];
    for (const rawItem of payload.reuniones || []) {
      const clean = sanitizeReunionPayload(rawItem, '', now);
      const match = byDateType.get(`${clean.fecha}::${clean.tipo_reunion}`);
      const finalObj = match
        ? { ...clean, id: match.id, fecha_creacion: match.fecha_creacion || now, fecha_actualizacion: now }
        : clean;
      byDateType.set(`${finalObj.fecha}::${finalObj.tipo_reunion}`, finalObj);
      stmts.push(
        env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)').bind(
          finalObj.id,
          finalObj.fecha,
          finalObj.estado,
          JSON.stringify(finalObj),
          now
        )
      );
    }
    if (stmts.length) {
      await runBatchedStatements(env.DB, stmts, 40);
    }
  } else if (row.tipo === 'salida_crear') {
    const sal = sanitizeSalidaPayload(payload.salida, '', now);
    await env.DB.prepare('INSERT OR REPLACE INTO salidas (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(sal.id, sal.fecha, sal.estado, JSON.stringify(sal), now)
      .run();
  } else if (row.tipo === 'salida_editar') {
    const targetId = String(payload.salida_id || payload.salida?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?').bind(targetId).first();
    const prev = existingRow ? JSON.parse(existingRow.data_json) : {};
    const mergedSource = payload.solo_foto
      ? {
          ...prev,
          foto_grupo_data: payload.salida?.foto_grupo_data ?? '',
          fecha_creacion: prev.fecha_creacion || now,
        }
      : { ...prev, ...(payload.salida || {}), fecha_creacion: prev.fecha_creacion || now };
    const sal = sanitizeSalidaPayload(mergedSource, targetId, now);
    await env.DB.prepare('INSERT OR REPLACE INTO salidas (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(sal.id, sal.fecha, sal.estado, JSON.stringify(sal), now)
      .run();
  } else if (row.tipo === 'salida_eliminar') {
    await env.DB.prepare('DELETE FROM salidas WHERE id = ?').bind(String(payload.salida_id || '')).run();
  } else if (row.tipo === 'anuncio_crear') {
    const anu = sanitizeAnuncioPayload(payload.anuncio, '', { id: row.autor_usuario_id, fullName: row.autor_nombre }, now);
    await env.DB.prepare('INSERT OR REPLACE INTO anuncios (id, fijado, activo, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(anu.id, anu.fijado ? 1 : 0, anu.activo === false ? 0 : 1, JSON.stringify(anu), now)
      .run();
  } else if (row.tipo === 'anuncio_editar') {
    const targetId = String(payload.anuncio_id || payload.anuncio?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM anuncios WHERE id = ?').bind(targetId).first();
    const prev = existingRow ? JSON.parse(existingRow.data_json) : {};
    const anu = sanitizeAnuncioPayload(
      { ...prev, ...(payload.anuncio || {}), fecha_creacion: prev.fecha_creacion || now },
      targetId,
      { id: row.autor_usuario_id, fullName: row.autor_nombre },
      now
    );
    await env.DB.prepare('INSERT OR REPLACE INTO anuncios (id, fijado, activo, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(anu.id, anu.fijado ? 1 : 0, anu.activo === false ? 0 : 1, JSON.stringify(anu), now)
      .run();
  } else if (row.tipo === 'anuncio_eliminar') {
    await env.DB.prepare('DELETE FROM anuncios WHERE id = ?').bind(String(payload.anuncio_id || '')).run();
  } else if (row.tipo === 'persona_crear') {
    const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM personas').first();
    const nextId = Number(maxRow?.max_id || 0) + 1;
    const codigo = `SC-${String(nextId).padStart(4, '0')}`;
    const fields = sanitizePersonaFields(payload.persona);
    const created = {
      id: nextId,
      codigo_interno: codigo,
      ...fields,
      fuente_origen: `propuesta:${row.autor_nombre}`,
      fecha_creacion: now,
      fecha_actualizacion: now,
    };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO personas (id, codigo_interno, nombre, apellido, localidad_id, sector, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        created.id,
        created.codigo_interno,
        created.nombre,
        created.apellido,
        created.localidad_id,
        created.sector,
        created.estado,
        JSON.stringify(created),
        now
      )
      .run();
  } else if (row.tipo === 'persona_editar') {
    const targetId = Number(payload.persona_id || 0);
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM personas WHERE id = ?').bind(targetId).first();
    if (!existingRow) {
      return jsonResponse({ error: 'La ficha asociada ya no existe.' }, 404, origin);
    }
    const prev = JSON.parse(existingRow.data_json);
    const fields = sanitizePersonaFields({ ...prev, ...(payload.persona || {}) });
    const updated = {
      ...prev,
      ...fields,
      id: prev.id,
      codigo_interno: prev.codigo_interno || `SC-${String(prev.id).padStart(4, '0')}`,
      fecha_creacion: prev.fecha_creacion || now,
      fecha_actualizacion: now,
    };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO personas (id, codigo_interno, nombre, apellido, localidad_id, sector, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        updated.id,
        updated.codigo_interno,
        updated.nombre,
        updated.apellido,
        updated.localidad_id,
        updated.sector,
        updated.estado,
        JSON.stringify(updated),
        now
      )
      .run();
  } else if (row.tipo === 'persona_visita') {
    const targetId = Number(payload.persona_id || 0);
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM personas WHERE id = ?').bind(targetId).first();
    if (!existingRow) {
      return jsonResponse({ error: 'La ficha asociada ya no existe.' }, 404, origin);
    }
    const prev = JSON.parse(existingRow.data_json);
    const fecha = /^\d{4}-\d{2}-\d{2}/.test(String(payload.fecha_visita || '')) ? String(payload.fecha_visita).slice(0, 10) : now.slice(0, 10);
    const nextEstado = String(payload.estado || prev.estado || 'por_confirmar').trim();
    const nota = String(payload.nota || '').trim();
    const proximaAccion = String(payload.proxima_accion || '').trim();
    const prevVisits = Array.isArray(prev.visitas) ? [...prev.visitas] : [];
    prevVisits.unshift({
      id: `vis-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fecha,
      tipo: String(payload.tipo_visita || 'visita_presencial'),
      notas: nota ? `${nota} (${row.autor_nombre})` : `Registrada por ${row.autor_nombre}`,
      proxima_accion: proximaAccion,
      creado_en: now,
    });
    const updated = {
      ...prev,
      estado: nextEstado,
      fecha_ultima_visita: fecha,
      proxima_accion: proximaAccion || prev.proxima_accion || '',
      visitas: prevVisits.slice(0, 60),
      fecha_actualizacion: now,
    };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO personas (id, codigo_interno, nombre, apellido, localidad_id, sector, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        updated.id,
        updated.codigo_interno || '',
        updated.nombre || '',
        updated.apellido || '',
        updated.localidad_id === undefined ? null : updated.localidad_id,
        updated.sector || '',
        updated.estado,
        JSON.stringify(updated),
        now
      )
      .run();
  }

  await env.DB.prepare(
    "UPDATE propuestas_cambios SET estado = 'aprobada', revisado_por = ?, comentario_admin = ?, reviewed_at = ? WHERE id = ?"
  )
    .bind(session.user?.fullName || 'Administrador', comentario, now, pid)
    .run();

  const rev = await bumpDatasetRevision(env);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'approve_proposal',
    `Confirmó propuesta #${pid} de ${row.autor_nombre}: ${row.titulo}`
  );
  return jsonResponse({ ok: true, id: pid, estado: 'aprobada', revision: rev }, 200, origin);
}

async function handleRejectProposal(proposalId, request, env, session, origin) {
  const pid = Number(proposalId);
  if (!Number.isInteger(pid) || pid <= 0) {
    return jsonResponse({ error: 'ID de propuesta inválido.' }, 400, origin);
  }
  const row = await env.DB.prepare('SELECT * FROM propuestas_cambios WHERE id = ?').bind(pid).first();
  if (!row) {
    return jsonResponse({ error: 'Propuesta no encontrada.' }, 404, origin);
  }
  if (row.estado !== 'pendiente') {
    return jsonResponse({ error: `Esta propuesta ya fue ${row.estado}.` }, 409, origin);
  }

  const body = await readJsonBody(request);
  const comentario = String(body.comentario ?? '').trim().slice(0, 400);
  const now = new Date().toISOString();

  await env.DB.prepare(
    "UPDATE propuestas_cambios SET estado = 'rechazada', revisado_por = ?, comentario_admin = ?, reviewed_at = ? WHERE id = ?"
  )
    .bind(session.user?.fullName || 'Administrador', comentario, now, pid)
    .run();

  const rev = await bumpDatasetRevision(env);
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'reject_proposal',
    `Rechazó propuesta #${pid} de ${row.autor_nombre}: ${row.titulo}${comentario ? ` (${comentario})` : ''}`
  );
  return jsonResponse({ ok: true, id: pid, estado: 'rechazada', revision: rev }, 200, origin);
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
    : new Set(['categorias', 'localidades', 'personas', 'territorios', 'congregaciones', 'salidas', 'reuniones', 'anuncios', 'meta']);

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

  if (changed.has('anuncios') && Array.isArray(data.anuncios)) {
    const stmts = data.anuncios.map((a) =>
      env.DB.prepare('INSERT OR REPLACE INTO anuncios (id, fijado, activo, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(a.id), a.fijado ? 1 : 0, a.activo === false ? 0 : 1, JSON.stringify(a), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'anuncios', 'id', data.anuncios.map((a) => String(a.id)));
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
        const scopeKey = session.role === 'admin' ? 'adm' : session.uid ? `u${session.uid}` : 'g';
        const etag = `"d1-rev-${curRev}-${scopeKey}"`;
        if (curRev > 0 && request.headers.get('If-None-Match') === etag) {
          return new Response(null, { status: 304, headers: buildHeaders(origin, { ETag: etag }) });
        }
        const { dataset } = await readFullDataset(env, session);
        return jsonResponse(dataset, 200, origin, { ETag: etag });
      }

      if (request.method === 'GET' && path === '/api/proposals') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para ver propuestas.' }, 401, origin);
        }
        return await handleListProposals(env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/proposals') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para enviar cambios.' }, 401, origin);
        }
        return await handleCreateProposal(request, env, session, origin);
      }

      const approveProposalMatch = /^\/api\/admin\/proposals\/(\d+)\/approve$/.exec(path);
      if (request.method === 'POST' && approveProposalMatch) {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Solo el administrador puede confirmar cambios pendientes.' }, 403, origin);
        }
        return await handleApproveProposal(approveProposalMatch[1], request, env, session, origin);
      }

      const rejectProposalMatch = /^\/api\/admin\/proposals\/(\d+)\/reject$/.exec(path);
      if (request.method === 'POST' && rejectProposalMatch) {
        const session = await getAuthenticatedSession(request, env);
        if (!session) return jsonResponse({ error: 'No autenticado.' }, 401, origin);
        if (session.role !== 'admin') {
          return jsonResponse({ error: 'Solo el administrador puede rechazar cambios pendientes.' }, 403, origin);
        }
        return await handleRejectProposal(rejectProposalMatch[1], request, env, session, origin);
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
