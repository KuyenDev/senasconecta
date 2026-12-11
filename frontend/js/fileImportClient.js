/**
 * Importador multi-formato en el navegador sin dependencias externas:
 * soporta .csv, .tsv, .json, .kml y .txt (fichas clave: valor).
 */

import { normalizeText } from './dataStore.js';
import { parseCoordsFromInput, parseTagsInput, pointInPolygon, validLatLng } from './utils.js';

const HEADER_ALIASES = {
  codigo: 'codigo_interno',
  cod: 'codigo_interno',
  codigo_interno: 'codigo_interno',
  nombre: 'nombre',
  nombres: 'nombre',
  persona: 'nombre',
  apellido: 'apellido',
  apellidos: 'apellido',
  localidad: 'localidad',
  comuna: 'localidad',
  ciudad: 'localidad',
  sector: 'sector',
  barrio: 'sector',
  zona: 'sector',
  direccion: 'direccion',
  domicilio: 'direccion',
  calle: 'direccion',
  calle_direccion: 'direccion',
  referencia: 'referencia_acceso',
  referencia_acceso: 'referencia_acceso',
  telefono: 'telefono',
  whatsapp: 'telefono',
  celular: 'telefono',
  disponibilidad: 'disponibilidad',
  horario: 'disponibilidad',
  etiquetas: 'etiquetas',
  tags: 'etiquetas',
  latitud: 'latitud',
  lat: 'latitud',
  longitud: 'longitud',
  lng: 'longitud',
  lon: 'longitud',
  google_maps: 'mapa_url',
  link_google_maps: 'mapa_url',
  mapa_url: 'mapa_url',
  enlace_mapa: 'mapa_url',
  coordenadas: 'ubicacion',
  ubicacion: 'ubicacion',
  medio_comunicacion: 'medio_comunicacion',
  medio_de_comunicacion: 'medio_comunicacion',
  medio: 'medio_comunicacion',
  usa_lsch: 'usa_lsch',
  utiliza_lsch: 'usa_lsch',
  lsch: 'usa_lsch',
  nivel_lsch: 'nivel_lsch',
  prefiere_escrita: 'prefiere_escrita',
  necesita_interpretacion: 'necesita_interpretacion',
  interpretacion: 'necesita_interpretacion',
  observaciones_comunicacion: 'observaciones_comunicacion',
  estado: 'estado',
  estado_registro: 'estado',
  ultima_visita: 'fecha_ultima_visita',
  fecha_ultima_visita: 'fecha_ultima_visita',
  fecha_incorporacion: 'fecha_incorporacion',
  proxima_accion: 'proxima_accion',
  observaciones: 'observaciones',
  notas: 'observaciones',
  comentarios: 'observaciones',
};

const ESTADO_MAP = {
  confirmado: 'confirmado',
  verificado: 'confirmado',
  activo: 'confirmado',
  pendiente: 'pendiente_actualizacion',
  pendiente_actualizacion: 'pendiente_actualizacion',
  pendiente_de_actualizacion: 'pendiente_actualizacion',
  por_confirmar: 'por_confirmar',
  sin_confirmar: 'por_confirmar',
  requiere_visita: 'requiere_visita',
  visitar: 'requiere_visita',
  inactivo: 'inactivo',
  trasladado: 'inactivo',
  no_pasar: 'inactivo',
};

const MEDIO_MAP = {
  lsch: 'lsch',
  lengua_de_senas_chilena_lsch: 'lsch',
  senas: 'lsch',
  escrito: 'escrito',
  comunicacion_escrita: 'escrito',
  lectura_labial: 'lectura_labial',
  bimodal: 'bimodal',
  mixto: 'bimodal',
  senas_caseras: 'senas_caseras',
  videollamada: 'videollamada',
  otro: 'otro',
};

const NIVEL_MAP = {
  basico: 'basico',
  intermedio: 'intermedio',
  avanzado: 'avanzado',
  nativo: 'nativo',
  fluido: 'nativo',
  no_aplica: 'no_aplica',
};

