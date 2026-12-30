import {
  fetchCloudDataset,
  isCloudBackendEnabled,
  saveCachedCloudDataset,
} from './cloudApi.js';
import {
  buildGoogleMapsUrl,
  daysSinceDate,
  distancePointToPolygonMeters,
  fullName,
  getCategoryLabel,
  getPolygonBBox,
  hasCoords,
  haversineKm,
  parseCoordsFromInput,
  parseTagsInput,
  pointInPolygon,
  slugifyKey,
  todayIsoDate,
  triBoolLabel,
  validLatLng,
} from './utils.js';

const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;
const DRAFT_STORAGE_KEY = 'senasconecta_admin_draft_v1';
const MAX_UNDO_STEPS = 20;
const FETCH_TIMEOUT_MS = 15000;

let publishedSnapshot = null;
let workingSnapshot = null;
let previewSnapshot = null;
let loadPromise = null;
let undoStack = [];
let redoStack = [];
let publishedRev = 0;
let workingRev = 0;
let previewRev = 0;
let pendingSummaryCache = { pubRev: -1, workRev: -1, value: null };
let datasetIndexCache = { dataset: null, rev: -1, value: null };
const draftListeners = new Set();

function bumpWorkingRev() {
  workingRev += 1;
}

function getActiveRev(dataset) {
  if (dataset === previewSnapshot) return `preview:${previewRev}`;
  if (dataset === workingSnapshot) return `work:${workingRev}`;
  return `pub:${publishedRev}`;
}

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function deepClone(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(obj);
    } catch {
      // Fallback JSON abajo
    }
  }
  return JSON.parse(JSON.stringify(obj));
}

function cloneSnapshotSelective(snap, touchedKeys = null) {
  if (!touchedKeys || !touchedKeys.length) {
    return deepClone(snap);
  }
  const out = {
    categorias: snap.categorias,
    localidades: snap.localidades,
    personas: snap.personas,
    territorios: snap.territorios,
    congregaciones: snap.congregaciones,
    salidas: snap.salidas,
    reuniones: snap.reuniones,
    eventos: snap.eventos || [],
    anuncios: snap.anuncios || [],
    usuarios: snap.usuarios || [],
    meta: deepClone(snap.meta),
  };
  for (const key of touchedKeys) {
    if (key in snap && key !== 'meta') {
      out[key] = deepClone(snap[key]);
    }
  }
  return out;
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
}

function asPositiveIntOrNull(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function asArray(value, fallback = []) {
  return Array.isArray(value) ? value : fallback;
}

function asTriBool(value) {
  if (value === 1 || value === true || value === '1') return 1;
  if (value === 0 || value === false || value === '0') return 0;
  return null;
}

function asCoord(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 1e6) / 1e6 : null;
}

function asSafeHttpUrl(value) {
  const raw = String(value ?? '').trim();
  return /^https?:\/\/\S+$/i.test(raw) ? raw : '';
}

function normalizeVisits(rawVisits) {
  return asArray(rawVisits)
    .filter((v) => v && typeof v === 'object')
    .map((v, idx) => ({
      id: String(v.id || `v-${Date.now()}-${idx}`),
      fecha: String(v.fecha || '').slice(0, 10),
      tipo: String(v.tipo || 'visita_presencial').trim(),
      resultado: String(v.resultado || '').trim(),
      notas: String(v.notas || '').trim(),
      proxima_accion: String(v.proxima_accion || '').trim(),
    }))
    .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
}

function normalizeTerritorio(t, idx, locById) {
  const locId = t.localidad_id === null || t.localidad_id === undefined || t.localidad_id === '' ? null : Number(t.localidad_id);
  const locObj = locId !== null ? locById.get(locId) : null;
  const ring = asArray(t.coordenadas)
    .map((pt) => {
      if (!Array.isArray(pt) || pt.length < 2) return null;
      const lat = asCoord(pt[0]);
      const lng = asCoord(pt[1]);
      return lat !== null && lng !== null ? [lat, lng] : null;
    })
    .filter(Boolean);

  return {
    id: Number(t.id ?? idx + 1),
    nombre: String(t.nombre ?? '').trim() || `Zona ${idx + 1}`,
    localidad_id: locId,
    localidad_nombre: String(t.localidad_nombre ?? locObj?.nombre ?? '').trim(),
    sector: String(t.sector ?? '').trim(),
    tipo: String(t.tipo ?? 'limite_territorial').trim() || 'limite_territorial',
    color: /^#[0-9a-f]{3,8}$/i.test(String(t.color || '').trim()) ? String(t.color).trim() : '#245a8d',
    descripcion: String(t.descripcion ?? '').trim(),
    activo: t.activo === undefined ? 1 : Number(t.activo) ? 1 : 0,
    coordenadas: ring,
    fecha_dato: String(t.fecha_dato ?? '').trim(),
    archivo_fuente: String(t.archivo_fuente ?? '').trim(),
    fecha_creacion: String(t.fecha_creacion ?? '').trim(),
    fecha_actualizacion: String(t.fecha_actualizacion ?? t.fecha_creacion ?? '').trim(),
  };
}

function normalizeCongTerritorio(t, idx, congId) {
  const num = Number.isFinite(Number(t.numero)) ? Number(t.numero) : idx + 1;
  const ring = asArray(t.coordenadas)
    .map((pt) => {
      if (!Array.isArray(pt) || pt.length < 2) return null;
      const lat = asCoord(pt[0]);
      const lng = asCoord(pt[1]);
      return lat !== null && lng !== null ? [lat, lng] : null;
    })
    .filter(Boolean);
  let centro = null;
  if (Array.isArray(t.centro) && t.centro.length >= 2) {
    const cLat = asCoord(t.centro[0]);
    const cLng = asCoord(t.centro[1]);
    if (cLat !== null && cLng !== null) centro = [cLat, cLng];
  }
  if (!centro && ring.length) {
    const pts = ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
      ? ring.slice(0, -1)
      : ring;
    centro = [
      Math.round((pts.reduce((s, p) => s + p[0], 0) / pts.length) * 1e6) / 1e6,
      Math.round((pts.reduce((s, p) => s + p[1], 0) / pts.length) * 1e6) / 1e6,
    ];
  }
  const manzanas = asArray(t.manzanas)
    .filter((m) => m && typeof m === 'object')
    .map((m, mIdx) => {
      const mRing = asArray(m.coordenadas)
        .map((pt) => {
          if (!Array.isArray(pt) || pt.length < 2) return null;
          const lat = asCoord(pt[0]);
          const lng = asCoord(pt[1]);
          return lat !== null && lng !== null ? [lat, lng] : null;
        })
        .filter(Boolean);
      let mCentro = null;
      if (Array.isArray(m.centro) && m.centro.length >= 2) {
        const cLat = asCoord(m.centro[0]);
        const cLng = asCoord(m.centro[1]);
        if (cLat !== null && cLng !== null) mCentro = [cLat, cLng];
      } else if (mRing.length >= 3) {
        const pts = mRing.length > 3 && mRing[0][0] === mRing[mRing.length - 1][0] && mRing[0][1] === mRing[mRing.length - 1][1]
          ? mRing.slice(0, -1)
          : mRing;
        mCentro = [
          Math.round((pts.reduce((s, p) => s + p[0], 0) / pts.length) * 1e6) / 1e6,
          Math.round((pts.reduce((s, p) => s + p[1], 0) / pts.length) * 1e6) / 1e6,
        ];
      }
      const item = {
        numero: String(m.numero ?? mIdx + 1).trim(),
        completada: Boolean(m.completada),
        fecha: String(m.fecha ?? '').slice(0, 10),
        notas: String(m.notas ?? '').trim(),
      };
      if (m.nombre) item.nombre = String(m.nombre).trim();
      if (mCentro) item.centro = mCentro;
      if (mRing.length >= 3) item.coordenadas = mRing;
      return item;
    });
  const rawEstado = String(t.estado ?? 'pendiente').trim();
  const estado = ['pendiente', 'en_progreso', 'completado'].includes(rawEstado) ? rawEstado : 'pendiente';
  const rawImgLocal = String(t.imagen_local ?? '').trim();
  const safeImgLocal = rawImgLocal.startsWith('./assets/') ? rawImgLocal : '';
  const historial_trabajo = asArray(t.historial_trabajo)
    .filter((h) => h && typeof h === 'object' && /^\d{4}-\d{2}-\d{2}/.test(String(h.fecha || '')))
    .map((h) => {
      const entry = {
        fecha: String(h.fecha).slice(0, 10),
        tipo: h.tipo === 'parcial' ? 'parcial' : 'completado',
        encargado: String(h.encargado ?? '').trim(),
        encargado_usuario_id: asPositiveIntOrNull(h.encargado_usuario_id),
        notas: String(h.notas ?? '').trim(),
      };
      if (Number.isFinite(Number(h.manzanas_completadas))) {
        entry.manzanas_completadas = Number(h.manzanas_completadas);
      }
      if (Number.isFinite(Number(h.manzanas_total))) {
        entry.manzanas_total = Number(h.manzanas_total);
      }
      return entry;
    })
    .sort((a, b) => b.fecha.localeCompare(a.fecha))
    .slice(0, 30);
  const out = {
    id: String(t.id ?? `${congId}-t${String(num).padStart(3, '0')}`).trim(),
    numero: num,
    etiqueta: String(t.etiqueta ?? num).trim() || String(num),
    nombre: String(t.nombre ?? `Territorio N° ${num}`).trim() || `Territorio N° ${num}`,
    sector: String(t.sector ?? '').trim(),
    color: /^#[0-9a-f]{3,8}$/i.test(String(t.color || '').trim()) ? String(t.color).trim() : '#245a8d',
    imagen_local: safeImgLocal,
    imagen_url: asSafeHttpUrl(t.imagen_url),
    centro,
    coordenadas: ring,
    manzanas,
    estado,
    encargado: String(t.encargado ?? '').trim(),
    encargado_usuario_id: asPositiveIntOrNull(t.encargado_usuario_id),
    fecha_ultimo_trabajo: String(t.fecha_ultimo_trabajo ?? '').slice(0, 10),
    notas: String(t.notas ?? '').trim(),
  };
  if (historial_trabajo.length) out.historial_trabajo = historial_trabajo;
  return out;
}

function normalizeCongregacion(c, idx) {
  const id = String(c.id ?? slugifyKey(c.nombre || `cong-${idx + 1}`)).trim() || `cong-${idx + 1}`;
  const territorios = asArray(c.territorios)
    .map((t, tIdx) => normalizeCongTerritorio(t, tIdx, id))
    .sort((a, b) => a.numero - b.numero || a.nombre.localeCompare(b.nombre, 'es'));
  const mapas_referencia = asArray(c.mapas_referencia)
    .filter((m) => m && typeof m === 'object')
    .map((m) => {
      const localPath = String(m.imagen_local ?? '').trim();
      return {
        titulo: String(m.titulo ?? 'Mapa general').trim() || 'Mapa general',
        imagen_local: localPath.startsWith('./assets/') ? localPath : '',
        imagen_url: asSafeHttpUrl(m.imagen_url),
        descripcion: String(m.descripcion ?? '').trim(),
      };
    })
    .filter((m) => m.imagen_local || m.imagen_url);
  return {
    id,
    nombre: String(c.nombre ?? '').trim() || `Congregación ${idx + 1}`,
    localidad: String(c.localidad ?? 'Osorno').trim() || 'Osorno',
    fuente_url: asSafeHttpUrl(c.fuente_url),
    mymaps_mid: String(c.mymaps_mid ?? '').trim(),
    color: /^#[0-9a-f]{3,8}$/i.test(String(c.color || '').trim()) ? String(c.color).trim() : '#245a8d',
    notas: String(c.notas ?? '').trim(),
    mapas_referencia,
    territorios,
    fecha_creacion: String(c.fecha_creacion ?? '').trim(),
    fecha_actualizacion: String(c.fecha_actualizacion ?? c.fecha_creacion ?? '').trim(),
  };
}

function asSafeImageDataUrl(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  if (str.length > 480000) return '';
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(str) ? str : '';
}

function normalizeSalidaPersonasIds(raw) {
  const seen = new Set();
  const out = [];
  for (const item of asArray(raw)) {
    const id = Number(item);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function normalizeSalidaTipo(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'datos_sordos') return 'datos_sordos';
  if (v === 'zoom_cartas') return 'zoom_cartas';
  return 'territorio';
}

function normalizeSalida(s, idx) {
  const rawEstado = String(s.estado ?? 'programada').trim().toLowerCase();
  const estado = ['programada', 'realizada', 'cancelada'].includes(rawEstado) ? rawEstado : 'programada';
  const tipo = normalizeSalidaTipo(s.tipo);
  const fecha = String(s.fecha ?? '').slice(0, 10);
  const horaMatch = /^(\d{1,2}):(\d{2})/.exec(String(s.hora ?? '').trim());
  const hora = horaMatch ? `${horaMatch[1].padStart(2, '0')}:${horaMatch[2]}` : '';
  const puntoUrl = asSafeHttpUrl(s.punto_mapa_url);
  let puntoLat = asCoord(s.punto_lat);
  let puntoLng = asCoord(s.punto_lng);
  if ((puntoLat === null || puntoLng === null) && puntoUrl) {
    const ext = parseCoordsFromInput(puntoUrl);
    if (ext) {
      puntoLat = ext.latitud;
      puntoLng = ext.longitud;
    }
  }
  return {
    id: String(s.id ?? `sal-${fecha || 'sinfecha'}-${idx + 1}`).trim(),
    fecha,
    hora,
    tipo,
    punto_encuentro: String(s.punto_encuentro ?? '').trim(),
    punto_lat: puntoLat,
    punto_lng: puntoLng,
    punto_mapa_url: puntoUrl,
    congregacion_id: tipo === 'territorio' ? String(s.congregacion_id ?? '').trim() : '',
    territorio_id: tipo === 'territorio' ? String(s.territorio_id ?? '').trim() : '',
    personas_ids: tipo === 'datos_sordos' ? normalizeSalidaPersonasIds(s.personas_ids) : [],
    encargado: String(s.encargado ?? '').trim(),
    encargado_usuario_id: asPositiveIntOrNull(s.encargado_usuario_id),
    foto_grupo_data: asSafeImageDataUrl(s.foto_grupo_data),
    notas: String(s.notas ?? '').trim(),
    estado,
    fecha_creacion: String(s.fecha_creacion ?? '').trim(),
    fecha_actualizacion: String(s.fecha_actualizacion ?? s.fecha_creacion ?? '').trim(),
  };
}

function normalizeReunionRoleRows(raw) {
  return asArray(raw)
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      parte: String(item.parte ?? '').trim(),
      persona: String(item.persona ?? '').trim(),
      usuario_id: asPositiveIntOrNull(item.usuario_id),
      ayudante: String(item.ayudante ?? '').trim(),
      ayudante_usuario_id: asPositiveIntOrNull(item.ayudante_usuario_id),
    }))
    .filter((item) => item.parte || item.persona || item.usuario_id || item.ayudante || item.ayudante_usuario_id);
}

function normalizeReunion(r, idx) {
  const rawEstado = String(r.estado ?? 'programada').trim().toLowerCase();
  const estado = ['programada', 'realizada', 'cancelada'].includes(rawEstado) ? rawEstado : 'programada';
  const rawTipo = String(r.tipo_reunion ?? 'fin_de_semana').trim().toLowerCase();
  const tipo_reunion = ['entre_semana', 'fin_de_semana', 'especial'].includes(rawTipo) ? rawTipo : 'fin_de_semana';
  const rawMod = String(r.modalidad ?? 'interpretada_los_notros').trim().toLowerCase();
  const modalidad = ['interpretada_los_notros', 'completa_senas', 'otra'].includes(rawMod)
    ? rawMod
    : 'interpretada_los_notros';
  const rawDisc = String(r.discurso_tipo ?? '').trim().toLowerCase();
  const discurso_tipo = ['', 'video_grabado', 'invitado', 'local'].includes(rawDisc) ? rawDisc : '';
  const fecha = String(r.fecha ?? '').slice(0, 10);
  const horaMatch = /^(\d{1,2}):(\d{2})/.exec(String(r.hora ?? '').trim());
  const hora = horaMatch ? `${horaMatch[1].padStart(2, '0')}:${horaMatch[2]}` : '';
  const eq = r.equipo_tecnico && typeof r.equipo_tecnico === 'object' ? r.equipo_tecnico : {};
  const mergedVideoName = String(eq.video ?? '').trim() || String(eq.audio_zoom ?? '').trim();
  const mergedVideoUid = asPositiveIntOrNull(eq.video_usuario_id) || asPositiveIntOrNull(eq.audio_zoom_usuario_id);
  return {
    id: String(r.id ?? `reu-${fecha || 'sinfecha'}-${idx + 1}`).trim(),
    fecha,
    hora,
    tipo_reunion,
    modalidad,
    modalidad_detalle: String(r.modalidad_detalle ?? '').trim(),
    lugar: String(r.lugar ?? '').trim(),
    zoom_url: asSafeHttpUrl(r.zoom_url),
    zoom_id: String(r.zoom_id ?? '').trim(),
    zoom_clave: String(r.zoom_clave ?? '').trim(),
    discurso_tipo,
    discurso_orador: String(r.discurso_orador ?? '').trim(),
    discurso_orador_usuario_id: asPositiveIntOrNull(r.discurso_orador_usuario_id),
    discurso_titulo: String(r.discurso_titulo ?? '').trim(),
    interpretes: normalizeReunionRoleRows(r.interpretes),
    equipo_tecnico: {
      video: mergedVideoName,
      video_usuario_id: mergedVideoUid,
      audio_zoom: '',
      audio_zoom_usuario_id: null,
      acomodador: String(eq.acomodador ?? '').trim(),
      acomodador_usuario_id: asPositiveIntOrNull(eq.acomodador_usuario_id),
    },
    asignaciones: normalizeReunionRoleRows(r.asignaciones),
    notas: String(r.notas ?? '').trim(),
    estado,
    fecha_creacion: String(r.fecha_creacion ?? '').trim(),
    fecha_actualizacion: String(r.fecha_actualizacion ?? r.fecha_creacion ?? '').trim(),
  };
}

export function normalizeAnuncio(a, idx) {
  const rawPrio = String(a?.prioridad ?? 'informativo').trim().toLowerCase();
  const prioridad = ['informativo', 'importante', 'urgente'].includes(rawPrio) ? rawPrio : 'informativo';
  const expRaw = String(a?.expira_en ?? '').slice(0, 10);
  const expira_en = /^\d{4}-\d{2}-\d{2}$/.test(expRaw) ? expRaw : '';
  const now = nowIso();
  return {
    id: String(a?.id ?? `anu-${idx + 1}`).trim() || `anu-${idx + 1}`,
    titulo: String(a?.titulo ?? '').trim().slice(0, 140),
    mensaje: String(a?.mensaje ?? '').trim().slice(0, 2000),
    prioridad,
    fijado: Boolean(a?.fijado),
    activo: a?.activo === false ? false : true,
    expira_en,
    enlace_url: asSafeHttpUrl(a?.enlace_url),
    enlace_texto: String(a?.enlace_texto ?? '').trim().slice(0, 80),
    autor: String(a?.autor ?? '').trim().slice(0, 100),
    autor_usuario_id: asPositiveIntOrNull(a?.autor_usuario_id),
    fecha_creacion: String(a?.fecha_creacion ?? '').trim() || now,
    fecha_actualizacion: String(a?.fecha_actualizacion ?? a?.fecha_creacion ?? '').trim() || now,
  };
}

const EVENTO_TIPOS_VALIDOS = new Set([
  'asamblea',
  'broadcasting',
  'conmemoracion',
  'reunion_especial',
  'convivencia',
  'otro',
]);

