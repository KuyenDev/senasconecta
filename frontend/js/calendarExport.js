/**
 * Exportación de salidas de predicación y reuniones al calendario personal:
 * - Google Calendar (enlace directo con zona horaria America/Santiago).
 * - Archivo estándar RFC 5545 (.ics) compatible con Apple Calendar (iPhone/iPad/Mac),
 *   Samsung Calendar, Outlook, Thunderbird y calendarios de Linux, con recordatorio 30 min antes.
 */

import { closeModal, openModal, showToast } from './components.js';
import { icon } from './icons.js';
import { el, formatDate } from './utils.js';

const CHILE_TZ = 'America/Santiago';

function parseDateTimeParts(isoDate, timeStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || '').trim());
  if (!dm) return null;
  const year = Number(dm[1]);
  const month = Number(dm[2]);
  const day = Number(dm[3]);
  const hm = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || '').trim());
  const hour = hm ? Math.min(23, Math.max(0, Number(hm[1]))) : 10;
  const minute = hm ? Math.min(59, Math.max(0, Number(hm[2]))) : 0;
  return { year, month, day, hour, minute };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalStamp(dt) {
  return (
    `${dt.getFullYear()}${pad2(dt.getMonth() + 1)}${pad2(dt.getDate())}` +
    `T${pad2(dt.getHours())}${pad2(dt.getMinutes())}00`
  );
}

function formatUtcStamp(dt) {
  return (
    `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}` +
    `T${pad2(dt.getUTCHours())}${pad2(dt.getUTCMinutes())}${pad2(dt.getUTCSeconds())}Z`
  );
}

