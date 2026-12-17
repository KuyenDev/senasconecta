/**
 * Módulo de Reuniones y Asignaciones (dentro de la sección Programas · Señas Osorno):
 * - Muestra próximas reuniones e historial con modalidad destacada:
 *   "100% en Señas (LSCh)" vs "Interpretada · Los Notros".
 * - Cubre discurso público (video grabado, invitado o local), intérpretes por parte,
 *   equipo técnico (video, Zoom, apoyo), asignaciones de la reunión y acceso directo a Zoom.
 * - Administración exclusiva para @KuyenDev con plantillas rápidas de 1 toque y duplicación.
 */

import { refreshReferenceData } from '../api.js';
import {
  closeModal,
  openModal,
  renderEmptyState,
  showToast,
} from '../components.js';
import {
  createReunion,
  deleteReunion,
  updateReunion,
} from '../dataStore.js';
import { icon } from '../icons.js';
import { clearNode, el, formatDate } from '../utils.js';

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

const STATUS_META = {
  programada: { label: 'Programada', badgeClass: 'badge-info', iconName: 'calendar' },
  realizada: { label: 'Realizada', badgeClass: 'badge-success', iconName: 'checkCircle' },
  cancelada: { label: 'Cancelada', badgeClass: 'badge-neutral', iconName: 'clock' },
};

const TIPO_REUNION_LABELS = {
  entre_semana: 'Entre semana',
  fin_de_semana: 'Fin de semana',
  especial: 'Reunión especial',
};

const MODALIDAD_META = {
  completa_senas: {
    label: '100% en Señas (LSCh)',
    shortLabel: '100% en Señas',
    badgeClass: 'badge-success',
    iconName: 'lsch',
  },
  interpretada_los_notros: {
    label: 'Interpretada · Los Notros',
    shortLabel: 'Interpretada · Los Notros',
    badgeClass: 'badge-info',
    iconName: 'interpreter',
  },
  otra: {
    label: 'Modalidad especial',
    shortLabel: 'Especial',
    badgeClass: 'badge-neutral',
    iconName: 'calendar',
  },
};

const DISCURSO_LABELS = {
  video_grabado: 'Video de discurso grabado',
  invitado: 'Discursante invitado',
  local: 'Discursante local',
};

function parseIsoParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').slice(0, 10));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function nextWeekdayIso(targetDay) {
  const now = new Date();
  const delta = (targetDay - now.getDay() + 7) % 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, '0');
  const d = String(target.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatReunionHeading(reunion) {
  const d = parseIsoParts(reunion.fecha);
  const dayName = d ? WEEKDAYS_ES[d.getDay()] : '';
  if (reunion.tipo_reunion === 'especial') {
    return dayName ? `Reunión especial — ${dayName}` : 'Reunión especial';
  }
  return dayName ? `Reunión — ${dayName}` : 'Reunión';
}

function formatReunionDateLong(iso) {
  const d = parseIsoParts(iso);
  if (!d) return formatDate(iso);
  return `${d.getDate()} de ${MONTHS_ES[d.getMonth()]}`;
}

function createStatusChip(estado) {
  const meta = STATUS_META[estado] || STATUS_META.programada;
  return el(
    'span',
    { className: `status-chip ${meta.badgeClass}` },
    icon(meta.iconName, { size: 12 }),
    el('span', { text: meta.label })
  );
}

function createModalidadChip(reunion) {
  const meta = MODALIDAD_META[reunion.modalidad] || MODALIDAD_META.interpretada_los_notros;
  const label =
    reunion.modalidad === 'otra' && reunion.modalidad_detalle
      ? reunion.modalidad_detalle
      : meta.label;
  return el(
    'span',
    { className: `status-chip ${meta.badgeClass} reunion-mod-chip` },
    icon(meta.iconName, { size: 13 }),
    el('span', { text: label })
  );
}

function formatDiscursoSummary(reunion) {
  if (!reunion.discurso_tipo && !reunion.discurso_orador && !reunion.discurso_titulo) return '';
  const typeLabel = DISCURSO_LABELS[reunion.discurso_tipo] || 'Discurso público';
  const extra = [reunion.discurso_orador, reunion.discurso_titulo].filter(Boolean).join(' — ');
  return extra ? `${typeLabel}: ${extra}` : typeLabel;
}

function copyText(value, label) {
  if (!value) return;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(String(value))
      .then(() => showToast(`${label} copiado.`, 'success'))
      .catch(() => showToast(`No se pudo copiar ${label.toLowerCase()}.`, 'error'));
  }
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

/**
 * Renderiza el panel completo de Reuniones dentro del contenedor dado.
 */
export function renderReunionesSection(host, {
  reunionesData,
  isAdmin,
  activeSubTab = 'proximas',
  onSubTabChange,
  onMutated,
}) {
  clearNode(host);

  const programadas = reunionesData?.programadas || [];
  const historial = reunionesData?.historial || [];
  const proxima = reunionesData?.proxima || null;

  // ==========================================================================
  // Modal de programa completo de una reunión
  // ==========================================================================

  function openReunionDetailModal(reunion) {
    const eq = reunion.equipo_tecnico || {};
    const hasTech = Boolean(eq.video || eq.audio_zoom || eq.acomodador);
    const hasZoom = Boolean(reunion.zoom_url || reunion.zoom_id || reunion.zoom_clave);
    const discursoTxt = formatDiscursoSummary(reunion);
    const interpretes = reunion.interpretes || [];
    const asignaciones = reunion.asignaciones || [];

    const zoomSection = hasZoom
      ? el(
          'div',
          { className: 'form-section' },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
            el('h3', { className: 'form-section-title', style: { margin: 0, display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Conexión por Zoom' })),
            reunion.zoom_url
              ? el(
                  'a',
                  {
                    href: reunion.zoom_url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-primary btn-xs',
                  },
                  icon('video', { size: 13 }),
                  el('span', { text: 'Entrar a Zoom' })
                )
              : null
          ),
          reunion.zoom_id || reunion.zoom_clave
            ? el(
                'div',
                { className: 'reunion-zoom-creds' },
                reunion.zoom_id
                  ? el(
                      'div',
                      { className: 'reunion-zoom-cred-item' },
                      el('div', {}, el('span', { className: 'detail-label', text: 'ID de reunión' }), el('strong', { text: reunion.zoom_id })),
                      el('button', {
                        type: 'button',
                        className: 'btn btn-outline btn-xs',
                        onClick: () => copyText(reunion.zoom_id, 'ID de Zoom'),
                      }, icon('copy', { size: 12 }), el('span', { text: 'Copiar' }))
                    )
                  : null,
                reunion.zoom_clave
                  ? el(
                      'div',
                      { className: 'reunion-zoom-cred-item' },
                      el('div', {}, el('span', { className: 'detail-label', text: 'Código de acceso' }), el('strong', { text: reunion.zoom_clave })),
                      el('button', {
                        type: 'button',
                        className: 'btn btn-outline btn-xs',
                        onClick: () => copyText(reunion.zoom_clave, 'Código de Zoom'),
                      }, icon('copy', { size: 12 }), el('span', { text: 'Copiar' }))
                    )
                  : null
              )
            : null
        )
      : null;

    const interpretesSection = interpretes.length
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('interpreter', { size: 15 }), el('span', { text: `Intérpretes (${interpretes.length})` })),
          el(
            'ul',
            { className: 'activity-list' },
            interpretes.map((item) =>
              el(
                'li',
                { className: 'activity-item' },
                el('span', { className: 'reunion-role-part', text: item.parte || 'Interpretación' }),
                el('strong', { className: 'reunion-role-person', text: item.persona || 'Por definir' })
              )
            )
          )
        )
      : null;

    const techSection = hasTech
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Video y apoyo técnico' })),
          el(
            'div',
            { className: 'detail-kv-grid' },
            eq.video ? el('div', {}, el('span', { className: 'detail-label', text: 'Video / Cámara' }), el('span', { className: 'detail-val', text: eq.video })) : null,
            eq.audio_zoom ? el('div', {}, el('span', { className: 'detail-label', text: 'Zoom / Anfitrión' }), el('span', { className: 'detail-val', text: eq.audio_zoom })) : null,
            eq.acomodador ? el('div', {}, el('span', { className: 'detail-label', text: 'Apoyo / Salón' }), el('span', { className: 'detail-val', text: eq.acomodador })) : null
          )
        )
      : null;

    const asignacionesSection = asignaciones.length
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('list', { size: 15 }), el('span', { text: `Asignaciones (${asignaciones.length})` })),
          el(
            'ul',
            { className: 'activity-list' },
            asignaciones.map((item) =>
              el(
                'li',
                { className: 'activity-item' },
                el('span', { className: 'reunion-role-part', text: item.parte || 'Parte' }),
                el('strong', { className: 'reunion-role-person', text: item.persona || 'Por definir' })
              )
            )
          )
        )
      : null;

    const body = el(
      'div',
      { className: 'detail-stack' },
      el(
        'div',
        { className: 'detail-hero' },
        el(
          'div',
          {},
          el('div', { className: 'detail-name', text: formatReunionHeading(reunion) }),
          el(
            'div',
            { className: 'detail-subline' },
            el('span', { text: `${formatReunionDateLong(reunion.fecha)} · ${reunion.hora}` }),
            createStatusChip(reunion.estado)
          ),
          el('div', { style: { marginTop: '8px', display: 'flex', gap: '6px', flexWrap: 'wrap' } }, createModalidadChip(reunion))
        ),
        reunion.zoom_url
          ? el(
              'a',
              {
                href: reunion.zoom_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-primary btn-xs',
              },
              icon('video', { size: 13 }),
              el('span', { text: 'Zoom' })
            )
          : null
      ),
      el(
        'div',
        { className: 'detail-kv-grid' },
        el('div', {}, el('span', { className: 'detail-label', text: 'Tipo' }), el('span', { className: 'detail-val', text: TIPO_REUNION_LABELS[reunion.tipo_reunion] || 'Reunión' })),
        el('div', {}, el('span', { className: 'detail-label', text: 'Lugar' }), el('span', { className: 'detail-val', text: reunion.lugar || 'Por definir' })),
        reunion.modalidad_detalle
          ? el('div', {}, el('span', { className: 'detail-label', text: 'Detalle de modalidad' }), el('span', { className: 'detail-val', text: reunion.modalidad_detalle }))
          : null,
        discursoTxt
          ? el('div', {}, el('span', { className: 'detail-label', text: 'Discurso público' }), el('span', { className: 'detail-val', text: discursoTxt }))
          : null
      ),
      zoomSection,
      interpretesSection,
      techSection,
      asignacionesSection,
      reunion.notas
        ? el(
            'div',
            { className: 'detail-note-callout' },
            el('span', { className: 'detail-label', text: 'Notas' }),
            el('span', { text: reunion.notas })
          )
        : null
    );

    const footer = [];
    if (isAdmin) {
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          style: { marginRight: 'auto' },
          text: 'Eliminar',
          onClick: async () => {
            const { openConfirmModal } = await loadAdminModals();
            openConfirmModal({
              title: 'Eliminar reunión',
              message: `¿Deseas eliminar la reunión del ${formatReunionDateLong(reunion.fecha)}?`,
              confirmLabel: 'Eliminar',
              danger: true,
              onConfirm: async () => {
                deleteReunion(reunion.id);
                await refreshReferenceData(false);
                showToast('Reunión eliminada del borrador.', 'info');
                await onMutated();
              },
            });
          },
        })
      );
      if (reunion.estado === 'programada') {
        footer.push(
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: async () => {
                updateReunion(reunion.id, { estado: 'realizada' });
                await refreshReferenceData(false);
                closeModal();
                showToast('Reunión marcada como realizada.', 'success');
                await onMutated();
              },
            },
            icon('checkCircle', { size: 14 }),
            el('span', { text: 'Realizada' })
          )
        );
      }
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Crear otra reunión copiando esta estructura',
            onClick: () => {
              const cloned = {
                ...reunion,
                id: '',
                fecha: nextWeekdayIso(parseIsoParts(reunion.fecha)?.getDay() ?? 0),
                estado: 'programada',
              };
              openReunionFormModal(cloned, { asDuplicate: true });
            },
          },
          icon('copy', { size: 13 }),
          el('span', { text: 'Duplicar' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => openReunionFormModal(reunion),
          },
          icon('edit', { size: 14 }),
          el('span', { text: 'Editar' })
        )
      );
    }

    footer.push(el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }));

    openModal({
      title: 'Programa de reunión',
      size: 'lg',
      body,
      footer,
    });
  }

  // ==========================================================================
  // Editor dinámico de filas Parte + Hermano/a (Intérpretes y Asignaciones)
  // ==========================================================================

  function createRoleRowsEditor(initialRows, { partPlaceholder, personPlaceholder, addLabel }) {
    const listHost = el('div', { className: 'reunion-role-editor-list' });
    let rows = (initialRows || []).map((r) => ({ parte: r.parte || '', persona: r.persona || '' }));

    function render() {
      clearNode(listHost);
      if (!rows.length) {
        listHost.appendChild(
          el('p', { className: 'field-hint', style: { margin: '2px 0' }, text: 'Sin filas todavía. Usa el botón de abajo para agregar.' })
        );
        return;
      }
      rows.forEach((row, idx) => {
        const inParte = el('input', {
          type: 'text',
          className: 'input input-sm',
          value: row.parte,
          placeholder: partPlaceholder,
          ariaLabel: partPlaceholder,
          onInput: () => {
            row.parte = inParte.value;
          },
        });
        const inPersona = el('input', {
          type: 'text',
          className: 'input input-sm',
          value: row.persona,
          placeholder: personPlaceholder,
          ariaLabel: personPlaceholder,
          onInput: () => {
            row.persona = inPersona.value;
          },
        });
        const btnDel = el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-xs',
          text: '✕',
          title: 'Quitar fila',
          ariaLabel: 'Quitar fila',
          onClick: () => {
            rows.splice(idx, 1);
            render();
          },
        });
        listHost.appendChild(el('div', { className: 'reunion-role-editor-row' }, inParte, inPersona, btnDel));
      });
    }

    render();

    const btnAdd = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        onClick: () => {
          rows.push({ parte: '', persona: '' });
          render();
        },
      },
      icon('plus', { size: 13 }),
      el('span', { text: addLabel })
    );

    return {
      node: el('div', { style: { display: 'grid', gap: '8px' } }, listHost, el('div', {}, btnAdd)),
      getRows: () =>
        rows
          .map((r) => ({ parte: String(r.parte || '').trim(), persona: String(r.persona || '').trim() }))
          .filter((r) => r.parte || r.persona),
      setRows: (nextRows) => {
        rows = (nextRows || []).map((r) => ({ parte: r.parte || '', persona: r.persona || '' }));
        render();
      },
    };
  }

  // ==========================================================================
  // Modal de creación / edición de Reunión (con 4 plantillas rápidas)
  // ==========================================================================

  function openReunionFormModal(existing = null, { asDuplicate = false } = {}) {
    const isEdit = Boolean(existing && existing.id && !asDuplicate);
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const inFecha = el('input', {
      id: 'reu-fecha',
      type: 'date',
      className: 'input',
      value: existing?.fecha || nextWeekdayIso(0),
      required: true,
    });
    const inHora = el('input', {
      id: 'reu-hora',
      type: 'time',
      className: 'input',
      value: existing?.hora || '10:00',
      required: true,
    });
    const inLugar = el('input', {
      id: 'reu-lugar',
      type: 'text',
      className: 'input',
      value: existing?.lugar || 'Salón del Reino Los Notros',
      placeholder: 'Ej. Salón del Reino Los Notros, Solo Zoom, Salón + Zoom…',
    });
    const inModDetalle = el('input', {
      id: 'reu-mod-detalle',
      type: 'text',
      className: 'input',
      value: existing?.modalidad_detalle || '',
      placeholder: 'Aclaración opcional (ej. Visita del superintendente, Asamblea…)',
    });

    const inDiscursoOrador = el('input', {
      id: 'reu-disc-orador',
      type: 'text',
      className: 'input',
      value: existing?.discurso_orador || '',
      placeholder: 'Nombre del discursante o referencia del video',
    });
    const inDiscursoTitulo = el('input', {
      id: 'reu-disc-titulo',
      type: 'text',
      className: 'input',
      value: existing?.discurso_titulo || '',
      placeholder: 'Tema / título del discurso (opcional)',
    });

    const discursoChips = createChoiceChips(
      [
        { value: '', label: 'Por definir' },
        { value: 'video_grabado', label: 'Video grabado', iconName: 'video' },
        { value: 'invitado', label: 'Invitado', iconName: 'user' },
        { value: 'local', label: 'Local', iconName: 'users' },
      ],
      existing?.discurso_tipo || ''
    );

    const discursoSection = el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Discurso público' })),
      discursoChips.node,
      el(
        'div',
        { className: 'form-grid-2', style: { marginTop: '10px' } },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-disc-orador', text: 'Discursante / Video' }), inDiscursoOrador),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-disc-titulo', text: 'Tema (opcional)' }), inDiscursoTitulo)
      )
    );

    const interpretesEditor = createRoleRowsEditor(existing?.interpretes || [], {
      partPlaceholder: 'Parte (ej. Discurso, Atalaya)',
      personPlaceholder: 'Intérprete',
      addLabel: 'Agregar intérprete',
    });

    const interpretesSection = el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('interpreter', { size: 15 }), el('span', { text: 'Intérpretes' })),
      interpretesEditor.node
    );

    const asignacionesEditor = createRoleRowsEditor(existing?.asignaciones || [], {
      partPlaceholder: 'Asignación (ej. Presidente, Oración)',
      personPlaceholder: 'Hermano/a asignado',
      addLabel: 'Agregar asignación',
    });

    const inVideo = el('input', {
      id: 'reu-video',
      type: 'text',
      className: 'input',
      value: existing?.equipo_tecnico?.video || '',
      placeholder: 'Quién maneja video / cámara',
    });
    const inAudioZoom = el('input', {
      id: 'reu-audio-zoom',
      type: 'text',
      className: 'input',
      value: existing?.equipo_tecnico?.audio_zoom || '',
      placeholder: 'Quién atiende Zoom / audio',
    });
    const inAcomodador = el('input', {
      id: 'reu-acomodador',
      type: 'text',
      className: 'input',
      value: existing?.equipo_tecnico?.acomodador || '',
      placeholder: 'Apoyo / acomodador (opcional)',
    });

    const inZoomUrl = el('input', {
      id: 'reu-zoom-url',
      type: 'url',
      className: 'input',
      value: existing?.zoom_url || '',
      placeholder: 'https://us02web.zoom.us/j/...',
    });
    const inZoomId = el('input', {
      id: 'reu-zoom-id',
      type: 'text',
      className: 'input',
      value: existing?.zoom_id || '',
      placeholder: 'Ej. 812 3456 7890',
    });
    const inZoomClave = el('input', {
      id: 'reu-zoom-clave',
      type: 'text',
      className: 'input',
      value: existing?.zoom_clave || '',
      placeholder: 'Código de acceso Zoom',
    });
    const inNotas = el('textarea', {
      id: 'reu-notas',
      className: 'textarea',
      rows: 2,
      value: existing?.notas || '',
      placeholder: 'Indicaciones breves para los hermanos…',
    });

    const tipoChips = createChoiceChips(
      [
        { value: 'fin_de_semana', label: 'Fin de semana', iconName: 'calendar' },
        { value: 'entre_semana', label: 'Entre semana', iconName: 'list' },
        { value: 'especial', label: 'Especial', iconName: 'flag' },
      ],
      existing?.tipo_reunion || 'fin_de_semana',
      (val) => {
        discursoSection.classList.toggle('hidden', val === 'entre_semana');
      }
    );
    discursoSection.classList.toggle('hidden', tipoChips.getValue() === 'entre_semana');

    const modalidadChips = createChoiceChips(
      [
        { value: 'interpretada_los_notros', label: 'Interpretada · Los Notros', iconName: 'interpreter' },
        { value: 'completa_senas', label: '100% en Señas', iconName: 'lsch' },
        { value: 'otra', label: 'Otra', iconName: 'tag' },
      ],
      existing?.modalidad || 'interpretada_los_notros',
      (val) => {
        interpretesSection.classList.toggle('hidden', val === 'completa_senas');
      }
    );
    interpretesSection.classList.toggle('hidden', modalidadChips.getValue() === 'completa_senas');

    const estadoChips = createChoiceChips(
      [
        { value: 'programada', label: 'Programada', iconName: 'calendar' },
        { value: 'realizada', label: 'Realizada', iconName: 'checkCircle' },
        { value: 'cancelada', label: 'Cancelada', iconName: 'clock' },
      ],
      existing?.estado || 'programada'
    );

    const quickTemplates = !isEdit && !asDuplicate
      ? el(
          'div',
          { className: 'outing-quick-presets' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(0);
                inHora.value = '10:00';
                inLugar.value = 'Salón del Reino Los Notros';
                tipoChips.setValue('fin_de_semana', true);
                modalidadChips.setValue('interpretada_los_notros', true);
                interpretesEditor.setRows([
                  { parte: 'Discurso público', persona: '' },
                  { parte: 'Estudio de La Atalaya', persona: '' },
                ]);
              },
            },
            icon('interpreter', { size: 12 }),
            el('span', { text: 'Domingo · Interpretada Los Notros' })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(0);
                inHora.value = '10:00';
                tipoChips.setValue('fin_de_semana', true);
                modalidadChips.setValue('completa_senas', true);
                discursoChips.setValue('video_grabado', false);
                asignacionesEditor.setRows([
                  { parte: 'Presidente', persona: '' },
                  { parte: 'Estudio de La Atalaya', persona: '' },
                  { parte: 'Oración final', persona: '' },
                ]);
              },
            },
            icon('lsch', { size: 12 }),
            el('span', { text: 'Domingo · 100% en Señas' })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(3);
                inHora.value = '19:30';
                inLugar.value = 'Salón del Reino Los Notros';
                tipoChips.setValue('entre_semana', true);
                modalidadChips.setValue('interpretada_los_notros', true);
                interpretesEditor.setRows([
                  { parte: 'Tesoros de la Biblia', persona: '' },
                  { parte: 'Seamos mejores maestros', persona: '' },
                  { parte: 'Nuestra vida cristiana', persona: '' },
                ]);
              },
            },
            icon('interpreter', { size: 12 }),
            el('span', { text: 'Entre semana · Los Notros' })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(3);
                inHora.value = '19:30';
                tipoChips.setValue('entre_semana', true);
                modalidadChips.setValue('completa_senas', true);
                asignacionesEditor.setRows([
                  { parte: 'Presidente', persona: '' },
                  { parte: 'Tesoros de la Biblia', persona: '' },
                  { parte: 'Busquemos perlas', persona: '' },
                  { parte: 'Estudio bíblico', persona: '' },
                ]);
              },
            },
            icon('lsch', { size: 12 }),
            el('span', { text: 'Entre semana · 100% Señas' })
          )
        )
      : null;

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: isEdit ? 'Guardar cambios' : 'Programar reunión',
      onClick: async () => {
        errorBox.classList.add('hidden');
        try {
          const tipoReu = tipoChips.getValue();
          const mod = modalidadChips.getValue();
          const payload = {
            fecha: inFecha.value,
            hora: inHora.value,
            tipo_reunion: tipoReu,
            modalidad: mod,
            modalidad_detalle: inModDetalle.value.trim(),
            lugar: inLugar.value.trim() || 'Por definir',
            zoom_url: inZoomUrl.value.trim(),
            zoom_id: inZoomId.value.trim(),
            zoom_clave: inZoomClave.value.trim(),
            discurso_tipo: tipoReu === 'entre_semana' ? '' : discursoChips.getValue(),
            discurso_orador: tipoReu === 'entre_semana' ? '' : inDiscursoOrador.value.trim(),
            discurso_titulo: tipoReu === 'entre_semana' ? '' : inDiscursoTitulo.value.trim(),
            interpretes: mod === 'completa_senas' ? [] : interpretesEditor.getRows(),
            equipo_tecnico: {
              video: inVideo.value.trim(),
              audio_zoom: inAudioZoom.value.trim(),
              acomodador: inAcomodador.value.trim(),
            },
            asignaciones: asignacionesEditor.getRows(),
            notas: inNotas.value.trim(),
            estado: estadoChips.getValue(),
          };
          if (isEdit) {
            updateReunion(existing.id, payload);
            showToast('Reunión actualizada en el borrador.', 'success');
          } else {
            createReunion(payload);
            showToast('Reunión agregada al borrador.', 'success');
          }
          await refreshReferenceData(false);
          closeModal();
          await onMutated();
        } catch (err) {
          errorBox.textContent = err.message || 'Revisa los datos de la reunión.';
          errorBox.classList.remove('hidden');
        }
      },
    });

    const hasZoomOrNotes = Boolean(existing?.zoom_url || existing?.zoom_id || existing?.zoom_clave || existing?.notas);

    openModal({
      title: isEdit ? 'Editar reunión' : asDuplicate ? 'Duplicar reunión para nueva fecha' : 'Programar reunión',
      size: 'lg',
      body: el(
        'div',
        { className: 'admin-form-stack' },
        errorBox,
        quickTemplates,
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('calendar', { size: 15 }), el('span', { text: 'Fecha, tipo y modalidad' })),
          el(
            'div',
            { className: 'form-grid-2' },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-fecha', text: 'Fecha *' }), inFecha),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-hora', text: 'Hora *' }), inHora)
          ),
          el('div', { className: 'field', style: { marginTop: '10px' } }, el('span', { className: 'field-label', text: 'Tipo de reunión' }), tipoChips.node),
          el('div', { className: 'field', style: { marginTop: '10px' } }, el('span', { className: 'field-label', text: '¿En señas o interpretada?' }), modalidadChips.node),
          el(
            'div',
            { className: 'form-grid-2', style: { marginTop: '10px' } },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-lugar', text: 'Lugar' }), inLugar),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-mod-detalle', text: 'Aclaración (opcional)' }), inModDetalle)
          )
        ),
        discursoSection,
        interpretesSection,
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Video y apoyo técnico' })),
          el(
            'div',
            { className: 'reunion-tech-grid' },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-video', text: 'Video / Cámara' }), inVideo),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-audio-zoom', text: 'Zoom / Audio' }), inAudioZoom),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-acomodador', text: 'Apoyo / Salón' }), inAcomodador)
          )
        ),
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('list', { size: 15 }), el('span', { text: 'Asignaciones de la reunión' })),
          asignacionesEditor.node
        ),
        isEdit
          ? el(
              'div',
              { className: 'form-section' },
              el('span', { className: 'field-label', text: 'Estado de la reunión' }),
              estadoChips.node
            )
          : null,
        el(
          'details',
          { className: 'clean-disclosure', open: hasZoomOrNotes },
          el('summary', {}, el('span', { text: 'Datos de Zoom y notas' }), icon('chevronDown', { size: 15 })),
          el(
            'div',
            { style: { display: 'grid', gap: '10px' } },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-zoom-url', text: 'Enlace de Zoom' }), inZoomUrl),
            el(
              'div',
              { className: 'form-grid-2' },
              el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-zoom-id', text: 'ID de Zoom' }), inZoomId),
              el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-zoom-clave', text: 'Código de acceso' }), inZoomClave)
            ),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-notas', text: 'Notas' }), inNotas)
          )
        )
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }

  // ==========================================================================
  // Tarjeta limpia de Reunión
  // ==========================================================================

  function renderReunionCard(reunion, { featured = false } = {}) {
    const eq = reunion.equipo_tecnico || {};
    const interpretes = (reunion.interpretes || []).filter((x) => x.persona || x.parte);
    const asignaciones = (reunion.asignaciones || []).filter((x) => x.persona || x.parte);
    const discursoTxt = formatDiscursoSummary(reunion);

    const pills = [];
    if (eq.video) {
      pills.push(el('span', { className: 'comm-chip' }, icon('video', { size: 13 }), el('span', { text: `Video: ${eq.video}` })));
    }
    if (eq.audio_zoom) {
      pills.push(el('span', { className: 'comm-chip' }, icon('compass', { size: 13 }), el('span', { text: `Zoom: ${eq.audio_zoom}` })));
    }
    if (interpretes.length) {
      const names = interpretes.map((x) => x.persona).filter(Boolean);
      const txt = names.length > 0 && names.length <= 2
        ? `Intérpretes: ${names.join(', ')}`
        : `${interpretes.length} intérprete${interpretes.length > 1 ? 's' : ''}`;
      pills.push(el('span', { className: 'comm-chip is-lsch' }, icon('interpreter', { size: 13 }), el('span', { text: txt })));
    }
    if (asignaciones.length) {
      pills.push(
        el(
          'span',
          { className: 'comm-chip' },
          icon('list', { size: 13 }),
          el('span', { text: `${asignaciones.length} asignación${asignaciones.length > 1 ? 'es' : ''}` })
        )
      );
    }
    if (!reunion.zoom_url && reunion.zoom_id) {
      pills.push(el('span', { className: 'comm-chip is-muted' }, icon('video', { size: 13 }), el('span', { text: `Zoom ID: ${reunion.zoom_id}` })));
    }

    return el(
      'article',
      { className: featured ? 'outing-hero-card' : 'outing-card' },
      el(
        'div',
        { className: 'outing-card-top' },
        el(
          'div',
          {},
          featured ? el('span', { className: 'outing-featured-kicker', text: 'Próxima reunión' }) : null,
          el('h3', { className: 'outing-card-title', text: formatReunionHeading(reunion) }),
          el('div', {
            className: 'outing-card-date',
            text: `${formatReunionDateLong(reunion.fecha)} · ${TIPO_REUNION_LABELS[reunion.tipo_reunion] || 'Reunión'}`,
          })
        ),
        createStatusChip(reunion.estado)
      ),
      el('div', { className: 'reunion-mod-row' }, createModalidadChip(reunion)),
      el(
        'div',
        { className: 'outing-facts' },
        el('div', { className: 'outing-fact' }, icon('clock', { size: 15 }), el('strong', { text: reunion.hora || '—' })),
        el('div', { className: 'outing-fact' }, icon('pin', { size: 15 }), el('span', { text: reunion.lugar || 'Lugar por definir' })),
        discursoTxt
          ? el(
              'div',
              { className: 'outing-fact' },
              icon(reunion.discurso_tipo === 'video_grabado' ? 'video' : 'user', { size: 15 }),
              el('span', { text: discursoTxt })
            )
          : null
      ),
      pills.length ? el('div', { className: 'outing-pills' }, ...pills) : null,
      el(
        'div',
        { className: 'outing-card-actions' },
        el(
          'button',
          {
            type: 'button',
            className: `btn ${featured ? 'btn-primary' : 'btn-secondary'} btn-sm`,
            onClick: () => openReunionDetailModal(reunion),
          },
          icon('list', { size: 14 }),
          el('span', { text: 'Ver programa' })
        ),
        reunion.zoom_url
          ? el(
              'a',
              {
                href: reunion.zoom_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-outline btn-sm',
              },
              icon('video', { size: 14 }),
              el('span', { text: 'Zoom' })
            )
          : null,
        isAdmin
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: 'Editar reunión',
                ariaLabel: 'Editar reunión',
                onClick: () => openReunionFormModal(reunion),
              },
              icon('edit', { size: 15 })
            )
          : null
      )
    );
  }

  // ==========================================================================
  // Sub-barra Próximas / Historial + Botón Nueva reunión
  // ==========================================================================

  const btnProx = el('button', {
    type: 'button',
    className: `segment-btn ${activeSubTab === 'proximas' ? 'is-active' : ''}`.trim(),
    text: `Próximas (${programadas.length})`,
    onClick: () => onSubTabChange('proximas'),
  });
  const btnHist = el('button', {
    type: 'button',
    className: `segment-btn ${activeSubTab === 'historial' ? 'is-active' : ''}`.trim(),
    text: `Historial (${historial.length})`,
    onClick: () => onSubTabChange('historial'),
  });

  const topBar = el(
    'div',
    { className: 'predicacion-topbar' },
    el('div', { className: 'segment-control', role: 'tablist', ariaLabel: 'Filtro de reuniones' }, btnProx, btnHist),
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => openReunionFormModal(null),
          },
          icon('plus', { size: 15 }),
          el('span', { text: 'Nueva reunión' })
        )
      : null
  );

  host.appendChild(topBar);

  if (activeSubTab === 'proximas') {
    if (!programadas.length) {
      host.appendChild(
        el(
          'section',
          { className: 'card' },
          renderEmptyState(
            'No hay reuniones programadas todavía',
            isAdmin
              ? 'Programa la próxima reunión indicando si es en señas o interpretada de Los Notros, discurso, intérpretes, video y Zoom.'
              : 'Cuando se publique el programa de la próxima reunión aparecerá aquí con sus asignaciones y enlace de Zoom.',
            isAdmin
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-sm',
                    onClick: () => openReunionFormModal(null),
                  },
                  icon('plus', { size: 15 }),
                  el('span', { text: 'Programar reunión' })
                )
              : null
          )
        )
      );
    } else {
      if (proxima) {
        host.appendChild(renderReunionCard(proxima, { featured: true }));
      }
      const rest = programadas.filter((r) => r.id !== proxima?.id);
      if (rest.length) {
        host.appendChild(el('div', { className: 'outings-section-label', text: 'Otras reuniones programadas' }));
        host.appendChild(el('div', { className: 'outings-grid' }, rest.map((r) => renderReunionCard(r))));
      }
    }
  } else {
    if (!historial.length) {
      host.appendChild(
        el(
          'section',
          { className: 'card' },
          renderEmptyState(
            'Sin historial de reuniones aún',
            'Las reuniones realizadas o canceladas se guardarán aquí como registro.'
          )
        )
      );
    } else {
      host.appendChild(el('div', { className: 'outings-grid' }, historial.map((r) => renderReunionCard(r))));
    }
  }
}
