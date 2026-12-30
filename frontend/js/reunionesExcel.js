/**
 * Lector y generador de planillas Excel (.xlsx) y CSV/TSV para Reuniones y Asignaciones.
 * - 100 % JavaScript nativo sin dependencias externas (funciona offline).
 * - Lee archivos .xlsx reales (ZIP Store/Deflate vía DecompressionStream('deflate-raw') + XML OOXML),
 *   además de .csv y .tsv.
 * - Detecta automáticamente columnas en español, fechas seriales de Excel, horas decimales y
 *   vincula cada nombre con su cuenta registrada en Señas Osorno.
 */

import { isBrotherOnlyMeetingPart, resolveAssignedUser } from './userDirectory.js';
import { buildXlsxBlob } from './xlsxExport.js';

const MONTHS_ES_MAP = {
  ene: 1, enero: 1,
  feb: 2, febrero: 2,
  mar: 3, marzo: 3,
  abr: 4, abril: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6,
  jul: 7, julio: 7,
  ago: 8, agosto: 8,
  sep: 9, sept: 9, septiembre: 9, setiembre: 9,
  oct: 10, octubre: 10,
  nov: 11, noviembre: 11,
  dic: 12, diciembre: 12,
};

function normHeader(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function readU16LE(view, offset) {
  return view.getUint16(offset, true);
}

function readU32LE(view, offset) {
  return view.getUint32(offset, true);
}

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('Tu navegador no soporta lectura directa de .xlsx. Guarda la planilla como CSV (UTF-8) y súbela nuevamente.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const outBuf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(outBuf);
}

async function extractZipFiles(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder('utf-8');

  // Buscar End of Central Directory (0x06054b50) desde el final
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (readU32LE(view, i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('El archivo .xlsx no es un libro Excel válido.');
  }

  const totalEntries = readU16LE(view, eocdOffset + 10);
  const cdOffset = readU32LE(view, eocdOffset + 16);

  const files = new Map();
  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > bytes.length || readU32LE(view, ptr) !== 0x02014b50) break;
    const method = readU16LE(view, ptr + 10);
    const compSize = readU32LE(view, ptr + 20);
    const nameLen = readU16LE(view, ptr + 28);
    const extraLen = readU16LE(view, ptr + 30);
    const commentLen = readU16LE(view, ptr + 32);
    const localHeaderOffset = readU32LE(view, ptr + 42);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    // Solo descomprimir XML necesarios del libro Excel
    if (!/^xl\/(sharedStrings|workbook|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+)\.xml/i.test(name) &&
        name !== 'xl/_rels/workbook.xml.rels') {
      continue;
    }
    if (localHeaderOffset + 30 > bytes.length || readU32LE(view, localHeaderOffset) !== 0x04034b50) continue;
    const lhNameLen = readU16LE(view, localHeaderOffset + 26);
    const lhExtraLen = readU16LE(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let unpacked;
    if (method === 0) {
      unpacked = rawSlice;
    } else if (method === 8) {
      unpacked = await inflateRawBytes(rawSlice);
    } else {
      continue;
    }
    files.set(name, decoder.decode(unpacked));
  }
  return files;
}

function colLettersToIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n - 1;
}

function parseSharedStringsXml(xmlText) {
  if (!xmlText) return [];
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const sis = doc.getElementsByTagName('si');
  const list = [];
  for (let i = 0; i < sis.length; i += 1) {
    const ts = sis[i].getElementsByTagName('t');
    let text = '';
    for (let j = 0; j < ts.length; j += 1) {
      text += ts[j].textContent || '';
    }
    list.push(text);
  }
  return list;
}

function parseWorksheetRows(xmlText, sharedStrings) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const rowEls = doc.getElementsByTagName('row');
  const rows = [];
  for (let i = 0; i < rowEls.length; i += 1) {
    const cells = rowEls[i].getElementsByTagName('c');
    const rowArr = [];
    for (let j = 0; j < cells.length; j += 1) {
      const c = cells[j];
      const ref = c.getAttribute('r') || '';
      const colMatch = /^([A-Z]+)/i.exec(ref);
      const colIdx = colMatch ? colLettersToIndex(colMatch[1].toUpperCase()) : rowArr.length;
      const t = c.getAttribute('t') || '';
      let val = '';
      if (t === 's') {
        const vEl = c.getElementsByTagName('v')[0];
        const idx = Number(vEl?.textContent ?? -1);
        val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (t === 'inlineStr') {
        const ts = c.getElementsByTagName('t');
        for (let k = 0; k < ts.length; k += 1) val += ts[k].textContent || '';
      } else {
        const vEl = c.getElementsByTagName('v')[0];
        val = vEl ? String(vEl.textContent || '') : '';
      }
      while (rowArr.length <= colIdx) rowArr.push('');
      rowArr[colIdx] = val;
    }
    if (rowArr.some((cell) => String(cell ?? '').trim() !== '')) {
      rows.push(rowArr);
    }
  }
  return rows;
}