function normSlug(str) {
  return normalizeText(str)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parseBool(raw) {
  const k = normSlug(raw);
  if (['si', 'yes', 'true', '1', 'x'].includes(k)) return 1;
  if (['no', 'false', '0'].includes(k)) return 0;
  return null;
}

function parseDateValue(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (m) {
    const d = m[1].padStart(2, '0');
    const mo = m[2].padStart(2, '0');
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${mo}-${d}`;
  }
  return '';
}

function parseDelimitedText(text, forcedDelim = null) {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const delim =
    forcedDelim ||
    ((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length
      ? ';'
      : (firstLine.match(/\t/g) || []).length > 0
        ? '\t'
        : ',');

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function normalizeRowDict(rawDict) {
  const mapped = {};
  for (const [k, v] of Object.entries(rawDict || {})) {
    const slug = normSlug(k);
    const canonical = HEADER_ALIASES[slug] || slug;
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      mapped[canonical] = v;
    }
  }

  let nombre = String(mapped.nombre ?? '').trim();
  let apellido = String(mapped.apellido ?? '').trim();
  if (!nombre) return null;
  if (!apellido && !('apellido' in rawDict) && /\s+/.test(nombre) && !/\d/.test(nombre) && !/\by\b/i.test(nombre)) {
    const parts = nombre.split(/\s+/);
    if (parts.length >= 2) {
      nombre = parts[0];
      apellido = parts.slice(1).join(' ');
    }
  }

  let lat = mapped.latitud !== undefined ? Number(String(mapped.latitud).replace(',', '.')) : null;
  let lng = mapped.longitud !== undefined ? Number(String(mapped.longitud).replace(',', '.')) : null;
  const coordsObj = validLatLng(lat, lng) || parseCoordsFromInput(mapped.ubicacion || mapped.mapa_url || '');

  const usaLsch = parseBool(mapped.usa_lsch);
  const estadoSlug = normSlug(mapped.estado);
  const medioSlug = normSlug(mapped.medio_comunicacion);
  const nivelSlug = normSlug(mapped.nivel_lsch);

  return {
    codigo_interno: String(mapped.codigo_interno ?? '').trim().toUpperCase(),
    nombre,
    apellido,
    localidad: String(mapped.localidad ?? '').trim(),
    sector: String(mapped.sector ?? '').trim(),
    direccion: String(mapped.direccion ?? '').trim(),
    referencia_acceso: String(mapped.referencia_acceso ?? '').trim(),
    telefono: String(mapped.telefono ?? '').trim(),
    disponibilidad: String(mapped.disponibilidad ?? '').trim(),
    etiquetas: parseTagsInput(mapped.etiquetas),
    latitud: coordsObj ? coordsObj.latitud : null,
    longitud: coordsObj ? coordsObj.longitud : null,
    mapa_url: String(mapped.mapa_url ?? '').trim(),
    medio_comunicacion: MEDIO_MAP[medioSlug] || (usaLsch === 1 ? 'lsch' : ''),
    usa_lsch: usaLsch,
    nivel_lsch: NIVEL_MAP[nivelSlug] || '',
    prefiere_escrita: parseBool(mapped.prefiere_escrita),
    necesita_interpretacion: parseBool(mapped.necesita_interpretacion),
    observaciones_comunicacion: String(mapped.observaciones_comunicacion ?? '').trim(),
    estado: ESTADO_MAP[estadoSlug] || '',
    fecha_incorporacion: parseDateValue(mapped.fecha_incorporacion),
    fecha_ultima_visita: parseDateValue(mapped.fecha_ultima_visita),
    proxima_accion: String(mapped.proxima_accion ?? '').trim(),
    observaciones: String(mapped.observaciones ?? '').trim(),
  };
}

function parseKmlText(xmlText) {
  if (typeof DOMParser === 'undefined') {
    throw new Error('Tu navegador no admite lectura XML/KML directa.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
  const records = [];

  for (const pm of placemarks) {
    const point = pm.getElementsByTagName('Point')[0];
    if (!point) continue;
    const coordEl = point.getElementsByTagName('coordinates')[0];
    const coordParts = String(coordEl?.textContent || '')
      .trim()
      .split(',')
      .map((s) => s.trim());
    if (coordParts.length < 2) continue;
    const coords = validLatLng(coordParts[1], coordParts[0]);
    if (!coords) continue;

    const rawName = String(pm.getElementsByTagName('name')[0]?.textContent || '').trim();
    const rawDesc = String(pm.getElementsByTagName('description')[0]?.textContent || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .trim();

    const ext = {};
    for (const d of Array.from(pm.getElementsByTagName('Data'))) {
      const key = normSlug(d.getAttribute('name') || '');
      const val = String(d.getElementsByTagName('value')[0]?.textContent || '').trim();
      if (key && val) ext[key] = val;
    }

    const cleanName = rawName.replace(/^\s*\d+\s*[-.:]\s*/, '').trim();
    if (!cleanName) continue;

    const descLines = rawDesc
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const firstDir = ext.direccion || (descLines[0] && descLines[0].length <= 80 ? descLines[0] : '');
    const restNotes = descLines.slice(firstDir === descLines[0] ? 1 : 0).join(' · ');

    const rec = normalizeRowDict({
      codigo_interno: ext.codigo || ext.codigo_interno || '',
      nombre: cleanName,
      localidad: ext.localidad || '',
      sector: ext.sector || '',
      direccion: firstDir,
      estado: ext.estado || 'por_confirmar',
      observaciones: restNotes,
      latitud: coords.latitud,
      longitud: coords.longitud,
      mapa_url: `https://www.google.com/maps/search/?api=1&query=${coords.latitud},${coords.longitud}`,
    });
    if (rec) records.push(rec);
  }
  return records;
}

