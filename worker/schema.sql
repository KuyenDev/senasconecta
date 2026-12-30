-- Esquema SQLite / Cloudflare D1 para Señas Osorno (api.senasosorno.cl)

CREATE TABLE IF NOT EXISTS kv_store (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS localidades (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  activa INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY,
  codigo_interno TEXT,
  nombre TEXT NOT NULL,
  apellido TEXT NOT NULL DEFAULT '',
  localidad_id INTEGER,
  sector TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'por_confirmar',
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_personas_estado ON personas(estado);
CREATE INDEX IF NOT EXISTS idx_personas_localidad ON personas(localidad_id);

CREATE TABLE IF NOT EXISTS territorios (
  id INTEGER PRIMARY KEY,
  nombre TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS congregaciones (
  id TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS salidas (
  id TEXT PRIMARY KEY,
  fecha TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'programada',
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_salidas_fecha ON salidas(fecha);

CREATE TABLE IF NOT EXISTS reuniones (
  id TEXT PRIMARY KEY,
  fecha TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'programada',
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reuniones_fecha ON reuniones(fecha);

CREATE TABLE IF NOT EXISTS eventos (
  id TEXT PRIMARY KEY,
  fecha TEXT NOT NULL DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'programado',
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eventos_fecha ON eventos(fecha);

CREATE TABLE IF NOT EXISTS anuncios (
  id TEXT PRIMARY KEY,
  fijado INTEGER NOT NULL DEFAULT 0,
  activo INTEGER NOT NULL DEFAULT 1,
  data_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anuncios_activo ON anuncios(activo, fijado, updated_at);

CREATE TABLE IF NOT EXISTS config_seguridad (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  ip_hash TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  apellido TEXT NOT NULL,
  login_key TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'member',
  genero TEXT NOT NULL DEFAULT 'M',
  permisos_json TEXT NOT NULL DEFAULT '{}',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_enc TEXT NOT NULL DEFAULT '',
  password_iv TEXT NOT NULL DEFAULT '',
  initial_password_enc TEXT NOT NULL DEFAULT '',
  initial_password_iv TEXT NOT NULL DEFAULT '',
  avatar_data TEXT NOT NULL DEFAULT '',
  token_version INTEGER NOT NULL DEFAULT 1,
  activo INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usuarios_login_key ON usuarios(login_key);

CREATE TABLE IF NOT EXISTS propuestas_cambios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  autor_usuario_id INTEGER NOT NULL,
  autor_nombre TEXT NOT NULL,
  titulo TEXT NOT NULL,
  resumen TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente',
  revisado_por TEXT NOT NULL DEFAULT '',
  comentario_admin TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  reviewed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_propuestas_estado ON propuestas_cambios(estado, created_at);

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
);
CREATE INDEX IF NOT EXISTS idx_push_subs_usuario ON push_subscriptions(usuario_id);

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
);
CREATE INDEX IF NOT EXISTS idx_notif_usuario_created ON notificaciones_usuario(usuario_id, leida, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_source ON notificaciones_usuario(source_type, source_id);
