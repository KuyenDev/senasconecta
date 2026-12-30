/**
 * Sección de Eventos Especiales dentro de Programas (Señas Osorno):
 * - Asambleas (con nombre/lema de la asamblea y soporte de varios días),
 *   Broadcasting (en casa de un hermano o por Zoom), Conmemoración,
 *   Reuniones especiales y Actividades del grupo.
 * - Tarjetas visuales minimalistas con dirección, casa/anfitrión (con avatar),
 *   enlaces a Google Maps / Waze / Zoom y exportación al calendario (.ics / Google Calendar).
 * - Los eventos pasados se marcan automáticamente como realizados al pasar su fecha.
 */

import {
  formatEasyTimeLabel,
  getUiMode,
  renderVisualSceneSvg,
  renderVisualScheduleStrip,
  renderVisualStatusIcon,
} from '../accessibility.js';
import { refreshReferenceData, syncRemoteDataFromCloud } from '../api.js';
import { buildEventoCalendarEvent, openAddToCalendarModal } from '../calendarExport.js';
import { isCloudBackendEnabled, submitProposal } from '../cloudApi.js';
import { closeModal, openModal, renderEmptyState, showToast } from '../components.js';
import { createEvento, deleteEvento, updateEvento } from '../dataStore.js';
import { icon } from '../icons.js';
import { state } from '../state.js';
import {
  canCurrentUserManageAnuncios,
  canCurrentUserManagePredicacion,
  canCurrentUserManageReuniones,
  createUserPicker,
  renderUserChip,
} from '../userDirectory.js';
import { clearNode, el, formatDate, todayIsoDate } from '../utils.js';

let adminModalsPromise = null;
function loadAdminModals() {
  if (!adminModalsPromise) {
    adminModalsPromise = import('../adminModals.js').catch((err) => {
      adminModalsPromise = null;
      throw err;
    });
  }
  return adminModalsPromise;
}

const WEEKDAYS_ES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export const EVENTO_TIPO_META = {
  asamblea: {
    label: 'Asamblea',
    shortLabel: 'Asamblea',
    iconName: 'sparkles',
    badgeClass: 'badge-info',
    toneClass: 'evt-tone-asamblea',
    defaultTime: '09:30',
    titlePlaceholder: 'Ej. Asamblea Regional / Asamblea de Circuito',
  },
  broadcasting: {
    label: 'Broadcasting',
    shortLabel: 'Broadcasting',
    iconName: 'tv',
    badgeClass: 'badge-success',
    toneClass: 'evt-tone-broadcasting',
    defaultTime: '19:00',
    titlePlaceholder: 'Ej. Broadcasting de enero',
  },
  conmemoracion: {
    label: 'Conmemoración',
    shortLabel: 'Conmemoración',
    iconName: 'bookmark',
    badgeClass: 'badge-warning',
    toneClass: 'evt-tone-conmemoracion',
    defaultTime: '19:30',
    titlePlaceholder: 'Ej. Conmemoración de la muerte de Cristo',
  },
  reunion_especial: {
    label: 'Reunión especial',
    shortLabel: 'Especial',
    iconName: 'calendar',
    badgeClass: 'badge-info',
    toneClass: 'evt-tone-especial',
    defaultTime: '16:00',
    titlePlaceholder: 'Ej. Visita del superintendente / Reunión con otros grupos',
  },
  convivencia: {
    label: 'Actividad del grupo',
    shortLabel: 'Actividad',
    iconName: 'users',
    badgeClass: 'badge-success',
    toneClass: 'evt-tone-actividad',
    defaultTime: '16:00',
    titlePlaceholder: 'Ej. Convivencia / Paseo del grupo',
  },
  otro: {
    label: 'Otro evento',
    shortLabel: 'Evento',
    iconName: 'flag',
    badgeClass: 'badge-neutral',
    toneClass: 'evt-tone-otro',
    defaultTime: '16:00',
    titlePlaceholder: 'Ej. Reunión informativa o actividad especial',
  },
};

const EVENTO_STATUS_META = {
  programado: { label: 'Programado', badgeClass: 'badge-info', iconName: 'calendar' },
  realizado: { label: 'Realizado', badgeClass: 'badge-success', iconName: 'checkCircle' },
  cancelado: { label: 'Cancelado', badgeClass: 'badge-neutral', iconName: 'clock' },
};

const MODALIDAD_META = {
  presencial: { label: 'Presencial', iconName: 'pin' },
  zoom: { label: 'Zoom', iconName: 'video' },
  hibrido: { label: 'Presencial + Zoom', iconName: 'video' },
};

function parseIsoParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').slice(0, 10));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatEventoDateRange(ev) {
  const d1 = parseIsoParts(ev?.fecha);
  if (!d1) return formatDate(ev?.fecha);
  const startTxt = `${WEEKDAYS_ES[d1.getDay()]} ${d1.getDate()} de ${MONTHS_ES[d1.getMonth()]}`;
  const d2 = ev?.fecha_fin && ev.fecha_fin !== ev.fecha ? parseIsoParts(ev.fecha_fin) : null;
  if (!d2) return startTxt;
  if (d1.getMonth() === d2.getMonth()) {
    return `${WEEKDAYS_ES[d1.getDay()]} ${d1.getDate()} al ${WEEKDAYS_ES[d2.getDay()]} ${d2.getDate()} de ${MONTHS_ES[d2.getMonth()]}`;
  }
  return `${d1.getDate()} de ${MONTHS_ES[d1.getMonth()]} al ${d2.getDate()} de ${MONTHS_ES[d2.getMonth()]}`;
}

function formatEventoTimeRange(ev) {
  const h1 = String(ev?.hora || '').trim();
  const h2 = String(ev?.hora_fin || '').trim();
  if (!h1) return '';
  return h2 ? `${h1} – ${h2}` : h1;
}

function buildEventoMapsUrl(ev) {
  if (ev?.mapa_url) return ev.mapa_url;
  const query = [ev?.direccion, ev?.lugar].map((s) => String(s || '').trim()).filter(Boolean).join(', ');
  if (!query) return '';
  const hasCity = /osorno|puerto montt|valdivia|chile|rio negro|río negro|san pablo|frutillar/i.test(query);
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(hasCity ? query : `${query}, Osorno, Chile`)}`;
}

function buildEventoWazeUrl(ev) {
  const query = String(ev?.direccion || ev?.lugar || '').trim();
  if (!query) return '';
  const hasCity = /osorno|puerto montt|valdivia|chile|rio negro|río negro|san pablo|frutillar/i.test(query);
  return `https://waze.com/ul?q=${encodeURIComponent(hasCity ? query : `${query}, Osorno, Chile`)}&navigate=yes`;
}

function createChoiceChips(options, initialValue, onChange) {
  let current = initialValue;
  const wrap = el('div', { className: 'choice-chips', role: 'radiogroup' });
  const buttons = [];
  function applySelection(nextVal, notify = true) {
    current = nextVal;
    for (const b of buttons) {
      const active = b.val === current;
      b.node.classList.toggle('is-active', active);
      b.node.setAttribute('aria-checked', String(active));
    }
    if (notify && onChange) onChange(current);
  }
  for (const opt of options) {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `choice-chip ${opt.value === current ? 'is-active' : ''}`.trim(),
        role: 'radio',
        ariaChecked: String(opt.value === current),
        onClick: () => applySelection(opt.value, true),
      },
      opt.iconName ? icon(opt.iconName, { size: 14 }) : null,
      el('span', { text: opt.label })
    );
    buttons.push({ val: opt.value, node: btn });
    wrap.appendChild(btn);
  }
  return { node: wrap, getValue: () => current, setValue: (v, notify = true) => applySelection(v, notify) };
}

function createEventoStatusChip(estado) {
  const meta = EVENTO_STATUS_META[estado] || EVENTO_STATUS_META.programado;
  return el(
    'span',
    { className: `status-chip ${meta.badgeClass}` },
    icon(meta.iconName, { size: 12 }),
    el('span', { text: meta.label })
  );
}

function createEventoTipoChip(tipo) {
  const meta = EVENTO_TIPO_META[tipo] || EVENTO_TIPO_META.otro;
  return el(
    'span',
    { className: `status-chip ${meta.badgeClass} evt-type-chip ${meta.toneClass}` },
    icon(meta.iconName, { size: 12 }),
    el('span', { text: meta.label })
  );
}

function canProposeEventos() {
  if (!isCloudBackendEnabled()) return false;
  return Boolean(
    canCurrentUserManageReuniones() ||
      canCurrentUserManagePredicacion() ||
      canCurrentUserManageAnuncios()
  );
}