function normalizeEvento(e, idx = 0) {
  const now = nowIso();
  const fechaRaw = String(e?.fecha ?? '').slice(0, 10);
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(fechaRaw) ? fechaRaw : '';
  const fechaFinRaw = String(e?.fecha_fin ?? '').slice(0, 10);
  const fecha_fin = /^\d{4}-\d{2}-\d{2}$/.test(fechaFinRaw) && (!fecha || fechaFinRaw >= fecha) ? fechaFinRaw : '';

  const rawTipo = String(e?.tipo ?? 'asamblea').trim().toLowerCase();
  const tipo = EVENTO_TIPOS_VALIDOS.has(rawTipo) ? rawTipo : 'otro';

  const hmStart = /^(\d{1,2}):(\d{2})/.exec(String(e?.hora ?? '').trim());
  const hora = hmStart ? `${String(Math.min(23, Number(hmStart[1]))).padStart(2, '0')}:${hmStart[2]}` : '';
  const hmEnd = /^(\d{1,2}):(\d{2})/.exec(String(e?.hora_fin ?? '').trim());
  const hora_fin = hmEnd ? `${String(Math.min(23, Number(hmEnd[1]))).padStart(2, '0')}:${hmEnd[2]}` : '';

  const rawMod = String(e?.modalidad ?? 'presencial').trim().toLowerCase();
  const modalidad = ['presencial', 'zoom', 'hibrido'].includes(rawMod) ? rawMod : 'presencial';

  const rawEstado = String(e?.estado ?? 'programado').trim().toLowerCase();
  const estado = ['programado', 'realizado', 'cancelado'].includes(rawEstado) ? rawEstado : 'programado';

  const nombre_asamblea = String(e?.nombre_asamblea ?? '').trim();
  const defaultTitles = {
    asamblea: nombre_asamblea || 'Asamblea',
    broadcasting: 'Broadcasting',
    conmemoracion: 'Conmemoración',
    reunion_especial: 'Reunión especial',
    convivencia: 'Actividad del grupo',
    otro: 'Evento especial',
  };
  const titulo = String(e?.titulo ?? '').trim() || defaultTitles[tipo];
  const id = String(e?.id ?? '').trim() || `evt-${fecha ? fecha.replace(/-/g, '') : idx + 1}-${idx + 1}`;

  return {
    id,
    tipo,
    titulo,
    nombre_asamblea,
    fecha,
    fecha_fin,
    hora,
    hora_fin,
    modalidad,
    anfitrion_usuario_id: asPositiveIntOrNull(e?.anfitrion_usuario_id),
    anfitrion_nombre: String(e?.anfitrion_nombre ?? '').trim(),
    lugar: String(e?.lugar ?? '').trim(),
    direccion: String(e?.direccion ?? '').trim(),
    mapa_url: asSafeHttpUrl(e?.mapa_url),
    enlace_zoom: asSafeHttpUrl(e?.enlace_zoom),
    encargado_usuario_id: asPositiveIntOrNull(e?.encargado_usuario_id),
    encargado: String(e?.encargado ?? '').trim(),
    notas: String(e?.notas ?? '').trim(),
    estado,
    fecha_creacion: String(e?.fecha_creacion ?? '').trim() || now,
    fecha_actualizacion: String(e?.fecha_actualizacion ?? e?.fecha_creacion ?? '').trim() || now,
  };
}

function normalizeSnapshot(raw) {
  const categorias = raw.categorias && typeof raw.categorias === 'object' ? deepClone(raw.categorias) : {};
  const localidades = asArray(raw.localidades).map((loc, idx) => ({
    id: Number(loc.id ?? idx + 1),
    nombre: String(loc.nombre ?? '').trim() || `Localidad ${idx + 1}`,
    region: String(loc.region ?? '').trim(),
    descripcion: String(loc.descripcion ?? '').trim(),
    latitud: asCoord(loc.latitud),
    longitud: asCoord(loc.longitud),
    activa: loc.activa === undefined ? 1 : Number(loc.activa) ? 1 : 0,
    fecha_dato: String(loc.fecha_dato ?? '').trim(),
    archivo_fuente: String(loc.archivo_fuente ?? '').trim(),
    fecha_creacion: String(loc.fecha_creacion ?? '').trim(),
    fecha_actualizacion: String(loc.fecha_actualizacion ?? loc.fecha_creacion ?? '').trim(),
  }));

  const locById = new Map(localidades.map((loc) => [loc.id, loc]));

  const personas = asArray(raw.personas).map((p, idx) => {
    const locId =
      p.localidad_id === null || p.localidad_id === undefined || p.localidad_id === '' ? null : Number(p.localidad_id);
    const locObj = locId !== null ? locById.get(locId) : null;
    const id = Number(p.id ?? idx + 1);
    return {
      id,
      codigo_interno: String(p.codigo_interno ?? `SC-${String(id).padStart(4, '0')}`).trim(),
      nombre: String(p.nombre ?? '').trim(),
      apellido: String(p.apellido ?? '').trim(),
      localidad_id: locId,
      localidad_nombre: String(locObj?.nombre ?? p.localidad_nombre ?? '').trim() || 'Sin localidad',
      sector: String(p.sector ?? '').trim(),
      direccion: String(p.direccion ?? '').trim(),
      latitud: asCoord(p.latitud),
      longitud: asCoord(p.longitud),
      mapa_url: asSafeHttpUrl(p.mapa_url),
      fecha_incorporacion: String(p.fecha_incorporacion ?? '').trim(),
      medio_comunicacion: String(p.medio_comunicacion ?? '').trim() || null,
      usa_lsch: asTriBool(p.usa_lsch),
      nivel_lsch: String(p.nivel_lsch ?? '').trim() || null,
      prefiere_escrita: asTriBool(p.prefiere_escrita),
      necesita_interpretacion: asTriBool(p.necesita_interpretacion),
      observaciones_comunicacion: String(p.observaciones_comunicacion ?? '').trim(),
      estado: String(p.estado ?? 'por_confirmar').trim() || 'por_confirmar',
      fecha_ultima_visita: String(p.fecha_ultima_visita ?? '').trim(),
      proxima_accion: String(p.proxima_accion ?? '').trim(),
      observaciones: String(p.observaciones ?? '').trim(),
      consentimiento_registrado: p.consentimiento_registrado ? 1 : 0,
      nota_consentimiento: String(p.nota_consentimiento ?? '').trim(),
      fecha_consentimiento: String(p.fecha_consentimiento ?? '').trim(),
      telefono: String(p.telefono ?? '').trim(),
      referencia_acceso: String(p.referencia_acceso ?? '').trim(),
      disponibilidad: String(p.disponibilidad ?? '').trim(),
      etiquetas: parseTagsInput(p.etiquetas),
      historial_visitas: normalizeVisits(p.historial_visitas),
      fecha_dato: String(p.fecha_dato ?? '').trim(),
      archivo_fuente: String(p.archivo_fuente ?? '').trim(),
      fecha_creacion: String(p.fecha_creacion ?? '').trim(),
      fecha_actualizacion: String(p.fecha_actualizacion ?? p.fecha_creacion ?? '').trim(),
    };
  });

  const territorios = asArray(raw.territorios).map((t, idx) => normalizeTerritorio(t, idx, locById));
  const congregaciones = asArray(raw.congregaciones).map((c, idx) => normalizeCongregacion(c, idx));
  const salidas = asArray(raw.salidas).map((s, idx) => normalizeSalida(s, idx));
  const reuniones = asArray(raw.reuniones).map((r, idx) => normalizeReunion(r, idx));
  const eventos = asArray(raw.eventos)
    .filter((e) => e && typeof e === 'object')
    .map((e, idx) => normalizeEvento(e, idx));
  const anuncios = asArray(raw.anuncios)
    .filter((a) => a && typeof a === 'object' && (String(a.titulo ?? '').trim() || String(a.mensaje ?? '').trim()))
    .map((a, idx) => normalizeAnuncio(a, idx));
  const usuarios = asArray(raw.usuarios)
    .filter((u) => u && typeof u === 'object' && asPositiveIntOrNull(u.id))
    .map((u) => {
      const nombre = String(u.nombre ?? '').trim();
      const apellido = String(u.apellido ?? '').trim();
      const full = String(u.fullName ?? `${nombre} ${apellido}`).trim();
      return {
        id: Number(u.id),
        nombre,
        apellido,
        fullName: full,
        initials: String(u.initials ?? '').trim() || `${nombre[0] || ''}${apellido[0] || ''}`.toUpperCase() || 'SO',
        role: u.role === 'admin' ? 'admin' : 'member',
        genero: String(u.genero ?? 'M').trim().toUpperCase() === 'F' ? 'F' : 'M',
        permisos: {
          territorios: u.role === 'admin' || (String(u.genero ?? 'M').trim().toUpperCase() !== 'F' && Boolean(u.permisos?.territorios)),
          reuniones: u.role === 'admin' || (String(u.genero ?? 'M').trim().toUpperCase() !== 'F' && Boolean(u.permisos?.reuniones)),
          predicacion: u.role === 'admin' || (String(u.genero ?? 'M').trim().toUpperCase() !== 'F' && Boolean(u.permisos?.predicacion)),
          anuncios: u.role === 'admin' || (String(u.genero ?? 'M').trim().toUpperCase() !== 'F' && Boolean(u.permisos?.anuncios)),
          personas: u.role === 'admin' || Boolean(u.permisos?.personas),
        },
        avatar_data: String(u.avatar_data ?? '').trim(),
      };
    });

  const rawMeta = raw.meta && typeof raw.meta === 'object' ? deepClone(raw.meta) : {};
  const meta = {
    app: 'senasconecta',
    grupo: String(rawMeta.grupo || 'Grupo Señas Osorno').trim() || 'Grupo Señas Osorno',
    ultima_actualizacion: rawMeta.ultima_actualizacion || nowIso(),
    revision: Number(rawMeta.revision || 0) || 0,
    pending_proposals: Number(rawMeta.pending_proposals || 0) || 0,
    almacenamiento: String(rawMeta.almacenamiento || '').trim(),
    fuentes_excel: asArray(rawMeta.fuentes_excel),
    fuentes: asArray(rawMeta.fuentes),
    archivos_requieren_revision: asArray(rawMeta.archivos_requieren_revision),
    eliminados: asArray(rawMeta.eliminados),
    eliminados_territorios: asArray(rawMeta.eliminados_territorios),
    es_vista_previa: Boolean(rawMeta.es_vista_previa),
    totales: {
      localidades: localidades.length,
      personas: personas.length,
      territorios: territorios.length,
      congregaciones: congregaciones.length,
      salidas: salidas.length,
      reuniones: reuniones.length,
      eventos: eventos.length,
      anuncios: anuncios.length,
    },
  };

  return { categorias, localidades, personas, territorios, congregaciones, salidas, reuniones, eventos, anuncios, usuarios, meta };
}

function getSafeLocalStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage || null : null;
  } catch {
    return null;
  }
}

function persistLocalDraft() {
  const store = getSafeLocalStorage();
  if (!store) return;
  try {
    if (!workingSnapshot) {
      store.removeItem(DRAFT_STORAGE_KEY);
      return;
    }
    store.setItem(
      DRAFT_STORAGE_KEY,
      JSON.stringify({
        savedAt: nowIso(),
        snapshot: workingSnapshot,
      })
    );
  } catch {
    // Ignorar límites de cuota
  }
}

export function loadSavedLocalDraft() {
  const store = getSafeLocalStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.snapshot && typeof parsed.snapshot === 'object') {
      return {
        savedAt: parsed.savedAt || '',
        snapshot: normalizeSnapshot(parsed.snapshot),
      };
    }
  } catch {
    // Borrador corrupto
  }
  return null;
}

export function clearSavedLocalDraft() {
  const store = getSafeLocalStorage();
  if (!store) return;
  try {
    store.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // Ignorar
  }
}

export function subscribeDraftChanges(listener) {
  if (typeof listener === 'function') {
    draftListeners.add(listener);
  }
  return () => draftListeners.delete(listener);
}

function notifyDraftChanged() {
  const status = getDraftStatus();
  for (const listener of draftListeners) {
    try {
      listener(status);
    } catch {
      // No interrumpir otros suscriptores
    }
  }
}

function canonicalForDiff(obj, ignoreKeys = []) {
  const clone = deepClone(obj);
  for (const key of ignoreKeys) {
    delete clone[key];
  }
  return JSON.stringify(clone);
}

export function getPendingChangesSummary() {
  if (!workingSnapshot || !publishedSnapshot) {
    return {
      hasChanges: false,
      totalCount: 0,
      personas: { added: [], updated: [], deleted: [] },
      localidades: { added: [], updated: [], deleted: [] },
      territorios: { added: [], updated: [], deleted: [] },
      congregaciones: { added: [], updated: [], deleted: [] },
      salidas: { added: [], updated: [], deleted: [] },
      reuniones: { added: [], updated: [], deleted: [] },
      eventos: { added: [], updated: [], deleted: [] },
      anuncios: { added: [], updated: [], deleted: [] },
      categoriasChanged: false,
      metaChanged: false,
      changedFiles: [],
    };
  }

  if (
    pendingSummaryCache.value &&
    pendingSummaryCache.pubRev === publishedRev &&
    pendingSummaryCache.workRev === workingRev
  ) {
    return pendingSummaryCache.value;
  }

  const summary = {
    hasChanges: false,
    totalCount: 0,
    personas: { added: [], updated: [], deleted: [] },
    localidades: { added: [], updated: [], deleted: [] },
    territorios: { added: [], updated: [], deleted: [] },
    congregaciones: { added: [], updated: [], deleted: [] },
    salidas: { added: [], updated: [], deleted: [] },
    reuniones: { added: [], updated: [], deleted: [] },
    eventos: { added: [], updated: [], deleted: [] },
    anuncios: { added: [], updated: [], deleted: [] },
    categoriasChanged: false,
    metaChanged: false,
    changedFiles: [],
  };

  if (workingSnapshot.personas !== publishedSnapshot.personas) {
    const pubPersonas = new Map(publishedSnapshot.personas.map((p) => [p.id, p]));
    const workPersonas = new Map(workingSnapshot.personas.map((p) => [p.id, p]));
    for (const [id, p] of workPersonas) {
      const prev = pubPersonas.get(id);
      if (!prev) {
        summary.personas.added.push({ id, codigo: p.codigo_interno, nombre: fullName(p) });
      } else if (prev !== p && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(p, ['fecha_actualizacion'])) {
        summary.personas.updated.push({ id, codigo: p.codigo_interno, nombre: fullName(p) });
      }
    }
    for (const [id, p] of pubPersonas) {
      if (!workPersonas.has(id)) {
        summary.personas.deleted.push({ id, codigo: p.codigo_interno, nombre: fullName(p) });
      }
    }
  }

  if (workingSnapshot.localidades !== publishedSnapshot.localidades) {
    const pubLocs = new Map(publishedSnapshot.localidades.map((l) => [l.id, l]));
    const workLocs = new Map(workingSnapshot.localidades.map((l) => [l.id, l]));
    for (const [id, l] of workLocs) {
      const prev = pubLocs.get(id);
      if (!prev) {
        summary.localidades.added.push({ id, nombre: l.nombre });
      } else if (prev !== l && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(l, ['fecha_actualizacion'])) {
        summary.localidades.updated.push({ id, nombre: l.nombre });
      }
    }
    for (const [id, l] of pubLocs) {
      if (!workLocs.has(id)) {
        summary.localidades.deleted.push({ id, nombre: l.nombre });
      }
    }
  }

  if (workingSnapshot.territorios !== publishedSnapshot.territorios) {
    const pubTerrs = new Map(publishedSnapshot.territorios.map((t) => [t.id, t]));
    const workTerrs = new Map(workingSnapshot.territorios.map((t) => [t.id, t]));
    for (const [id, t] of workTerrs) {
      const prev = pubTerrs.get(id);
      if (!prev) {
        summary.territorios.added.push({ id, nombre: t.nombre });
      } else if (prev !== t && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(t, ['fecha_actualizacion'])) {
        summary.territorios.updated.push({ id, nombre: t.nombre });
      }
    }
    for (const [id, t] of pubTerrs) {
      if (!workTerrs.has(id)) {
        summary.territorios.deleted.push({ id, nombre: t.nombre });
      }
    }
  }

  if (workingSnapshot.congregaciones !== publishedSnapshot.congregaciones) {
    const pubCongs = new Map(asArray(publishedSnapshot.congregaciones).map((c) => [c.id, c]));
    const workCongs = new Map(asArray(workingSnapshot.congregaciones).map((c) => [c.id, c]));
    for (const [id, c] of workCongs) {
      const prev = pubCongs.get(id);
      if (!prev) {
        summary.congregaciones.added.push({ id, nombre: `${c.nombre} (${c.territorios.length} terr.)` });
      } else if (prev !== c && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(c, ['fecha_actualizacion'])) {
        summary.congregaciones.updated.push({ id, nombre: `${c.nombre} (${c.territorios.length} terr.)` });
      }
    }
    for (const [id, c] of pubCongs) {
      if (!workCongs.has(id)) {
        summary.congregaciones.deleted.push({ id, nombre: c.nombre });
      }
    }
  }

  if (workingSnapshot.salidas !== publishedSnapshot.salidas) {
    const pubSalidas = new Map(asArray(publishedSnapshot.salidas).map((s) => [s.id, s]));
    const workSalidas = new Map(asArray(workingSnapshot.salidas).map((s) => [s.id, s]));
    for (const [id, s] of workSalidas) {
      const prev = pubSalidas.get(id);
      const label = `${s.fecha || 'Sin fecha'}${s.hora ? ` ${s.hora}` : ''} · ${s.punto_encuentro || 'Salida'}`;
      if (!prev) {
        summary.salidas.added.push({ id, nombre: label });
      } else if (prev !== s && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(s, ['fecha_actualizacion'])) {
        summary.salidas.updated.push({ id, nombre: label });
      }
    }
    for (const [id, s] of pubSalidas) {
      if (!workSalidas.has(id)) {
        summary.salidas.deleted.push({ id, nombre: `${s.fecha || 'Sin fecha'} · ${s.punto_encuentro || 'Salida'}` });
      }
    }
  }

  if (workingSnapshot.reuniones !== publishedSnapshot.reuniones) {
    const pubReus = new Map(asArray(publishedSnapshot.reuniones).map((r) => [r.id, r]));
    const workReus = new Map(asArray(workingSnapshot.reuniones).map((r) => [r.id, r]));
    const modLabel = (m) => (m === 'completa_senas' ? '100% Señas' : m === 'interpretada_los_notros' ? 'Interpretada Los Notros' : 'Reunión');
    for (const [id, r] of workReus) {
      const prev = pubReus.get(id);
      const label = `${r.fecha || 'Sin fecha'}${r.hora ? ` ${r.hora}` : ''} · ${modLabel(r.modalidad)}`;
      if (!prev) {
        summary.reuniones.added.push({ id, nombre: label });
      } else if (prev !== r && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(r, ['fecha_actualizacion'])) {
        summary.reuniones.updated.push({ id, nombre: label });
      }
    }
    for (const [id, r] of pubReus) {
      if (!workReus.has(id)) {
        summary.reuniones.deleted.push({ id, nombre: `${r.fecha || 'Sin fecha'} · ${modLabel(r.modalidad)}` });
      }
    }
  }

  if (workingSnapshot.eventos !== publishedSnapshot.eventos) {
    const pubEvts = new Map(asArray(publishedSnapshot.eventos).map((e) => [e.id, e]));
    const workEvts = new Map(asArray(workingSnapshot.eventos).map((e) => [e.id, e]));
    for (const [id, e] of workEvts) {
      const prev = pubEvts.get(id);
      const label = `${e.fecha || 'Sin fecha'} · ${e.titulo || 'Evento especial'}`;
      if (!prev) {
        summary.eventos.added.push({ id, nombre: label });
      } else if (prev !== e && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(e, ['fecha_actualizacion'])) {
        summary.eventos.updated.push({ id, nombre: label });
      }
    }
    for (const [id, e] of pubEvts) {
      if (!workEvts.has(id)) {
        summary.eventos.deleted.push({ id, nombre: `${e.fecha || 'Sin fecha'} · ${e.titulo || 'Evento especial'}` });
      }
    }
  }

  if (workingSnapshot.anuncios !== publishedSnapshot.anuncios) {
    const pubAnus = new Map(asArray(publishedSnapshot.anuncios).map((a) => [a.id, a]));
    const workAnus = new Map(asArray(workingSnapshot.anuncios).map((a) => [a.id, a]));
    for (const [id, a] of workAnus) {
      const prev = pubAnus.get(id);
      const label = a.titulo || 'Anuncio del mural';
      if (!prev) {
        summary.anuncios.added.push({ id, nombre: label });
      } else if (prev !== a && canonicalForDiff(prev, ['fecha_actualizacion']) !== canonicalForDiff(a, ['fecha_actualizacion'])) {
        summary.anuncios.updated.push({ id, nombre: label });
      }
    }
    for (const [id, a] of pubAnus) {
      if (!workAnus.has(id)) {
        summary.anuncios.deleted.push({ id, nombre: a.titulo || 'Anuncio del mural' });
      }
    }
  }

  summary.categoriasChanged =
    workingSnapshot.categorias !== publishedSnapshot.categorias &&
    JSON.stringify(publishedSnapshot.categorias) !== JSON.stringify(workingSnapshot.categorias);
  summary.metaChanged =
    String(publishedSnapshot.meta?.grupo || '') !== String(workingSnapshot.meta?.grupo || '');

  const personasDiff =
    summary.personas.added.length + summary.personas.updated.length + summary.personas.deleted.length;
  const locsDiff =
    summary.localidades.added.length + summary.localidades.updated.length + summary.localidades.deleted.length;
  const terrsDiff =
    summary.territorios.added.length + summary.territorios.updated.length + summary.territorios.deleted.length;
  const congsDiff =
    summary.congregaciones.added.length + summary.congregaciones.updated.length + summary.congregaciones.deleted.length;
  const salidasDiff =
    summary.salidas.added.length + summary.salidas.updated.length + summary.salidas.deleted.length;
  const reunionesDiff =
    summary.reuniones.added.length + summary.reuniones.updated.length + summary.reuniones.deleted.length;
  const eventosDiff =
    summary.eventos.added.length + summary.eventos.updated.length + summary.eventos.deleted.length;
  const anunciosDiff =
    summary.anuncios.added.length + summary.anuncios.updated.length + summary.anuncios.deleted.length;

  summary.totalCount =
    personasDiff + locsDiff + terrsDiff + congsDiff + salidasDiff + reunionesDiff + eventosDiff + anunciosDiff + (summary.categoriasChanged ? 1 : 0) + (summary.metaChanged ? 1 : 0);
  summary.hasChanges = summary.totalCount > 0;

  if (personasDiff > 0) summary.changedFiles.push('frontend/data/personas.json');
  if (locsDiff > 0) summary.changedFiles.push('frontend/data/localidades.json');
  if (terrsDiff > 0) summary.changedFiles.push('frontend/data/territorios.json');
  if (congsDiff > 0) summary.changedFiles.push('frontend/data/congregaciones_territorios.json');
  if (salidasDiff > 0) summary.changedFiles.push('frontend/data/salidas.json');
  if (reunionesDiff > 0) summary.changedFiles.push('frontend/data/reuniones.json');
  if (eventosDiff > 0) summary.changedFiles.push('frontend/data/eventos.json');
  if (anunciosDiff > 0) summary.changedFiles.push('frontend/data/anuncios.json');
  if (summary.categoriasChanged) summary.changedFiles.push('frontend/data/categorias.json');
  if (summary.hasChanges) summary.changedFiles.push('frontend/data/meta.json');

  pendingSummaryCache = { pubRev: publishedRev, workRev: workingRev, value: summary };
  return summary;
}