function parseKeyValueText(text) {
  const blocks = text.split(/\r?\n\s*\r?\n+/);
  const records = [];
  for (const block of blocks) {
    const obj = {};
    for (const line of block.split(/\r?\n/)) {
      const m = /^([^:]{2,35}):\s*(.+)$/.exec(line.trim());
      if (m) obj[m[1].trim()] = m[2].trim();
    }
    const rec = normalizeRowDict(obj);
    if (rec) records.push(rec);
  }
  return records;
}

export async function parseImportFile(file) {
  const name = String(file?.name || '');
  const ext = name.includes('.') ? `.${name.split('.').pop().toLowerCase()}` : '';
  const text = await file.text();

  if (ext === '.json') {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.personas)
        ? parsed.personas
        : [];
    const records = list.map((item) => normalizeRowDict(item)).filter(Boolean);
    return { format: 'JSON', records };
  }

  if (ext === '.kml') {
    const records = parseKmlText(text);
    return { format: 'KML', records };
  }

  if (ext === '.csv' || ext === '.tsv') {
    const rows = parseDelimitedText(text, ext === '.tsv' ? '\t' : null);
    if (rows.length < 2) return { format: ext.toUpperCase().slice(1), records: [] };
    const headers = rows[0];
    const records = [];
    for (let i = 1; i < rows.length; i += 1) {
      const obj = {};
      headers.forEach((h, idx) => {
        if (h) obj[h] = rows[i][idx] ?? '';
      });
      const rec = normalizeRowDict(obj);
      if (rec) records.push(rec);
    }
    return { format: ext.toUpperCase().slice(1), records };
  }

  if (ext === '.txt' || ext === '.md') {
    const kvRecords = parseKeyValueText(text);
    if (kvRecords.length) return { format: 'Texto', records: kvRecords };
    const rows = parseDelimitedText(text);
    if (rows.length >= 2) {
      const headers = rows[0];
      const records = [];
      for (let i = 1; i < rows.length; i += 1) {
        const obj = {};
        headers.forEach((h, idx) => {
          if (h) obj[h] = rows[i][idx] ?? '';
        });
        const rec = normalizeRowDict(obj);
        if (rec) records.push(rec);
      }
      return { format: 'Texto tabular', records };
    }
    return { format: 'Texto', records: [] };
  }

  throw new Error(
    `Formato "${ext || 'desconocido'}" no compatible para importación directa desde el navegador. Usa .csv, .tsv, .json, .kml o .txt (para .xlsx/.docx/.ods también puedes subirlo a la carpeta datos/).`
  );
}

const CONG_DEFAULT_COLORS = [
  '#2b5742',
  '#b98e3d',
  '#3a6b7c',
  '#7a4d6b',
  '#5c7855',
  '#9a5233',
  '#2f5d50',
  '#b84a39',
];