function parseDelimitedText(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const sep = firstLine.includes('\t')
    ? '\t'
    : (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length
      ? ';'
      : ',';
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

function parseExcelDate(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';

  // Número serial de fecha de Excel (ej. 46375 -> 2026-12-19)
  if (/^\d{5}(?:\.\d+)?$/.test(str)) {
    const serial = Math.floor(Number(str));
    if (serial > 30000 && serial < 70000) {
      const utcMs = Date.UTC(1899, 11, 30) + serial * 86400 * 1000;
      const d = new Date(utcMs);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }

  // ISO YYYY-MM-DD
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(str);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY o DD-MM-YYYY
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(str);
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${year}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  // Texto en español: "20 de diciembre de 2026" o "20 dic 2026"
  const norm = normHeader(str);
  const txt = /\b(\d{1,2})\s+(?:de\s+)?([a-z]+)(?:\s+(?:de\s+)?(\d{4}))?\b/.exec(norm);
  if (txt && MONTHS_ES_MAP[txt[2]]) {
    const y = txt[3] || String(new Date().getFullYear());
    const m = String(MONTHS_ES_MAP[txt[2]]).padStart(2, '0');
    const d = txt[1].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return '';
}

function parseExcelTime(raw, fallbackTipo = 'fin_de_semana') {
  const str = String(raw ?? '').trim();
  if (!str) {
    return fallbackTipo === 'entre_semana' ? '19:30' : '10:00';
  }
  // Fracción decimal de día de Excel (ej. 0.4166667 -> 10:00)
  if (/^0?\.\d+$/.test(str)) {
    const totalMin = Math.round(Number(str) * 24 * 60);
    const hh = Math.floor(totalMin / 60) % 24;
    const mm = totalMin % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  const hm = /(\d{1,2})[:.hH](\d{2})(?:\s*(am|pm))?/i.exec(str);
  if (hm) {
    let hh = Number(hm[1]);
    const mm = Number(hm[2]);
    const ampm = (hm[3] || '').toLowerCase();
    if (ampm === 'pm' && hh < 12) hh += 12;
    if (ampm === 'am' && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }
  return fallbackTipo === 'entre_semana' ? '19:30' : '10:00';
}

function inferTipoReunion(rawTipo, isoDate) {
  const v = normHeader(rawTipo);
  if (v.includes('especial') || v.includes('asamblea') || v.includes('conmemoracion')) return 'especial';
  if (v.includes('entre') || v.includes('miercoles') || v.includes('jueves') || v.includes('vida y ministerio') || v.includes('martes')) {
    return 'entre_semana';
  }
  if (v.includes('fin') || v.includes('domingo') || v.includes('sabado') || v.includes('publica')) {
    return 'fin_de_semana';
  }
  // Inferir por día de la semana de la fecha
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (m) {
    const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay();
    return day === 0 || day === 6 ? 'fin_de_semana' : 'entre_semana';
  }
  return 'fin_de_semana';
}

function inferModalidad(rawMod) {
  const v = normHeader(rawMod);
  if (!v) return 'interpretada_los_notros';
  if (v.includes('100') || v.includes('completa') || v.includes('solo senas') || v === 'senas' || v === 'lsch') {
    return 'completa_senas';
  }
  if (v.includes('notros') || v.includes('interpret')) return 'interpretada_los_notros';
  if (v.includes('otra') || v.includes('especial')) return 'otra';
  return 'interpretada_los_notros';
}

function inferDiscursoTipo(rawTipo, orador) {
  const v = normHeader(rawTipo);
  if (v.includes('video') || v.includes('grabado')) return 'video_grabado';
  if (v.includes('invitado') || v.includes('visita')) return 'invitado';
  if (v.includes('local') || v.includes('congregacion')) return 'local';
  const ov = normHeader(orador);
  if (ov.includes('video')) return 'video_grabado';
  return orador ? 'local' : '';
}

function linkUserName(rawName, { brothersOnly = false } = {}) {
  const clean = String(rawName ?? '').trim();
  if (!clean) return { nombre: '', usuario_id: null };
  const res = resolveAssignedUser({ name: clean });
  if (res.isLinked) {
    if (brothersOnly && res.user?.genero === 'F') {
      return { nombre: clean, usuario_id: null };
    }
    return { nombre: res.displayName, usuario_id: res.usuarioId };
  }
  return { nombre: clean, usuario_id: null };
}

function parseRolePairs(rawText, defaultPartPrefix = 'Parte', { smartBrotherFilter = false } = {}) {
  const clean = String(rawText ?? '').trim();
  if (!clean) return [];
  return clean
    .split(/\s*[;\n|]\s*/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk, idx) => {
      const colonIdx = chunk.indexOf(':');
      let parte = '';
      let personaRaw = '';
      if (colonIdx > 0) {
        parte = chunk.slice(0, colonIdx).trim();
        personaRaw = chunk.slice(colonIdx + 1).trim();
      } else {
        parte = `${defaultPartPrefix} ${idx + 1}`;
        personaRaw = chunk;
      }
      const linked = linkUserName(personaRaw, {
        brothersOnly: smartBrotherFilter && isBrotherOnlyMeetingPart(parte),
      });
      return { parte, persona: linked.nombre, usuario_id: linked.usuario_id };
    })
    .filter((r) => r.parte || r.persona);
}

// Columnas dedicadas de asignaciones que pueden aparecer sueltas en el Excel
const DEDICATED_ASSIGNMENT_COLS = [
  { key: 'presidente', label: 'Presidente', brotherOnly: true, match: (h) => h.includes('presidente') || h === 'presidencia' },
  { key: 'oracion_ini', label: 'Oración inicial', brotherOnly: true, match: (h) => h.includes('oracion inicial') || h === 'oracion 1' },
  { key: 'tesoros', label: 'Tesoros de la Biblia', brotherOnly: false, match: (h) => h.includes('tesoros') },
  { key: 'perlas', label: 'Busquemos perlas', brotherOnly: false, match: (h) => h.includes('perlas') },
  { key: 'lectura', label: 'Lectura de la Biblia', brotherOnly: false, match: (h) => h.includes('lectura') && !h.includes('atalaya') },
  { key: 'maestros', label: 'Seamos mejores maestros', brotherOnly: false, match: (h) => h.includes('maestros') || h.includes('demostracion') },
  { key: 'vida', label: 'Nuestra vida cristiana', brotherOnly: false, match: (h) => h.includes('vida cristiana') },
  { key: 'estudio_biblico', label: 'Estudio bíblico', brotherOnly: false, match: (h) => h.includes('estudio biblico') },
  { key: 'atalaya_cond', label: 'Conductor La Atalaya', brotherOnly: true, match: (h) => h.includes('conductor') && h.includes('atalaya') },
  { key: 'atalaya', label: 'La Atalaya', brotherOnly: false, match: (h) => h.includes('atalaya') && !h.includes('lector') && !h.includes('interprete') },
  { key: 'comentarios', label: 'Comentarios', brotherOnly: false, match: (h) => h.includes('comentar') },
  { key: 'atalaya_lec', label: 'Lector La Atalaya', brotherOnly: true, match: (h) => h.includes('lector') },
  { key: 'oracion_fin', label: 'Oración final', brotherOnly: true, match: (h) => h === 'oracion' || h.includes('oracion final') || h === 'oracion 2' },
];

function classifyColumns(headerRow) {
  const cols = {};
  const interpreteCols = [];
  const assignCols = [];

  headerRow.forEach((raw, idx) => {
    const h = normHeader(raw);
    if (!h) return;
    if (h === 'fecha' || h.startsWith('fecha ')) { cols.fecha = idx; return; }
    if (h === 'hora' || h.startsWith('hora ')) { cols.hora = idx; return; }
    if (h === 'tipo' || h.includes('tipo reunion') || h === 'reunion') { cols.tipo = idx; return; }
    if (h.includes('modalidad') || h.includes('senas o interpretada')) { cols.modalidad = idx; return; }
    if (h === 'lugar' || h.includes('salon') || h.includes('ubicacion')) { cols.lugar = idx; return; }
    if (h.includes('tipo discurso') || h === 'discurso tipo') { cols.discurso_tipo = idx; return; }
    if (h.includes('discursante') || h.includes('orador')) { cols.discurso_orador = idx; return; }
    if (h.includes('tema') || h.includes('titulo discurso') || h === 'titulo') { cols.discurso_titulo = idx; return; }
    if (h === 'video' || h.includes('video zoom') || h.includes('zoom video') || h.includes('camara')) { cols.video = idx; return; }
    if (h === 'audio' || h === 'zoom' || h.includes('audio zoom') || h.includes('zoom audio')) { cols.audio_zoom = idx; return; }
    if (h.includes('acomodador') || h.includes('apoyo')) { cols.acomodador = idx; return; }
    if (h.includes('enlace zoom') || h.includes('zoom url') || h.includes('link zoom')) { cols.zoom_url = idx; return; }
    if (h.includes('zoom id') || h === 'id zoom') { cols.zoom_id = idx; return; }
    if (h.includes('clave zoom') || h.includes('zoom clave') || h.includes('codigo zoom')) { cols.zoom_clave = idx; return; }
    if (h === 'notas' || h.includes('observacion')) { cols.notas = idx; return; }
    if (h === 'estado') { cols.estado = idx; return; }
    if (h === 'interpretes') { cols.interpretes_multi = idx; return; }
    if (h === 'asignaciones') { cols.asignaciones_multi = idx; return; }

    if (h.includes('interprete')) {
      const partLabel = String(raw).replace(/int[eé]rprete\s*[-:·]?\s*/i, '').trim() || `Intérprete ${interpreteCols.length + 1}`;
      interpreteCols.push({ idx, label: partLabel });
      return;
    }

    for (const def of DEDICATED_ASSIGNMENT_COLS) {
      if (def.match(h)) {
        assignCols.push({ idx, label: String(raw).trim() || def.label, brotherOnly: def.brotherOnly });
        return;
      }
    }
  });

  return { cols, interpreteCols, assignCols };
}

export async function parseReunionesSpreadsheetFile(file) {
  if (!file) throw new Error('Selecciona un archivo .xlsx o .csv.');
  const name = String(file.name || 'planilla');
  const lower = name.toLowerCase();

  let rows = [];
  if (lower.endsWith('.xlsx')) {
    const buf = await file.arrayBuffer();
    const files = await extractZipFiles(buf);
    const shared = parseSharedStringsXml(files.get('xl/sharedStrings.xml') || '');
    const sheetNames = Array.from(files.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    if (!sheetNames.length) {
      throw new Error('No se encontraron hojas de cálculo dentro del archivo .xlsx.');
    }
    // Escoger la primera hoja con contenido tabular válido
    for (const sn of sheetNames) {
      const parsed = parseWorksheetRows(files.get(sn), shared);
      if (parsed.length >= 2) {
        rows = parsed;
        break;
      }
    }
  } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    const text = await file.text();
    rows = parseDelimitedText(text);
  } else {
    throw new Error('Formato no soportado. Usa un archivo Excel (.xlsx) o CSV (.csv).');
  }

  if (rows.length < 2) {
    throw new Error('La planilla debe incluir una fila de encabezados y al menos una reunión.');
  }

  // Buscar la fila de encabezados (primeras 5 filas donde aparezca "Fecha")
  let headerIdx = 0;
  for (let i = 0; i < Math.min(5, rows.length); i += 1) {
    if (rows[i].some((c) => normHeader(c) === 'fecha' || normHeader(c).startsWith('fecha '))) {
      headerIdx = i;
      break;
    }
  }

  const headerRow = rows[headerIdx];
  const { cols, interpreteCols, assignCols } = classifyColumns(headerRow);
  if (cols.fecha === undefined) {
    throw new Error('No se encontró la columna "Fecha" en la planilla. Puedes descargar la plantilla Excel de referencia.');
  }

  const reuniones = [];
  const warnings = [];

  for (let rIdx = headerIdx + 1; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx];
    const cell = (idx) => (idx !== undefined && idx < row.length ? String(row[idx] ?? '').trim() : '');
    const rawFecha = cell(cols.fecha);
    if (!rawFecha) continue;
    const fecha = parseExcelDate(rawFecha);
    if (!fecha) {
      warnings.push(`Fila ${rIdx + 1}: fecha no reconocida ("${rawFecha}"), omitida.`);
      continue;
    }

    const tipo_reunion = inferTipoReunion(cell(cols.tipo), fecha);
    const hora = parseExcelTime(cell(cols.hora), tipo_reunion);
    const modalidad = inferModalidad(cell(cols.modalidad));
    const lugar = cell(cols.lugar) || 'Salón del Reino Los Notros';

    const oradorRaw = cell(cols.discurso_orador);
    const discurso_tipo = tipo_reunion === 'entre_semana' ? '' : inferDiscursoTipo(cell(cols.discurso_tipo), oradorRaw);
    const oradorLinked =
      tipo_reunion === 'entre_semana'
        ? { nombre: '', usuario_id: null }
        : linkUserName(oradorRaw, { brothersOnly: true });

    const videoRaw = cell(cols.video) || cell(cols.audio_zoom);
    const videoLinked = linkUserName(videoRaw, { brothersOnly: false });
    const acomLinked = linkUserName(cell(cols.acomodador), { brothersOnly: true });

    const interpretes = [];
    if (modalidad !== 'completa_senas') {
      if (cols.interpretes_multi !== undefined) {
        interpretes.push(...parseRolePairs(cell(cols.interpretes_multi), 'Intérprete', { smartBrotherFilter: false }));
      }
      for (const ic of interpreteCols) {
        const val = cell(ic.idx);
        if (!val) continue;
        const linked = linkUserName(val, { brothersOnly: false });
        interpretes.push({ parte: ic.label, persona: linked.nombre, usuario_id: linked.usuario_id });
      }
    }

    const asignaciones = [];
    if (cols.asignaciones_multi !== undefined) {
      asignaciones.push(...parseRolePairs(cell(cols.asignaciones_multi), 'Asignación', { smartBrotherFilter: true }));
    }
    for (const ac of assignCols) {
      const val = cell(ac.idx);
      if (!val) continue;
      const linked = linkUserName(val, { brothersOnly: ac.brotherOnly });
      asignaciones.push({ parte: ac.label, persona: linked.nombre, usuario_id: linked.usuario_id });
    }

    const rawEst = normHeader(cell(cols.estado));
    const estado = rawEst.includes('realizada') ? 'realizada' : rawEst.includes('cancel') ? 'cancelada' : 'programada';

    reuniones.push({
      fecha,
      hora,
      tipo_reunion,
      modalidad,
      modalidad_detalle: '',
      lugar,
      zoom_url: cell(cols.zoom_url),
      zoom_id: cell(cols.zoom_id),
      zoom_clave: cell(cols.zoom_clave),
      discurso_tipo,
      discurso_orador: oradorLinked.nombre,
      discurso_orador_usuario_id: oradorLinked.usuario_id,
      discurso_titulo: tipo_reunion === 'entre_semana' ? '' : cell(cols.discurso_titulo),
      interpretes,
      equipo_tecnico: {
        video: videoLinked.nombre,
        video_usuario_id: videoLinked.usuario_id,
        audio_zoom: '',
        audio_zoom_usuario_id: null,
        acomodador: acomLinked.nombre,
        acomodador_usuario_id: acomLinked.usuario_id,
      },
      asignaciones,
      notas: cell(cols.notas),
      estado,
    });
  }

  if (!reuniones.length) {
    throw new Error('No se pudo leer ninguna reunión válida desde la planilla.');
  }

  return {
    archivo: name,
    reuniones,
    warnings,
  };
}

export function downloadReunionesExcelTemplate() {
  const headers = [
    'Fecha',
    'Hora',
    'Tipo',
    'Modalidad',
    'Lugar',
    'Tipo discurso',
    'Discursante',
    'Tema',
    'Intérprete Discurso',
    'Intérprete Atalaya',
    'Comentarios',
    'Presidente',
    'Oración final',
    'Asignaciones',
    'Video / Zoom',
    'Acomodador',
    'Zoom ID',
    'Zoom Clave',
    'Notas',
  ];
  const sampleRows = [
    [
      '2026-12-20',
      '10:00',
      'Fin de semana',
      'Interpretada · Los Notros',
      'Salón del Reino Los Notros',
      'Local',
      'Fabián Martínez',
      'Ejemplo de discurso',
      'Juan Barría',
      'Gladys Care',
      'Ana Gordillo',
      'Juan Barría',
      '',
      '',
      'Franco Luna',
      '',
      '',
      '',
      'Fila de ejemplo (puedes editar o borrar)',
    ],
    [
      '2026-12-23',
      '19:30',
      'Entre semana',
      '100% en Señas',
      'Salón del Reino Los Notros',
      '',
      '',
      '',
      '',
      '',
      '',
      'Fabián Martínez',
      'Juan Barría',
      'Tesoros: Fabián Martínez; Perlas: Juan Barría',
      'Franco Luna',
      '',
      '',
      '',
      'Ejemplo 100% en señas',
    ],
  ];

  const blob = buildXlsxBlob([
    {
      name: 'Reuniones',
      headers,
      rows: sampleRows,
    },
  ]);

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'plantilla_reuniones_senas_osorno.xlsx';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