export function getWorkingRevision() {
  return workingRev;
}

export function getDraftStatus() {
  const summary = getPendingChangesSummary();
  return {
    hasChanges: summary.hasChanges,
    changeCount: summary.totalCount,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    summary,
  };
}

export function hasUnsavedChanges() {
  return getPendingChangesSummary().hasChanges;
}

function ensureWorkingSnapshot(touchedKeys = null) {
  if (!publishedSnapshot) {
    throw new Error('Los datos todavía no terminaron de cargar.');
  }
  if (!workingSnapshot) {
    workingSnapshot = cloneSnapshotSelective(publishedSnapshot, touchedKeys);
  } else if (touchedKeys && touchedKeys.length) {
    for (const key of touchedKeys) {
      if (key in workingSnapshot && workingSnapshot[key] === publishedSnapshot[key]) {
        workingSnapshot[key] = deepClone(publishedSnapshot[key]);
      }
    }
  }
  return workingSnapshot;
}

function applyDraftMutation(mutatorFn, touchedKeys = null) {
  if (previewSnapshot) {
    throw new Error('Sal de la vista previa local antes de editar la base territorial.');
  }
  const current = ensureWorkingSnapshot(touchedKeys);
  const before = cloneSnapshotSelective(current, touchedKeys);
  const result = mutatorFn(current);
  current.meta.totales = {
    localidades: current.localidades.length,
    personas: current.personas.length,
    territorios: current.territorios.length,
    congregaciones: asArray(current.congregaciones).length,
    salidas: asArray(current.salidas).length,
    reuniones: asArray(current.reuniones).length,
    eventos: asArray(current.eventos).length,
    anuncios: asArray(current.anuncios).length,
  };
  current.meta.ultima_actualizacion = nowIso();
  bumpWorkingRev();

  undoStack.push(before);
  if (undoStack.length > MAX_UNDO_STEPS) {
    undoStack.shift();
  }
  redoStack = [];

  if (!getPendingChangesSummary().hasChanges) {
    workingSnapshot = null;
    bumpWorkingRev();
    clearSavedLocalDraft();
  } else {
    persistLocalDraft();
  }
  notifyDraftChanged();
  return result;
}

export function restoreSavedLocalDraftIfAny() {
  if (!publishedSnapshot || workingSnapshot) return false;
  const saved = loadSavedLocalDraft();
  if (!saved) return false;
  workingSnapshot = saved.snapshot;
  bumpWorkingRev();
  if (!getPendingChangesSummary().hasChanges) {
    workingSnapshot = null;
    bumpWorkingRev();
    clearSavedLocalDraft();
    return false;
  }
  undoStack = [];
  redoStack = [];
  notifyDraftChanged();
  return true;
}

export function undoDraftChange() {
  if (!undoStack.length) return false;
  const current = ensureWorkingSnapshot();
  redoStack.push(cloneSnapshotSelective(current));
  workingSnapshot = undoStack.pop();
  bumpWorkingRev();
  if (!getPendingChangesSummary().hasChanges) {
    workingSnapshot = null;
    bumpWorkingRev();
    clearSavedLocalDraft();
  } else {
    persistLocalDraft();
  }
  notifyDraftChanged();
  return true;
}

export function redoDraftChange() {
  if (!redoStack.length) return false;
  const current = workingSnapshot ? cloneSnapshotSelective(workingSnapshot) : cloneSnapshotSelective(publishedSnapshot);
  undoStack.push(current);
  workingSnapshot = redoStack.pop();
  bumpWorkingRev();
  persistLocalDraft();
  notifyDraftChanged();
  return true;
}

const silentNotifyReunionIds = new Set();
const silentNotifySalidaIds = new Set();

export function setItemImmediateNotify(collection, itemId, shouldNotify = true) {
  const idStr = String(itemId || '').trim();
  if (!idStr) return;
  const target = collection === 'reuniones' ? silentNotifyReunionIds : collection === 'salidas' ? silentNotifySalidaIds : null;
  if (!target) return;
  if (shouldNotify === false) {
    target.add(idStr);
  } else {
    target.delete(idStr);
  }
}

export function discardDraftChanges() {
  workingSnapshot = null;
  undoStack = [];
  redoStack = [];
  silentNotifyReunionIds.clear();
  silentNotifySalidaIds.clear();
  bumpWorkingRev();
  clearSavedLocalDraft();
  notifyDraftChanged();
}

export function buildGitHubPublishFiles() {
  const snap = ensureWorkingSnapshot();
  const now = nowIso();
  const metaOut = {
    ...deepClone(snap.meta),
    ultima_actualizacion: now,
    totales: {
      localidades: snap.localidades.length,
      personas: snap.personas.length,
      territorios: snap.territorios.length,
      congregaciones: asArray(snap.congregaciones).length,
      salidas: asArray(snap.salidas).length,
      reuniones: asArray(snap.reuniones).length,
      eventos: asArray(snap.eventos).length,
      anuncios: asArray(snap.anuncios).length,
    },
  };
  delete metaOut.es_vista_previa;

  return {
    metaOut,
    files: [
      {
        path: 'frontend/data/personas.json',
        content: `${JSON.stringify(snap.personas, null, 2)}\n`,
      },
      {
        path: 'frontend/data/localidades.json',
        content: `${JSON.stringify(snap.localidades, null, 2)}\n`,
      },
      {
        path: 'frontend/data/territorios.json',
        content: `${JSON.stringify(snap.territorios)}\n`,
      },
      {
        path: 'frontend/data/congregaciones_territorios.json',
        content: `${JSON.stringify(asArray(snap.congregaciones))}\n`,
      },
      {
        path: 'frontend/data/salidas.json',
        content: `${JSON.stringify(asArray(snap.salidas), null, 2)}\n`,
      },
      {
        path: 'frontend/data/reuniones.json',
        content: `${JSON.stringify(asArray(snap.reuniones), null, 2)}\n`,
      },
      {
        path: 'frontend/data/eventos.json',
        content: `${JSON.stringify(asArray(snap.eventos), null, 2)}\n`,
      },
      {
        path: 'frontend/data/anuncios.json',
        content: `${JSON.stringify(asArray(snap.anuncios), null, 2)}\n`,
      },
      {
        path: 'frontend/data/categorias.json',
        content: `${JSON.stringify(snap.categorias, null, 2)}\n`,
      },
      {
        path: 'frontend/data/meta.json',
        content: `${JSON.stringify(metaOut, null, 2)}\n`,
      },
    ],
  };
}

export function buildCloudSyncPayload() {
  const snap = ensureWorkingSnapshot();
  const summary = getPendingChangesSummary();
  const changedCollections = [];
  const data = {};
  let congregacionesUpsert = null;
  let congregacionesDelete = null;

  if (summary.personas.added.length || summary.personas.updated.length || summary.personas.deleted.length) {
    changedCollections.push('personas');
    data.personas = snap.personas;
  }
  if (summary.localidades.added.length || summary.localidades.updated.length || summary.localidades.deleted.length) {
    changedCollections.push('localidades');
    data.localidades = snap.localidades;
  }
  if (summary.territorios.added.length || summary.territorios.updated.length || summary.territorios.deleted.length) {
    changedCollections.push('territorios');
    data.territorios = snap.territorios;
  }
  if (summary.congregaciones.added.length || summary.congregaciones.updated.length || summary.congregaciones.deleted.length) {
    changedCollections.push('congregaciones');
    const touchedIds = new Set([
      ...summary.congregaciones.added.map((c) => c.id),
      ...summary.congregaciones.updated.map((c) => c.id),
    ]);
    congregacionesUpsert = asArray(snap.congregaciones).filter((c) => touchedIds.has(c.id));
    congregacionesDelete = summary.congregaciones.deleted.map((c) => c.id);
    if (!congregacionesUpsert.length && !congregacionesDelete.length) {
      data.congregaciones = asArray(snap.congregaciones);
    }
  }
  if (summary.salidas.added.length || summary.salidas.updated.length || summary.salidas.deleted.length) {
    changedCollections.push('salidas');
    data.salidas = asArray(snap.salidas);
  }
  if (summary.reuniones.added.length || summary.reuniones.updated.length || summary.reuniones.deleted.length) {
    changedCollections.push('reuniones');
    data.reuniones = asArray(snap.reuniones);
  }
  if (summary.eventos.added.length || summary.eventos.updated.length || summary.eventos.deleted.length) {
    changedCollections.push('eventos');
    data.eventos = asArray(snap.eventos);
  }
  if (summary.anuncios.added.length || summary.anuncios.updated.length || summary.anuncios.deleted.length) {
    changedCollections.push('anuncios');
    data.anuncios = asArray(snap.anuncios);
  }
  if (summary.categoriasChanged) {
    changedCollections.push('categorias');
    data.categorias = snap.categorias;
  }
  if (summary.metaChanged || changedCollections.length) {
    changedCollections.push('meta');
    const metaOut = {
      ...deepClone(snap.meta),
      ultima_actualizacion: nowIso(),
    };
    delete metaOut.es_vista_previa;
    data.meta = metaOut;
  }

  const silentNotificationIds =
    silentNotifyReunionIds.size || silentNotifySalidaIds.size
      ? {
          reuniones: Array.from(silentNotifyReunionIds),
          salidas: Array.from(silentNotifySalidaIds),
        }
      : null;

  return {
    summary,
    changedCollections,
    data,
    congregacionesUpsert,
    congregacionesDelete,
    silentNotificationIds,
  };
}

export function clearLoadedDataset() {
  publishedSnapshot = null;
  workingSnapshot = null;
  previewSnapshot = null;
  loadPromise = null;
  undoStack = [];
  redoStack = [];
  silentNotifyReunionIds.clear();
  silentNotifySalidaIds.clear();
  publishedRev += 1;
  workingRev += 1;
  previewRev += 1;
  pendingSummaryCache = { pubRev: -1, workRev: -1, value: null };
  datasetIndexCache = { dataset: null, rev: -1, value: null };
  clearSavedLocalDraft();
}

export function markWorkingSnapshotPublished(metaOut, { keepHistory = false } = {}) {
  if (!workingSnapshot) return;
  workingSnapshot.meta = metaOut || workingSnapshot.meta;
  publishedSnapshot = normalizeSnapshot(deepClone(workingSnapshot));
  publishedRev += 1;
  workingSnapshot = null;
  silentNotifyReunionIds.clear();
  silentNotifySalidaIds.clear();
  if (!keepHistory) {
    undoStack = [];
    redoStack = [];
  }
  bumpWorkingRev();
  clearSavedLocalDraft();
  if (isCloudBackendEnabled()) {
    const rev = Number(publishedSnapshot.meta?.revision || 0);
    saveCachedCloudDataset(publishedSnapshot, rev > 0 ? `"d1-rev-${rev}"` : '');
  }
  notifyDraftChanged();
}

export function replacePublishedSnapshotFromRemote(rawBundle) {
  publishedSnapshot = normalizeSnapshot(rawBundle);
  publishedRev += 1;
  if (workingSnapshot && !getPendingChangesSummary().hasChanges) {
    workingSnapshot = null;
    bumpWorkingRev();
    clearSavedLocalDraft();
  }
  notifyDraftChanged();
  return publishedSnapshot;
}