function buildRangeStamps(isoDate, timeStr, durationMinutes = 120) {
  const p = parseDateTimeParts(isoDate, timeStr);
  if (!p) return null;
  const start = new Date(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
  const end = new Date(start.getTime() + Math.max(30, durationMinutes) * 60 * 1000);
  return {
    startStamp: formatLocalStamp(start),
    endStamp: formatLocalStamp(end),
    startTimeLabel: `${pad2(start.getHours())}:${pad2(start.getMinutes())}`,
    endTimeLabel: `${pad2(end.getHours())}:${pad2(end.getMinutes())}`,
  };
}

function escapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function foldIcsLine(line) {
  const maxLen = 74;
  if (line.length <= maxLen) return line;
  const out = [];
  let rest = line;
  while (rest.length > maxLen) {
    out.push(rest.slice(0, maxLen));
    rest = ` ${rest.slice(maxLen)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

function slugFilePart(value) {
  return String(value || 'evento')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'evento';
}

export function buildSalidaCalendarEvent(salida) {
  if (!salida?.fecha) return null;
  const range = buildRangeStamps(salida.fecha, salida.hora || '16:00', 120);
  if (!range) return null;

  const isZoom = salida.tipo === 'zoom_cartas';
  const isDatos = salida.tipo === 'datos_sordos';
  const modeLabel = isZoom
    ? 'Cartas y llamadas por Zoom'
    : isDatos
      ? 'Datos sordos (visitas)'
      : 'Censo en auto (territorio)';

  const title = isZoom
    ? 'Predicación Zoom — Señas Osorno'
    : isDatos
      ? 'Predicación (Datos sordos) — Señas Osorno'
      : salida.territorio?.nombre
        ? `Predicación · ${salida.territorio.nombre} — Señas Osorno`
        : 'Predicación — Señas Osorno';

  const punto = String(salida.punto_encuentro || '').trim();
  const location = isZoom
    ? salida.punto_mapa_url || punto || 'Zoom'
    : punto && !/^\s*(por definir|sin definir|pendiente)\s*$/i.test(punto)
      ? punto
      : 'Por definir (Osorno)';

  const lines = [`Modalidad: ${modeLabel}`];
  if (salida.encargado) lines.push(`Encargado: ${salida.encargado}`);
  if (!isZoom && !isDatos) {
    if (salida.territorio?.nombre) {
      lines.push(
        `Territorio: ${salida.territorio.nombre}${salida.congregacion_nombre ? ` (${salida.congregacion_nombre})` : ''}`
      );
    } else if (salida.congregacion_nombre) {
      lines.push(`Congregación: ${salida.congregacion_nombre} (territorio por definir)`);
    }
  } else if (isDatos) {
    const count = (salida.personas_visitar || []).length || (salida.personas_ids || []).length;
    lines.push(
      count > 0
        ? `Lista de sordos: ${count} persona(s) — revisa los detalles en senasosorno.cl`
        : 'Lista de sordos por definir'
    );
  }
  if (salida.punto_mapa_url) {
    lines.push(`${isZoom ? 'Enlace Zoom' : 'Ubicación Maps'}: ${salida.punto_mapa_url}`);
  }
  if (salida.notas) lines.push(`Notas: ${salida.notas}`);
  lines.push('Más detalles: https://senasosorno.cl/#predicacion');

  return {
    uid: `${salida.id || `sal-${salida.fecha}`}@senasosorno.cl`,
    title,
    fecha: salida.fecha,
    startStamp: range.startStamp,
    endStamp: range.endStamp,
    timeWindowLabel: `${range.startTimeLabel} – ${range.endTimeLabel}`,
    location,
    description: lines.join('\n'),
    url: salida.punto_mapa_url || 'https://senasosorno.cl/#predicacion',
    filename: `predicacion-${salida.fecha}-${slugFilePart(salida.territorio?.nombre || salida.tipo || 'salida')}.ics`,
  };
}

export function buildReunionCalendarEvent(reunion, orderedAssignments = []) {
  if (!reunion?.fecha) return null;
  const range = buildRangeStamps(reunion.fecha, reunion.hora || '16:00', 105);
  if (!range) return null;

  const tipoLabel =
    reunion.tipo_reunion === 'entre_semana'
      ? 'Reunión entre semana'
      : reunion.tipo_reunion === 'especial'
        ? 'Reunión especial'
        : 'Reunión fin de semana';

  const modLabel =
    reunion.modalidad === 'completa_senas'
      ? '100% en Señas'
      : reunion.modalidad === 'interpretada_los_notros'
        ? 'Interpretada (Los Notros)'
        : reunion.modalidad_detalle || 'Otra modalidad';

  const title = `${tipoLabel} — Señas Osorno`;
  const location = reunion.lugar || (reunion.zoom_url ? 'Zoom' : 'Salón del Reino');

  const lines = [`Modalidad: ${modLabel}`];
  if (reunion.modalidad_detalle && reunion.modalidad !== 'otra') {
    lines.push(`Detalle: ${reunion.modalidad_detalle}`);
  }
  if (reunion.lugar) lines.push(`Lugar: ${reunion.lugar}`);
  if (reunion.discurso_tipo) {
    const discMap = { video_grabado: 'Video grabado', invitado: 'Discursante invitado', local: 'Discursante local' };
    const extra = [reunion.discurso_orador, reunion.discurso_titulo].filter(Boolean).join(' — ');
    lines.push(`Discurso: ${discMap[reunion.discurso_tipo] || reunion.discurso_tipo}${extra ? ` (${extra})` : ''}`);
  }
  if (reunion.zoom_url) lines.push(`Zoom: ${reunion.zoom_url}`);
  if (reunion.zoom_id) {
    lines.push(`ID Zoom: ${reunion.zoom_id}${reunion.zoom_clave ? ` · Clave: ${reunion.zoom_clave}` : ''}`);
  }

  if (Array.isArray(orderedAssignments) && orderedAssignments.length) {
    lines.push('');
    lines.push('Asignaciones:');
    for (const item of orderedAssignments) {
      const who = [item.persona, item.ayudante].filter(Boolean).join(' y ') || 'Por definir';
      lines.push(`- ${item.label}: ${who}`);
    }
  } else {
    const rawAssigns = [
      ...(reunion.asignaciones || []).map((a) => `${a.parte || 'Asignación'}: ${[a.persona, a.ayudante].filter(Boolean).join(' y ') || 'Por definir'}`),
      ...(reunion.interpretes || []).map((i) => `Intérprete · ${i.parte || 'Parte'}: ${i.persona || 'Por definir'}`),
    ];
    const vz = reunion.equipo_tecnico?.video || reunion.equipo_tecnico?.audio_zoom || '';
    if (vz) rawAssigns.push(`Video / Zoom: ${vz}`);
    if (rawAssigns.length) {
      lines.push('');
      lines.push('Asignaciones:');
      for (const row of rawAssigns) lines.push(`- ${row}`);
    }
  }

  if (reunion.notas) {
    lines.push('');
    lines.push(`Notas: ${reunion.notas}`);
  }
  lines.push('Programa completo: https://senasosorno.cl/#predicacion');

  return {
    uid: `${reunion.id || `reu-${reunion.fecha}`}@senasosorno.cl`,
    title,
    fecha: reunion.fecha,
    startStamp: range.startStamp,
    endStamp: range.endStamp,
    timeWindowLabel: `${range.startTimeLabel} – ${range.endTimeLabel}`,
    location,
    description: lines.join('\n'),
    url: reunion.zoom_url || 'https://senasosorno.cl/#predicacion',
    filename: `reunion-${reunion.fecha}-${slugFilePart(reunion.tipo_reunion || 'reunion')}.ics`,
  };
}

export function buildEventoCalendarEvent(evento) {
  if (!evento?.fecha) return null;
  const startParts = parseDateTimeParts(evento.fecha, evento.hora || '09:30');
  if (!startParts) return null;

  const endDateIso =
    evento.fecha_fin && /^\d{4}-\d{2}-\d{2}$/.test(evento.fecha_fin) && evento.fecha_fin >= evento.fecha
      ? evento.fecha_fin
      : evento.fecha;
  const startDt = new Date(startParts.year, startParts.month - 1, startParts.day, startParts.hour, startParts.minute, 0);

  let endDt;
  if (evento.hora_fin && /^\d{1,2}:\d{2}/.test(evento.hora_fin)) {
    const endParts = parseDateTimeParts(endDateIso, evento.hora_fin);
    endDt = new Date(endParts.year, endParts.month - 1, endParts.day, endParts.hour, endParts.minute, 0);
    if (endDt.getTime() <= startDt.getTime()) {
      endDt = new Date(startDt.getTime() + 120 * 60 * 1000);
    }
  } else if (endDateIso !== evento.fecha) {
    const endParts = parseDateTimeParts(endDateIso, evento.tipo === 'asamblea' ? '16:30' : '18:00');
    endDt = new Date(endParts.year, endParts.month - 1, endParts.day, endParts.hour, endParts.minute, 0);
  } else {
    const defaultMins = evento.tipo === 'asamblea' ? 390 : evento.tipo === 'broadcasting' ? 90 : 120;
    endDt = new Date(startDt.getTime() + defaultMins * 60 * 1000);
  }

  const tipoLabels = {
    asamblea: 'Asamblea',
    broadcasting: 'Broadcasting',
    conmemoracion: 'Conmemoración',
    reunion_especial: 'Reunión especial',
    convivencia: 'Actividad del grupo',
    otro: 'Evento especial',
  };
  const tipoLabel = tipoLabels[evento.tipo] || 'Evento especial';
  const titleBase =
    evento.tipo === 'asamblea' && evento.nombre_asamblea
      ? `Asamblea: ${evento.nombre_asamblea}`
      : evento.titulo || tipoLabel;
  const title = `${titleBase} — Señas Osorno`;

  const locationParts = [];
  if (evento.anfitrion_nombre) locationParts.push(`Casa de ${evento.anfitrion_nombre}`);
  if (evento.lugar) locationParts.push(evento.lugar);
  if (evento.direccion) locationParts.push(evento.direccion);
  const location = locationParts.join(' · ') || (evento.enlace_zoom ? 'Zoom' : 'Osorno');

  const lines = [`Tipo: ${tipoLabel}`];
  if (evento.tipo === 'asamblea' && evento.nombre_asamblea) {
    lines.push(`Nombre de la asamblea: ${evento.nombre_asamblea}`);
  }
  if (evento.fecha_fin && evento.fecha_fin !== evento.fecha) {
    lines.push(`Fechas: ${formatDate(evento.fecha)} al ${formatDate(evento.fecha_fin)}`);
  }
  if (evento.anfitrion_nombre) lines.push(`Casa de / Anfitrión: ${evento.anfitrion_nombre}`);
  if (evento.lugar) lines.push(`Lugar: ${evento.lugar}`);
  if (evento.direccion) lines.push(`Dirección: ${evento.direccion}`);
  if (evento.encargado) lines.push(`Organiza: ${evento.encargado}`);
  if (evento.mapa_url) lines.push(`Mapa: ${evento.mapa_url}`);
  if (evento.enlace_zoom) lines.push(`Zoom: ${evento.enlace_zoom}`);
  if (evento.notas) {
    lines.push('');
    lines.push(`Notas: ${evento.notas}`);
  }
  lines.push('Más detalles: https://senasosorno.cl/#predicacion?section=eventos');

  const startLabel = `${pad2(startDt.getHours())}:${pad2(startDt.getMinutes())}`;
  const endLabel = `${pad2(endDt.getHours())}:${pad2(endDt.getMinutes())}`;

  return {
    uid: `${evento.id || `evt-${evento.fecha}`}@senasosorno.cl`,
    title,
    fecha: evento.fecha,
    startStamp: formatLocalStamp(startDt),
    endStamp: formatLocalStamp(endDt),
    timeWindowLabel:
      endDateIso !== evento.fecha
        ? `${startLabel} (hasta ${formatDate(endDateIso)} ${endLabel})`
        : `${startLabel} – ${endLabel}`,
    location,
    description: lines.join('\n'),
    url: evento.enlace_zoom || evento.mapa_url || 'https://senasosorno.cl/#predicacion?section=eventos',
    filename: `evento-${evento.fecha}-${slugFilePart(evento.titulo || evento.tipo || 'especial')}.ics`,
  };
}

export function buildGoogleCalendarUrl(event) {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${event.startStamp}/${event.endStamp}`,
    ctz: CHILE_TZ,
    details: event.description,
    location: event.location,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function buildIcsContent(event) {
  const dtStamp = formatUtcStamp(new Date());
  const rawLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Senas Osorno//Programas//ES',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(event.uid)}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${event.startStamp}`,
    `DTEND:${event.endStamp}`,
    `SUMMARY:${escapeIcsText(event.title)}`,
    `LOCATION:${escapeIcsText(event.location)}`,
    `DESCRIPTION:${escapeIcsText(event.description)}`,
    event.url ? `URL:${event.url}` : null,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(event.title)}`,
    'TRIGGER:-PT30M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);

  return `${rawLines.map(foldIcsLine).join('\r\n')}\r\n`;
}

export function downloadCalendarIcs(event) {
  const ics = buildIcsContent(event);
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = event.filename || 'evento-senas-osorno.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function openAddToCalendarModal(event) {
  if (!event) {
    showToast('Esta actividad aún no tiene una fecha válida para agendar.', 'warning');
    return;
  }

  const gcalUrl = buildGoogleCalendarUrl(event);

  openModal({
    title: 'Añadir al calendario',
    size: 'sm',
    body: el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      el(
        'div',
        { className: 'detail-note-callout', style: { margin: 0, gap: '4px' } },
        el('strong', { text: event.title }),
        el('span', {
          className: 'field-hint',
          style: { margin: 0 },
          text: `${formatDate(event.fecha)} · ${event.timeWindowLabel}`,
        }),
        event.location
          ? el('span', {
              className: 'field-hint',
              style: { margin: 0 },
              text: event.location,
            })
          : null
      ),
      el(
        'div',
        { style: { display: 'grid', gap: '8px' } },
        el(
          'a',
          {
            href: gcalUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'btn btn-primary',
            style: { justifyContent: 'center' },
            onClick: () => {
              closeModal();
              showToast('Abriendo Google Calendar…', 'info');
            },
          },
          icon('calendarPlus', { size: 17 }),
          el('span', { text: 'Google Calendar' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary',
            style: { justifyContent: 'center' },
            onClick: () => {
              downloadCalendarIcs(event);
              closeModal();
              showToast('Archivo de calendario (.ics) descargado. Ábrelo para guardarlo con recordatorio.', 'success');
            },
          },
          icon('download', { size: 16 }),
          el('span', { text: 'Apple / Samsung / Outlook (.ics)' })
        )
      ),
      el('p', {
        className: 'field-hint',
        style: { margin: 0 },
        text: 'El archivo .ics incluye aviso automático 30 minutos antes.',
      })
    ),
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cerrar', onClick: closeModal }),
    ],
  });
}
