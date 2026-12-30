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
  const [kvRes, locRes, perRes, terRes, congRes, salRes, reuRes, evtRes, anuRes, usrRes] = await env.DB.batch([
    env.DB.prepare("SELECT key, value_json FROM kv_store WHERE key IN ('categorias', 'meta')"),
    env.DB.prepare('SELECT data_json FROM localidades ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM personas ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM territorios ORDER BY id ASC'),
    env.DB.prepare('SELECT data_json FROM congregaciones ORDER BY LOWER(nombre) ASC'),
    env.DB.prepare('SELECT data_json FROM salidas ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM reuniones ORDER BY fecha ASC'),
    env.DB.prepare('SELECT data_json FROM eventos ORDER BY fecha ASC'),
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
  const eventos = (evtRes.results || []).map((r) => JSON.parse(r.data_json));
  const anuncios = (anuRes.results || []).map((r) => JSON.parse(r.data_json));
  const usuarios = (usrRes.results || []).map((r) => serializeUser(r));

  // Auto-marcar reuniones y eventos especiales pasados (fecha < hoy en Chile) como realizados en D1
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
  for (const ev of eventos) {
    const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(ev?.fecha_fin || '')) ? ev.fecha_fin : String(ev?.fecha || '');
    if (ev && ev.estado === 'programado' && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate < todayCl) {
      ev.estado = 'realizado';
      ev.fecha_actualizacion = autoNow;
      autoCompleteStmts.push(
        env.DB.prepare('UPDATE eventos SET estado = ?, data_json = ?, updated_at = ? WHERE id = ?').bind(
          'realizado',
          JSON.stringify(ev),
          autoNow,
          String(ev.id)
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
      eventos,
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
          eventos: eventos.length,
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

function sanitizeEventoPayload(raw, fallbackId, nowIso) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const fechaRaw = String(e.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaRaw)) {
    throw new Error('La fecha del evento es obligatoria (formato YYYY-MM-DD).');
  }
  const fechaFinRaw = String(e.fecha_fin ?? '').slice(0, 10);
  const fecha_fin = /^\d{4}-\d{2}-\d{2}$/.test(fechaFinRaw) && fechaFinRaw >= fechaRaw ? fechaFinRaw : '';

  const allowedTipos = ['asamblea', 'broadcasting', 'conmemoracion', 'reunion_especial', 'convivencia', 'otro'];
  const rawTipo = String(e.tipo ?? 'asamblea').trim().toLowerCase();
  const tipo = allowedTipos.includes(rawTipo) ? rawTipo : 'otro';

  const hmStart = /^(\d{1,2}):(\d{2})/.exec(String(e.hora ?? '').trim());
  const hora = hmStart ? `${String(Math.min(23, Number(hmStart[1]))).padStart(2, '0')}:${hmStart[2]}` : '';
  const hmEnd = /^(\d{1,2}):(\d{2})/.exec(String(e.hora_fin ?? '').trim());
  const hora_fin = hmEnd ? `${String(Math.min(23, Number(hmEnd[1]))).padStart(2, '0')}:${hmEnd[2]}` : '';

  const rawMod = String(e.modalidad ?? 'presencial').trim().toLowerCase();
  const modalidad = ['presencial', 'zoom', 'hibrido'].includes(rawMod) ? rawMod : 'presencial';

  const rawEstado = String(e.estado ?? 'programado').trim().toLowerCase();
  const estado = ['programado', 'realizado', 'cancelado'].includes(rawEstado) ? rawEstado : 'programado';

  const mapRaw = String(e.mapa_url ?? '').trim();
  const mapa_url = /^https?:\/\//i.test(mapRaw) ? mapRaw.slice(0, 500) : '';
  const zoomRaw = String(e.enlace_zoom ?? '').trim();
  const enlace_zoom = /^https?:\/\//i.test(zoomRaw) ? zoomRaw.slice(0, 500) : '';

  const nombre_asamblea = String(e.nombre_asamblea ?? '').trim().slice(0, 180);
  const defaultTitles = {
    asamblea: nombre_asamblea || 'Asamblea',
    broadcasting: 'Broadcasting',
    conmemoracion: 'Conmemoración',
    reunion_especial: 'Reunión especial',
    convivencia: 'Actividad del grupo',
    otro: 'Evento especial',
  };
  const titulo = String(e.titulo ?? '').trim().slice(0, 180) || defaultTitles[tipo];
  const rand = crypto.randomUUID().slice(0, 6);
  const id = String(fallbackId || e.id || `evt-${fechaRaw.replace(/-/g, '')}-${rand}`).trim();

  return {
    id,
    tipo,
    titulo,
    nombre_asamblea,
    fecha: fechaRaw,
    fecha_fin,
    hora,
    hora_fin,
    modalidad,
    anfitrion_usuario_id: asPositiveIntOrNull(e.anfitrion_usuario_id),
    anfitrion_nombre: String(e.anfitrion_nombre ?? '').trim().slice(0, 120),
    lugar: String(e.lugar ?? '').trim().slice(0, 180),
    direccion: String(e.direccion ?? '').trim().slice(0, 260),
    mapa_url,
    enlace_zoom,
    encargado_usuario_id: asPositiveIntOrNull(e.encargado_usuario_id),
    encargado: String(e.encargado ?? '').trim().slice(0, 120),
    notas: String(e.notas ?? '').trim().slice(0, 1200),
    estado,
    fecha_creacion: String(e.fecha_creacion || nowIso),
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
      cleanPayload = { reunion: reu, notificar_asignados: payload.notificar_asignados !== false };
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
      cleanPayload = {
        reunion_id: targetId,
        reunion: reu,
        notificar_asignados: payload.notificar_asignados !== false,
      };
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
      cleanPayload = {
        archivo: fileName,
        reuniones,
        notificar_asignados: payload.notificar_asignados !== false,
      };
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
      cleanPayload = { salida: sal, notificar_asignados: payload.notificar_asignados !== false };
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
        notificar_asignados: payload.notificar_asignados !== false,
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
  } else if (['evento_crear', 'evento_editar', 'evento_eliminar'].includes(tipo)) {
    const canManageEventos =
      session.role === 'admin' ||
      (user.genero === 'M' &&
        (Boolean(user.permisos?.reuniones) || Boolean(user.permisos?.predicacion) || Boolean(user.permisos?.anuncios)));
    if (!canManageEventos) {
      return jsonResponse({ error: 'No tienes privilegio habilitado para proponer eventos especiales.' }, 403, origin);
    }
    if (tipo === 'evento_crear') {
      const evt = sanitizeEventoPayload(payload.evento || payload, '', now);
      cleanPayload = { evento: evt };
      titulo = `Nuevo evento · ${evt.titulo}`;
      resumen = [evt.fecha, evt.hora, evt.anfitrion_nombre ? `Casa de ${evt.anfitrion_nombre}` : '', evt.direccion || evt.lugar]
        .filter(Boolean)
        .join(' · ');
    } else if (tipo === 'evento_editar') {
      const targetId = String(payload.evento_id || payload.evento?.id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador del evento.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM eventos WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'El evento indicado no existe.' }, 404, origin);
      const prevEvt = JSON.parse(existingRow.data_json);
      const evt = sanitizeEventoPayload({ ...prevEvt, ...(payload.evento || payload) }, targetId, now);
      cleanPayload = { evento_id: targetId, evento: evt };
      titulo = `Editar evento · ${evt.titulo}`;
      resumen = [evt.fecha, evt.hora, evt.anfitrion_nombre ? `Casa de ${evt.anfitrion_nombre}` : '', evt.direccion || evt.lugar]
        .filter(Boolean)
        .join(' · ');
    } else if (tipo === 'evento_eliminar') {
      const targetId = String(payload.evento_id || '').trim();
      if (!targetId) return jsonResponse({ error: 'Falta el identificador del evento.' }, 400, origin);
      const existingRow = await env.DB.prepare('SELECT id, data_json FROM eventos WHERE id = ?').bind(targetId).first();
      if (!existingRow) return jsonResponse({ error: 'El evento indicado no existe.' }, 404, origin);
      const prevEvt = JSON.parse(existingRow.data_json);
      cleanPayload = { evento_id: targetId, titulo: prevEvt.titulo || 'Evento', fecha: prevEvt.fecha || '' };
      titulo = `Eliminar evento · ${prevEvt.titulo || prevEvt.fecha || 'Evento'}`;
      resumen = [prevEvt.fecha, prevEvt.direccion || prevEvt.lugar].filter(Boolean).join(' · ');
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

async function handleApproveProposal(proposalId, request, env, session, origin, ctx) {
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
  const assignmentDiffs = { reuniones: [], salidas: [] };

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
    assignmentDiffs.reuniones.push({ prev: null, next: reu });
  } else if (row.tipo === 'reunion_editar') {
    const targetId = String(payload.reunion_id || payload.reunion?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM reuniones WHERE id = ?').bind(targetId).first();
    const prevObj = existingRow ? JSON.parse(existingRow.data_json) : null;
    const prevCreated = prevObj?.fecha_creacion || now;
    const reu = sanitizeReunionPayload({ ...payload.reunion, fecha_creacion: prevCreated }, targetId, now);
    await env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(reu.id, reu.fecha, reu.estado, JSON.stringify(reu), now)
      .run();
    assignmentDiffs.reuniones.push({ prev: prevObj, next: reu });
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
      const prevObj = match || null;
      const finalObj = match
        ? { ...clean, id: match.id, fecha_creacion: match.fecha_creacion || now, fecha_actualizacion: now }
        : clean;
      byDateType.set(`${finalObj.fecha}::${finalObj.tipo_reunion}`, finalObj);
      assignmentDiffs.reuniones.push({ prev: prevObj, next: finalObj });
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
    assignmentDiffs.salidas.push({ prev: null, next: sal });
  } else if (row.tipo === 'salida_editar') {
    const targetId = String(payload.salida_id || payload.salida?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM salidas WHERE id = ?').bind(targetId).first();
    const prev = existingRow ? JSON.parse(existingRow.data_json) : null;
    const mergedSource = payload.solo_foto
      ? {
          ...(prev || {}),
          foto_grupo_data: payload.salida?.foto_grupo_data ?? '',
          fecha_creacion: prev?.fecha_creacion || now,
        }
      : { ...(prev || {}), ...(payload.salida || {}), fecha_creacion: prev?.fecha_creacion || now };
    const sal = sanitizeSalidaPayload(mergedSource, targetId, now);
    await env.DB.prepare('INSERT OR REPLACE INTO salidas (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(sal.id, sal.fecha, sal.estado, JSON.stringify(sal), now)
      .run();
    assignmentDiffs.salidas.push({ prev, next: sal });
  } else if (row.tipo === 'salida_eliminar') {
    await env.DB.prepare('DELETE FROM salidas WHERE id = ?').bind(String(payload.salida_id || '')).run();
  } else if (row.tipo === 'evento_crear') {
    const evt = sanitizeEventoPayload(payload.evento, '', now);
    await env.DB.prepare('INSERT OR REPLACE INTO eventos (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(evt.id, evt.fecha, evt.estado, JSON.stringify(evt), now)
      .run();
  } else if (row.tipo === 'evento_editar') {
    const targetId = String(payload.evento_id || payload.evento?.id || '');
    const existingRow = await env.DB.prepare('SELECT id, data_json FROM eventos WHERE id = ?').bind(targetId).first();
    const prev = existingRow ? JSON.parse(existingRow.data_json) : {};
    const evt = sanitizeEventoPayload({ ...prev, ...(payload.evento || {}), fecha_creacion: prev.fecha_creacion || now }, targetId, now);
    await env.DB.prepare('INSERT OR REPLACE INTO eventos (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(evt.id, evt.fecha, evt.estado, JSON.stringify(evt), now)
      .run();
  } else if (row.tipo === 'evento_eliminar') {
    await env.DB.prepare('DELETE FROM eventos WHERE id = ?').bind(String(payload.evento_id || '')).run();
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
  const shouldNotifyImmediate =
    body.notifyAssigned !== undefined
      ? Boolean(body.notifyAssigned)
      : payload.notificar_asignados !== false;
  if (shouldNotifyImmediate && (assignmentDiffs.reuniones.length || assignmentDiffs.salidas.length)) {
    try {
      const pushJobs = await notifyNewAssignmentsDiff(env, assignmentDiffs);
      schedulePushJobsDelivery(env, pushJobs, ctx);
    } catch (notifErr) {
      console.error('notifyNewAssignmentsDiff(proposal) error:', notifErr);
    }
  }
  await logAudit(
    env,
    session.user?.fullName || 'Administrador',
    'approve_proposal',
    `Confirmó propuesta #${pid} de ${row.autor_nombre}: ${row.titulo}${shouldNotifyImmediate ? '' : ' (sin aviso inmediato)'}`
  );
  return jsonResponse({ ok: true, id: pid, estado: 'aprobada', revision: rev, notifiedImmediate: shouldNotifyImmediate }, 200, origin);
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

async function handleSaveDataset(request, env, session, origin, ctx) {
  const body = await readJsonBody(request);
  const data = body.data && typeof body.data === 'object' ? body.data : body;
  const changed = Array.isArray(body.changedCollections) && body.changedCollections.length
    ? new Set(body.changedCollections)
    : new Set(['categorias', 'localidades', 'personas', 'territorios', 'congregaciones', 'salidas', 'reuniones', 'eventos', 'anuncios', 'meta']);

  const now = new Date().toISOString();
  const assignmentDiffs = { reuniones: [], salidas: [] };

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
    const { results: prevSalRows } = await env.DB.prepare('SELECT id, data_json FROM salidas').all();
    const prevSalMap = new Map();
    for (const r of prevSalRows || []) {
      try {
        prevSalMap.set(String(r.id), JSON.parse(r.data_json));
      } catch {}
    }
    const stmts = data.salidas.map((s) =>
      env.DB.prepare('INSERT OR REPLACE INTO salidas (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(s.id), String(s.fecha || ''), String(s.estado || 'programada'), JSON.stringify(s), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'salidas', 'id', data.salidas.map((s) => String(s.id)));
    for (const s of data.salidas) {
      assignmentDiffs.salidas.push({ prev: prevSalMap.get(String(s.id)) || null, next: s });
    }
  }

  if (changed.has('reuniones') && Array.isArray(data.reuniones)) {
    const { results: prevReuRows } = await env.DB.prepare('SELECT id, data_json FROM reuniones').all();
    const prevReuMap = new Map();
    for (const r of prevReuRows || []) {
      try {
        prevReuMap.set(String(r.id), JSON.parse(r.data_json));
      } catch {}
    }
    const stmts = data.reuniones.map((r) =>
      env.DB.prepare('INSERT OR REPLACE INTO reuniones (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(r.id), String(r.fecha || ''), String(r.estado || 'programada'), JSON.stringify(r), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'reuniones', 'id', data.reuniones.map((r) => String(r.id)));
    for (const r of data.reuniones) {
      assignmentDiffs.reuniones.push({ prev: prevReuMap.get(String(r.id)) || null, next: r });
    }
  }

  if (changed.has('eventos') && Array.isArray(data.eventos)) {
    const stmts = data.eventos.map((e) =>
      env.DB.prepare('INSERT OR REPLACE INTO eventos (id, fecha, estado, data_json, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(String(e.id), String(e.fecha || ''), String(e.estado || 'programado'), JSON.stringify(e), now)
    );
    await runBatchedStatements(env.DB, stmts, 40);
    await syncTableByIds(env.DB, 'eventos', 'id', data.eventos.map((e) => String(e.id)));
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

  const notifyAllImmediate = body.notifyAssigned !== false;
  const silentReuIds = new Set(
    Array.isArray(body.silentNotificationIds?.reuniones)
      ? body.silentNotificationIds.reuniones.map((id) => String(id))
      : []
  );
  const silentSalIds = new Set(
    Array.isArray(body.silentNotificationIds?.salidas)
      ? body.silentNotificationIds.salidas.map((id) => String(id))
      : []
  );
  const filteredDiffs = notifyAllImmediate
    ? {
        reuniones: assignmentDiffs.reuniones.filter((pair) => !silentReuIds.has(String(pair.next?.id || ''))),
        salidas: assignmentDiffs.salidas.filter((pair) => !silentSalIds.has(String(pair.next?.id || ''))),
      }
    : { reuniones: [], salidas: [] };

  if (filteredDiffs.reuniones.length || filteredDiffs.salidas.length) {
    try {
      const pushJobs = await notifyNewAssignmentsDiff(env, filteredDiffs);
      schedulePushJobsDelivery(env, pushJobs, ctx);
    } catch (notifErr) {
      console.error('notifyNewAssignmentsDiff(dataset) error:', notifErr);
    }
  }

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

// ============================================================================
// Motor de Notificaciones de Asignaciones y Web Push (RFC 8291 + RFC 8292 VAPID)
// 4 momentos: al asignar, 1 semana antes (si aplica), 1 día antes y 1 hora antes
// ============================================================================

const VAPID_SUBJECT = 'mailto:contacto@senasosorno.cl';
const SHORT_WEEKDAYS_ES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const SHORT_MONTHS_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

let notificationTablesReady = false;
let cachedVapidKeys = null;

async function ensureNotificationTables(env) {
  if (notificationTablesReady) return;
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        device_label TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_push_subs_usuario ON push_subscriptions(usuario_id)'),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS notificaciones_usuario (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER NOT NULL,
        dedupe_key TEXT NOT NULL UNIQUE,
        momento TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        titulo TEXT NOT NULL,
        cuerpo TEXT NOT NULL,
        fecha_evento TEXT NOT NULL DEFAULT '',
        hora_evento TEXT NOT NULL DEFAULT '',
        route TEXT NOT NULL DEFAULT 'predicacion',
        leida INTEGER NOT NULL DEFAULT 0,
        push_enviado INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        read_at TEXT NOT NULL DEFAULT ''
      )
    `),
    env.DB.prepare(
      'CREATE INDEX IF NOT EXISTS idx_notif_usuario_created ON notificaciones_usuario(usuario_id, leida, created_at DESC)'
    ),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_notif_source ON notificaciones_usuario(source_type, source_id)'),
  ]);
  notificationTablesReady = true;
}

function concatBytes(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256Bytes(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExtract(saltBytes, ikmBytes) {
  const salt = saltBytes && saltBytes.length ? saltBytes : new Uint8Array(32);
  return hmacSha256Bytes(salt, ikmBytes);
}

async function hkdfExpand(prkBytes, infoBytes, length) {
  const t1 = await hmacSha256Bytes(prkBytes, concatBytes(infoBytes, new Uint8Array([1])));
  return t1.slice(0, length);
}

async function getOrCreateVapidKeys(env) {
  if (cachedVapidKeys) return cachedVapidKeys;
  if (!env.SESSION_SIGNING_SECRET) {
    throw new Error('Falta SESSION_SIGNING_SECRET para inicializar claves VAPID.');
  }
  const { results } = await env.DB.prepare(
    "SELECT key, value FROM config_seguridad WHERE key IN ('vapid_public_key', 'vapid_private_jwk_enc', 'vapid_private_jwk_iv')"
  ).all();
  const map = new Map((results || []).map((r) => [r.key, r.value]));
  let publicKeyB64 = map.get('vapid_public_key') || '';
  const encHex = map.get('vapid_private_jwk_enc') || '';
  const ivHex = map.get('vapid_private_jwk_iv') || '';

  if (publicKeyB64 && encHex && ivHex) {
    const jwkJson = await decryptVaultSecret(encHex, ivHex, env.SESSION_SIGNING_SECRET);
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      JSON.parse(jwkJson),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );
    cachedVapidKeys = { publicKeyB64, privateKey };
    return cachedVapidKeys;
  }

  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  publicKeyB64 = toBase64Url(rawPub);
  const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const enc = await encryptVaultSecret(JSON.stringify(privJwk), env.SESSION_SIGNING_SECRET);
  const now = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('vapid_public_key', ?, ?)").bind(
      publicKeyB64,
      now
    ),
    env.DB.prepare(
      "INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('vapid_private_jwk_enc', ?, ?)"
    ).bind(enc.encHex, now),
    env.DB.prepare(
      "INSERT OR REPLACE INTO config_seguridad (key, value, updated_at) VALUES ('vapid_private_jwk_iv', ?, ?)"
    ).bind(enc.ivHex, now),
  ]);

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  cachedVapidKeys = { publicKeyB64, privateKey };
  return cachedVapidKeys;
}

async function buildVapidAuthHeader(endpoint, vapidKeys) {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const headerB64 = toBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify({ aud, exp, sub: VAPID_SUBJECT })));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      vapidKeys.privateKey,
      textEncoder.encode(signingInput)
    )
  );
  return `vapid t=${signingInput}.${toBase64Url(sig)}, k=${vapidKeys.publicKeyB64}`;
}

async function encryptWebPushPayload(payloadString, uaPublicB64, authSecretB64) {
  const uaPublicBytes = fromBase64Url(uaPublicB64);
  const authSecretBytes = fromBase64Url(authSecretB64);
  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Clave p256dh inválida en suscripción push.');
  }
  if (authSecretBytes.length !== 16) {
    throw new Error('Clave auth inválida en suscripción push.');
  }

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, asKeyPair.privateKey, 256)
  );

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const prkKey = await hkdfExtract(authSecretBytes, ecdhSecret);
  const keyInfo = concatBytes(textEncoder.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(prk, textEncoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(prk, textEncoder.encode('Content-Encoding: nonce\0'), 12);

  const plaintextBytes = textEncoder.encode(payloadString);
  const paddedPlaintext = concatBytes(plaintextBytes, new Uint8Array([0x02]));
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, paddedPlaintext)
  );

  const rsBytes = new Uint8Array([0x00, 0x00, 0x10, 0x00]); // 4096 bytes record size
  const idLenByte = new Uint8Array([asPublicBytes.length]);
  return concatBytes(salt, rsBytes, idLenByte, asPublicBytes, ciphertext);
}

async function sendWebPushToSubscription(env, sub, payloadObj, { ttl = 86400, urgency = 'high' } = {}) {
  let endpointUrl;
  try {
    endpointUrl = new URL(String(sub.endpoint || ''));
    if (endpointUrl.protocol !== 'https:') throw new Error('Protocolo no HTTPS');
  } catch {
    return { ok: false, status: 0, gone: true };
  }

  const vapidKeys = await getOrCreateVapidKeys(env);
  const authHeader = await buildVapidAuthHeader(endpointUrl.toString(), vapidKeys);
  const bodyBytes = await encryptWebPushPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth);

  const res = await fetch(endpointUrl.toString(), {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      TTL: String(Math.max(60, Math.min(2419200, Number(ttl) || 86400))),
      Urgency: urgency,
    },
    body: bodyBytes,
  });

  if (res.status === 404 || res.status === 410) {
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).run();
    return { ok: false, status: res.status, gone: true };
  }
  return { ok: res.ok, status: res.status, gone: false };
}

function chileLocalToUtcMs(fechaIso, horaStr = '19:30') {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fechaIso || '').slice(0, 10));
  if (!dm) return null;
  const hm = /^(\d{1,2}):(\d{2})/.exec(String(horaStr || '').trim());
  const y = Number(dm[1]);
  const m = Number(dm[2]);
  const d = Number(dm[3]);
  const hh = hm ? Number(hm[1]) : 19;
  const mm = hm ? Number(hm[2]) : 30;
  let guess = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (let i = 0; i < 3; i += 1) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const shownUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? '0' : parts.hour),
      Number(parts.minute),
      0,
      0
    );
    const targetUtc = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
    const diff = targetUtc - shownUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function formatChileDateShort(fechaIso) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fechaIso || '').slice(0, 10));
  if (!dm) return String(fechaIso || '');
  const dt = new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 12, 0, 0));
  return `${SHORT_WEEKDAYS_ES[dt.getUTCDay()]} ${Number(dm[3])} ${SHORT_MONTHS_ES[Number(dm[2]) - 1]}`;
}

function effectiveEventHora(sourceType, item) {
  const hm = /^(\d{1,2}):(\d{2})/.exec(String(item?.hora || '').trim());
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
  if (sourceType === 'reunion') {
    return item?.tipo_reunion === 'entre_semana' ? '19:30' : '16:00';
  }
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(item?.fecha || '').slice(0, 10));
  if (dm) {
    const day = new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 12, 0, 0)).getUTCDay();
    if (day === 0) return '11:00';
  }
  return '16:00';
}

function normalizeRoleSlug(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

async function loadActiveUsersLookup(env) {
  const { results } = await env.DB.prepare(
    'SELECT id, nombre, apellido, login_key FROM usuarios WHERE activo = 1'
  ).all();
  const byId = new Map();
  const byLoginKey = new Map();
  for (const r of results || []) {
    const id = Number(r.id);
    byId.set(id, { id, nombre: r.nombre, apellido: r.apellido, loginKey: r.login_key });
    if (r.login_key) byLoginKey.set(String(r.login_key), id);
  }
  return { byId, byLoginKey };
}

function resolveAssigneeUserId(rawUserId, rawName, userLookup) {
  const id = asPositiveIntOrNull(rawUserId);
  if (id && userLookup.byId.has(id)) return id;
  if (rawName) {
    const key = buildLoginKey(rawName, '');
    if (key && userLookup.byLoginKey.has(key)) {
      return userLookup.byLoginKey.get(key);
    }
  }
  return null;
}

function extractReunionAssignments(reunion, userLookup) {
  if (!reunion || typeof reunion !== 'object') return [];
  const entries = [];
  const seen = new Set();
  const push = (userId, roleKey, roleLabel) => {
    if (!userId || !roleKey) return;
    const sig = `${userId}::${roleKey}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    entries.push({ userId, roleKey, roleLabel: String(roleLabel || 'Asignación').trim() });
  };

  for (const row of reunion.asignaciones || []) {
    if (!row || typeof row !== 'object') continue;
    const parte = String(row.parte || '').trim() || 'Asignación';
    const slug = normalizeRoleSlug(parte) || 'parte';
    const uid = resolveAssigneeUserId(row.usuario_id, row.persona, userLookup);
    if (uid) push(uid, `asig:${slug}`, parte);
    const aid = resolveAssigneeUserId(row.ayudante_usuario_id, row.ayudante, userLookup);
    if (aid) push(aid, `ayud:${slug}`, `${parte} (ayudante)`);
  }

  for (const row of reunion.interpretes || []) {
    if (!row || typeof row !== 'object') continue;
    const parte = String(row.parte || '').trim();
    const label = parte ? `Intérprete · ${parte}` : 'Intérprete';
    const slug = normalizeRoleSlug(parte) || 'general';
    const uid = resolveAssigneeUserId(row.usuario_id, row.persona, userLookup);
    if (uid) push(uid, `int:${slug}`, label);
    const aid = resolveAssigneeUserId(row.ayudante_usuario_id, row.ayudante, userLookup);
    if (aid) push(aid, `int_ayud:${slug}`, `${label} (apoyo)`);
  }

  if (reunion.tipo_reunion !== 'entre_semana') {
    const speakerId = resolveAssigneeUserId(reunion.discurso_orador_usuario_id, reunion.discurso_orador, userLookup);
    if (speakerId) push(speakerId, 'discurso', 'Discurso público');
  }

  const eq = reunion.equipo_tecnico && typeof reunion.equipo_tecnico === 'object' ? reunion.equipo_tecnico : {};
  const vzId = resolveAssigneeUserId(
    eq.video_usuario_id || eq.audio_zoom_usuario_id,
    eq.video || eq.audio_zoom,
    userLookup
  );
  if (vzId) push(vzId, 'video_zoom', 'Video / Zoom');

  const acomId = resolveAssigneeUserId(eq.acomodador_usuario_id, eq.acomodador, userLookup);
  if (acomId) push(acomId, 'acomodador', 'Acomodador / apoyo');

  return entries;
}

function extractSalidaAssignments(salida, userLookup) {
  if (!salida || typeof salida !== 'object') return [];
  const uid = resolveAssigneeUserId(salida.encargado_usuario_id, salida.encargado, userLookup);
  if (!uid) return [];
  const tipoLabel =
    salida.tipo === 'zoom_cartas'
      ? 'Capitán · Cartas y llamadas (Zoom)'
      : salida.tipo === 'datos_sordos'
        ? 'Capitán · Datos sordos'
        : 'Capitán de predicación';
  return [{ userId: uid, roleKey: 'capitan', roleLabel: tipoLabel }];
}

function buildAssignmentNotificationContent({ momento, sourceType, item, roles }) {
  const sourceLabel = sourceType === 'reunion' ? 'Reunión' : 'Predicación';
  const fechaCorta = formatChileDateShort(item.fecha);
  const horaRaw = String(item.hora || '').trim();
  const horaTxt = horaRaw ? ` · ${horaRaw}` : '';
  const rolesTxt = roles.join(' · ');
  const puntoRaw = sourceType === 'salida' ? String(item.punto_encuentro || '').trim() : '';
  const puntoExtra =
    puntoRaw && !/^(por definir|sin definir|pendiente)$/i.test(puntoRaw) ? ` (${puntoRaw})` : '';

  let titulo = '';
  let cuerpo = '';
  let ttl = 86400;
  let urgency = 'normal';

  if (momento === 'assigned') {
    titulo = `Nueva asignación · ${sourceLabel}`;
    cuerpo = `${fechaCorta}${horaTxt} — ${rolesTxt}${puntoExtra}`;
    ttl = 86400 * 3;
    urgency = 'high';
  } else if (momento === 'week_before') {
    titulo = `En 1 semana · ${sourceLabel}`;
    cuerpo = `${fechaCorta}${horaTxt} — ${rolesTxt}${puntoExtra}`;
    ttl = 86400 * 2;
    urgency = 'normal';
  } else if (momento === 'day_before') {
    titulo = `Mañana · ${sourceLabel}`;
    cuerpo = `${fechaCorta}${horaTxt} — ${rolesTxt}${puntoExtra}`;
    ttl = 3600 * 18;
    urgency = 'high';
  } else {
    titulo = `En 1 hora · ${sourceLabel}`;
    cuerpo = `Hoy${horaTxt || ` · ${effectiveEventHora(sourceType, item)}`} — ${rolesTxt}${puntoExtra}`;
    ttl = 3600;
    urgency = 'high';
  }

  return {
    titulo: titulo.slice(0, 140),
    cuerpo: cuerpo.slice(0, 320),
    route: sourceType === 'reunion' ? 'predicacion:reuniones' : 'predicacion:salidas',
    ttl,
    urgency,
  };
}

async function recordAndQueueNotification(env, jobList, notif) {
  const nowIso = new Date().toISOString();
  const insertRes = await env.DB.prepare(
    `INSERT OR IGNORE INTO notificaciones_usuario
      (usuario_id, dedupe_key, momento, source_type, source_id, titulo, cuerpo, fecha_evento, hora_evento, route, leida, push_enviado, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, '')`
  )
    .bind(
      Number(notif.usuarioId),
      String(notif.dedupeKey),
      String(notif.momento),
      String(notif.sourceType),
      String(notif.sourceId),
      String(notif.titulo),
      String(notif.cuerpo),
      String(notif.fechaEvento || ''),
      String(notif.horaEvento || ''),
      String(notif.route || 'predicacion'),
      nowIso
    )
    .run();

  const inserted = Number(insertRes?.meta?.changes || 0) > 0;
  if (!inserted) return false;

  jobList.push({
    usuarioId: Number(notif.usuarioId),
    dedupeKey: String(notif.dedupeKey),
    ttl: notif.ttl || 86400,
    urgency: notif.urgency || 'high',
    payload: {
      title: notif.titulo,
      body: notif.cuerpo,
      tag: `so-${notif.momento}-${notif.sourceType}-${notif.sourceId}`,
      momento: notif.momento,
      sourceType: notif.sourceType,
      sourceId: notif.sourceId,
      route: notif.route,
      url:
        notif.route === 'predicacion:reuniones'
          ? 'https://senasosorno.cl/#predicacion?section=reuniones'
          : 'https://senasosorno.cl/#predicacion',
    },
  });
  return true;
}

async function deliverPushJobs(env, pushJobs) {
  if (!Array.isArray(pushJobs) || !pushJobs.length) return { sent: 0, failed: 0, gone: 0, totalDevices: 0 };
  await ensureNotificationTables(env);
  const byUser = new Map();
  for (const job of pushJobs) {
    if (!byUser.has(job.usuarioId)) byUser.set(job.usuarioId, []);
    byUser.get(job.usuarioId).push(job);
  }

  let sent = 0;
  let failed = 0;
  let gone = 0;
  let totalDevices = 0;

  for (const [uid, jobs] of byUser.entries()) {
    const { results: subs } = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE usuario_id = ?'
    )
      .bind(uid)
      .all();
    if (!subs || !subs.length) continue;

    for (const job of jobs) {
      totalDevices += subs.length;
      const results = await Promise.allSettled(
        subs.map((sub) =>
          sendWebPushToSubscription(env, sub, job.payload, { ttl: job.ttl, urgency: job.urgency })
        )
      );
      let anyDelivered = false;
      for (const r of results) {
        if (r.status === 'fulfilled') {
          if (r.value.ok) {
            sent += 1;
            anyDelivered = true;
          } else {
            failed += 1;
            if (r.value.gone) gone += 1;
          }
        } else {
          failed += 1;
        }
      }
      if (anyDelivered && job.dedupeKey) {
        await env.DB.prepare('UPDATE notificaciones_usuario SET push_enviado = 1 WHERE dedupe_key = ?')
          .bind(job.dedupeKey)
          .run()
          .catch(() => {});
      }
    }
  }
  return { sent, failed, gone, totalDevices };
}

function schedulePushJobsDelivery(env, pushJobs, ctx) {
  if (!pushJobs || !pushJobs.length) return;
  const task = deliverPushJobs(env, pushJobs).catch((err) => {
    console.error('deliverPushJobs error:', err instanceof Error ? err.message : String(err));
  });
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(task);
  }
}

async function notifyNewAssignmentsDiff(env, { reuniones = [], salidas = [] } = {}) {
  await ensureNotificationTables(env);
  const userLookup = await loadActiveUsersLookup(env);
  const nowMs = Date.now();
  const pushJobs = [];

  const processPairs = async (sourceType, pairs, extractor) => {
    for (const { prev, next } of pairs) {
      if (!next || next.estado !== 'programada') continue;
      const effHora = effectiveEventHora(sourceType, next);
      const eventMs = chileLocalToUtcMs(next.fecha, effHora);
      if (!eventMs || eventMs <= nowMs) continue;

      const prevEntries = prev && prev.estado === 'programada' ? extractor(prev, userLookup) : [];
      const prevSet = new Set(prevEntries.map((e) => `${e.userId}::${e.roleKey}`));
      const nextEntries = extractor(next, userLookup);

      const newByUser = new Map();
      for (const e of nextEntries) {
        if (prevSet.has(`${e.userId}::${e.roleKey}`)) continue;
        if (!newByUser.has(e.userId)) newByUser.set(e.userId, []);
        newByUser.get(e.userId).push(e);
      }

      for (const [uid, added] of newByUser.entries()) {
        const sortedKeys = added.map((a) => a.roleKey).sort();
        const roleLabels = added.map((a) => a.roleLabel);
        const content = buildAssignmentNotificationContent({
          momento: 'assigned',
          sourceType,
          item: next,
          roles: roleLabels,
        });
        await recordAndQueueNotification(env, pushJobs, {
          usuarioId: uid,
          dedupeKey: `assigned:${sourceType}:${next.id}:u${uid}:${sortedKeys.join('+')}`,
          momento: 'assigned',
          sourceType,
          sourceId: String(next.id),
          titulo: content.titulo,
          cuerpo: content.cuerpo,
          fechaEvento: String(next.fecha || ''),
          horaEvento: String(next.hora || effHora),
          route: content.route,
          ttl: content.ttl,
          urgency: content.urgency,
        });
      }
    }
  };

  await processPairs('reunion', reuniones, extractReunionAssignments);
  await processPairs('salida', salidas, extractSalidaAssignments);
  return pushJobs;
}

async function runScheduledNotifications(env, nowMs = Date.now()) {
  await ensureNotificationTables(env);

  // 1. Auto-marcar reuniones pasadas en horario de Chile
  const todayCl = todayChileIsoDate();
  const { results: rawReuniones } = await env.DB.prepare(
    "SELECT id, fecha, estado, data_json FROM reuniones WHERE estado = 'programada'"
  ).all();
  const autoCompleteStmts = [];
  const activeReuniones = [];
  const autoNowIso = new Date(nowMs).toISOString();

  for (const row of rawReuniones || []) {
    let obj;
    try {
      obj = JSON.parse(row.data_json);
    } catch {
      continue;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(obj.fecha || '')) && obj.fecha < todayCl) {
      obj.estado = 'realizada';
      obj.fecha_actualizacion = autoNowIso;
      autoCompleteStmts.push(
        env.DB.prepare('UPDATE reuniones SET estado = ?, data_json = ?, updated_at = ? WHERE id = ?').bind(
          'realizada',
          JSON.stringify(obj),
          autoNowIso,
          String(obj.id)
        )
      );
    } else {
      activeReuniones.push(obj);
    }
  }
  if (autoCompleteStmts.length) {
    await runBatchedStatements(env.DB, autoCompleteStmts, 40);
    await bumpDatasetRevision(env);
  }

  // 2. Cargar salidas programadas y directorio de usuarios activos
  const [{ results: rawSalidas }, userLookup] = await Promise.all([
    env.DB.prepare("SELECT id, fecha, estado, data_json FROM salidas WHERE estado = 'programada'").all(),
    loadActiveUsersLookup(env),
  ]);
  const activeSalidas = [];
  for (const row of rawSalidas || []) {
    try {
      const obj = JSON.parse(row.data_json);
      if (obj && obj.estado === 'programada') activeSalidas.push(obj);
    } catch {}
  }

  // 3. Cargar avisos 'assigned' recientes (últimas 8h) para evitar doble aviso inmediato
  const eightHoursAgoIso = new Date(nowMs - 8 * 3600 * 1000).toISOString();
  const { results: recentAssignedRows } = await env.DB.prepare(
    "SELECT usuario_id, source_type, source_id, created_at FROM notificaciones_usuario WHERE momento = 'assigned' AND created_at >= ?"
  )
    .bind(eightHoursAgoIso)
    .all();
  const recentAssignedMap = new Map();
  for (const r of recentAssignedRows || []) {
    const key = `${r.source_type}:${r.source_id}:u${r.usuario_id}`;
    const ts = Date.parse(r.created_at) || 0;
    if (!recentAssignedMap.has(key) || ts > recentAssignedMap.get(key)) {
      recentAssignedMap.set(key, ts);
    }
  }

  const pushJobs = [];
  const HOUR_MS = 3600 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const WEEK_MS = 7 * DAY_MS;

  const evaluateEvents = async (sourceType, list, extractor) => {
    for (const item of list) {
      const effHora = effectiveEventHora(sourceType, item);
      const eventMs = chileLocalToUtcMs(item.fecha, effHora);
      if (!eventMs || eventMs <= nowMs) continue;

      const momentDefs = [
        {
          momento: 'week_before',
          startMs: eventMs - WEEK_MS,
          endMs: eventMs - WEEK_MS + 6 * HOUR_MS,
          minGapAfterAssignedMs: 6 * HOUR_MS,
        },
        {
          momento: 'day_before',
          startMs: eventMs - DAY_MS,
          endMs: Math.min(eventMs - DAY_MS + 6 * HOUR_MS, eventMs - 2 * HOUR_MS),
          minGapAfterAssignedMs: 3 * HOUR_MS,
        },
        {
          momento: 'hour_before',
          startMs: eventMs - 65 * 60 * 1000,
          endMs: eventMs - 15 * 60 * 1000,
          minGapAfterAssignedMs: 45 * 60 * 1000,
        },
      ];

      const activeMoments = momentDefs.filter((m) => nowMs >= m.startMs && nowMs <= m.endMs);
      if (!activeMoments.length) continue;

      const entries = extractor(item, userLookup);
      const rolesByUser = new Map();
      for (const e of entries) {
        if (!rolesByUser.has(e.userId)) rolesByUser.set(e.userId, []);
        rolesByUser.get(e.userId).push(e.roleLabel);
      }

      for (const m of activeMoments) {
        for (const [uid, roles] of rolesByUser.entries()) {
          const assignedTs = recentAssignedMap.get(`${sourceType}:${item.id}:u${uid}`) || 0;
          if (assignedTs && nowMs - assignedTs < m.minGapAfterAssignedMs) {
            continue;
          }
          const content = buildAssignmentNotificationContent({
            momento: m.momento,
            sourceType,
            item,
            roles,
          });
          await recordAndQueueNotification(env, pushJobs, {
            usuarioId: uid,
            dedupeKey: `${m.momento}:${sourceType}:${item.id}:${item.fecha}T${effHora}:u${uid}`,
            momento: m.momento,
            sourceType,
            sourceId: String(item.id),
            titulo: content.titulo,
            cuerpo: content.cuerpo,
            fechaEvento: String(item.fecha || ''),
            horaEvento: String(item.hora || effHora),
            route: content.route,
            ttl: content.ttl,
            urgency: content.urgency,
          });
        }
      }
    }
  };

  await evaluateEvents('reunion', activeReuniones, extractReunionAssignments);
  await evaluateEvents('salida', activeSalidas, extractSalidaAssignments);

  const delivery = await deliverPushJobs(env, pushJobs);

  // 4. Limpieza de notificaciones con más de 90 días
  const cutoffIso = new Date(nowMs - 90 * DAY_MS).toISOString();
  await env.DB.prepare('DELETE FROM notificaciones_usuario WHERE created_at < ?').bind(cutoffIso).run();

  return {
    checkedReuniones: activeReuniones.length,
    checkedSalidas: activeSalidas.length,
    autoCompletedReuniones: autoCompleteStmts.length,
    queued: pushJobs.length,
    delivery,
  };
}

async function handleGetVapidPublicKey(env, origin) {
  await ensureNotificationTables(env);
  const vapid = await getOrCreateVapidKeys(env);
  return jsonResponse({ publicKey: vapid.publicKeyB64 }, 200, origin);
}

async function handleSubscribePush(request, env, session, origin) {
  await ensureNotificationTables(env);
  const body = await readJsonBody(request);
  const sub = body.subscription && typeof body.subscription === 'object' ? body.subscription : body;
  const endpoint = String(sub.endpoint ?? '').trim();
  const p256dh = String(sub.keys?.p256dh ?? sub.p256dh ?? '').trim();
  const auth = String(sub.keys?.auth ?? sub.auth ?? '').trim();
  const deviceLabel = String(body.deviceLabel ?? '').trim().slice(0, 120);
  const userAgent = String(request.headers.get('User-Agent') || '').slice(0, 240);

  if (!/^https:\/\/\S+$/i.test(endpoint) || endpoint.length > 1500) {
    return jsonResponse({ error: 'Endpoint de notificación push inválido.' }, 400, origin);
  }
  try {
    const pubBytes = fromBase64Url(p256dh);
    const authBytes = fromBase64Url(auth);
    if (pubBytes.length !== 65 || pubBytes[0] !== 0x04 || authBytes.length !== 16) {
      throw new Error('Claves inválidas');
    }
  } catch {
    return jsonResponse({ error: 'Claves de cifrado Web Push inválidas.' }, 400, origin);
  }

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO push_subscriptions
      (usuario_id, endpoint, p256dh, auth, device_label, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT created_at FROM push_subscriptions WHERE endpoint = ?), ?), ?)`
  )
    .bind(Number(session.uid), endpoint, p256dh, auth, deviceLabel, userAgent, endpoint, now, now)
    .run();

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE usuario_id = ?')
    .bind(Number(session.uid))
    .first();

  return jsonResponse(
    { ok: true, subscriptionCount: Number(countRow?.cnt || 1) },
    200,
    origin
  );
}

async function handleUnsubscribePush(request, env, session, origin) {
  await ensureNotificationTables(env);
  const body = await readJsonBody(request);
  const endpoint = String(body.endpoint ?? '').trim();
  if (endpoint) {
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND usuario_id = ?')
      .bind(endpoint, Number(session.uid))
      .run();
  } else {
    await env.DB.prepare('DELETE FROM push_subscriptions WHERE usuario_id = ?').bind(Number(session.uid)).run();
  }
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE usuario_id = ?')
    .bind(Number(session.uid))
    .first();
  return jsonResponse({ ok: true, subscriptionCount: Number(countRow?.cnt || 0) }, 200, origin);
}

async function handleListNotifications(env, session, origin) {
  await ensureNotificationTables(env);
  const uid = Number(session.uid);
  const [listRes, subCountRow, vapid] = await Promise.all([
    env.DB.prepare(
      `SELECT id, momento, source_type, source_id, titulo, cuerpo, fecha_evento, hora_evento, route, leida, push_enviado, created_at, read_at
       FROM notificaciones_usuario
       WHERE usuario_id = ?
       ORDER BY id DESC
       LIMIT 50`
    )
      .bind(uid)
      .all(),
    env.DB.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE usuario_id = ?').bind(uid).first(),
    getOrCreateVapidKeys(env),
  ]);

  const items = (listRes.results || []).map((r) => ({
    id: Number(r.id),
    momento: r.momento,
    source_type: r.source_type,
    source_id: r.source_id,
    titulo: r.titulo,
    cuerpo: r.cuerpo,
    fecha_evento: r.fecha_evento || '',
    hora_evento: r.hora_evento || '',
    route: r.route || 'predicacion',
    leida: Boolean(Number(r.leida)),
    push_enviado: Boolean(Number(r.push_enviado)),
    created_at: r.created_at,
    read_at: r.read_at || '',
  }));
  const unreadCount = items.filter((it) => !it.leida).length;
  return jsonResponse(
    {
      items,
      unreadCount,
      subscriptionCount: Number(subCountRow?.cnt || 0),
      vapidPublicKey: vapid.publicKeyB64,
    },
    200,
    origin
  );
}

async function handleMarkNotificationsRead(request, env, session, origin) {
  await ensureNotificationTables(env);
  const body = await readJsonBody(request);
  const uid = Number(session.uid);
  const now = new Date().toISOString();

  if (body.all) {
    await env.DB.prepare('UPDATE notificaciones_usuario SET leida = 1, read_at = ? WHERE usuario_id = ? AND leida = 0')
      .bind(now, uid)
      .run();
  } else if (body.id) {
    await env.DB.prepare('UPDATE notificaciones_usuario SET leida = 1, read_at = ? WHERE id = ? AND usuario_id = ?')
      .bind(now, Number(body.id), uid)
      .run();
  } else {
    return jsonResponse({ error: 'Indica un id o all: true.' }, 400, origin);
  }

  const unreadRow = await env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM notificaciones_usuario WHERE usuario_id = ? AND leida = 0'
  )
    .bind(uid)
    .first();
  return jsonResponse({ ok: true, unreadCount: Number(unreadRow?.cnt || 0) }, 200, origin);
}

async function handleSendTestNotification(env, session, origin) {
  await ensureNotificationTables(env);
  const uid = Number(session.uid);
  const testJob = [];
  const testId = `test-${Date.now()}`;
  await recordAndQueueNotification(env, testJob, {
    usuarioId: uid,
    dedupeKey: `test:u${uid}:${testId}`,
    momento: 'test',
    sourceType: 'reunion',
    sourceId: testId,
    titulo: 'Notificaciones activas · Señas Osorno',
    cuerpo: 'Recibirás avisos al asignarte una parte, 1 semana antes, el día antes y 1 hora antes.',
    fechaEvento: todayChileIsoDate(),
    horaEvento: '',
    route: 'predicacion:reuniones',
    ttl: 3600,
    urgency: 'high',
  });
  const delivery = await deliverPushJobs(env, testJob);
  return jsonResponse({ ok: true, ...delivery }, 200, origin);
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      runScheduledNotifications(env, Date.now()).catch((err) => {
        console.error(
          JSON.stringify({
            message: 'worker_scheduled_error',
            cron: controller?.cron || '',
            error: err instanceof Error ? err.message : String(err),
          })
        );
      })
    );
  },

  async fetch(request, env, ctx) {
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

      if (request.method === 'GET' && path === '/api/notifications/vapid-public-key') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para activar notificaciones.' }, 401, origin);
        }
        return await handleGetVapidPublicKey(env, origin);
      }

      if (request.method === 'POST' && path === '/api/notifications/subscribe') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para activar notificaciones.' }, 401, origin);
        }
        return await handleSubscribePush(request, env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/notifications/unsubscribe') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal.' }, 401, origin);
        }
        return await handleUnsubscribePush(request, env, session, origin);
      }

      if (request.method === 'GET' && path === '/api/notifications') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal para ver notificaciones.' }, 401, origin);
        }
        return await handleListNotifications(env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/notifications/read') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal.' }, 401, origin);
        }
        return await handleMarkNotificationsRead(request, env, session, origin);
      }

      if (request.method === 'POST' && path === '/api/notifications/test') {
        const session = await getAuthenticatedSession(request, env);
        if (!session || !session.uid) {
          return jsonResponse({ error: 'Inicia sesión con tu cuenta personal.' }, 401, origin);
        }
        return await handleSendTestNotification(env, session, origin);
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
        return await handleApproveProposal(approveProposalMatch[1], request, env, session, origin, ctx);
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
        return await handleSaveDataset(request, env, session, origin, ctx);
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