async function fetchJson(relativeUrl, forceReload = false) {
  let response;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    response = await fetch(relativeUrl, {
      cache: forceReload ? 'no-store' : 'default',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    if (typeof window !== 'undefined' && window.location?.protocol === 'file:') {
      throw new Error(
        'No es posible leer los archivos JSON abriendo el archivo directamente (file://). Usa GitHub Pages, Live Server o "python3 -m http.server".'
      );
    }
    if (err?.name === 'AbortError') {
      throw new Error(`Tiempo de espera agotado al cargar ${relativeUrl}. Revisa tu conexión e intenta nuevamente.`);
    }
    throw new Error(`No se pudo cargar ${relativeUrl}: ${err.message || 'error de red'}`);
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
  if (!response.ok) {
    throw new Error(`Error al leer ${relativeUrl} (HTTP ${response.status}).`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`El archivo ${relativeUrl} no contiene un JSON válido.`);
  }
}

export async function loadPublishedDataset(forceReload = false) {
  if (publishedSnapshot && !forceReload) {
    return publishedSnapshot;
  }
  if (loadPromise && !forceReload) {
    return loadPromise;
  }

  loadPromise = (async () => {
    if (isCloudBackendEnabled()) {
      const { dataset } = await fetchCloudDataset({ forceReload });
      publishedSnapshot = normalizeSnapshot(dataset);
      publishedRev += 1;
      return publishedSnapshot;
    }

    const [categorias, localidades, personas, territorios, congregaciones, salidas, reuniones, eventos, anuncios, meta] = await Promise.all([
      fetchJson('./data/categorias.json', forceReload),
      fetchJson('./data/localidades.json', forceReload),
      fetchJson('./data/personas.json', forceReload),
      fetchJson('./data/territorios.json', forceReload).catch(() => []),
      fetchJson('./data/congregaciones_territorios.json', forceReload).catch(() => []),
      fetchJson('./data/salidas.json', forceReload).catch(() => []),
      fetchJson('./data/reuniones.json', forceReload).catch(() => []),
      fetchJson('./data/eventos.json', forceReload).catch(() => []),
      fetchJson('./data/anuncios.json', forceReload).catch(() => []),
      fetchJson('./data/meta.json', forceReload).catch(() => null),
    ]);
    publishedSnapshot = normalizeSnapshot({
      categorias,
      localidades,
      personas,
      territorios,
      congregaciones,
      salidas,
      reuniones,
      eventos,
      anuncios,
      meta,
    });
    publishedRev += 1;
    return publishedSnapshot;
  })();

  try {
    return await loadPromise;
  } finally {
    loadPromise = null;
  }
}

export async function getActiveDataset(forceReload = false) {
  if (previewSnapshot && !forceReload) {
    return previewSnapshot;
  }
  if (workingSnapshot && !forceReload) {
    return workingSnapshot;
  }
  const pub = await loadPublishedDataset(forceReload);
  if (workingSnapshot) {
    return workingSnapshot;
  }
  return pub;
}

export async function activatePreviewSnapshot(rawBackup, fileName = 'respaldo.json') {
  if (!rawBackup || typeof rawBackup !== 'object' || Array.isArray(rawBackup)) {
    throw new Error('El archivo JSON debe ser un objeto válido exportado por Señas Osorno.');
  }
  if (!Array.isArray(rawBackup.personas) && !Array.isArray(rawBackup.localidades)) {
    throw new Error('El archivo JSON no contiene listas de "personas" ni "localidades".');
  }

  const base = await loadPublishedDataset(false);
  previewSnapshot = normalizeSnapshot({
    categorias: rawBackup.categorias || base.categorias,
    localidades: Array.isArray(rawBackup.localidades) ? rawBackup.localidades : base.localidades,
    personas: Array.isArray(rawBackup.personas) ? rawBackup.personas : [],
    territorios: Array.isArray(rawBackup.territorios) ? rawBackup.territorios : base.territorios,
    congregaciones: Array.isArray(rawBackup.congregaciones) ? rawBackup.congregaciones : base.congregaciones,
    salidas: Array.isArray(rawBackup.salidas) ? rawBackup.salidas : base.salidas,
    reuniones: Array.isArray(rawBackup.reuniones) ? rawBackup.reuniones : base.reuniones,
    eventos: Array.isArray(rawBackup.eventos) ? rawBackup.eventos : base.eventos,
    anuncios: Array.isArray(rawBackup.anuncios) ? rawBackup.anuncios : base.anuncios,
    meta: {
      app: 'senasconecta',
      grupo: rawBackup.grupo || base.meta?.grupo || 'Grupo Señas Osorno',
      ultima_actualizacion: rawBackup.exportado_en || nowIso(),
      fuentes_excel: [`Vista previa local: ${fileName}`],
      es_vista_previa: true,
    },
  });
  previewRev += 1;
  return previewSnapshot;
}

export async function clearPreviewSnapshot() {
  previewSnapshot = null;
  previewRev += 1;
  return await getActiveDataset(false);
}

export function isPreviewActive() {
  return Boolean(previewSnapshot);
}

// ============================================================================
// Mutaciones de Personas, Visitas, Localidades, Sectores, Territorios y Cat.
// ============================================================================

function generateNextPersonaCode(personas) {
  let maxNum = 0;
  for (const p of personas) {
    const match = /^SC-(\d+)$/i.exec(String(p.codigo_interno || '').trim());
    if (match) {
      maxNum = Math.max(maxNum, Number(match[1]));
    }
  }
  return `SC-${String(maxNum + 1).padStart(4, '0')}`;
}

function generateNextId(list) {
  return list.reduce((max, item) => Math.max(max, Number(item.id || 0)), 0) + 1;
}

function resolveCoordsAndUrl(input) {
  let lat = asCoord(input.latitud);
  let lng = asCoord(input.longitud);
  const rawUrl = asSafeHttpUrl(input.mapa_url);

  if ((lat === null || lng === null) && rawUrl) {
    const extracted = parseCoordsFromInput(rawUrl);
    if (extracted) {
      lat = extracted.latitud;
      lng = extracted.longitud;
    }
  }
  if (lat !== null && lng !== null) {
    const valid = validLatLng(lat, lng);
    if (valid) {
      lat = valid.latitud;
      lng = valid.longitud;
    } else {
      lat = null;
      lng = null;
    }
  }
  const mapaUrl =
    rawUrl || (lat !== null && lng !== null ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` : '');
  return { latitud: lat, longitud: lng, mapa_url: mapaUrl };
}

export function suggestTerritoryForPoint(lat, lng) {
  const snap = workingSnapshot || publishedSnapshot;
  if (!snap) return null;
  for (const zone of snap.territorios) {
    if (!zone.activo || !Array.isArray(zone.coordenadas) || zone.coordenadas.length < 3) continue;
    if (pointInPolygon(lat, lng, zone.coordenadas)) {
      return {
        territorio: zone,
        localidad_id: zone.localidad_id,
        localidad_nombre: zone.localidad_nombre,
        sector: zone.sector || '',
      };
    }
  }
  return null;
}

export function createPersona(input) {
  const nombre = String(input?.nombre ?? '').trim();
  if (!nombre) {
    throw new Error('El campo Nombre es obligatorio.');
  }

  return applyDraftMutation((snap) => {
    const now = nowIso();
    const today = todayIsoDate();
    const locId =
      input.localidad_id === '' || input.localidad_id === null || input.localidad_id === undefined
        ? null
        : Number(input.localidad_id);
    const locObj = locId !== null ? snap.localidades.find((l) => l.id === locId) : null;
    const codigo = String(input.codigo_interno ?? '').trim().toUpperCase() || generateNextPersonaCode(snap.personas);

    if (snap.personas.some((p) => p.codigo_interno.toUpperCase() === codigo)) {
      throw new Error(`Ya existe una persona registrada con el código ${codigo}.`);
    }

    const { latitud, longitud, mapa_url } = resolveCoordsAndUrl(input);
    const consent = input.consentimiento_registrado === 0 || input.consentimiento_registrado === false ? 0 : 1;

    const created = {
      id: generateNextId(snap.personas),
      codigo_interno: codigo,
      nombre,
      apellido: String(input.apellido ?? '').trim(),
      localidad_id: locObj ? locObj.id : null,
      localidad_nombre: locObj ? locObj.nombre : 'Sin localidad',
      sector: String(input.sector ?? '').trim(),
      direccion: String(input.direccion ?? '').trim(),
      latitud,
      longitud,
      mapa_url,
      fecha_incorporacion: String(input.fecha_incorporacion ?? '').trim() || today,
      medio_comunicacion: String(input.medio_comunicacion ?? '').trim() || null,
      usa_lsch: asTriBool(input.usa_lsch),
      nivel_lsch: String(input.nivel_lsch ?? '').trim() || null,
      prefiere_escrita: asTriBool(input.prefiere_escrita),
      necesita_interpretacion: asTriBool(input.necesita_interpretacion),
      observaciones_comunicacion: String(input.observaciones_comunicacion ?? '').trim(),
      estado: String(input.estado ?? 'por_confirmar').trim() || 'por_confirmar',
      fecha_ultima_visita: String(input.fecha_ultima_visita ?? '').trim(),
      proxima_accion: String(input.proxima_accion ?? '').trim(),
      observaciones: String(input.observaciones ?? '').trim(),
      consentimiento_registrado: consent,
      nota_consentimiento: String(input.nota_consentimiento ?? '').trim(),
      fecha_consentimiento: consent ? (String(input.fecha_consentimiento ?? '').trim() || now) : '',
      telefono: String(input.telefono ?? '').trim(),
      referencia_acceso: String(input.referencia_acceso ?? '').trim(),
      disponibilidad: String(input.disponibilidad ?? '').trim(),
      etiquetas: parseTagsInput(input.etiquetas),
      historial_visitas: normalizeVisits(input.historial_visitas),
      fecha_dato: today,
      archivo_fuente: 'Edición web',
      fecha_creacion: now,
      fecha_actualizacion: now,
    };

    // Quitar de eliminados si se vuelve a agregar el mismo código
    snap.meta.eliminados = asArray(snap.meta.eliminados).filter((entry) => {
      if (typeof entry === 'string') return entry.toUpperCase() !== codigo;
      return String(entry?.codigo_interno || '').toUpperCase() !== codigo;
    });

    snap.personas.push(created);
    return deepClone(created);
  }, ['personas']);
}

export function updatePersona(personId, patch) {
  return applyDraftMutation((snap) => {
    const target = snap.personas.find((p) => p.id === Number(personId));
    if (!target) {
      throw new Error('No se encontró la persona a actualizar.');
    }

    const nextNombre = patch.nombre !== undefined ? String(patch.nombre).trim() : target.nombre;
    if (!nextNombre) {
      throw new Error('El nombre no puede quedar vacío.');
    }

    if (patch.codigo_interno !== undefined) {
      const nextCode = String(patch.codigo_interno).trim().toUpperCase();
      if (!nextCode) throw new Error('El código interno no puede quedar vacío.');
      if (snap.personas.some((p) => p.id !== target.id && p.codigo_interno.toUpperCase() === nextCode)) {
        throw new Error(`Otro registro ya utiliza el código ${nextCode}.`);
      }
      target.codigo_interno = nextCode;
    }

    target.nombre = nextNombre;
    if (patch.apellido !== undefined) target.apellido = String(patch.apellido).trim();

    if (patch.localidad_id !== undefined) {
      const locId =
        patch.localidad_id === '' || patch.localidad_id === null || patch.localidad_id === 'none'
          ? null
          : Number(patch.localidad_id);
      const locObj = locId !== null ? snap.localidades.find((l) => l.id === locId) : null;
      target.localidad_id = locObj ? locObj.id : null;
      target.localidad_nombre = locObj ? locObj.nombre : 'Sin localidad';
    }

    if (patch.sector !== undefined) target.sector = String(patch.sector).trim();
    if (patch.direccion !== undefined) target.direccion = String(patch.direccion).trim();

    if (patch.latitud !== undefined || patch.longitud !== undefined || patch.mapa_url !== undefined) {
      const mergedLoc = resolveCoordsAndUrl({
        latitud: patch.latitud !== undefined ? patch.latitud : target.latitud,
        longitud: patch.longitud !== undefined ? patch.longitud : target.longitud,
        mapa_url: patch.mapa_url !== undefined ? patch.mapa_url : target.mapa_url,
      });
      target.latitud = mergedLoc.latitud;
      target.longitud = mergedLoc.longitud;
      target.mapa_url = mergedLoc.mapa_url;
    }

    if (patch.fecha_incorporacion !== undefined) target.fecha_incorporacion = String(patch.fecha_incorporacion ?? '').trim();
    if (patch.medio_comunicacion !== undefined) target.medio_comunicacion = String(patch.medio_comunicacion ?? '').trim() || null;
    if (patch.usa_lsch !== undefined) target.usa_lsch = asTriBool(patch.usa_lsch);
    if (patch.nivel_lsch !== undefined) target.nivel_lsch = String(patch.nivel_lsch ?? '').trim() || null;
    if (patch.prefiere_escrita !== undefined) target.prefiere_escrita = asTriBool(patch.prefiere_escrita);
    if (patch.necesita_interpretacion !== undefined) target.necesita_interpretacion = asTriBool(patch.necesita_interpretacion);
    if (patch.observaciones_comunicacion !== undefined) target.observaciones_comunicacion = String(patch.observaciones_comunicacion ?? '').trim();
    if (patch.estado !== undefined) target.estado = String(patch.estado || 'por_confirmar').trim();
    if (patch.fecha_ultima_visita !== undefined) target.fecha_ultima_visita = String(patch.fecha_ultima_visita ?? '').trim();
    if (patch.proxima_accion !== undefined) target.proxima_accion = String(patch.proxima_accion ?? '').trim();
    if (patch.observaciones !== undefined) target.observaciones = String(patch.observaciones ?? '').trim();
    if (patch.consentimiento_registrado !== undefined) {
      target.consentimiento_registrado = patch.consentimiento_registrado ? 1 : 0;
      if (target.consentimiento_registrado && !target.fecha_consentimiento) {
        target.fecha_consentimiento = nowIso();
      }
    }
    if (patch.nota_consentimiento !== undefined) target.nota_consentimiento = String(patch.nota_consentimiento ?? '').trim();
    if (patch.telefono !== undefined) target.telefono = String(patch.telefono ?? '').trim();
    if (patch.referencia_acceso !== undefined) target.referencia_acceso = String(patch.referencia_acceso ?? '').trim();
    if (patch.disponibilidad !== undefined) target.disponibilidad = String(patch.disponibilidad ?? '').trim();
    if (patch.etiquetas !== undefined) target.etiquetas = parseTagsInput(patch.etiquetas);
    if (patch.historial_visitas !== undefined) target.historial_visitas = normalizeVisits(patch.historial_visitas);

    target.fecha_dato = todayIsoDate();
    target.archivo_fuente = 'Edición web';
    target.fecha_actualizacion = nowIso();
    return deepClone(target);
  }, ['personas']);
}

export function deletePersona(personId) {
  return applyDraftMutation((snap) => {
    const idx = snap.personas.findIndex((p) => p.id === Number(personId));
    if (idx === -1) throw new Error('No se encontró la persona a eliminar.');
    const [removed] = snap.personas.splice(idx, 1);
    snap.meta.eliminados = asArray(snap.meta.eliminados);
    snap.meta.eliminados.push({
      codigo_interno: removed.codigo_interno,
      nombre: removed.nombre,
      apellido: removed.apellido,
      eliminado_en: nowIso(),
    });
    return deepClone(removed);
  }, ['personas']);
}

export function duplicatePersona(personId) {
  return applyDraftMutation((snap) => {
    const orig = snap.personas.find((p) => p.id === Number(personId));
    if (!orig) throw new Error('No se encontró la ficha original.');
    const now = nowIso();
    const copy = deepClone(orig);
    copy.id = generateNextId(snap.personas);
    copy.codigo_interno = generateNextPersonaCode(snap.personas);
    copy.nombre = `${orig.nombre} (copia)`;
    copy.historial_visitas = [];
    copy.fecha_creacion = now;
    copy.fecha_actualizacion = now;
    copy.fecha_dato = todayIsoDate();
    copy.archivo_fuente = 'Edición web';
    snap.personas.push(copy);
    return deepClone(copy);
  }, ['personas']);
}

export function addPersonaVisit(personId, visitData) {
  return applyDraftMutation((snap) => {
    const target = snap.personas.find((p) => p.id === Number(personId));
    if (!target) throw new Error('No se encontró la persona.');
    const fecha = String(visitData?.fecha || todayIsoDate()).slice(0, 10);
    const entry = {
      id: `v-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fecha,
      tipo: String(visitData?.tipo || 'visita_presencial').trim(),
      resultado: String(visitData?.resultado || '').trim(),
      notas: String(visitData?.notas || '').trim(),
      proxima_accion: String(visitData?.proxima_accion || '').trim(),
    };
    target.historial_visitas = [entry, ...asArray(target.historial_visitas)].sort((a, b) =>
      String(b.fecha || '').localeCompare(String(a.fecha || ''))
    );
    if (!target.fecha_ultima_visita || fecha >= target.fecha_ultima_visita) {
      target.fecha_ultima_visita = fecha;
    }
    if (visitData?.estado) {
      target.estado = String(visitData.estado).trim();
    }
    if (visitData?.proxima_accion !== undefined && String(visitData.proxima_accion).trim()) {
      target.proxima_accion = String(visitData.proxima_accion).trim();
    }
    target.fecha_dato = todayIsoDate();
    target.archivo_fuente = 'Edición web';
    target.fecha_actualizacion = nowIso();
    return deepClone(target);
  }, ['personas']);
}

export function deletePersonaVisit(personId, visitId) {
  return applyDraftMutation((snap) => {
    const target = snap.personas.find((p) => p.id === Number(personId));
    if (!target) throw new Error('No se encontró la persona.');
    target.historial_visitas = asArray(target.historial_visitas).filter((v) => v.id !== visitId);
    target.fecha_actualizacion = nowIso();
    return deepClone(target);
  }, ['personas']);
}

export function bulkUpdatePersonas(ids, patch) {
  const idSet = new Set(asArray(ids).map(Number));
  if (!idSet.size) throw new Error('Selecciona al menos una persona.');

  return applyDraftMutation((snap) => {
    let updated = 0;
    const now = nowIso();
    const today = todayIsoDate();
    const locObj =
      patch.localidad_id !== undefined && patch.localidad_id !== '' && patch.localidad_id !== 'none'
        ? snap.localidades.find((l) => l.id === Number(patch.localidad_id))
        : null;

    for (const p of snap.personas) {
      if (!idSet.has(p.id)) continue;
      if (patch.estado) p.estado = String(patch.estado);
      if (patch.localidad_id !== undefined && patch.localidad_id !== '') {
        if (patch.localidad_id === 'none') {
          p.localidad_id = null;
          p.localidad_nombre = 'Sin localidad';
        } else if (locObj) {
          p.localidad_id = locObj.id;
          p.localidad_nombre = locObj.nombre;
        }
      }
      if (patch.sector !== undefined && patch.sector !== null) {
        p.sector = String(patch.sector).trim();
      }
      if (patch.usa_lsch !== undefined && patch.usa_lsch !== '') {
        p.usa_lsch = patch.usa_lsch === 'null' ? null : asTriBool(patch.usa_lsch);
      }
      if (patch.necesita_interpretacion !== undefined && patch.necesita_interpretacion !== '') {
        p.necesita_interpretacion =
          patch.necesita_interpretacion === 'null' ? null : asTriBool(patch.necesita_interpretacion);
      }
      if (patch.addTag) {
        p.etiquetas = parseTagsInput([...asArray(p.etiquetas), patch.addTag]);
      }
      p.fecha_dato = today;
      p.archivo_fuente = 'Edición web';
      p.fecha_actualizacion = now;
      updated += 1;
    }
    return updated;
  });
}

export function bulkDeletePersonas(ids) {
  const idSet = new Set(asArray(ids).map(Number));
  if (!idSet.size) throw new Error('Selecciona al menos una persona.');
  return applyDraftMutation((snap) => {
    const now = nowIso();
    const kept = [];
    let removedCount = 0;
    snap.meta.eliminados = asArray(snap.meta.eliminados);
    for (const p of snap.personas) {
      if (idSet.has(p.id)) {
        removedCount += 1;
        snap.meta.eliminados.push({
          codigo_interno: p.codigo_interno,
          nombre: p.nombre,
          apellido: p.apellido,
          eliminado_en: now,
        });
      } else {
        kept.push(p);
      }
    }
    snap.personas = kept;
    return removedCount;
  });
}

export function mergePersonas(keepId, removeId) {
  return applyDraftMutation((snap) => {
    const keep = snap.personas.find((p) => p.id === Number(keepId));
    const remIdx = snap.personas.findIndex((p) => p.id === Number(removeId));
    if (!keep || remIdx === -1 || keep.id === Number(removeId)) {
      throw new Error('Selecciona dos fichas distintas válidas para fusionar.');
    }
    const [rem] = snap.personas.splice(remIdx, 1);
    const fillFields = [
      'apellido',
      'sector',
      'direccion',
      'mapa_url',
      'fecha_incorporacion',
      'medio_comunicacion',
      'nivel_lsch',
      'observaciones_comunicacion',
      'proxima_accion',
      'telefono',
      'referencia_acceso',
      'disponibilidad',
      'nota_consentimiento',
    ];
    for (const f of fillFields) {
      if (!keep[f] && rem[f]) keep[f] = rem[f];
    }
    if (keep.localidad_id === null && rem.localidad_id !== null) {
      keep.localidad_id = rem.localidad_id;
      keep.localidad_nombre = rem.localidad_nombre;
    }
    if (!hasCoords(keep) && hasCoords(rem)) {
      keep.latitud = rem.latitud;
      keep.longitud = rem.longitud;
      keep.mapa_url = rem.mapa_url || buildGoogleMapsUrl(rem);
    }
    for (const tri of ['usa_lsch', 'prefiere_escrita', 'necesita_interpretacion']) {
      if (keep[tri] === null && rem[tri] !== null) keep[tri] = rem[tri];
    }
    if (rem.observaciones && !normalizeText(keep.observaciones).includes(normalizeText(rem.observaciones))) {
      keep.observaciones = [keep.observaciones, rem.observaciones].filter(Boolean).join(' · ');
    }
    if (rem.fecha_ultima_visita && (!keep.fecha_ultima_visita || rem.fecha_ultima_visita > keep.fecha_ultima_visita)) {
      keep.fecha_ultima_visita = rem.fecha_ultima_visita;
    }
    keep.etiquetas = parseTagsInput([...asArray(keep.etiquetas), ...asArray(rem.etiquetas)]);
    keep.historial_visitas = normalizeVisits([...asArray(keep.historial_visitas), ...asArray(rem.historial_visitas)]);
    keep.fecha_dato = todayIsoDate();
    keep.archivo_fuente = 'Edición web';
    keep.fecha_actualizacion = nowIso();

    snap.meta.eliminados = asArray(snap.meta.eliminados);
    snap.meta.eliminados.push({
      codigo_interno: rem.codigo_interno,
      nombre: rem.nombre,
      apellido: rem.apellido,
      eliminado_en: nowIso(),
    });
    return deepClone(keep);
  });
}

export function createLocalidad(input) {
  const nombre = String(input?.nombre ?? '').trim();
  if (!nombre) throw new Error('El nombre de la localidad es obligatorio.');

  return applyDraftMutation((snap) => {
    if (snap.localidades.some((l) => normalizeText(l.nombre) === normalizeText(nombre))) {
      throw new Error(`Ya existe una localidad llamada "${nombre}".`);
    }
    const now = nowIso();
    const loc = {
      id: generateNextId(snap.localidades),
      nombre,
      region: String(input.region ?? 'Región de Los Lagos').trim() || 'Región de Los Lagos',
      descripcion: String(input.descripcion ?? '').trim(),
      latitud: asCoord(input.latitud),
      longitud: asCoord(input.longitud),
      activa: input.activa === 0 || input.activa === false ? 0 : 1,
      fecha_dato: todayIsoDate(),
      archivo_fuente: 'Edición web',
      fecha_creacion: now,
      fecha_actualizacion: now,
    };
    snap.localidades.push(loc);
    return deepClone(loc);
  });
}

export function updateLocalidad(locId, patch) {
  return applyDraftMutation((snap) => {
    const loc = snap.localidades.find((l) => l.id === Number(locId));
    if (!loc) throw new Error('No se encontró la localidad.');

    const nextNombre = patch.nombre !== undefined ? String(patch.nombre).trim() : loc.nombre;
    if (!nextNombre) throw new Error('El nombre de la localidad no puede quedar vacío.');
    if (
      snap.localidades.some((l) => l.id !== loc.id && normalizeText(l.nombre) === normalizeText(nextNombre))
    ) {
      throw new Error(`Ya existe otra localidad con el nombre "${nextNombre}".`);
    }

    const renamed = nextNombre !== loc.nombre;
    loc.nombre = nextNombre;
    if (patch.region !== undefined) loc.region = String(patch.region).trim();
    if (patch.descripcion !== undefined) loc.descripcion = String(patch.descripcion).trim();
    if (patch.latitud !== undefined) loc.latitud = asCoord(patch.latitud);
    if (patch.longitud !== undefined) loc.longitud = asCoord(patch.longitud);
    if (patch.activa !== undefined) loc.activa = patch.activa ? 1 : 0;
    loc.fecha_dato = todayIsoDate();
    loc.archivo_fuente = 'Edición web';
    loc.fecha_actualizacion = nowIso();

    if (renamed) {
      for (const p of snap.personas) {
        if (p.localidad_id === loc.id) p.localidad_nombre = loc.nombre;
      }
      for (const t of snap.territorios) {
        if (t.localidad_id === loc.id) t.localidad_nombre = loc.nombre;
      }
    }
    return deepClone(loc);
  });
}

export function deleteLocalidad(locId, reassignToId = null) {
  return applyDraftMutation((snap) => {
    const idx = snap.localidades.findIndex((l) => l.id === Number(locId));
    if (idx === -1) throw new Error('No se encontró la localidad.');
    const [removed] = snap.localidades.splice(idx, 1);
    const targetLoc =
      reassignToId !== null && reassignToId !== ''
        ? snap.localidades.find((l) => l.id === Number(reassignToId))
        : null;

    for (const p of snap.personas) {
      if (p.localidad_id === removed.id) {
        p.localidad_id = targetLoc ? targetLoc.id : null;
        p.localidad_nombre = targetLoc ? targetLoc.nombre : 'Sin localidad';
        p.fecha_actualizacion = nowIso();
      }
    }
    for (const t of snap.territorios) {
      if (t.localidad_id === removed.id) {
        t.localidad_id = targetLoc ? targetLoc.id : null;
        t.localidad_nombre = targetLoc ? targetLoc.nombre : '';
        t.fecha_actualizacion = nowIso();
      }
    }
    return deepClone(removed);
  });
}

export function renameSectorInLocalidad(localidadId, oldSector, newSector) {
  const cleanOld = normalizeText(oldSector);
  const cleanNew = String(newSector ?? '').trim();
  if (!cleanNew) throw new Error('Ingresa el nuevo nombre del sector.');

  return applyDraftMutation((snap) => {
    let count = 0;
    const now = nowIso();
    const today = todayIsoDate();
    const locNum = localidadId === null || localidadId === '' ? null : Number(localidadId);

    for (const p of snap.personas) {
      if (locNum !== null && p.localidad_id !== locNum) continue;
      if (normalizeText(p.sector) === cleanOld) {
        p.sector = cleanNew;
        p.fecha_dato = today;
        p.archivo_fuente = 'Edición web';
        p.fecha_actualizacion = now;
        count += 1;
      }
    }
    for (const t of snap.territorios) {
      if (locNum !== null && t.localidad_id !== locNum) continue;
      if (normalizeText(t.sector) === cleanOld) {
        t.sector = cleanNew;
        t.fecha_actualizacion = now;
      }
    }
    return count;
  });
}

export function createTerritorio(input) {
  const nombre = String(input?.nombre ?? '').trim();
  if (!nombre) throw new Error('El nombre de la zona territorial es obligatorio.');
  const coords = asArray(input?.coordenadas).filter((pt) => Array.isArray(pt) && pt.length >= 2);
  if (coords.length < 3) throw new Error('Una zona territorial necesita al menos 3 puntos en el mapa.');

  return applyDraftMutation((snap) => {
    const now = nowIso();
    const locId =
      input.localidad_id === '' || input.localidad_id === null || input.localidad_id === undefined
        ? null
        : Number(input.localidad_id);
    const locObj = locId !== null ? snap.localidades.find((l) => l.id === locId) : null;

    const created = {
      id: generateNextId(snap.territorios),
      nombre,
      localidad_id: locObj ? locObj.id : null,
      localidad_nombre: locObj ? locObj.nombre : String(input.localidad_nombre ?? '').trim(),
      sector: String(input.sector ?? '').trim(),
      tipo: String(input.tipo ?? 'limite_territorial').trim() || 'limite_territorial',
      color: /^#[0-9a-f]{3,8}$/i.test(String(input.color || '').trim()) ? String(input.color).trim() : '#245a8d',
      descripcion: String(input.descripcion ?? '').trim(),
      activo: input.activo === 0 || input.activo === false ? 0 : 1,
      coordenadas: coords.map((pt) => [asCoord(pt[0]), asCoord(pt[1])]),
      fecha_dato: todayIsoDate(),
      archivo_fuente: 'Edición web',
      fecha_creacion: now,
      fecha_actualizacion: now,
    };

    snap.meta.eliminados_territorios = asArray(snap.meta.eliminados_territorios).filter(
      (n) => normalizeText(n) !== normalizeText(nombre)
    );
    snap.territorios.push(created);
    return deepClone(created);
  });
}