function kmlColorToHex(rawColor, fallback = '#2b5742') {
  const clean = String(rawColor || '').replace(/[^0-9a-f]/gi, '');
  if (clean.length === 8) {
    return `#${clean.slice(6, 8)}${clean.slice(4, 6)}${clean.slice(2, 4)}`.toLowerCase();
  }
  if (clean.length === 6) return `#${clean}`.toLowerCase();
  return fallback;
}

/**
 * Parsea un archivo KML de Google My Maps con territorios de congregación (polígonos, colores e imágenes de tarjetas).
 */
export function parseCongregationKmlText(xmlText, congSlug = 'congregacion') {
  if (typeof DOMParser === 'undefined') {
    throw new Error('Tu navegador no admite lectura XML/KML directa.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const docEl = doc.getElementsByTagName('Document')[0] || doc.documentElement;
  const directNameEl = Array.from(docEl.children || []).find((c) => c.localName === 'name');
  const docName = String(directNameEl?.textContent || '').trim();

  const styleColors = new Map();
  for (const s of Array.from(doc.getElementsByTagName('Style'))) {
    const id = s.getAttribute('id');
    if (!id) continue;
    const lineCol = s.getElementsByTagName('LineStyle')[0]?.getElementsByTagName('color')[0]?.textContent;
    const polyCol = s.getElementsByTagName('PolyStyle')[0]?.getElementsByTagName('color')[0]?.textContent;
    const chosen = lineCol || polyCol;
    if (chosen) styleColors.set(`#${id}`, kmlColorToHex(chosen));
  }

  const styleMapColors = new Map();
  for (const sm of Array.from(doc.getElementsByTagName('StyleMap'))) {
    const id = sm.getAttribute('id');
    if (!id) continue;
    for (const pair of Array.from(sm.getElementsByTagName('Pair'))) {
      const key = pair.getElementsByTagName('key')[0]?.textContent?.trim();
      const ref = pair.getElementsByTagName('styleUrl')[0]?.textContent?.trim();
      if (key === 'normal' && ref && styleColors.has(ref)) {
        styleMapColors.set(`#${id}`, styleColors.get(ref));
      }
    }
  }

  const folders = Array.from(docEl.children || []).filter((c) => c.localName === 'Folder');
  const territoryPms = [];
  const manzanaPms = [];

  if (folders.length) {
    const folderNameNorm = (f) => {
      const nEl = Array.from(f.children || []).find((c) => c.localName === 'name');
      return normSlug(nEl?.textContent || '');
    };
    const hasTerrFolder = folders.some((f) => {
      const fn = folderNameNorm(f);
      return fn.includes('territorio') && !fn.includes('rural') && !fn.includes('limite');
    });
    for (const f of folders) {
      const fn = folderNameNorm(f);
      if (['no_pasar', 'consideracion', 'rural', 'limite', 'encuesta'].some((k) => fn.includes(k))) continue;
      const pms = Array.from(f.children || []).filter((c) => c.localName === 'Placemark');
      if (fn.includes('manzana')) manzanaPms.push(...pms);
      else if (!hasTerrFolder || fn.includes('territorio') || fn.includes('capa_sin_nombre')) territoryPms.push(...pms);
    }
  } else {
    territoryPms.push(...Array.from(doc.getElementsByTagName('Placemark')));
  }

  const extractRing = (pm) => {
    const poly = pm.getElementsByTagName('Polygon')[0];
    if (!poly) return [];
    const coordEl = poly.getElementsByTagName('coordinates')[0];
    const coordText = String(coordEl?.textContent || '').trim();
    if (!coordText) return [];
    const ring = [];
    for (const tok of coordText.split(/\s+/)) {
      const parts = tok.split(',');
      if (parts.length >= 2) {
        const c = validLatLng(parts[1], parts[0]);
        if (c) ring.push([c.latitud, c.longitud]);
      }
    }
    return ring.length >= 3 ? ring : [];
  };

  const ringCenter = (ring) => {
    const pts =
      ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
        ? ring.slice(0, -1)
        : ring;
    return [
      Math.round((pts.reduce((s, p) => s + p[0], 0) / pts.length) * 1e6) / 1e6,
      Math.round((pts.reduce((s, p) => s + p[1], 0) / pts.length) * 1e6) / 1e6,
    ];
  };

  const territorios = [];
  let idx = 0;
  for (const pm of territoryPms) {
    const ring = extractRing(pm);
    if (!ring.length) continue;

    idx += 1;
    const rawName = String(pm.getElementsByTagName('name')[0]?.textContent || '').replace(/\s+/g, ' ').trim();
    const cleaned = rawName.replace(/^territor[a-z]{1,4}\b/i, 'Territorio');
    const numMatch = /(\d+)/.exec(cleaned);
    const numero = numMatch ? Number(numMatch[1]) : idx;
    const displayName = /^territorio\s*(?:n[°ºo.]*)?\s*\d+$/i.test(cleaned)
      ? `Territorio N° ${numero}`
      : cleaned || `Territorio N° ${numero}`;

    const styleUrl = String(pm.getElementsByTagName('styleUrl')[0]?.textContent || '').trim();
    const color =
      styleMapColors.get(styleUrl) ||
      styleColors.get(styleUrl) ||
      CONG_DEFAULT_COLORS[(numero - 1) % CONG_DEFAULT_COLORS.length];

    let imgUrl = '';
    for (const d of Array.from(pm.getElementsByTagName('Data'))) {
      if (d.getAttribute('name') === 'gx_media_links') {
        const val = String(d.getElementsByTagName('value')[0]?.textContent || '').trim();
        if (val) {
          imgUrl = val.split(/\s+/)[0];
          break;
        }
      }
    }
    const rawDesc = String(pm.getElementsByTagName('description')[0]?.textContent || '');
    if (!imgUrl && rawDesc) {
      const m = /<img[^>]+src=["']([^"']+)["']/i.exec(rawDesc);
      if (m) imgUrl = m[1].trim();
    }
    const notes = rawDesc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

    territorios.push({
      id: `${congSlug}-t${String(numero).padStart(3, '0')}`,
      numero,
      nombre: displayName,
      sector: '',
      color,
      imagen_local: '',
      imagen_url: imgUrl,
      centro: ringCenter(ring),
      coordenadas: ring,
      manzanas: [],
      estado: 'pendiente',
      encargado: '',
      fecha_ultimo_trabajo: '',
      notas: notes,
    });
  }

  // Asociar polígonos de manzanas (ej. "T2 M1") a su territorio padre
  const terrByNum = new Map(territorios.map((t) => [t.numero, t]));
  for (const pm of manzanaPms) {
    const ring = extractRing(pm);
    if (!ring.length) continue;
    const rawMz = String(pm.getElementsByTagName('name')[0]?.textContent || '').replace(/\s+/g, ' ').trim();
    const center = ringCenter(ring);
    let parent = null;
    let mzNum = '';
    const mTm = /^T\s*(\d+)\s*[-_ ]?\s*M\s*([A-Za-z0-9]+)$/i.exec(rawMz);
    if (mTm) {
      parent = terrByNum.get(Number(mTm[1])) || null;
      mzNum = mTm[2].toUpperCase();
    } else {
      const mOnly = /\bM(?:anzana)?\s*([A-Za-z0-9]+)\b/i.exec(rawMz);
      mzNum = mOnly ? mOnly[1].toUpperCase() : rawMz;
    }
    if (!parent) {
      parent = territorios.find((t) => pointInPolygon(center[0], center[1], t.coordenadas)) || null;
    }
    if (parent) {
      parent.manzanas.push({
        numero: mzNum || String(parent.manzanas.length + 1),
        nombre: rawMz || `T${parent.numero} M${mzNum}`,
        completada: false,
        fecha: '',
        notas: '',
        centro: center,
        coordenadas: ring,
      });
    }
  }
  for (const t of territorios) {
    if (t.manzanas.length) {
      t.manzanas.sort((a, b) => {
        const na = Number.parseInt(a.numero, 10);
        const nb = Number.parseInt(b.numero, 10);
        if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
        return String(a.numero).localeCompare(String(b.numero), 'es');
      });
    }
  }

  territorios.sort((a, b) => a.numero - b.numero || a.nombre.localeCompare(b.nombre, 'es'));
  const seen = new Map();
  for (const t of territorios) {
    const count = (seen.get(t.id) || 0) + 1;
    seen.set(t.id, count);
    if (count > 1) t.id = `${t.id}-${count}`;
  }

  return { docName, territorios };
}