export function renderEventosSection(
  container,
  { eventosData, isAdmin, activeSubTab = 'proximos', onSubTabChange, onMutated }
) {
  clearNode(container);

  const canManage = Boolean(isAdmin || canProposeEventos());
  const requiresApproval = Boolean(!isAdmin && canManage);
  const uiMode = getUiMode();
  const isVisualMode = uiMode === 'easy' || uiMode === 'visual';
  const pureVisual = uiMode === 'visual';

  const programados = eventosData?.programados || [];
  const historial = eventosData?.historial || [];
  const proximo = eventosData?.proximo || null;

  // ==========================================================================
  // Modal: Crear / Editar evento especial
  // ==========================================================================
  function openEventoFormModal(existing = null) {
    const isEdit = Boolean(existing);
    const errBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const initialTipo = existing?.tipo || 'asamblea';
    const initialMod = existing?.modalidad || 'presencial';

    const inTitulo = el('input', {
      id: 'evt-titulo',
      type: 'text',
      className: 'input',
      value: existing?.titulo || '',
      placeholder: (EVENTO_TIPO_META[initialTipo] || EVENTO_TIPO_META.otro).titlePlaceholder,
      maxlength: '180',
    });

    const inNombreAsamblea = el('input', {
      id: 'evt-nombre-asamblea',
      type: 'text',
      className: 'input',
      value: existing?.nombre_asamblea || '',
      placeholder: 'Ej. «Adoren con espíritu y verdad» / ¡Buenas noticias!',
      maxlength: '180',
    });
    const asambleaFieldWrap = el(
      'div',
      { className: 'field evt-asamblea-field' },
      el('label', { className: 'field-label', for: 'evt-nombre-asamblea', text: 'Nombre o lema de la asamblea' }),
      inNombreAsamblea
    );

    const inFecha = el('input', {
      id: 'evt-fecha',
      type: 'date',
      className: 'input',
      value: existing?.fecha || todayIsoDate(),
      required: true,
    });
    const inFechaFin = el('input', {
      id: 'evt-fecha-fin',
      type: 'date',
      className: 'input',
      value: existing?.fecha_fin || '',
    });
    const inHora = el('input', {
      id: 'evt-hora',
      type: 'time',
      className: 'input',
      value: existing?.hora || (EVENTO_TIPO_META[initialTipo]?.defaultTime || '09:30'),
    });
    const inHoraFin = el('input', {
      id: 'evt-hora-fin',
      type: 'time',
      className: 'input',
      value: existing?.hora_fin || '',
    });

    const anfitrionPicker = createUserPicker({
      id: 'evt-anfitrion',
      initialUsuarioId: existing?.anfitrion_usuario_id || null,
      initialName: existing?.anfitrion_nombre || '',
      allowCustom: true,
      groupByGender: true,
      emptyLabel: 'Sin anfitrión (ej. Salón)',
      placeholder: 'Ej. Familia Cares / Casa de Gladys…',
    });

    const inLugar = el('input', {
      id: 'evt-lugar',
      type: 'text',
      className: 'input',
      value: existing?.lugar || '',
      placeholder: 'Ej. Salón de Asambleas, Salón Los Notros, Casa de…',
      maxlength: '180',
    });

    const inDireccion = el('input', {
      id: 'evt-direccion',
      type: 'text',
      className: 'input',
      value: existing?.direccion || '',
      placeholder: 'Ej. Av. Zenteno 1234, Rahue Alto, Osorno',
      maxlength: '260',
    });

    const inMapaUrl = el('input', {
      id: 'evt-mapa-url',
      type: 'url',
      className: 'input',
      value: existing?.mapa_url || '',
      placeholder: 'https://maps.app.goo.gl/… (opcional)',
    });

    const inZoomUrl = el('input', {
      id: 'evt-zoom-url',
      type: 'url',
      className: 'input',
      value: existing?.enlace_zoom || '',
      placeholder: 'https://zoom.us/j/… (opcional)',
    });

    const encargadoPicker = createUserPicker({
      id: 'evt-encargado',
      initialUsuarioId: existing?.encargado_usuario_id || null,
      initialName: existing?.encargado || '',
      allowCustom: true,
      groupByGender: true,
      emptyLabel: 'Sin encargado',
      placeholder: 'Nombre del hermano encargado…',
    });

    const inNotas = el('textarea', {
      id: 'evt-notas',
      className: 'textarea',
      rows: 3,
      value: existing?.notas || '',
      placeholder: 'Indicaciones: qué llevar, horario de almuerzo, interpretación LSCh, estacionamiento…',
      maxlength: '1200',
    });

    const selEstado = el(
      'select',
      { id: 'evt-estado', className: 'select' },
      el('option', { value: 'programado', text: 'Programado' }),
      el('option', { value: 'realizado', text: 'Realizado' }),
      el('option', { value: 'cancelado', text: 'Cancelado' })
    );
    selEstado.value = existing?.estado || 'programado';

    const locationGroupWrap = el(
      'div',
      { className: 'evt-location-fields' },
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label', for: 'evt-anfitrion', text: 'Casa de / Anfitrión (opcional)' }),
        anfitrionPicker.node
      ),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-lugar', text: 'Lugar o salón' }), inLugar),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-direccion', text: 'Dirección' }), inDireccion)
      ),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-mapa-url', text: 'Enlace Google Maps (opcional)' }), inMapaUrl)
    );

    const zoomFieldWrap = el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label', for: 'evt-zoom-url', text: 'Enlace Zoom / transmisión (opcional)' }),
      inZoomUrl
    );

    const fechaFinWrap = el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label', for: 'evt-fecha-fin', text: 'Hasta (opcional · varios días)' }),
      inFechaFin
    );

    const syncContextualFields = (tipoVal, modVal, { updateDefaultTime = false } = {}) => {
      const meta = EVENTO_TIPO_META[tipoVal] || EVENTO_TIPO_META.otro;
      inTitulo.placeholder = meta.titlePlaceholder;
      asambleaFieldWrap.classList.toggle('hidden', tipoVal !== 'asamblea');
      locationGroupWrap.classList.toggle('hidden', modVal === 'zoom');
      zoomFieldWrap.classList.toggle('hidden', modVal === 'presencial');
      if (updateDefaultTime && !isEdit) {
        inHora.value = meta.defaultTime || '16:00';
      }
    };

    const tipoChips = createChoiceChips(
      [
        { value: 'asamblea', label: 'Asamblea', iconName: 'sparkles' },
        { value: 'broadcasting', label: 'Broadcasting', iconName: 'tv' },
        { value: 'conmemoracion', label: 'Conmemoración', iconName: 'bookmark' },
        { value: 'reunion_especial', label: 'Reunión especial', iconName: 'calendar' },
        { value: 'convivencia', label: 'Actividad', iconName: 'users' },
        { value: 'otro', label: 'Otro', iconName: 'flag' },
      ],
      initialTipo,
      (nextTipo) => syncContextualFields(nextTipo, modChips.getValue(), { updateDefaultTime: true })
    );

    const modChips = createChoiceChips(
      [
        { value: 'presencial', label: 'Presencial', iconName: 'pin' },
        { value: 'zoom', label: 'Zoom', iconName: 'video' },
        { value: 'hibrido', label: 'Presencial + Zoom', iconName: 'video' },
      ],
      initialMod,
      (nextMod) => syncContextualFields(tipoChips.getValue(), nextMod)
    );

    syncContextualFields(initialTipo, initialMod);

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: requiresApproval
        ? 'Enviar para confirmación'
        : isEdit
          ? 'Guardar cambios'
          : 'Programar evento',
      onClick: async () => {
        errBox.classList.add('hidden');
        const tipo = tipoChips.getValue();
        const modalidad = modChips.getValue();
        const fecha = inFecha.value;
        const fecha_fin = inFechaFin.value;
        if (!fecha) {
          errBox.textContent = 'Selecciona la fecha del evento.';
          errBox.classList.remove('hidden');
          return;
        }
        if (fecha_fin && fecha_fin < fecha) {
          errBox.textContent = 'La fecha de término no puede ser anterior a la fecha de inicio.';
          errBox.classList.remove('hidden');
          return;
        }

        const anf = anfitrionPicker.getValue();
        const enc = encargadoPicker.getValue();
        const nombreAsamblea = tipo === 'asamblea' ? inNombreAsamblea.value.trim() : '';
        const meta = EVENTO_TIPO_META[tipo] || EVENTO_TIPO_META.otro;
        const tituloFinal = inTitulo.value.trim() || (tipo === 'asamblea' && nombreAsamblea ? nombreAsamblea : meta.label);

        const payload = {
          tipo,
          titulo: tituloFinal,
          nombre_asamblea: nombreAsamblea,
          fecha,
          fecha_fin: fecha_fin || '',
          hora: inHora.value || '',
          hora_fin: inHoraFin.value || '',
          modalidad,
          anfitrion_usuario_id: modalidad === 'zoom' ? null : anf.usuario_id,
          anfitrion_nombre: modalidad === 'zoom' ? '' : anf.nombre,
          lugar: modalidad === 'zoom' ? '' : inLugar.value.trim(),
          direccion: modalidad === 'zoom' ? '' : inDireccion.value.trim(),
          mapa_url: modalidad === 'zoom' ? '' : inMapaUrl.value.trim(),
          enlace_zoom: modalidad === 'presencial' ? '' : inZoomUrl.value.trim(),
          encargado_usuario_id: enc.usuario_id,
          encargado: enc.nombre,
          notas: inNotas.value.trim(),
          estado: selEstado.value || 'programado',
        };

        btnSave.disabled = true;
        try {
          if (requiresApproval) {
            await submitProposal({
              tipo: isEdit ? 'evento_editar' : 'evento_crear',
              payload: isEdit ? { evento_id: existing.id, evento: payload } : { evento: payload },
            });
            await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
              state.meta = {
                ...(state.meta || {}),
                pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
              };
            });
            closeModal();
            showToast('Propuesta de evento enviada para confirmación del administrador.', 'success', 4500);
            if (onMutated) await onMutated();
            return;
          }

          if (isEdit) {
            updateEvento(existing.id, payload);
            showToast('Evento especial actualizado.', 'success');
          } else {
            createEvento(payload);
            showToast('Evento especial programado.', 'success');
          }
          await refreshReferenceData(false);
          closeModal();
          if (onMutated) await onMutated();
        } catch (err) {
          errBox.textContent = err.message || 'No se pudo guardar el evento.';
          errBox.classList.remove('hidden');
          btnSave.disabled = false;
        }
      },
    });

    const optionalDetails = el(
      'details',
      { className: 'helper-details', open: Boolean(existing?.notas || existing?.encargado || existing?.hora_fin) },
      el('summary', {}, el('span', { text: 'Detalles opcionales (hora término, encargado, notas, estado)' }), icon('chevronDown', { size: 15 })),
      el(
        'div',
        { style: { display: 'grid', gap: '12px', marginTop: '10px' } },
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-hora-fin', text: 'Hora término (opcional)' }), inHoraFin),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-estado', text: 'Estado' }), selEstado)
        ),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-encargado', text: 'Organiza / encargado (opcional)' }), encargadoPicker.node),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-notas', text: 'Notas e indicaciones' }), inNotas)
      )
    );

    openModal({
      title: isEdit ? 'Editar evento especial' : 'Programar evento especial',
      size: 'md',
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        errBox,
        requiresApproval
          ? el('div', {
              className: 'alert alert-info',
              text: 'Tu propuesta quedará visible para el grupo en cuanto el administrador la confirme.',
            })
          : null,
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: 'Tipo de evento' }), tipoChips.node),
        asambleaFieldWrap,
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-titulo', text: 'Título o nombre del evento' }), inTitulo),
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-fecha', text: 'Fecha' }), inFecha),
          fechaFinWrap
        ),
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'evt-hora', text: 'Hora de inicio' }), inHora),
          el('div', { className: 'field' }, el('span', { className: 'field-label', text: 'Modalidad' }), modChips.node)
        ),
        locationGroupWrap,
        zoomFieldWrap,
        optionalDetails
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }

  // ==========================================================================
  // Modal: Detalles completos del evento especial
  // ==========================================================================
  function openEventoDetailModal(ev) {
    const mapsUrl = buildEventoMapsUrl(ev);
    const wazeUrl = buildEventoWazeUrl(ev);
    const modMeta = MODALIDAD_META[ev.modalidad] || MODALIDAD_META.presencial;
    const timeRange = formatEventoTimeRange(ev);

    const detailRows = el('div', { className: 'evt-detail-grid' });

    if (ev.tipo === 'asamblea' && ev.nombre_asamblea) {
      detailRows.appendChild(
        el(
          'div',
          { className: 'evt-asamblea-banner' },
          icon('sparkles', { size: 17 }),
          el(
            'div',
            {},
            el('span', { className: 'evt-asamblea-kicker', text: 'Nombre / lema de la asamblea' }),
            el('strong', { text: ev.nombre_asamblea })
          )
        )
      );
    }

    detailRows.appendChild(
      el(
        'div',
        { className: 'outing-meta-list' },
        el('div', { className: 'outing-meta-row' }, icon('calendar', { size: 15 }), el('span', { text: formatEventoDateRange(ev) })),
        timeRange ? el('div', { className: 'outing-meta-row' }, icon('clock', { size: 15 }), el('span', { text: timeRange })) : null,
        el('div', { className: 'outing-meta-row' }, icon(modMeta.iconName, { size: 15 }), el('span', { text: modMeta.label })),
        ev.anfitrion_nombre || ev.anfitrion_usuario_id
          ? el(
              'div',
              { className: 'outing-meta-row' },
              icon('house', { size: 15 }),
              el('span', { text: 'Casa de:' }),
              renderUserChip({ usuarioId: ev.anfitrion_usuario_id, name: ev.anfitrion_nombre, size: 'xs', inline: true })
            )
          : null,
        ev.lugar ? el('div', { className: 'outing-meta-row' }, icon('building', { size: 15 }), el('span', { text: ev.lugar })) : null,
        ev.direccion ? el('div', { className: 'outing-meta-row' }, icon('pin', { size: 15 }), el('span', { text: ev.direccion })) : null,
        ev.encargado || ev.encargado_usuario_id
          ? el(
              'div',
              { className: 'outing-meta-row' },
              icon('user', { size: 15 }),
              el('span', { text: 'Organiza:' }),
              renderUserChip({ usuarioId: ev.encargado_usuario_id, name: ev.encargado, size: 'xs', inline: true })
            )
          : null
      )
    );

    if (ev.notas) {
      detailRows.appendChild(
        el(
          'div',
          { className: 'detail-note-callout', style: { whiteSpace: 'pre-line' } },
          el('span', { text: ev.notas })
        )
      );
    }

    const quickLinks = el('div', { className: 'row-actions', style: { flexWrap: 'wrap' } });
    if (mapsUrl) {
      quickLinks.appendChild(
        el(
          'a',
          { href: mapsUrl, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-secondary btn-sm' },
          icon('map', { size: 15 }),
          el('span', { text: 'Google Maps' })
        )
      );
    }
    if (wazeUrl) {
      quickLinks.appendChild(
        el(
          'a',
          { href: wazeUrl, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-outline btn-sm' },
          icon('navigation', { size: 15 }),
          el('span', { text: 'Waze' })
        )
      );
    }
    if (ev.enlace_zoom) {
      quickLinks.appendChild(
        el(
          'a',
          { href: ev.enlace_zoom, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-primary btn-sm' },
          icon('video', { size: 15 }),
          el('span', { text: 'Abrir Zoom' })
        )
      );
    }
    quickLinks.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          onClick: () => openAddToCalendarModal(buildEventoCalendarEvent(ev)),
        },
        icon('calendarPlus', { size: 15 }),
        el('span', { text: 'Añadir al calendario' })
      )
    );
    detailRows.appendChild(quickLinks);

    const footerBtns = [];
    if (canManage) {
      footerBtns.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => {
              closeModal();
              openEventoFormModal(ev);
            },
          },
          icon('edit', { size: 14 }),
          el('span', { text: requiresApproval ? 'Proponer edición' : 'Editar' })
        )
      );
    }
    if (isAdmin && ev.estado === 'programado') {
      footerBtns.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: async () => {
              updateEvento(ev.id, { estado: 'realizado' });
              await refreshReferenceData(false);
              closeModal();
              showToast('Evento marcado como realizado.', 'success');
              if (onMutated) await onMutated();
            },
          },
          icon('checkCircle', { size: 14 }),
          el('span', { text: 'Marcar realizado' })
        )
      );
    }
    if (isAdmin) {
      footerBtns.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            onClick: async () => {
              const { openConfirmModal } = await loadAdminModals();
              openConfirmModal({
                title: 'Eliminar evento especial',
                message: `¿Seguro que deseas eliminar "${ev.titulo}" (${formatDate(ev.fecha)})?`,
                confirmLabel: 'Eliminar evento',
                danger: true,
                onConfirm: async () => {
                  deleteEvento(ev.id);
                  await refreshReferenceData(false);
                  showToast('Evento especial eliminado.', 'info');
                  if (onMutated) await onMutated();
                },
              });
            },
          },
          icon('trash', { size: 14 }),
          el('span', { text: 'Eliminar' })
        )
      );
    }
    footerBtns.push(el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }));

    openModal({
      title: ev.titulo || (EVENTO_TIPO_META[ev.tipo]?.label || 'Evento especial'),
      size: 'md',
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el('div', { className: 'outing-pills' }, createEventoTipoChip(ev.tipo), createEventoStatusChip(ev.estado)),
        detailRows
      ),
      footer: footerBtns,
    });
  }

  // ==========================================================================
  // Tarjeta minimalista de cada evento especial
  // ==========================================================================
  function buildEventoCard(ev, { featured = false } = {}) {
    const mapsUrl = buildEventoMapsUrl(ev);
    const timeRange = formatEventoTimeRange(ev);
    const meta = EVENTO_TIPO_META[ev.tipo] || EVENTO_TIPO_META.otro;
    const modMeta = MODALIDAD_META[ev.modalidad] || MODALIDAD_META.presencial;

    if (isVisualMode) {
      const sceneKey = ev.modalidad === 'zoom' || ev.tipo === 'broadcasting' ? 'meeting_zoom' : 'meeting_hall';
      return el(
        'article',
        { className: `outing-card evt-card is-visual-mode ${featured ? 'is-featured' : ''} ${pureVisual ? 'is-pure-visual' : ''}`.trim() },
        el(
          'div',
          { className: 'visual-card-hero', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
          renderVisualSceneSvg(sceneKey, { size: featured ? 66 : 54 }),
          el(
            'div',
            { className: 'visual-card-hero-info' },
            !pureVisual ? el('div', { className: 'outing-pills' }, createEventoTipoChip(ev.tipo)) : null,
            !pureVisual
              ? el('h3', {
                  className: 'outing-card-title',
                  text: ev.tipo === 'asamblea' && ev.nombre_asamblea ? ev.nombre_asamblea : ev.titulo,
                })
              : null,
            ev.anfitrion_nombre || ev.anfitrion_usuario_id
              ? renderUserChip({ usuarioId: ev.anfitrion_usuario_id, name: ev.anfitrion_nombre, size: pureVisual ? 'md' : 'sm' })
              : null
          ),
          pureVisual ? renderVisualStatusIcon(ev.estado === 'programado' ? 'programada' : ev.estado === 'realizado' ? 'realizada' : 'cancelada') : null
        ),
        renderVisualScheduleStrip(ev.fecha, ev.hora || '', { pureVisual }),
        !pureVisual && (ev.direccion || ev.lugar)
          ? el('div', { className: 'outing-meta-row' }, icon('pin', { size: 15 }), el('span', { text: ev.direccion || ev.lugar }))
          : null,
        el(
          'div',
          { className: 'outing-card-actions' },
          mapsUrl
            ? el(
                'a',
                {
                  href: mapsUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: `btn btn-primary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                  title: 'Abrir ubicación en Google Maps',
                },
                icon('map', { size: pureVisual ? 22 : 16 }),
                !pureVisual ? el('span', { text: 'Mapa' }) : null
              )
            : null,
          ev.enlace_zoom
            ? el(
                'a',
                {
                  href: ev.enlace_zoom,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: `btn btn-primary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                  title: 'Abrir Zoom',
                },
                icon('video', { size: pureVisual ? 22 : 16 }),
                !pureVisual ? el('span', { text: 'Zoom' }) : null
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
              title: 'Añadir al calendario',
              ariaLabel: 'Añadir al calendario',
              onClick: () => openAddToCalendarModal(buildEventoCalendarEvent(ev)),
            },
            icon('calendarPlus', { size: pureVisual ? 22 : 16 }),
            !pureVisual ? el('span', { text: 'Calendario' }) : null
          ),
          el(
            'button',
            {
              type: 'button',
              className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
              title: 'Ver detalles',
              ariaLabel: 'Ver detalles',
              onClick: () => openEventoDetailModal(ev),
            },
            icon('eye', { size: pureVisual ? 22 : 16 }),
            !pureVisual ? el('span', { text: 'Detalles' }) : null
          )
        )
      );
    }

    const showSeparateAsambleaSubtitle =
      ev.tipo === 'asamblea' &&
      ev.nombre_asamblea &&
      ev.nombre_asamblea.toLowerCase() !== String(ev.titulo || '').toLowerCase();

    return el(
      'article',
      { className: `outing-card evt-card ${featured ? 'is-featured' : ''} ${meta.toneClass}`.trim() },
      el(
        'div',
        { className: 'outing-card-head' },
        el(
          'div',
          { style: { display: 'grid', gap: '4px', minWidth: 0 } },
          featured ? el('span', { className: 'outing-featured-kicker', text: 'Próximo evento especial' }) : null,
          el(
            'div',
            { className: 'outing-pills' },
            createEventoTipoChip(ev.tipo),
            ev.modalidad !== 'presencial'
              ? el('span', { className: 'comm-chip' }, icon(modMeta.iconName, { size: 12 }), el('span', { text: modMeta.label }))
              : null
          ),
          el('h3', { className: 'outing-card-title', text: ev.titulo || meta.label }),
          showSeparateAsambleaSubtitle
            ? el(
                'p',
                { className: 'evt-asamblea-lema' },
                icon('sparkles', { size: 14 }),
                el('span', { text: `«${ev.nombre_asamblea}»` })
              )
            : null
        ),
        el(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
          createEventoStatusChip(ev.estado),
          canManage
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'icon-action-btn',
                  title: requiresApproval ? 'Proponer edición' : 'Editar evento',
                  ariaLabel: requiresApproval ? 'Proponer edición' : 'Editar evento',
                  onClick: () => openEventoFormModal(ev),
                },
                icon('edit', { size: 14 })
              )
            : null
        )
      ),
      el(
        'div',
        { className: 'outing-meta-list' },
        el(
          'div',
          { className: 'outing-meta-row' },
          icon('calendar', { size: 15 }),
          el('span', { text: formatEventoDateRange(ev) }),
          timeRange ? el('strong', { style: { marginLeft: '6px' }, text: `· ${timeRange}` }) : null
        ),
        ev.anfitrion_nombre || ev.anfitrion_usuario_id
          ? el(
              'div',
              { className: 'outing-meta-row' },
              icon('house', { size: 15 }),
              el('span', { text: 'Casa de:' }),
              renderUserChip({ usuarioId: ev.anfitrion_usuario_id, name: ev.anfitrion_nombre, size: 'xs', inline: true })
            )
          : null,
        ev.lugar || ev.direccion
          ? el(
              'div',
              { className: 'outing-meta-row' },
              icon('pin', { size: 15 }),
              el('span', { text: [ev.lugar, ev.direccion].filter(Boolean).join(' · ') })
            )
          : null,
        ev.notas
          ? el('p', {
              className: 'text-muted',
              style: { margin: '2px 0 0', fontSize: '0.84rem', lineHeight: 1.4 },
              text: ev.notas.length > 130 ? `${ev.notas.slice(0, 129).trim()}…` : ev.notas,
            })
          : null
      ),
      el(
        'div',
        { className: 'outing-card-actions' },
        mapsUrl
          ? el(
              'a',
              {
                href: mapsUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-primary btn-sm',
              },
              icon('map', { size: 15 }),
              el('span', { text: 'Cómo llegar' })
            )
          : null,
        ev.enlace_zoom
          ? el(
              'a',
              {
                href: ev.enlace_zoom,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: mapsUrl ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm',
              },
              icon('video', { size: 15 }),
              el('span', { text: 'Abrir Zoom' })
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Añadir al calendario',
            onClick: () => openAddToCalendarModal(buildEventoCalendarEvent(ev)),
          },
          icon('calendarPlus', { size: 15 }),
          el('span', { text: 'Calendario' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => openEventoDetailModal(ev),
          },
          el('span', { text: 'Ver detalles' })
        ),
        isAdmin
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn is-danger',
                title: 'Eliminar evento',
                ariaLabel: 'Eliminar evento',
                onClick: async () => {
                  const { openConfirmModal } = await loadAdminModals();
                  openConfirmModal({
                    title: 'Eliminar evento especial',
                    message: `¿Seguro que deseas eliminar "${ev.titulo}" (${formatDate(ev.fecha)})?`,
                    confirmLabel: 'Eliminar evento',
                    danger: true,
                    onConfirm: async () => {
                      deleteEvento(ev.id);
                      await refreshReferenceData(false);
                      showToast('Evento especial eliminado.', 'info');
                      if (onMutated) await onMutated();
                    },
                  });
                },
              },
              icon('trash', { size: 14 })
            )
          : null
      )
    );
  }

  // ==========================================================================
  // Encabezado de sub-pestañas + botón crear
  // ==========================================================================
  const btnSubProx = el(
    'button',
    {
      type: 'button',
      className: `segment-btn ${activeSubTab === 'proximos' ? 'is-active' : ''}`.trim(),
      onClick: () => onSubTabChange && onSubTabChange('proximos'),
    },
    pureVisual ? icon('calendar', { size: 18 }) : el('span', { text: `Próximos (${programados.length})` })
  );

  const btnSubHist = el(
    'button',
    {
      type: 'button',
      className: `segment-btn ${activeSubTab === 'historial' ? 'is-active' : ''}`.trim(),
      onClick: () => onSubTabChange && onSubTabChange('historial'),
    },
    pureVisual ? icon('checkCircle', { size: 18 }) : el('span', { text: `Historial (${historial.length})` })
  );

  const topBar = el(
    'div',
    { className: 'predicacion-topbar' },
    el('div', { className: 'segment-control' }, btnSubProx, btnSubHist),
    canManage
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => openEventoFormModal(null),
          },
          icon('plus', { size: 16 }),
          el('span', { text: requiresApproval ? 'Proponer evento' : 'Nuevo evento' })
        )
      : null
  );

  const contentStack = el('div', { className: 'predicacion-stack' });
  contentStack.appendChild(topBar);

  if (activeSubTab === 'historial') {
    if (!historial.length) {
      contentStack.appendChild(
        renderEmptyState({
          iconName: 'sparkles',
          title: 'Sin historial de eventos todavía',
          description: 'Los eventos especiales realizados o cancelados aparecerán aquí automáticamente al pasar su fecha.',
        })
      );
    } else {
      const grid = el('div', { className: 'outings-grid' });
      for (const ev of historial) grid.appendChild(buildEventoCard(ev));
      contentStack.appendChild(grid);
    }
  } else {
    if (!programados.length) {
      contentStack.appendChild(
        renderEmptyState({
          iconName: 'sparkles',
          title: 'No hay eventos especiales programados',
          description:
            'Aquí puedes anunciar asambleas (con su nombre o lema), jornadas de Broadcasting en casa de un hermano, Conmemoración y otras reuniones especiales.',
          actionLabel: canManage ? (requiresApproval ? 'Proponer evento especial' : 'Programar evento especial') : '',
          onAction: canManage ? () => openEventoFormModal(null) : null,
        })
      );
    } else {
      if (proximo) {
        contentStack.appendChild(buildEventoCard(proximo, { featured: true }));
      }
      const others = programados.filter((e) => e.id !== proximo?.id);
      if (others.length) {
        if (!pureVisual) {
          contentStack.appendChild(el('h3', { className: 'outings-section-label', text: 'Otros eventos programados' }));
        }
        const grid = el('div', { className: 'outings-grid' });
        for (const ev of others) grid.appendChild(buildEventoCard(ev));
        contentStack.appendChild(grid);
      }
    }
  }

  container.appendChild(contentStack);
}