export function updateTerritorio(terrId, patch) {
  return applyDraftMutation((snap) => {
    const zone = snap.territorios.find((t) => t.id === Number(terrId));
    if (!zone) throw new Error('No se encontró la zona territorial.');

    if (patch.nombre !== undefined) {
      const next = String(patch.nombre).trim();
      if (!next) throw new Error('El nombre de la zona no puede quedar vacío.');
      zone.nombre = next;
    }
    if (patch.localidad_id !== undefined) {
      const locId = patch.localidad_id === '' || patch.localidad_id === null ? null : Number(patch.localidad_id);
      const locObj = locId !== null ? snap.localidades.find((l) => l.id === locId) : null;
      zone.localidad_id = locObj ? locObj.id : null;
      zone.localidad_nombre = locObj ? locObj.nombre : String(patch.localidad_nombre ?? '').trim();
    }
    if (patch.sector !== undefined) zone.sector = String(patch.sector).trim();
    if (patch.color !== undefined && /^#[0-9a-f]{3,8}$/i.test(String(patch.color).trim())) {
      zone.color = String(patch.color).trim();
    }
    if (patch.descripcion !== undefined) zone.descripcion = String(patch.descripcion).trim();
    if (patch.activo !== undefined) zone.activo = patch.activo ? 1 : 0;
    if (Array.isArray(patch.coordenadas) && patch.coordenadas.length >= 3) {
      zone.coordenadas = patch.coordenadas.map((pt) => [asCoord(pt[0]), asCoord(pt[1])]);
    }
    zone.fecha_dato = todayIsoDate();
    zone.archivo_fuente = 'Edición web';
    zone.fecha_actualizacion = nowIso();
    return deepClone(zone);
  });
}

export function deleteTerritorio(terrId) {
  return applyDraftMutation((snap) => {
    const idx = snap.territorios.findIndex((t) => t.id === Number(terrId));
    if (idx === -1) throw new Error('No se encontró la zona territorial.');
    const [removed] = snap.territorios.splice(idx, 1);
    snap.meta.eliminados_territorios = asArray(snap.meta.eliminados_territorios);
    snap.meta.eliminados_territorios.push(removed.nombre);
    return deepClone(removed);
  });
}

export function saveCategoryGroup(groupKey, items) {
  if (!['estado_registro', 'medio_comunicacion', 'nivel_lsch'].includes(groupKey)) {
    throw new Error('Grupo de categorías no reconocido.');
  }
  return applyDraftMutation((snap) => {
    const clean = [];
    const seen = new Set();
    for (const [idx, item] of asArray(items).entries()) {
      const etiqueta = String(item?.etiqueta ?? '').trim();
      if (!etiqueta) continue;
      const clave = slugifyKey(item?.clave || etiqueta);
      if (!clave || seen.has(clave)) continue;
      seen.add(clave);
      clean.push({
        clave,
        etiqueta,
        orden: idx + 1,
        activa: item?.activa === 0 || item?.activa === false ? 0 : 1,
      });
    }
    if (!clean.length) {
      throw new Error('El grupo debe mantener al menos una categoría.');
    }
    snap.categorias[groupKey] = clean;
    return deepClone(clean);
  });
}

export function updateGroupMetadata(patch) {
  return applyDraftMutation((snap) => {
    if (patch.grupo !== undefined) {
      const next = String(patch.grupo).trim();
      if (!next) throw new Error('El nombre del grupo no puede quedar vacío.');
      snap.meta.grupo = next;
    }
    return deepClone(snap.meta);
  });
}

// ============================================================================
// Mutaciones de Congregaciones, Territorios numerados y Manzanas
// ============================================================================

export function createCongregacion(input) {
  const nombre = String(input?.nombre ?? '').trim();
  if (!nombre) throw new Error('El nombre de la congregación es obligatorio.');

  return applyDraftMutation((snap) => {
    snap.congregaciones = asArray(snap.congregaciones);
    const baseSlug = slugifyKey(
      input.id || nombre.replace(/^congregaci[oó]n\s+/i, '')
    ).replace(/_/g, '-') || 'congregacion';
    let id = baseSlug;
    let counter = 2;
    while (snap.congregaciones.some((c) => c.id === id)) {
      id = `${baseSlug}-${counter}`;
      counter += 1;
    }
    const now = nowIso();
    const rawTerrs = asArray(input.territorios).map((t, idx) => normalizeCongTerritorio(t, idx, id));
    const created = {
      id,
      nombre,
      localidad: String(input.localidad ?? 'Osorno').trim() || 'Osorno',
      fuente_url: asSafeHttpUrl(input.fuente_url),
      mymaps_mid: String(input.mymaps_mid ?? '').trim(),
      color: /^#[0-9a-f]{3,8}$/i.test(String(input.color || '').trim()) ? String(input.color).trim() : '#245a8d',
      notas: String(input.notas ?? '').trim(),
      territorios: rawTerrs,
      fecha_creacion: now,
      fecha_actualizacion: now,
    };
    snap.congregaciones.push(created);
    snap.congregaciones.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    return deepClone(created);
  });
}

export function updateCongregacion(congId, patch) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    if (patch.nombre !== undefined) {
      const next = String(patch.nombre).trim();
      if (!next) throw new Error('El nombre de la congregación no puede quedar vacío.');
      cong.nombre = next;
    }
    if (patch.localidad !== undefined) cong.localidad = String(patch.localidad).trim() || 'Osorno';
    if (patch.fuente_url !== undefined) cong.fuente_url = asSafeHttpUrl(patch.fuente_url);
    if (patch.mymaps_mid !== undefined) cong.mymaps_mid = String(patch.mymaps_mid).trim();
    if (patch.color !== undefined && /^#[0-9a-f]{3,8}$/i.test(String(patch.color).trim())) {
      cong.color = String(patch.color).trim();
    }
    if (patch.notas !== undefined) cong.notas = String(patch.notas).trim();
    cong.fecha_actualizacion = nowIso();
    return deepClone(cong);
  });
}

export function deleteCongregacion(congId) {
  return applyDraftMutation((snap) => {
    const list = asArray(snap.congregaciones);
    const idx = list.findIndex((c) => c.id === congId);
    if (idx === -1) throw new Error('No se encontró la congregación.');
    const [removed] = list.splice(idx, 1);
    return deepClone(removed);
  });
}

export function importKmlIntoCongregacion(congId, parsedTerritorios) {
  const incoming = asArray(parsedTerritorios);
  if (!incoming.length) throw new Error('El archivo KML no contiene polígonos de territorios.');
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación destino.');
    const prevByNum = new Map(cong.territorios.map((t) => [t.numero, t]));
    let added = 0;
    let updated = 0;
    for (const raw of incoming) {
      const norm = normalizeCongTerritorio(raw, cong.territorios.length, cong.id);
      const prev = prevByNum.get(norm.numero);
      if (prev) {
        prev.nombre = norm.nombre;
        prev.color = norm.color;
        if (norm.coordenadas.length >= 3) prev.coordenadas = norm.coordenadas;
        if (norm.centro) prev.centro = norm.centro;
        if (norm.imagen_url) prev.imagen_url = norm.imagen_url;
        if (norm.notas && !prev.notas) prev.notas = norm.notas;
        if (norm.manzanas.length) {
          const prevMzByNum = new Map(asArray(prev.manzanas).map((m) => [String(m.numero).toLowerCase(), m]));
          prev.manzanas = norm.manzanas.map((m) => {
            const old = prevMzByNum.get(String(m.numero).toLowerCase());
            return old ? { ...m, completada: old.completada, fecha: old.fecha, notas: old.notas } : m;
          });
        }
        updated += 1;
      } else {
        cong.territorios.push(norm);
        prevByNum.set(norm.numero, norm);
        added += 1;
      }
    }
    cong.territorios.sort((a, b) => a.numero - b.numero || a.nombre.localeCompare(b.nombre, 'es'));
    cong.fecha_actualizacion = nowIso();
    return { added, updated, total: cong.territorios.length };
  });
}

function upsertTerritorioHistory(terr, entry) {
  const fecha = String(entry?.fecha || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return;
  const tipo = entry?.tipo === 'parcial' ? 'parcial' : 'completado';
  const list = Array.isArray(terr.historial_trabajo) ? [...terr.historial_trabajo] : [];
  const next = {
    fecha,
    tipo,
    encargado: String(entry?.encargado ?? terr.encargado ?? '').trim(),
    notas: String(entry?.notas ?? '').trim(),
  };
  if (Number.isFinite(Number(entry?.manzanas_completadas))) {
    next.manzanas_completadas = Number(entry.manzanas_completadas);
  }
  if (Number.isFinite(Number(entry?.manzanas_total))) {
    next.manzanas_total = Number(entry.manzanas_total);
  }
  const existingIdx = list.findIndex((h) => h.fecha === fecha && h.tipo === tipo);
  if (existingIdx !== -1) {
    list[existingIdx] = next;
  } else {
    list.unshift(next);
  }
  list.sort((a, b) => b.fecha.localeCompare(a.fecha));
  terr.historial_trabajo = list.slice(0, 30);
}

export function createCongregacionTerritorio(congId, input) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const nextNum =
      input?.numero && Number.isFinite(Number(input.numero))
        ? Number(input.numero)
        : cong.territorios.reduce((m, t) => Math.max(m, Number(t.numero || 0)), 0) + 1;
    const baseId = `${cong.id}-t${String(nextNum).padStart(3, '0')}`;
    let id = baseId;
    let suffix = 2;
    while (cong.territorios.some((t) => t.id === id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const desiredEstado = ['pendiente', 'en_progreso', 'completado'].includes(input?.estado)
      ? input.estado
      : 'pendiente';
    const desiredFecha =
      String(input?.fecha_ultimo_trabajo ?? '').slice(0, 10) ||
      (desiredEstado === 'completado' ? todayIsoDate() : '');
    const created = normalizeCongTerritorio(
      {
        ...input,
        id,
        numero: nextNum,
        nombre: String(input?.nombre || '').trim() || `Territorio N° ${nextNum}`,
        estado: desiredEstado,
        fecha_ultimo_trabajo: desiredFecha,
      },
      cong.territorios.length,
      cong.id
    );
    if (created.estado === 'completado' && created.fecha_ultimo_trabajo) {
      upsertTerritorioHistory(created, {
        fecha: created.fecha_ultimo_trabajo,
        tipo: 'completado',
        encargado: created.encargado,
        notas: created.notas,
      });
    }
    cong.territorios.push(created);
    cong.territorios.sort((a, b) => a.numero - b.numero || a.nombre.localeCompare(b.nombre, 'es'));
    cong.fecha_actualizacion = nowIso();
    return deepClone(created);
  }, ['congregaciones']);
}

export function updateCongregacionTerritorio(congId, terrId, patch) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const terr = cong.territorios.find((t) => t.id === terrId);
    if (!terr) throw new Error('No se encontró el territorio.');

    const prevEstado = terr.estado;
    if (patch.numero !== undefined && Number.isFinite(Number(patch.numero))) terr.numero = Number(patch.numero);
    if (patch.nombre !== undefined) {
      const next = String(patch.nombre).trim();
      if (!next) throw new Error('El nombre del territorio no puede quedar vacío.');
      terr.nombre = next;
    }
    if (patch.sector !== undefined) terr.sector = String(patch.sector).trim();
    if (patch.color !== undefined && /^#[0-9a-f]{3,8}$/i.test(String(patch.color).trim())) {
      terr.color = String(patch.color).trim();
    }
    if (patch.imagen_url !== undefined) terr.imagen_url = asSafeHttpUrl(patch.imagen_url);
    if (patch.estado !== undefined && ['pendiente', 'en_progreso', 'completado'].includes(patch.estado)) {
      terr.estado = patch.estado;
    }
    if (patch.encargado !== undefined) terr.encargado = String(patch.encargado).trim();
    if (patch.encargado_usuario_id !== undefined) terr.encargado_usuario_id = asPositiveIntOrNull(patch.encargado_usuario_id);
    if (patch.fecha_ultimo_trabajo !== undefined) terr.fecha_ultimo_trabajo = String(patch.fecha_ultimo_trabajo).slice(0, 10);
    if (patch.notas !== undefined) terr.notas = String(patch.notas).trim();
    if (Array.isArray(patch.manzanas)) {
      terr.manzanas = patch.manzanas
        .filter((m) => m && String(m.numero || '').trim())
        .map((m) => {
          const out = {
            numero: String(m.numero).trim(),
            completada: Boolean(m.completada),
            fecha: String(m.fecha || '').slice(0, 10),
            notas: String(m.notas || '').trim(),
          };
          if (m.nombre) out.nombre = String(m.nombre).trim();
          if (Array.isArray(m.centro) && m.centro.length >= 2) out.centro = m.centro;
          if (Array.isArray(m.coordenadas) && m.coordenadas.length >= 3) out.coordenadas = m.coordenadas;
          return out;
        });
    }
    if (Array.isArray(patch.historial_trabajo)) {
      const cleaned = patch.historial_trabajo
        .filter((h) => h && typeof h === 'object' && /^\d{4}-\d{2}-\d{2}/.test(String(h.fecha || '')))
        .map((h) => ({
          fecha: String(h.fecha).slice(0, 10),
          tipo: h.tipo === 'parcial' ? 'parcial' : 'completado',
          encargado: String(h.encargado ?? '').trim(),
          notas: String(h.notas ?? '').trim(),
          ...(Number.isFinite(Number(h.manzanas_completadas)) ? { manzanas_completadas: Number(h.manzanas_completadas) } : {}),
          ...(Number.isFinite(Number(h.manzanas_total)) ? { manzanas_total: Number(h.manzanas_total) } : {}),
        }))
        .sort((a, b) => b.fecha.localeCompare(a.fecha))
        .slice(0, 30);
      if (cleaned.length) terr.historial_trabajo = cleaned;
      else delete terr.historial_trabajo;
    } else if (terr.estado === 'completado' && prevEstado !== 'completado') {
      const fechaComp = terr.fecha_ultimo_trabajo || todayIsoDate();
      terr.fecha_ultimo_trabajo = fechaComp;
      const mzTotal = asArray(terr.manzanas).length;
      const mzDone = asArray(terr.manzanas).filter((m) => m.completada).length;
      upsertTerritorioHistory(terr, {
        fecha: fechaComp,
        tipo: 'completado',
        encargado: terr.encargado,
        encargado_usuario_id: terr.encargado_usuario_id || null,
        notas: terr.notas,
        ...(mzTotal ? { manzanas_completadas: mzDone, manzanas_total: mzTotal } : {}),
      });
    }
    cong.territorios.sort((a, b) => a.numero - b.numero || a.nombre.localeCompare(b.nombre, 'es'));
    cong.fecha_actualizacion = nowIso();
    return deepClone(terr);
  }, ['congregaciones']);
}

export function markTerritorioCompletado(congId, terrId, opts = {}) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const terr = cong.territorios.find((t) => t.id === terrId);
    if (!terr) throw new Error('No se encontró el territorio.');

    const rawFecha = String(opts.fecha || '').slice(0, 10);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(rawFecha) ? rawFecha : todayIsoDate();
    const completarManzanas = opts.completarManzanas !== false;

    if (opts.encargado !== undefined) terr.encargado = String(opts.encargado).trim();
    if (opts.encargado_usuario_id !== undefined) terr.encargado_usuario_id = asPositiveIntOrNull(opts.encargado_usuario_id);
    if (opts.notas !== undefined) terr.notas = String(opts.notas).trim();
    if (opts.sector !== undefined) terr.sector = String(opts.sector).trim();

    if (completarManzanas && Array.isArray(terr.manzanas) && terr.manzanas.length) {
      terr.manzanas = terr.manzanas.map((m) => ({
        ...m,
        completada: true,
        fecha: m.fecha || fecha,
      }));
    }

    terr.estado = 'completado';
    terr.fecha_ultimo_trabajo = fecha;

    const mzTotal = asArray(terr.manzanas).length;
    const mzDone = asArray(terr.manzanas).filter((m) => m.completada).length;
    if (opts.registrarHistorial !== false) {
      upsertTerritorioHistory(terr, {
        fecha,
        tipo: 'completado',
        encargado: terr.encargado,
        encargado_usuario_id: terr.encargado_usuario_id || null,
        notas: opts.historialNotas !== undefined ? opts.historialNotas : terr.notas,
        ...(mzTotal ? { manzanas_completadas: mzDone, manzanas_total: mzTotal } : {}),
      });
    }

    cong.fecha_actualizacion = nowIso();
    return deepClone(terr);
  }, ['congregaciones']);
}

export function reopenTerritorio(congId, terrId, { resetManzanas = true, conservarFecha = true } = {}) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const terr = cong.territorios.find((t) => t.id === terrId);
    if (!terr) throw new Error('No se encontró el territorio.');

    terr.estado = 'pendiente';
    if (!conservarFecha) {
      terr.fecha_ultimo_trabajo = '';
    }
    if (resetManzanas && Array.isArray(terr.manzanas) && terr.manzanas.length) {
      terr.manzanas = terr.manzanas.map((m) => ({
        ...m,
        completada: false,
        fecha: '',
      }));
    }
    cong.fecha_actualizacion = nowIso();
    return deepClone(terr);
  }, ['congregaciones']);
}

export function deleteCongregacionTerritorio(congId, terrId) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const idx = cong.territorios.findIndex((t) => t.id === terrId);
    if (idx === -1) throw new Error('No se encontró el territorio.');
    const [removed] = cong.territorios.splice(idx, 1);
    cong.fecha_actualizacion = nowIso();
    return deepClone(removed);
  }, ['congregaciones']);
}

export function setTerritorioManzanas(congId, terrId, specInput) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const terr = cong.territorios.find((t) => t.id === terrId);
    if (!terr) throw new Error('No se encontró el territorio.');

    const raw = String(specInput ?? '').trim();
    let labels = [];
    if (/^\d+$/.test(raw)) {
      const count = Math.min(60, Math.max(0, Number(raw)));
      for (let i = 1; i <= count; i += 1) labels.push(String(i));
    } else {
      labels = raw
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }

    const prevMap = new Map(asArray(terr.manzanas).map((m) => [String(m.numero).toLowerCase(), m]));
    const seen = new Set();
    const nextList = [];
    for (const lbl of labels) {
      const k = lbl.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const prev = prevMap.get(k);
      nextList.push(
        prev
          ? { ...prev, numero: lbl }
          : { numero: lbl, completada: false, fecha: '', notas: '' }
      );
    }

    terr.manzanas = nextList;
    if (nextList.length) {
      const done = nextList.filter((m) => m.completada).length;
      terr.estado = done === nextList.length ? 'completado' : done > 0 ? 'en_progreso' : 'pendiente';
    }
    cong.fecha_actualizacion = nowIso();
    return deepClone(terr);
  }, ['congregaciones']);
}

export function toggleTerritorioManzana(congId, terrId, manzanaNumero, notasPatch = undefined) {
  return applyDraftMutation((snap) => {
    const cong = asArray(snap.congregaciones).find((c) => c.id === congId);
    if (!cong) throw new Error('No se encontró la congregación.');
    const terr = cong.territorios.find((t) => t.id === terrId);
    if (!terr) throw new Error('No se encontró el territorio.');
    const target = asArray(terr.manzanas).find((m) => String(m.numero) === String(manzanaNumero));
    if (!target) throw new Error('No se encontró la manzana indicada.');

    const today = todayIsoDate();
    if (notasPatch !== undefined) {
      target.notas = String(notasPatch).trim();
    } else {
      target.completada = !target.completada;
      target.fecha = target.completada ? today : '';
    }

    const prevEstado = terr.estado;
    const total = terr.manzanas.length;
    const done = terr.manzanas.filter((m) => m.completada).length;
    if (total > 0) {
      terr.estado = done === total ? 'completado' : done > 0 ? 'en_progreso' : 'pendiente';
    }
    if (done > 0) {
      terr.fecha_ultimo_trabajo = today;
    }
    if (total > 0 && done === total && prevEstado !== 'completado') {
      upsertTerritorioHistory(terr, {
        fecha: today,
        tipo: 'completado',
        encargado: terr.encargado,
        notas: terr.notas,
        manzanas_completadas: done,
        manzanas_total: total,
      });
    }
    cong.fecha_actualizacion = nowIso();
    return deepClone(terr);
  }, ['congregaciones']);
}

export function importRecordsIntoDraft(records, { sourceLabel = 'Importación web', updateExisting = true } = {}) {
  const list = asArray(records);
  if (!list.length) throw new Error('No se encontraron registros válidos para importar.');

  return applyDraftMutation((snap) => {
    const now = nowIso();
    const today = todayIsoDate();
    let added = 0;
    let updated = 0;
    let skipped = 0;

    const ensureLoc = (nameRaw) => {
      const name = String(nameRaw ?? '').trim();
      if (!name || normalizeText(name) === 'sin localidad') return null;
      let loc = snap.localidades.find((l) => normalizeText(l.nombre) === normalizeText(name));
      if (!loc) {
        loc = {
          id: generateNextId(snap.localidades),
          nombre: name,
          region: 'Región de Los Lagos',
          descripcion: '',
          latitud: null,
          longitud: null,
          activa: 1,
          fecha_dato: today,
          archivo_fuente: sourceLabel,
          fecha_creacion: now,
          fecha_actualizacion: now,
        };
        snap.localidades.push(loc);
      }
      return loc;
    };

    for (const rec of list) {
      const nombre = String(rec.nombre ?? '').trim();
      if (!nombre) {
        skipped += 1;
        continue;
      }
      const apellido = String(rec.apellido ?? '').trim();
      const rawCode = String(rec.codigo_interno ?? '').trim().toUpperCase();
      const locObj = ensureLoc(rec.localidad_nombre || rec.localidad);
      const { latitud, longitud, mapa_url } = resolveCoordsAndUrl(rec);

      let existing = rawCode ? snap.personas.find((p) => p.codigo_interno.toUpperCase() === rawCode) : null;
      if (!existing) {
        const keyN = normalizeText(nombre);
        const keyA = normalizeText(apellido);
        const keyL = normalizeText(locObj?.nombre || '');
        existing = snap.personas.find(
          (p) =>
            normalizeText(p.nombre) === keyN &&
            normalizeText(p.apellido) === keyA &&
            (!keyL || normalizeText(p.localidad_nombre) === keyL || p.localidad_id === null)
        );
      }

      if (existing) {
        if (!updateExisting) {
          skipped += 1;
          continue;
        }
        if (locObj) {
          existing.localidad_id = locObj.id;
          existing.localidad_nombre = locObj.nombre;
        }
        if (rec.sector) existing.sector = String(rec.sector).trim();
        if (rec.direccion) existing.direccion = String(rec.direccion).trim();
        if (latitud !== null && longitud !== null) {
          existing.latitud = latitud;
          existing.longitud = longitud;
          existing.mapa_url = mapa_url;
        } else if (mapa_url && !existing.mapa_url) {
          existing.mapa_url = mapa_url;
        }
        if (rec.medio_comunicacion) existing.medio_comunicacion = rec.medio_comunicacion;
        if (rec.usa_lsch !== undefined && rec.usa_lsch !== null) existing.usa_lsch = asTriBool(rec.usa_lsch);
        if (rec.nivel_lsch) existing.nivel_lsch = rec.nivel_lsch;
        if (rec.prefiere_escrita !== undefined && rec.prefiere_escrita !== null) {
          existing.prefiere_escrita = asTriBool(rec.prefiere_escrita);
        }
        if (rec.necesita_interpretacion !== undefined && rec.necesita_interpretacion !== null) {
          existing.necesita_interpretacion = asTriBool(rec.necesita_interpretacion);
        }
        if (rec.estado) existing.estado = rec.estado;
        if (rec.fecha_ultima_visita) existing.fecha_ultima_visita = rec.fecha_ultima_visita;
        if (rec.proxima_accion) existing.proxima_accion = String(rec.proxima_accion).trim();
        if (rec.observaciones) existing.observaciones = String(rec.observaciones).trim();
        if (rec.telefono) existing.telefono = String(rec.telefono).trim();
        if (rec.referencia_acceso) existing.referencia_acceso = String(rec.referencia_acceso).trim();
        if (rec.disponibilidad) existing.disponibilidad = String(rec.disponibilidad).trim();
        if (rec.etiquetas?.length) {
          existing.etiquetas = parseTagsInput([...asArray(existing.etiquetas), ...rec.etiquetas]);
        }
        existing.fecha_dato = today;
        existing.archivo_fuente = sourceLabel;
        existing.fecha_actualizacion = now;
        updated += 1;
      } else {
        const codigo = rawCode || generateNextPersonaCode(snap.personas);
        snap.personas.push({
          id: generateNextId(snap.personas),
          codigo_interno: codigo,
          nombre,
          apellido,
          localidad_id: locObj ? locObj.id : null,
          localidad_nombre: locObj ? locObj.nombre : 'Sin localidad',
          sector: String(rec.sector ?? '').trim(),
          direccion: String(rec.direccion ?? '').trim(),
          latitud,
          longitud,
          mapa_url,
          fecha_incorporacion: String(rec.fecha_incorporacion ?? '').trim() || today,
          medio_comunicacion: rec.medio_comunicacion || null,
          usa_lsch: asTriBool(rec.usa_lsch),
          nivel_lsch: rec.nivel_lsch || null,
          prefiere_escrita: asTriBool(rec.prefiere_escrita),
          necesita_interpretacion: asTriBool(rec.necesita_interpretacion),
          observaciones_comunicacion: String(rec.observaciones_comunicacion ?? '').trim(),
          estado: rec.estado || 'por_confirmar',
          fecha_ultima_visita: String(rec.fecha_ultima_visita ?? '').trim(),
          proxima_accion: String(rec.proxima_accion ?? '').trim(),
          observaciones: String(rec.observaciones ?? '').trim(),
          consentimiento_registrado: 1,
          nota_consentimiento: '',
          fecha_consentimiento: now,
          telefono: String(rec.telefono ?? '').trim(),
          referencia_acceso: String(rec.referencia_acceso ?? '').trim(),
          disponibilidad: String(rec.disponibilidad ?? '').trim(),
          etiquetas: parseTagsInput(rec.etiquetas),
          historial_visitas: [],
          fecha_dato: today,
          archivo_fuente: sourceLabel,
          fecha_creacion: now,
          fecha_actualizacion: now,
        });
        added += 1;
      }
    }

    return { added, updated, skipped };
  });
}

// ============================================================================
// Mutaciones de Salidas de Predicación (vinculadas a congregaciones/territorios reales)
// ============================================================================

export function createSalida(input = {}) {
  const fecha = String(input.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error('Selecciona una fecha válida para la salida.');
  }
  const horaMatch = /^(\d{1,2}):(\d{2})/.exec(String(input.hora ?? '').trim());
  if (!horaMatch) {
    throw new Error('Indica la hora de salida (ej. 09:30).');
  }
  const hora = `${horaMatch[1].padStart(2, '0')}:${horaMatch[2]}`;
  const punto = String(input.punto_encuentro ?? '').trim();
  if (!punto) {
    throw new Error('Indica el punto de encuentro o salida.');
  }
  const tipo = normalizeSalidaTipo(input.tipo);
  const congId = tipo === 'territorio' ? String(input.congregacion_id ?? '').trim() : '';
  const terrId = tipo === 'territorio' ? String(input.territorio_id ?? '').trim() : '';
  if (!congId && terrId) {
    throw new Error('Selecciona también la congregación del territorio.');
  }

  return applyDraftMutation((snap) => {
    let cong = null;
    let terr = null;
    if (congId) {
      cong = asArray(snap.congregaciones).find((c) => c.id === congId);
      if (!cong) throw new Error('La congregación seleccionada no existe en los datos.');
      if (terrId) {
        terr = asArray(cong.territorios).find((t) => t.id === terrId);
        if (!terr) throw new Error('El territorio seleccionado no pertenece a esa congregación.');
      }
    }
    const validPersonaIds = new Set(asArray(snap.personas).map((p) => p.id));
    const personasIds =
      tipo === 'datos_sordos'
        ? normalizeSalidaPersonasIds(input.personas_ids).filter((id) => validPersonaIds.has(id))
        : [];

    if (!Array.isArray(snap.salidas)) snap.salidas = [];
    const now = nowIso();
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `sal-${fecha.replace(/-/g, '')}-${hora.replace(':', '')}-${rand}`;
    const puntoUrl = asSafeHttpUrl(input.punto_mapa_url);
    let puntoLat = asCoord(input.punto_lat);
    let puntoLng = asCoord(input.punto_lng);
    if ((puntoLat === null || puntoLng === null) && puntoUrl) {
      const ext = parseCoordsFromInput(puntoUrl);
      if (ext) {
        puntoLat = ext.latitud;
        puntoLng = ext.longitud;
      }
    }

    const created = {
      id,
      fecha,
      hora,
      tipo,
      punto_encuentro: punto,
      punto_lat: puntoLat,
      punto_lng: puntoLng,
      punto_mapa_url: puntoUrl,
      congregacion_id: cong ? cong.id : '',
      territorio_id: terr ? terr.id : '',
      personas_ids: personasIds,
      encargado: String(input.encargado ?? '').trim(),
      encargado_usuario_id: asPositiveIntOrNull(input.encargado_usuario_id),
      foto_grupo_data: asSafeImageDataUrl(input.foto_grupo_data),
      notas: String(input.notas ?? '').trim(),
      estado: ['programada', 'realizada', 'cancelada'].includes(input.estado) ? input.estado : 'programada',
      fecha_creacion: now,
      fecha_actualizacion: now,
    };
    snap.salidas.push(created);
    return deepClone(created);
  }, ['salidas']);
}

export function updateSalida(salidaId, patch = {}) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.salidas)) snap.salidas = [];
    const idx = snap.salidas.findIndex((s) => s.id === salidaId);
    if (idx === -1) throw new Error('Salida de predicación no encontrada.');
    const prev = snap.salidas[idx];

    const fecha = patch.fecha !== undefined ? String(patch.fecha).slice(0, 10) : prev.fecha;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      throw new Error('Selecciona una fecha válida.');
    }
    let hora = prev.hora;
    if (patch.hora !== undefined) {
      const hm = /^(\d{1,2}):(\d{2})/.exec(String(patch.hora).trim());
      if (!hm) throw new Error('Indica una hora válida (ej. 09:30).');
      hora = `${hm[1].padStart(2, '0')}:${hm[2]}`;
    }
    const punto = patch.punto_encuentro !== undefined ? String(patch.punto_encuentro).trim() : prev.punto_encuentro;
    if (!punto) throw new Error('El punto de encuentro es obligatorio.');

    const tipo = normalizeSalidaTipo(patch.tipo !== undefined ? patch.tipo : prev.tipo);

    const congId =
      tipo !== 'territorio'
        ? ''
        : patch.congregacion_id !== undefined
          ? String(patch.congregacion_id).trim()
          : prev.congregacion_id;
    const terrId =
      tipo !== 'territorio'
        ? ''
        : patch.territorio_id !== undefined
          ? String(patch.territorio_id).trim()
          : congId
            ? prev.territorio_id
            : '';
    let cong = null;
    let terr = null;
    if (congId) {
      cong = asArray(snap.congregaciones).find((c) => c.id === congId);
      if (!cong) throw new Error('La congregación seleccionada no existe.');
      if (terrId) {
        terr = asArray(cong.territorios).find((t) => t.id === terrId);
        if (!terr) throw new Error('El territorio seleccionado no pertenece a esa congregación.');
      }
    } else if (terrId) {
      throw new Error('Selecciona también la congregación del territorio.');
    }

    const validPersonaIds = new Set(asArray(snap.personas).map((p) => p.id));
    const personasIds =
      tipo === 'datos_sordos'
        ? (patch.personas_ids !== undefined
            ? normalizeSalidaPersonasIds(patch.personas_ids)
            : normalizeSalidaPersonasIds(prev.personas_ids)
          ).filter((id) => validPersonaIds.has(id))
        : [];

    const puntoUrl = patch.punto_mapa_url !== undefined ? asSafeHttpUrl(patch.punto_mapa_url) : prev.punto_mapa_url;
    let puntoLat = patch.punto_lat !== undefined ? asCoord(patch.punto_lat) : prev.punto_lat;
    let puntoLng = patch.punto_lng !== undefined ? asCoord(patch.punto_lng) : prev.punto_lng;
    if (patch.punto_mapa_url !== undefined && puntoUrl && (patch.punto_lat === undefined || puntoLat === null)) {
      const ext = parseCoordsFromInput(puntoUrl);
      if (ext) {
        puntoLat = ext.latitud;
        puntoLng = ext.longitud;
      }
    }

    const estado =
      patch.estado !== undefined && ['programada', 'realizada', 'cancelada'].includes(patch.estado)
        ? patch.estado
        : prev.estado;

    const updated = {
      ...prev,
      fecha,
      hora,
      tipo,
      punto_encuentro: punto,
      punto_lat: puntoLat,
      punto_lng: puntoLng,
      punto_mapa_url: puntoUrl,
      congregacion_id: cong ? cong.id : '',
      territorio_id: terr ? terr.id : '',
      personas_ids: personasIds,
      encargado: patch.encargado !== undefined ? String(patch.encargado).trim() : prev.encargado,
      encargado_usuario_id:
        patch.encargado_usuario_id !== undefined
          ? asPositiveIntOrNull(patch.encargado_usuario_id)
          : prev.encargado_usuario_id ?? null,
      foto_grupo_data:
        patch.foto_grupo_data !== undefined
          ? asSafeImageDataUrl(patch.foto_grupo_data)
          : asSafeImageDataUrl(prev.foto_grupo_data),
      notas: patch.notas !== undefined ? String(patch.notas).trim() : prev.notas,
      estado,
      fecha_actualizacion: nowIso(),
    };
    snap.salidas[idx] = updated;
    return deepClone(updated);
  }, ['salidas']);
}

export function deleteSalida(salidaId) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.salidas)) return false;
    const before = snap.salidas.length;
    snap.salidas = snap.salidas.filter((s) => s.id !== salidaId);
    return snap.salidas.length < before;
  }, ['salidas']);
}

// ============================================================================
// Mutaciones de Reuniones y Asignaciones (Grupo Señas Osorno)
// ============================================================================

export function createReunion(input = {}) {
  const fecha = String(input.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error('Selecciona una fecha válida para la reunión.');
  }
  const horaMatch = /^(\d{1,2}):(\d{2})/.exec(String(input.hora ?? '').trim());
  if (!horaMatch) {
    throw new Error('Indica la hora de la reunión (ej. 10:00 o 19:30).');
  }
  const hora = `${horaMatch[1].padStart(2, '0')}:${horaMatch[2]}`;

  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.reuniones)) snap.reuniones = [];
    const now = nowIso();
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `reu-${fecha.replace(/-/g, '')}-${hora.replace(':', '')}-${rand}`;
    const created = normalizeReunion(
      {
        ...input,
        id,
        fecha,
        hora,
        fecha_creacion: now,
        fecha_actualizacion: now,
      },
      snap.reuniones.length
    );
    snap.reuniones.push(created);
    return deepClone(created);
  }, ['reuniones']);
}

export function updateReunion(reunionId, patch = {}) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.reuniones)) snap.reuniones = [];
    const idx = snap.reuniones.findIndex((r) => r.id === reunionId);
    if (idx === -1) throw new Error('Reunión no encontrada.');
    const prev = snap.reuniones[idx];

    const fecha = patch.fecha !== undefined ? String(patch.fecha).slice(0, 10) : prev.fecha;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      throw new Error('Selecciona una fecha válida.');
    }
    let hora = prev.hora;
    if (patch.hora !== undefined) {
      const hm = /^(\d{1,2}):(\d{2})/.exec(String(patch.hora).trim());
      if (!hm) throw new Error('Indica una hora válida (ej. 10:00).');
      hora = `${hm[1].padStart(2, '0')}:${hm[2]}`;
    }

    const merged = normalizeReunion(
      {
        ...prev,
        ...patch,
        id: prev.id,
        fecha,
        hora,
        equipo_tecnico:
          patch.equipo_tecnico !== undefined
            ? { ...(prev.equipo_tecnico || {}), ...(patch.equipo_tecnico || {}) }
            : prev.equipo_tecnico,
        fecha_creacion: prev.fecha_creacion,
        fecha_actualizacion: nowIso(),
      },
      idx
    );
    snap.reuniones[idx] = merged;
    return deepClone(merged);
  }, ['reuniones']);
}

export function deleteReunion(reunionId) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.reuniones)) return false;
    const before = snap.reuniones.length;
    snap.reuniones = snap.reuniones.filter((r) => r.id !== reunionId);
    return snap.reuniones.length < before;
  }, ['reuniones']);
}

export function createEvento(input = {}) {
  const fecha = String(input.fecha ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error('Selecciona una fecha válida para el evento.');
  }
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.eventos)) snap.eventos = [];
    const now = nowIso();
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `evt-${fecha.replace(/-/g, '')}-${rand}`;
    const created = normalizeEvento(
      {
        ...input,
        id,
        fecha,
        estado: input.estado || 'programado',
        fecha_creacion: now,
        fecha_actualizacion: now,
      },
      snap.eventos.length
    );
    snap.eventos.push(created);
    return deepClone(created);
  }, ['eventos']);
}

export function updateEvento(eventoId, patch = {}) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.eventos)) snap.eventos = [];
    const idx = snap.eventos.findIndex((e) => e.id === eventoId);
    if (idx === -1) throw new Error('Evento especial no encontrado.');
    const prev = snap.eventos[idx];
    const nextFecha = patch.fecha !== undefined ? String(patch.fecha).slice(0, 10) : prev.fecha;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextFecha)) {
      throw new Error('Selecciona una fecha válida para el evento.');
    }
    const merged = normalizeEvento(
      {
        ...prev,
        ...patch,
        id: prev.id,
        fecha: nextFecha,
        fecha_creacion: prev.fecha_creacion,
        fecha_actualizacion: nowIso(),
      },
      idx
    );
    snap.eventos[idx] = merged;
    return deepClone(merged);
  }, ['eventos']);
}

export function deleteEvento(eventoId) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.eventos)) return false;
    const before = snap.eventos.length;
    snap.eventos = snap.eventos.filter((e) => e.id !== eventoId);
    return snap.eventos.length < before;
  }, ['eventos']);
}

export function createAnuncio(input = {}) {
  const titulo = String(input.titulo ?? '').trim();
  const mensaje = String(input.mensaje ?? '').trim();
  if (!titulo && !mensaje) {
    throw new Error('Escribe al menos un título o mensaje para el anuncio.');
  }
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.anuncios)) snap.anuncios = [];
    const now = nowIso();
    const rand = Math.random().toString(36).slice(2, 6);
    const id = `anu-${now.slice(0, 10).replace(/-/g, '')}-${rand}`;
    const created = normalizeAnuncio(
      {
        ...input,
        id,
        titulo: titulo || 'Anuncio importante',
        mensaje,
        activo: input.activo === false ? false : true,
        fecha_creacion: now,
        fecha_actualizacion: now,
      },
      snap.anuncios.length
    );
    snap.anuncios.unshift(created);
    return deepClone(created);
  }, ['anuncios']);
}

export function updateAnuncio(anuncioId, patch = {}) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.anuncios)) snap.anuncios = [];
    const idx = snap.anuncios.findIndex((a) => a.id === anuncioId);
    if (idx === -1) throw new Error('Anuncio no encontrado.');
    const prev = snap.anuncios[idx];
    const nextTitulo = patch.titulo !== undefined ? String(patch.titulo).trim() : prev.titulo;
    const nextMensaje = patch.mensaje !== undefined ? String(patch.mensaje).trim() : prev.mensaje;
    if (!nextTitulo && !nextMensaje) {
      throw new Error('Escribe al menos un título o mensaje para el anuncio.');
    }
    const merged = normalizeAnuncio(
      {
        ...prev,
        ...patch,
        id: prev.id,
        titulo: nextTitulo || 'Anuncio importante',
        mensaje: nextMensaje,
        fecha_creacion: prev.fecha_creacion,
        fecha_actualizacion: nowIso(),
      },
      idx
    );
    snap.anuncios[idx] = merged;
    return deepClone(merged);
  }, ['anuncios']);
}

export function deleteAnuncio(anuncioId) {
  return applyDraftMutation((snap) => {
    if (!Array.isArray(snap.anuncios)) return false;
    const before = snap.anuncios.length;
    snap.anuncios = snap.anuncios.filter((a) => a.id !== anuncioId);
    return snap.anuncios.length < before;
  }, ['anuncios']);
}

// ============================================================================
// Métricas, búsqueda, detección de duplicados y exportación
// ============================================================================

function triMetric(items, field) {
  let si = 0;
  let no = 0;
  for (const item of items) {
    if (item[field] === 1) si += 1;
    else if (item[field] === 0) no += 1;
  }
  const total = items.length;
  const sin_dato = total - si - no;
  const con_dato = si + no;
  const porcentaje_si_informado = con_dato > 0 ? Math.round((si / con_dato) * 100) : 0;
  const porcentaje_no_informado = con_dato > 0 ? Math.round((no / con_dato) * 100) : 0;
  return {
    si,
    no,
    sin_dato,
    con_dato,
    total,
    total_informado: con_dato,
    porcentaje_si: porcentaje_si_informado,
    porcentaje_si_informado,
    porcentaje_no_informado,
  };
}

function countBy(items, keyGetter) {
  const map = new Map();
  for (const item of items) {
    const key = keyGetter(item);
    if (!key) continue;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([clave, total]) => ({ clave, total }))
    .sort((a, b) => b.total - a.total || String(a.clave).localeCompare(String(b.clave), 'es'));
}

function compareValues(a, b, order = 'asc') {
  const dir = order === 'asc' ? 1 : -1;
  const strA = String(a ?? '');
  const strB = String(b ?? '');
  if (!strA && !strB) return 0;
  if (!strA) return 1;
  if (!strB) return -1;
  return strA.localeCompare(strB, 'es', { sensitivity: 'base' }) * dir;
}

function computeLocalidadDetails(loc, personas) {
  const personasLoc = personas.filter((p) => p.localidad_id === loc.id);
  const confirmadosCount = personasLoc.filter((p) => p.estado === 'confirmado').length;
  const sinSectorCount = personasLoc.filter((p) => !p.sector.trim()).length;

  const sectoresMap = new Map();
  for (const p of personasLoc) {
    const sector = p.sector.trim();
    if (!sector) continue;
    sectoresMap.set(sector, (sectoresMap.get(sector) || 0) + 1);
  }
  const sectores = Array.from(sectoresMap.entries())
    .map(([nombre, total]) => ({ nombre, total }))
    .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'));

  return {
    ...loc,
    personas_count: personasLoc.length,
    confirmados_count: confirmadosCount,
    sin_sector_count: sinSectorCount,
    sectores,
  };
}

function detectDuplicatePairs(personas) {
  const pairs = [];
  for (let i = 0; i < personas.length; i += 1) {
    const a = personas[i];
    const nameA = normalizeText(`${a.nombre} ${a.apellido}`);
    const firstA = normalizeText(a.nombre);
    for (let j = i + 1; j < personas.length; j += 1) {
      const b = personas[j];
      const nameB = normalizeText(`${b.nombre} ${b.apellido}`);
      const firstB = normalizeText(b.nombre);
      const reasons = [];

      if (nameA && nameA === nameB) {
        reasons.push('Nombre completo idéntico');
      } else if (
        firstA.length >= 4 &&
        firstA === firstB &&
        a.localidad_id === b.localidad_id &&
        normalizeText(a.sector) &&
        normalizeText(a.sector) === normalizeText(b.sector)
      ) {
        reasons.push('Mismo nombre en igual sector');
      }

      if (hasCoords(a) && hasCoords(b)) {
        const distMeters = Math.round(haversineKm(a.latitud, a.longitud, b.latitud, b.longitud) * 1000);
        if (distMeters <= 25) {
          reasons.push(`Ubicación muy cercana (${distMeters} m)`);
        }
      }

      if (
        normalizeText(a.direccion).length >= 6 &&
        normalizeText(a.direccion) === normalizeText(b.direccion) &&
        a.localidad_id === b.localidad_id
      ) {
        reasons.push('Misma dirección');
      }

      if (reasons.length) {
        pairs.push({
          a,
          b,
          reasons,
        });
      }
    }
  }
  return pairs;
}

function csvEscape(value) {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = CSV_FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function buildCsvExport(personas) {
  const headers = [
    'codigo_interno',
    'nombre',
    'apellido',
    'localidad',
    'sector',
    'direccion',
    'referencia_acceso',
    'telefono',
    'disponibilidad',
    'etiquetas',
    'latitud',
    'longitud',
    'mapa_url',
    'fecha_incorporacion',
    'medio_comunicacion',
    'usa_lsch',
    'nivel_lsch',
    'prefiere_escrita',
    'necesita_interpretacion',
    'observaciones_comunicacion',
    'estado',
    'fecha_ultima_visita',
    'visitas_registradas',
    'proxima_accion',
    'observaciones',
    'fecha_actualizacion',
  ];

  const triLabel = (val) => (val === 1 ? 'Sí' : val === 0 ? 'No' : '');
  const lines = [headers.map(csvEscape).join(',')];

  for (const p of personas) {
    const row = [
      p.codigo_interno,
      p.nombre,
      p.apellido,
      p.localidad_nombre,
      p.sector,
      p.direccion,
      p.referencia_acceso,
      p.telefono,
      p.disponibilidad,
      asArray(p.etiquetas).join('; '),
      p.latitud ?? '',
      p.longitud ?? '',
      p.mapa_url,
      p.fecha_incorporacion,
      p.medio_comunicacion || '',
      triLabel(p.usa_lsch),
      p.nivel_lsch || '',
      triLabel(p.prefiere_escrita),
      triLabel(p.necesita_interpretacion),
      p.observaciones_comunicacion,
      p.estado,
      p.fecha_ultima_visita,
      asArray(p.historial_visitas).length,
      p.proxima_accion,
      p.observaciones,
      p.fecha_actualizacion,
    ];
    lines.push(row.map(csvEscape).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildKmlExport(personas, territorios, groupName = 'Grupo Señas Osorno') {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '  <Document>',
    `    <name>${xmlEscape(`Señas Osorno — ${groupName}`)}</name>`,
    '    <Folder>',
    '      <name>Personas</name>',
  ];

  for (const p of personas) {
    if (!hasCoords(p)) continue;
    const descParts = [
      p.direccion ? `Dirección: ${p.direccion}` : '',
      p.localidad_nombre ? `Localidad: ${p.localidad_nombre}${p.sector ? ` · ${p.sector}` : ''}` : '',
      p.telefono ? `Teléfono: ${p.telefono}` : '',
      p.fecha_ultima_visita ? `Última visita: ${p.fecha_ultima_visita}` : '',
      p.observaciones ? `Notas: ${p.observaciones}` : '',
    ].filter(Boolean);

    lines.push(
      '      <Placemark>',
      `        <name>${xmlEscape(`${fullName(p)} (${p.codigo_interno})`)}</name>`,
      `        <description>${xmlEscape(descParts.join('\n'))}</description>`,
      '        <ExtendedData>',
      `          <Data name="codigo"><value>${xmlEscape(p.codigo_interno)}</value></Data>`,
      `          <Data name="localidad"><value>${xmlEscape(p.localidad_nombre)}</value></Data>`,
      `          <Data name="sector"><value>${xmlEscape(p.sector)}</value></Data>`,
      `          <Data name="direccion"><value>${xmlEscape(p.direccion)}</value></Data>`,
      `          <Data name="estado"><value>${xmlEscape(p.estado)}</value></Data>`,
      '        </ExtendedData>',
      `        <Point><coordinates>${p.longitud},${p.latitud},0</coordinates></Point>`,
      '      </Placemark>'
    );
  }
  lines.push('    </Folder>');

  const activeTerrs = asArray(territorios).filter((t) => t.activo && asArray(t.coordenadas).length >= 3);
  if (activeTerrs.length) {
    lines.push('    <Folder>', '      <name>Límites Territoriales</name>');
    for (const t of activeTerrs) {
      const ring = [...t.coordenadas];
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push(first);
      }
      const coordStr = ring.map((pt) => `${pt[1]},${pt[0]},0`).join(' ');
      lines.push(
        '      <Placemark>',
        `        <name>${xmlEscape(t.nombre)}</name>`,
        `        <description>${xmlEscape(t.descripcion)}</description>`,
        '        <Polygon><outerBoundaryIs><LinearRing>',
        `          <coordinates>${coordStr}</coordinates>`,
        '        </LinearRing></outerBoundaryIs></Polygon>',
        '      </Placemark>'
      );
    }
    lines.push('    </Folder>');
  }

  lines.push('  </Document>', '</kml>');
  return lines.join('\n');
}

function buildSimplifiedExcelSheets(personas, categorias) {
  const headers = [
    'Nombre',
    'Localidad',
    'Sector',
    'Calle / Dirección',
    'Usa LSCh',
    'Medio de comunicación',
    'Necesita interpretación',
    'Estado',
    'Notas',
    'Google Maps',
  ];

  const rows = [headers];
  for (const p of personas) {
    rows.push([
      fullName(p),
      p.localidad_nombre || '',
      p.sector || '',
      p.direccion || '',
      triBoolLabel(p.usa_lsch, 'Por confirmar'),
      p.medio_comunicacion
        ? getCategoryLabel(categorias, 'medio_comunicacion', p.medio_comunicacion, p.medio_comunicacion)
        : '',
      triBoolLabel(p.necesita_interpretacion, ''),
      getCategoryLabel(categorias, 'estado_registro', p.estado, p.estado),
      p.observaciones || '',
      buildGoogleMapsUrl(p),
    ]);
  }
  return [{ name: 'Personas', rows }];
}

function buildFullExcelSheets(personas, localidades) {
  const personHeaders = [
    'Codigo',
    'Nombre',
    'Apellido',
    'Localidad',
    'Sector',
    'Direccion',
    'Referencia acceso',
    'Telefono',
    'Disponibilidad',
    'Etiquetas',
    'Latitud',
    'Longitud',
    'Link Google Maps',
    'Fecha incorporacion',
    'Medio comunicacion',
    'Usa LSCh',
    'Nivel LSCh',
    'Prefiere escrita',
    'Necesita interpretacion',
    'Observaciones comunicacion',
    'Estado',
    'Ultima visita',
    'Proxima accion',
    'Observaciones',
    'Fecha del dato',
    'Archivo fuente',
    'Ultima actualizacion',
  ];
  const personRows = [personHeaders];
  for (const p of personas) {
    personRows.push([
      p.codigo_interno || '',
      p.nombre || '',
      p.apellido || '',
      p.localidad_nombre || '',
      p.sector || '',
      p.direccion || '',
      p.referencia_acceso || '',
      p.telefono || '',
      p.disponibilidad || '',
      asArray(p.etiquetas).join('; '),
      p.latitud ?? '',
      p.longitud ?? '',
      buildGoogleMapsUrl(p),
      p.fecha_incorporacion || '',
      p.medio_comunicacion || '',
      triBoolLabel(p.usa_lsch, ''),
      p.nivel_lsch || '',
      triBoolLabel(p.prefiere_escrita, ''),
      triBoolLabel(p.necesita_interpretacion, ''),
      p.observaciones_comunicacion || '',
      p.estado || '',
      p.fecha_ultima_visita || '',
      p.proxima_accion || '',
      p.observaciones || '',
      p.fecha_dato || '',
      p.archivo_fuente || '',
      p.fecha_actualizacion || '',
    ]);
  }

  const locRows = [['Nombre', 'Region', 'Descripcion', 'Latitud', 'Longitud', 'Activa']];
  for (const l of localidades) {
    locRows.push([
      l.nombre || '',
      l.region || '',
      l.descripcion || '',
      l.latitud ?? '',
      l.longitud ?? '',
      l.activa ? 'Sí' : 'No',
    ]);
  }
  return [
    { name: 'Personas', rows: personRows },
    { name: 'Localidades', rows: locRows },
  ];
}

function getDatasetIndexes(dataset) {
  const rev = getActiveRev(dataset);
  if (datasetIndexCache.dataset === dataset && datasetIndexCache.rev === rev && datasetIndexCache.value) {
    return datasetIndexCache.value;
  }

  const personaById = new Map();
  const locatedPersonas = [];
  for (const p of dataset.personas) {
    personaById.set(p.id, p);
    if (hasCoords(p)) locatedPersonas.push(p);
  }

  const localidadById = new Map(dataset.localidades.map((l) => [l.id, l]));
  const territorioById = new Map(dataset.territorios.map((t) => [t.id, t]));
  const congById = new Map();
  const terrByKey = new Map();
  for (const c of asArray(dataset.congregaciones)) {
    congById.set(c.id, c);
    for (const t of asArray(c.territorios)) {
      terrByKey.set(`${c.id}::${t.id}`, { cong: c, terr: t });
    }
  }
  const salidaById = new Map(asArray(dataset.salidas).map((s) => [s.id, s]));
  const reunionById = new Map(asArray(dataset.reuniones).map((r) => [r.id, r]));

  const value = {
    personaById,
    locatedPersonas,
    localidadById,
    territorioById,
    congById,
    terrByKey,
    salidaById,
    reunionById,
    searchHaystackById: null,
    dashboardCache: null,
    dashboardDate: '',
    enrichedCongsCache: null,
    enrichedTerrByKey: new Map(),
    salidasCache: null,
    salidasDate: '',
    reunionesCache: null,
    reunionesDate: '',
    anunciosCache: null,
    anunciosDate: '',
  };

  datasetIndexCache = { dataset, rev, value };
  return value;
}

function getPersonaSearchIndex(dataset, indexes) {
  if (indexes.searchHaystackById) return indexes.searchHaystackById;
  const map = new Map();
  for (const p of dataset.personas) {
    map.set(
      p.id,
      normalizeText(
        `${p.codigo_interno} ${p.nombre} ${p.apellido} ${p.localidad_nombre} ${p.sector} ${p.direccion} ${p.referencia_acceso} ${p.telefono} ${p.disponibilidad} ${asArray(p.etiquetas).join(' ')} ${p.proxima_accion} ${p.observaciones} ${p.archivo_fuente}`
      )
    );
  }
  indexes.searchHaystackById = map;
  return map;
}

function filterAndSortPersonas(personas, params, searchIndex = null) {
  const q = normalizeText(params.get('q'));
  const locIdRaw = params.get('localidad_id') || '';
  const isNoLoc = locIdRaw === 'none';
  const locId = locIdRaw && !isNoLoc ? Number(locIdRaw) : null;
  const sectorParam = normalizeText(params.get('sector'));
  const estado = params.get('estado') || '';
  const usaLsch = params.get('usa_lsch') || '';
  const etiquetaParam = normalizeText(params.get('etiqueta'));
  const sinGps = params.get('sin_gps') === '1';
  const sinVisitaDiasRaw = params.get('sin_visita_dias');
  const sinVisitaDias = sinVisitaDiasRaw ? Number(sinVisitaDiasRaw) : null;
  const idsRaw = params.get('ids') || '';
  const idFilterSet = idsRaw ? new Set(idsRaw.split(',').map(Number).filter(Number.isFinite)) : null;
  const sort = params.get('sort') || 'fecha_actualizacion';
  const order = params.get('order') === 'asc' ? 'asc' : 'desc';

  const filtered = personas.filter((p) => {
    if (idFilterSet && !idFilterSet.has(p.id)) return false;
    if (isNoLoc && p.localidad_id !== null) return false;
    if (locId !== null && p.localidad_id !== locId) return false;
    if (sectorParam && normalizeText(p.sector) !== sectorParam) return false;
    if (estado && p.estado !== estado) return false;
    if (usaLsch === '1' && p.usa_lsch !== 1) return false;
    if (usaLsch === '0' && p.usa_lsch !== 0) return false;
    if (usaLsch === 'null' && p.usa_lsch !== null) return false;
    if (sinGps && hasCoords(p)) return false;
    if (etiquetaParam && !asArray(p.etiquetas).some((t) => normalizeText(t) === etiquetaParam)) {
      return false;
    }
    if (sinVisitaDias !== null && Number.isFinite(sinVisitaDias)) {
      if (p.estado === 'inactivo') return false;
      const elapsed = daysSinceDate(p.fecha_ultima_visita);
      if (elapsed !== null && elapsed < sinVisitaDias) return false;
    }
    if (q) {
      const haystack = searchIndex
        ? searchIndex.get(p.id) || ''
        : normalizeText(
            `${p.codigo_interno} ${p.nombre} ${p.apellido} ${p.localidad_nombre} ${p.sector} ${p.direccion} ${p.referencia_acceso} ${p.telefono} ${p.disponibilidad} ${asArray(p.etiquetas).join(' ')} ${p.proxima_accion} ${p.observaciones} ${p.archivo_fuente}`
          );
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sort) {
      case 'nombre':
        return compareValues(a.nombre, b.nombre, order) || compareValues(a.apellido, b.apellido, order);
      case 'apellido':
        return compareValues(a.apellido, b.apellido, order) || compareValues(a.nombre, b.nombre, order);
      case 'localidad':
        return compareValues(a.localidad_nombre, b.localidad_nombre, order) || compareValues(a.nombre, b.nombre, 'asc');
      case 'estado':
        return compareValues(a.estado, b.estado, order) || compareValues(a.nombre, b.nombre, 'asc');
      case 'fecha_creacion':
        return compareValues(a.fecha_creacion, b.fecha_creacion, order) || b.id - a.id;
      case 'fecha_dato':
        return compareValues(a.fecha_dato, b.fecha_dato, order) || b.id - a.id;
      case 'fecha_ultima_visita':
      case 'ultima_visita':
        return compareValues(a.fecha_ultima_visita, b.fecha_ultima_visita, order) || b.id - a.id;
      case 'fecha_actualizacion':
      default:
        return compareValues(a.fecha_actualizacion, b.fecha_actualizacion, order) || b.id - a.id;
    }
  });
}

function buildPersonSummaryForTerr(p, manzanaNumero) {
  return {
    id: p.id,
    codigo_interno: p.codigo_interno,
    nombre: p.nombre,
    apellido: p.apellido,
    direccion: p.direccion,
    sector: p.sector,
    estado: p.estado,
    usa_lsch: p.usa_lsch,
    medio_comunicacion: p.medio_comunicacion,
    nivel_lsch: p.nivel_lsch,
    prefiere_escrita: p.prefiere_escrita,
    necesita_interpretacion: p.necesita_interpretacion,
    fecha_ultima_visita: p.fecha_ultima_visita,
    fecha_actualizacion: p.fecha_actualizacion,
    latitud: p.latitud,
    longitud: p.longitud,
    manzana_numero: manzanaNumero,
  };
}

function matchManzanaForPerson(p, mList, edgeToleranceM = 12) {
  if (!mList.length) return '';
  for (let i = 0; i < mList.length; i += 1) {
    const m = mList[i];
    if (Array.isArray(m.coordenadas) && m.coordenadas.length >= 3 && pointInPolygon(p.latitud, p.longitud, m.coordenadas)) {
      return m.numero;
    }
  }
  let bestDist = edgeToleranceM;
  let bestMz = null;
  for (let i = 0; i < mList.length; i += 1) {
    const m = mList[i];
    if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
    const d = distancePointToPolygonMeters(p.latitud, p.longitud, m.coordenadas, bestDist);
    if (d <= bestDist) {
      bestDist = d;
      bestMz = m;
    }
  }
  return bestMz ? bestMz.numero : '';
}

function enrichSingleCongTerritorio(cong, terr, locatedPersonas, indexes) {
  const cacheKey = `${cong.id}::${terr.id}`;
  const cached = indexes.enrichedTerrByKey.get(cacheKey);
  if (cached) return cached;

  const EDGE_TOLERANCE_M = 12;
  const rawTerrs = asArray(cong.territorios);
  const ring = terr.coordenadas;
  const mList = asArray(terr.manzanas);
  const personas_dentro = [];

  if (Array.isArray(ring) && ring.length >= 3) {
    const terrBBox = getPolygonBBox(ring);
    for (let i = 0; i < locatedPersonas.length; i += 1) {
      const p = locatedPersonas[i];
      let matched = pointInPolygon(p.latitud, p.longitud, ring, terrBBox);
      if (!matched) {
        const dSelf = distancePointToPolygonMeters(p.latitud, p.longitud, ring, EDGE_TOLERANCE_M, terrBBox);
        if (dSelf <= EDGE_TOLERANCE_M) {
          let strictlyOther = false;
          let closerOther = false;
          for (let j = 0; j < rawTerrs.length; j += 1) {
            const other = rawTerrs[j];
            if (other.id === terr.id || !Array.isArray(other.coordenadas) || other.coordenadas.length < 3) continue;
            if (pointInPolygon(p.latitud, p.longitud, other.coordenadas)) {
              strictlyOther = true;
              break;
            }
            const dOther = distancePointToPolygonMeters(p.latitud, p.longitud, other.coordenadas, dSelf);
            if (dOther < dSelf) {
              closerOther = true;
              break;
            }
          }
          if (!strictlyOther && !closerOther) matched = true;
        }
      }
      if (matched) {
        personas_dentro.push(buildPersonSummaryForTerr(p, matchManzanaForPerson(p, mList, EDGE_TOLERANCE_M)));
      }
    }
  }

  const enriched = { ...terr, personas_dentro };
  indexes.enrichedTerrByKey.set(cacheKey, enriched);
  return enriched;
}

function getEnrichedCongregaciones(dataset, indexes) {
  if (indexes.enrichedCongsCache) return indexes.enrichedCongsCache;

  const EDGE_TOLERANCE_M = 12;
  const locatedPersonas = indexes.locatedPersonas;

  const result = asArray(dataset.congregaciones).map((cong) => {
    let pendientes = 0;
    let en_progreso = 0;
    let completados = 0;
    let total_manzanas = 0;
    let manzanas_completadas = 0;

    const rawTerrs = asArray(cong.territorios);
    const terrBBoxes = rawTerrs.map((t) =>
      Array.isArray(t.coordenadas) && t.coordenadas.length >= 3 ? getPolygonBBox(t.coordenadas) : null
    );
    const matchedByTerrIdx = rawTerrs.map(() => []);
    const uniquePersonIds = new Set();

    for (let pIdx = 0; pIdx < locatedPersonas.length; pIdx += 1) {
      const p = locatedPersonas[pIdx];
      const strictIdx = [];
      for (let i = 0; i < rawTerrs.length; i += 1) {
        const box = terrBBoxes[i];
        if (!box) continue;
        if (pointInPolygon(p.latitud, p.longitud, rawTerrs[i].coordenadas, box)) {
          strictIdx.push(i);
        }
      }
      if (strictIdx.length > 0) {
        for (let k = 0; k < strictIdx.length; k += 1) matchedByTerrIdx[strictIdx[k]].push(p);
        uniquePersonIds.add(p.id);
      } else {
        let bestIdx = -1;
        let bestDist = EDGE_TOLERANCE_M;
        for (let i = 0; i < rawTerrs.length; i += 1) {
          const box = terrBBoxes[i];
          if (!box) continue;
          const d = distancePointToPolygonMeters(p.latitud, p.longitud, rawTerrs[i].coordenadas, bestDist, box);
          if (d <= bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx !== -1) {
          matchedByTerrIdx[bestIdx].push(p);
          uniquePersonIds.add(p.id);
        }
      }
    }

    const enrichedTerrs = rawTerrs.map((t, tIdx) => {
      if (t.estado === 'completado') completados += 1;
      else if (t.estado === 'en_progreso') en_progreso += 1;
      else pendientes += 1;

      const mList = asArray(t.manzanas);
      total_manzanas += mList.length;
      for (let mIdx = 0; mIdx < mList.length; mIdx += 1) {
        if (mList[mIdx].completada) manzanas_completadas += 1;
      }

      const personas_dentro = matchedByTerrIdx[tIdx].map((p) =>
        buildPersonSummaryForTerr(p, matchManzanaForPerson(p, mList, EDGE_TOLERANCE_M))
      );

      const enriched = { ...t, personas_dentro };
      indexes.enrichedTerrByKey.set(`${cong.id}::${t.id}`, enriched);
      return enriched;
    });

    return {
      ...cong,
      territorios: enrichedTerrs,
      resumen: {
        total_territorios: enrichedTerrs.length,
        pendientes,
        en_progreso,
        completados,
        total_manzanas,
        manzanas_completadas,
        personas_dentro_total: uniquePersonIds.size,
      },
    };
  });

  indexes.enrichedCongsCache = result;
  return result;
}

export async function queryDataEndpoint(pathWithQuery, options = {}) {
  const dataset = await getActiveDataset();
  const indexes = getDatasetIndexes(dataset);
  const [rawPath, rawQuery = ''] = String(pathWithQuery).split('?');
  const path = rawPath.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(rawQuery);
  const { categorias, localidades, personas, territorios, congregaciones, salidas, reuniones, eventos, anuncios, meta } = dataset;

  if (path === '/api/configuracion') {
    return { categorias, localidades, territorios, congregaciones, salidas, reuniones, eventos, anuncios, meta };
  }

  if (path === '/api/dashboard') {
    const today = todayIsoDate();
    if (indexes.dashboardCache && indexes.dashboardDate === today) {
      return indexes.dashboardCache;
    }

    const localidadesActivas = localidades.filter((l) => l.activa === 1);
    const countsByEstado = new Map();
    const countsByLoc = new Map();
    let sinLocalidadCount = 0;
    let confirmados = 0;
    let pendientesActualizacion = 0;
    let porConfirmar = 0;
    let requierenVisita = 0;
    let necesitanInterpretacion = 0;
    let usanLsch = 0;
    let prefierenEscrita = 0;
    let conUbicacion = 0;
    let sinVisitaReciente = 0;

    for (const p of personas) {
      countsByEstado.set(p.estado, (countsByEstado.get(p.estado) || 0) + 1);
      if (p.localidad_id !== null) {
        countsByLoc.set(p.localidad_id, (countsByLoc.get(p.localidad_id) || 0) + 1);
      } else {
        sinLocalidadCount += 1;
      }
      if (p.estado === 'confirmado') confirmados += 1;
      if (p.estado === 'pendiente_actualizacion') pendientesActualizacion += 1;
      if (p.estado === 'por_confirmar') porConfirmar += 1;
      if (p.estado === 'requiere_visita') requierenVisita += 1;
      if (p.necesita_interpretacion === 1) necesitanInterpretacion += 1;
      if (p.usa_lsch === 1) usanLsch += 1;
      if (p.prefiere_escrita === 1) prefierenEscrita += 1;
      if (hasCoords(p)) conUbicacion += 1;
      if (p.estado !== 'inactivo') {
        const elapsed = daysSinceDate(p.fecha_ultima_visita);
        if (elapsed === null || elapsed >= 90) sinVisitaReciente += 1;
      }
    }

    const distribucion_localidades = localidades
      .filter((l) => l.activa === 1 || (countsByLoc.get(l.id) || 0) > 0)
      .map((l) => ({
        id: l.id,
        localidad_id: l.id,
        nombre: l.nombre,
        localidad_nombre: l.nombre,
        total: countsByLoc.get(l.id) || 0,
      }))
      .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'));

    if (sinLocalidadCount > 0) {
      distribucion_localidades.push({
        id: null,
        localidad_id: null,
        nombre: 'Sin localidad',
        localidad_nombre: 'Sin localidad',
        total: sinLocalidadCount,
      });
    }

    const estadoOrder = asArray(categorias.estado_registro).map((c) => c.clave);
    const distribucion_estados = Array.from(countsByEstado.entries())
      .map(([estado, total]) => ({ estado, total }))
      .sort((a, b) => {
        const ia = estadoOrder.indexOf(a.estado);
        const ib = estadoOrder.indexOf(b.estado);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });

    const ultimos_agregados = [...personas]
      .sort((a, b) => compareValues(a.fecha_creacion, b.fecha_creacion, 'desc') || b.id - a.id)
      .slice(0, 5);

    const ultimas_modificaciones = [...personas]
      .sort((a, b) => compareValues(a.fecha_actualizacion, b.fecha_actualizacion, 'desc') || b.id - a.id)
      .slice(0, 5);

    const dashboardPayload = {
      resumen: {
        total_personas: personas.length,
        total_localidades: localidades.length,
        localidades_activas: localidadesActivas.length,
        total_territorios: territorios.filter((t) => t.activo).length,
        confirmados,
        pendientes_actualizacion: pendientesActualizacion,
        por_confirmar: porConfirmar,
        requieren_visita: requierenVisita,
        con_ubicacion: conUbicacion,
        sin_ubicacion: personas.length - conUbicacion,
        sin_visita_90d: sinVisitaReciente,
        necesitan_interpretacion: necesitanInterpretacion,
        usan_lsch: usanLsch,
        prefieren_escrita: prefierenEscrita,
      },
      distribucion_localidades,
      distribucion_estados,
      ultimos_agregados,
      ultimas_modificaciones,
      meta,
    };
    indexes.dashboardCache = dashboardPayload;
    indexes.dashboardDate = today;
    return dashboardPayload;
  }

  if (path === '/api/personas') {
    const page = Math.max(1, Number(params.get('page') || 1));
    const limit = Math.min(1000, Math.max(1, Number(params.get('limit') || 25)));
    const searchIndex = params.get('q') ? getPersonaSearchIndex(dataset, indexes) : null;
    const filtered = filterAndSortPersonas(personas, params, searchIndex);

    const total = filtered.length;
    const offset = (page - 1) * limit;
    return {
      items: filtered.slice(offset, offset + limit),
      total,
      page,
      limit,
    };
  }

  const personaMatch = path.match(/^\/api\/personas\/(\d+)$/);
  if (personaMatch) {
    const id = Number(personaMatch[1]);
    const persona = indexes.personaById.get(id);
    if (!persona) {
      throw new Error('No se encontró la persona solicitada.');
    }
    return { persona };
  }

  if (path === '/api/localidades') {
    const includeInactive = params.get('incluir_inactivas') === '1' || params.get('incluir_inactivas') === 'true';
    const items = localidades
      .filter((l) => includeInactive || l.activa === 1)
      .map((l) => computeLocalidadDetails(l, personas))
      .sort((a, b) => b.activa - a.activa || a.nombre.localeCompare(b.nombre, 'es'));
    return { items };
  }

  const locMatch = path.match(/^\/api\/localidades\/(\d+)$/);
  if (locMatch) {
    const id = Number(locMatch[1]);
    const loc = indexes.localidadById.get(id);
    if (!loc) {
      throw new Error('No se encontró la localidad solicitada.');
    }
    const locPersonas = personas
      .filter((p) => p.localidad_id === id)
      .sort((a, b) => compareValues(a.nombre, b.nombre, 'asc') || compareValues(a.apellido, b.apellido, 'asc'));
    return {
      localidad: computeLocalidadDetails(loc, personas),
      personas: locPersonas,
    };
  }

  if (path === '/api/territorios') {
    const includeInactive = params.get('incluir_inactivos') === '1' || params.get('incluir_inactivos') === 'true';
    const located = indexes.locatedPersonas;
    const items = territorios
      .filter((t) => includeInactive || t.activo === 1)
      .map((t) => {
        const box = getPolygonBBox(t.coordenadas);
        let insideCount = 0;
        if (box) {
          for (let i = 0; i < located.length; i += 1) {
            if (pointInPolygon(located[i].latitud, located[i].longitud, t.coordenadas, box)) {
              insideCount += 1;
            }
          }
        }
        return {
          ...t,
          personas_en_poligono: insideCount,
        };
      })
      .sort((a, b) => b.activo - a.activo || a.nombre.localeCompare(b.nombre, 'es'));
    return { items };
  }

  if (path === '/api/congregaciones') {
    if (params.get('resumen') === '1') {
      return {
        items: asArray(congregaciones).map((c) => ({
          id: c.id,
          nombre: c.nombre,
          localidad: c.localidad,
          color: c.color,
          resumen: {
            total_territorios: asArray(c.territorios).length,
          },
        })),
      };
    }
    return { items: getEnrichedCongregaciones(dataset, indexes) };
  }

  if (path === '/api/salidas') {
    const today = todayIsoDate();
    if (indexes.salidasCache && indexes.salidasDate === today) {
      return indexes.salidasCache;
    }

    const items = asArray(salidas).map((s) => {
      const tipo = normalizeSalidaTipo(s.tipo);
      const entry = tipo === 'territorio' ? indexes.terrByKey.get(`${s.congregacion_id}::${s.territorio_id}`) || null : null;
      const cong = tipo === 'territorio' ? entry?.cong || indexes.congById.get(s.congregacion_id) || null : null;
      const terr = entry
        ? enrichSingleCongTerritorio(entry.cong, entry.terr, indexes.locatedPersonas, indexes)
        : null;
      const personas_visitar =
        tipo === 'datos_sordos'
          ? asArray(s.personas_ids)
              .map((pid) => indexes.personaById.get(Number(pid)))
              .filter(Boolean)
          : [];
      return {
        ...s,
        tipo,
        congregacion_nombre: cong?.nombre || '',
        congregacion_color: cong?.color || '#245a8d',
        congregacion_localidad: cong?.localidad || 'Osorno',
        territorio: terr,
        personas_visitar,
      };
    });

    const sortKey = (s) => `${s.fecha || '9999-99-99'}T${s.hora || '23:59'}`;
    const programadas = items
      .filter((s) => s.estado === 'programada')
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const historial = items
      .filter((s) => s.estado !== 'programada')
      .sort((a, b) => sortKey(b).localeCompare(sortKey(a)));

    const upcoming = programadas.find((s) => (s.fecha || '') >= today) || programadas[0] || null;

    const payload = {
      items: [...programadas, ...historial],
      programadas,
      historial,
      proxima: upcoming,
    };
    indexes.salidasCache = payload;
    indexes.salidasDate = today;
    return payload;
  }

  if (path === '/api/reuniones') {
    const today = todayIsoDate();
    if (indexes.reunionesCache && indexes.reunionesDate === today) {
      return indexes.reunionesCache;
    }

    // Al pasar el día de una reunión programada, se marca automáticamente como realizada
    const items = asArray(reuniones).map((r) => {
      const isPastProgramada =
        r.estado === 'programada' && /^\d{4}-\d{2}-\d{2}$/.test(String(r.fecha || '')) && r.fecha < today;
      return isPastProgramada ? { ...r, estado: 'realizada' } : { ...r };
    });
    const sortKey = (r) => `${r.fecha || '9999-99-99'}T${r.hora || '23:59'}`;
    const programadas = items
      .filter((r) => r.estado === 'programada')
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const historial = items
      .filter((r) => r.estado !== 'programada')
      .sort((a, b) => sortKey(b).localeCompare(sortKey(a)));

    const upcoming = programadas.find((r) => (r.fecha || '') >= today) || programadas[0] || null;
    const payload = {
      items: [...programadas, ...historial],
      programadas,
      historial,
      proxima: upcoming,
    };
    indexes.reunionesCache = payload;
    indexes.reunionesDate = today;
    return payload;
  }

  if (path === '/api/eventos') {
    const today = todayIsoDate();
    if (indexes.eventosCache && indexes.eventosDate === today) {
      return indexes.eventosCache;
    }

    // Al pasar el día final de un evento programado, se marca automáticamente como realizado
    const items = asArray(eventos).map((e) => {
      const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(e.fecha_fin || '')) ? e.fecha_fin : String(e.fecha || '');
      const isPastProgramado =
        e.estado === 'programado' && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate < today;
      return isPastProgramado ? { ...e, estado: 'realizado' } : { ...e };
    });
    const sortKey = (e) => `${e.fecha || '9999-99-99'}T${e.hora || '23:59'}`;
    const programados = items
      .filter((e) => e.estado === 'programado')
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const historial = items
      .filter((e) => e.estado !== 'programado')
      .sort((a, b) => sortKey(b).localeCompare(sortKey(a)));

    const upcoming =
      programados.find((e) => (e.fecha_fin || e.fecha || '') >= today) || programados[0] || null;
    const payload = {
      items: [...programados, ...historial],
      programados,
      historial,
      proximo: upcoming,
    };
    indexes.eventosCache = payload;
    indexes.eventosDate = today;
    return payload;
  }

  if (path === '/api/anuncios') {
    const today = todayIsoDate();
    if (indexes.anunciosCache && indexes.anunciosDate === today) {
      return indexes.anunciosCache;
    }
    const prioWeight = { urgente: 0, importante: 1, informativo: 2 };
    const items = asArray(anuncios).map((a) => ({ ...a }));
    const isVisibleToday = (a) => a.activo !== false && (!a.expira_en || a.expira_en >= today);
    const activos = items
      .filter(isVisibleToday)
      .sort((a, b) => {
        if (Boolean(b.fijado) !== Boolean(a.fijado)) return b.fijado ? 1 : -1;
        const pa = prioWeight[a.prioridad] ?? 2;
        const pb = prioWeight[b.prioridad] ?? 2;
        if (pa !== pb) return pa - pb;
        return String(b.fecha_actualizacion || '').localeCompare(String(a.fecha_actualizacion || ''));
      });
    const archivados = items
      .filter((a) => !isVisibleToday(a))
      .sort((a, b) => String(b.fecha_actualizacion || '').localeCompare(String(a.fecha_actualizacion || '')));
    const payload = { items: [...activos, ...archivados], activos, archivados };
    indexes.anunciosCache = payload;
    indexes.anunciosDate = today;
    return payload;
  }

  if (path === '/api/duplicados') {
    return { items: detectDuplicatePairs(personas) };
  }

  if (path === '/api/estadisticas') {
    const por_localidad = localidades
      .filter((l) => l.activa === 1 || personas.some((p) => p.localidad_id === l.id))
      .map((l) => {
        const list = personas.filter((p) => p.localidad_id === l.id);
        return {
          id: l.id,
          nombre: l.nombre,
          total: list.length,
          total_personas: list.length,
          confirmados: list.filter((p) => p.estado === 'confirmado').length,
          pendientes: list.filter(
            (p) => p.estado === 'pendiente_actualizacion' || p.estado === 'por_confirmar' || p.estado === 'requiere_visita'
          ).length,
          usan_lsch: list.filter((p) => p.usa_lsch === 1).length,
          necesitan_interpretacion: list.filter((p) => p.necesita_interpretacion === 1).length,
          con_gps: list.filter(hasCoords).length,
        };
      })
      .sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'));

    const por_sector = countBy(personas, (p) =>
      p.sector ? `${p.sector}${p.localidad_nombre ? ` (${p.localidad_nombre})` : ''}` : ''
    ).slice(0, 12);

    const conGps = personas.filter(hasCoords).length;
    const conSector = personas.filter((p) => Boolean(p.sector)).length;
    const visitados90d = personas.filter((p) => {
      const d = daysSinceDate(p.fecha_ultima_visita);
      return d !== null && d <= 90;
    }).length;
    const conTelefono = personas.filter((p) => Boolean(p.telefono)).length;

    return {
      total_personas: personas.length,
      estados_registro: {
        confirmados: personas.filter((p) => p.estado === 'confirmado').length,
        pendientes_actualizacion: personas.filter((p) => p.estado === 'pendiente_actualizacion').length,
        por_confirmar: personas.filter((p) => p.estado === 'por_confirmar').length,
        requieren_visita: personas.filter((p) => p.estado === 'requiere_visita').length,
        inactivos: personas.filter((p) => p.estado === 'inactivo').length,
      },
      comunicacion: {
        usa_lsch: triMetric(personas, 'usa_lsch'),
        prefiere_escrita: triMetric(personas, 'prefiere_escrita'),
        necesita_interpretacion: triMetric(personas, 'necesita_interpretacion'),
        medios: countBy(personas, (p) => p.medio_comunicacion),
        niveles_lsch: countBy(personas, (p) => p.nivel_lsch),
      },
      cobertura: {
        con_gps: conGps,
        sin_gps: personas.length - conGps,
        con_sector: conSector,
        visitados_90d: visitados90d,
        con_telefono: conTelefono,
        territorios_activos: territorios.filter((t) => t.activo).length,
      },
      por_sector,
      por_localidad,
    };
  }

  if (path === '/api/respaldos/exportar') {
    const rawFormato = params.get('formato');
    const formato = ['json', 'csv', 'xlsx', 'xlsx_simple', 'kml'].includes(rawFormato) ? rawFormato : 'csv';
    const exportParams = new URLSearchParams(rawQuery);
    if (formato === 'xlsx_simple' && !exportParams.get('sort')) {
      exportParams.set('sort', 'localidad');
      exportParams.set('order', 'asc');
    }
    const hasFilterOrSort = ['q', 'localidad_id', 'sector', 'estado', 'usa_lsch', 'etiqueta', 'sin_gps', 'sin_visita_dias', 'ids', 'sort'].some((key) =>
      Boolean(exportParams.get(key))
    );
    const searchIndex = exportParams.get('q') ? getPersonaSearchIndex(dataset, indexes) : null;
    const exportPersonas = hasFilterOrSort ? filterAndSortPersonas(personas, exportParams, searchIndex) : personas;

    if (formato === 'xlsx_simple' || formato === 'xlsx') {
      const { buildXlsxBytes } = await import('./xlsxExport.js');
      const sheets =
        formato === 'xlsx_simple'
          ? buildSimplifiedExcelSheets(exportPersonas, categorias)
          : buildFullExcelSheets(exportPersonas, localidades);
      const bytes = buildXlsxBytes(sheets);
      const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const blob = typeof Blob === 'function' ? new Blob([bytes], { type: mime }) : { content: bytes, type: mime };
      if (options.rawResponse) {
        return {
          ok: true,
          status: 200,
          count: exportPersonas.length,
          async blob() {
            return blob;
          },
          async text() {
            return '';
          },
        };
      }
      return { content: bytes, mime, count: exportPersonas.length };
    }

    if (formato === 'kml') {
      const content = buildKmlExport(exportPersonas, territorios, meta?.grupo || 'Grupo Señas Osorno');
      const mime = 'application/vnd.google-earth.kml+xml;charset=utf-8';
      const blob = typeof Blob === 'function' ? new Blob([content], { type: mime }) : { content, type: mime };
      if (options.rawResponse) {
        return {
          ok: true,
          status: 200,
          count: exportPersonas.filter(hasCoords).length,
          async blob() {
            return blob;
          },
          async text() {
            return content;
          },
        };
      }
      return { content, mime, count: exportPersonas.filter(hasCoords).length };
    }

    const content =
      formato === 'json'
        ? JSON.stringify(
            {
              version: '3.0-github-admin',
              app: 'senasconecta',
              grupo: meta?.grupo || 'Grupo Señas Osorno',
              exportado_en: nowIso(),
              categorias,
              localidades,
              territorios,
              congregaciones,
              salidas,
              reuniones,
              eventos,
              anuncios,
              personas,
            },
            null,
            2
          )
        : buildCsvExport(exportPersonas);

    const mime = formato === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
    const blob = typeof Blob === 'function' ? new Blob([content], { type: mime }) : { content, type: mime };
    if (options.rawResponse) {
      return {
        ok: true,
        status: 200,
        count: formato === 'json' ? personas.length : exportPersonas.length,
        async blob() {
          return blob;
        },
        async text() {
          return content;
        },
      };
    }
    return { content, mime };
  }

  throw new Error(`Consulta no disponible en la versión estática (${path}).`);
}
