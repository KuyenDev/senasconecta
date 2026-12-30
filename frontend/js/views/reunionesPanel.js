/**
 * Módulo de Reuniones y Asignaciones (dentro de la sección Programas · Señas Osorno):
 * - Muestra próximas reuniones e historial con modalidad destacada:
 *   "100% en Señas (LSCh)" vs "Interpretada · Los Notros".
 * - Cubre discurso público (video grabado, invitado o local), intérpretes por parte,
 *   equipo técnico (video, Zoom, apoyo), asignaciones de la reunión y acceso directo a Zoom.
 * - Administración exclusiva para @KuyenDev con plantillas rápidas de 1 toque y duplicación.
 */

import {
  formatEasyTimeLabel,
  getUiMode,
  getVisualIconForMeetingPart,
  renderMeetingPartPictogramSvg,
  renderVisualSceneSvg,
  renderVisualScheduleStrip,
  renderVisualStatusIcon,
  simplifyMeetingRoleLabel,
} from '../accessibility.js';
import { refreshReferenceData, syncRemoteDataFromCloud } from '../api.js';
import { buildReunionCalendarEvent, openAddToCalendarModal } from '../calendarExport.js';
import { isCloudBackendEnabled, submitProposal } from '../cloudApi.js';
import {
  closeModal,
  openModal,
  renderEmptyState,
  showToast,
} from '../components.js';
import {
  createReunion,
  deleteReunion,
  setItemImmediateNotify,
  updateReunion,
} from '../dataStore.js';
import { icon } from '../icons.js';
import { createNotifyAssignedToggle } from '../notifications.js';
import { openProposalsInboxModal } from '../proposalsPanel.js';
import { downloadReunionesExcelTemplate, parseReunionesSpreadsheetFile } from '../reunionesExcel.js';
import { state } from '../state.js';
import {
  canCurrentUserManageReuniones,
  createUserPicker,
  isBrotherOnlyMeetingPart,
  renderUserChip,
  resolveAssignedUser,
} from '../userDirectory.js';
import { clearNode, createBadge, el, formatDate } from '../utils.js';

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
  const speakerResolved = resolveAssignedUser({
    usuarioId: reunion.discurso_orador_usuario_id,
    name: reunion.discurso_orador,
  });
  const speakerName = speakerResolved.displayName;
  if (!reunion.discurso_tipo && !speakerName && !reunion.discurso_titulo) return '';
  const typeLabel = DISCURSO_LABELS[reunion.discurso_tipo] || 'Discurso público';
  const extra = [speakerName, reunion.discurso_titulo].filter(Boolean).join(' — ');
  return extra ? `${typeLabel}: ${extra}` : typeLabel;
}

function normSortText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveVideoZoomTech(eq) {
  const e = eq && typeof eq === 'object' ? eq : {};
  const name = String(e.video || e.audio_zoom || '').trim();
  const usuarioId = e.video_usuario_id || e.audio_zoom_usuario_id || null;
  return { name, usuarioId };
}

function getMeetingPartPriority(parte, kind = 'asignacion') {
  if (kind === 'video_zoom') return 100;
  if (kind === 'acomodador') return 92;
  const p = normSortText(parte);

  if (kind === 'interprete' || /\binterpret\w*/.test(p)) {
    if (p.includes('discurs')) return 71;
    if (p.includes('tesoros') || p.includes('perlas') || p.includes('maestros') || p.includes('vida')) return 72;
    if (p.includes('atalaya')) return 73;
    if (p.includes('comentar')) return 74;
    return 75;
  }

  if (/\bpresiden\w*/.test(p)) return 10;
  if (/\bdiscurs\w*|\borador\w*/.test(p)) return 20;
  if (p.includes('oracion inicial') || p === 'oracion 1') return 25;
  if (p.includes('tesoros') || /^1\./.test(p)) return 35;
  if (p.includes('perlas') || /^2\./.test(p)) return 40;
  if ((p.includes('lectura') && !p.includes('atalaya')) || /^3\./.test(p)) return 45;
  if (p.includes('empecemos conversaciones') || /^4\./.test(p)) return 50;
  if (p.includes('hagamos revisitas') || p.includes('revisita') || /^5\./.test(p)) return 51;
  if (p.includes('hagamos discipulos') || p.includes('discipul') || /^6\./.test(p)) return 52;
  if (p.includes('maestros') || p.includes('demostracion') || p.includes('conversacion')) return 53;
  if (p.includes('vida cristiana') || p.includes('necesidades') || /^7\./.test(p) || /\b(dis|nec)\b/.test(p)) return 55;
  if (p.includes('estudio biblico') || /^8\./.test(p) || /\bebc\b/.test(p)) return 60;
  if (p.includes('atalaya') && p.includes('conductor')) return 64;
  if (p.includes('atalaya') && !p.includes('lector')) return 65;
  if (p.includes('lector')) return 68;
  if (p.includes('comentar')) return 76;
  if (p.includes('oracion final') || p === 'oracion' || p === 'oracion 2') return 85;
  if (p.includes('acomodador') || p.includes('apoyo')) return 92;
  if (p.includes('video') || p.includes('zoom') || p.includes('audio')) return 100;
  return 80;
}

function renderAssigneeChips({ usuarioId = null, persona = '', ayudanteUsuarioId = null, ayudante = '' }, size = 'xs') {
  const primary = renderUserChip({
    usuarioId,
    name: persona,
    size,
    fallbackText: 'Por definir',
  });
  if (!ayudante && !ayudanteUsuarioId) return primary;
  return el(
    'div',
    { className: 'reunion-assign-people' },
    primary,
    renderUserChip({
      usuarioId: ayudanteUsuarioId,
      name: ayudante,
      size,
    })
  );
}

function buildOrderedMeetingAssignments(reunion) {
  const eq = reunion.equipo_tecnico || {};
  const vz = resolveVideoZoomTech(eq);
  const items = [];
  let seq = 0;

  for (const item of reunion.asignaciones || []) {
    if (!item?.parte && !item?.persona && !item?.usuario_id && !item?.ayudante && !item?.ayudante_usuario_id) continue;
    items.push({
      kind: 'asignacion',
      label: item.parte || 'Asignación',
      persona: item.persona || '',
      usuarioId: item.usuario_id || null,
      ayudante: item.ayudante || '',
      ayudanteUsuarioId: item.ayudante_usuario_id || null,
      iconName: 'list',
      priority: getMeetingPartPriority(item.parte, 'asignacion'),
      seq: seq++,
    });
  }

  for (const item of reunion.interpretes || []) {
    if (!item?.parte && !item?.persona && !item?.usuario_id) continue;
    const rawPart = String(item.parte || '').trim();
    const label = !rawPart
      ? 'Intérprete'
      : /^int[eé]rprete/i.test(rawPart)
        ? rawPart
        : `Intérprete · ${rawPart}`;
    items.push({
      kind: 'interprete',
      label,
      persona: item.persona || '',
      usuarioId: item.usuario_id || null,
      ayudante: item.ayudante || '',
      ayudanteUsuarioId: item.ayudante_usuario_id || null,
      iconName: 'interpreter',
      priority: getMeetingPartPriority(rawPart, 'interprete'),
      seq: seq++,
    });
  }

  if (eq.acomodador || eq.acomodador_usuario_id) {
    items.push({
      kind: 'acomodador',
      label: 'Apoyo / Salón',
      persona: eq.acomodador || '',
      usuarioId: eq.acomodador_usuario_id || null,
      ayudante: '',
      ayudanteUsuarioId: null,
      iconName: 'users',
      priority: 92,
      seq: seq++,
    });
  }

  if (vz.name || vz.usuarioId) {
    items.push({
      kind: 'video_zoom',
      label: 'Video / Zoom',
      persona: vz.name,
      usuarioId: vz.usuarioId,
      ayudante: '',
      ayudanteUsuarioId: null,
      iconName: 'video',
      priority: 100,
      seq: seq++,
    });
  }

  return items.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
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
  const canManageReuniones = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManageReuniones()));
  const requiresApproval = Boolean(!isAdmin && canManageReuniones);

  // ==========================================================================
  // Modal de programa completo de una reunión
  // ==========================================================================

  async function confirmAndDeleteReunion(reunion) {
    if (!reunion?.id) return;
    const { openConfirmModal } = await loadAdminModals();
    openConfirmModal({
      title: requiresApproval ? 'Proponer eliminar reunión' : 'Eliminar reunión',
      message: requiresApproval
        ? `¿Enviar solicitud al administrador para eliminar la reunión del ${formatReunionDateLong(reunion.fecha)}?`
        : `¿Seguro que deseas eliminar la reunión del ${formatReunionDateLong(reunion.fecha)}?`,
      confirmLabel: requiresApproval ? 'Enviar solicitud' : 'Sí, eliminar',
      danger: true,
      onConfirm: async () => {
        if (requiresApproval) {
          await submitProposal({
            tipo: 'reunion_eliminar',
            payload: { reunion_id: reunion.id },
          });
          await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
            state.meta = {
              ...(state.meta || {}),
              pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
            };
          });
          showToast('Solicitud de eliminación enviada para confirmación.', 'success');
        } else {
          deleteReunion(reunion.id);
          await refreshReferenceData(false);
          showToast('Reunión eliminada.', 'info');
        }
        await onMutated();
      },
    });
  }

  function openReunionDetailModal(reunion) {
    const eq = reunion.equipo_tecnico || {};
    const vz = resolveVideoZoomTech(eq);
    const hasTech = Boolean(vz.name || vz.usuarioId || eq.acomodador || eq.acomodador_usuario_id);
    const hasZoom = Boolean(reunion.zoom_url || reunion.zoom_id || reunion.zoom_clave);
    const discursoTxt = formatDiscursoSummary(reunion);
    const interpretes = [...(reunion.interpretes || [])].sort(
      (a, b) => getMeetingPartPriority(a.parte, 'interprete') - getMeetingPartPriority(b.parte, 'interprete')
    );
    const asignaciones = [...(reunion.asignaciones || [])].sort(
      (a, b) => getMeetingPartPriority(a.parte, 'asignacion') - getMeetingPartPriority(b.parte, 'asignacion')
    );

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
                renderUserChip({
                  usuarioId: item.usuario_id,
                  name: item.persona,
                  size: 'sm',
                  fallbackText: 'Por definir',
                })
              )
            )
          )
        )
      : null;

    const techSection = hasTech
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Apoyo técnico y Video / Zoom' })),
          el(
            'div',
            { className: 'detail-kv-grid' },
            eq.acomodador || eq.acomodador_usuario_id
              ? el(
                  'div',
                  {},
                  el('span', { className: 'detail-label', text: 'Apoyo / Salón' }),
                  el('span', { className: 'detail-val' }, renderUserChip({ usuarioId: eq.acomodador_usuario_id, name: eq.acomodador, size: 'sm' }))
                )
              : null,
            vz.name || vz.usuarioId
              ? el(
                  'div',
                  {},
                  el('span', { className: 'detail-label', text: 'Video / Zoom' }),
                  el('span', { className: 'detail-val' }, renderUserChip({ usuarioId: vz.usuarioId, name: vz.name, size: 'sm' }))
                )
              : null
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
                renderAssigneeChips(
                  {
                    usuarioId: item.usuario_id,
                    persona: item.persona,
                    ayudanteUsuarioId: item.ayudante_usuario_id,
                    ayudante: item.ayudante,
                  },
                  'sm'
                )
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
      asignacionesSection,
      interpretesSection,
      techSection,
      zoomSection,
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
    if (canManageReuniones) {
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          style: { marginRight: 'auto' },
          text: requiresApproval ? 'Proponer eliminar' : 'Eliminar',
          onClick: () => confirmAndDeleteReunion(reunion),
        })
      );
      if (isAdmin && reunion.estado === 'programada') {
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

    if (reunion.estado !== 'cancelada') {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Añadir esta reunión a tu calendario',
            onClick: () => openAddToCalendarModal(buildReunionCalendarEvent(reunion, buildOrderedMeetingAssignments(reunion))),
          },
          icon('calendarPlus', { size: 14 }),
          el('span', { text: 'Calendario' })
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

  function createRoleRowsEditor(
    initialRows,
    { partPlaceholder, personPlaceholder, addLabel, genderFilter = null, groupByGender = false, smartGenderByPart = false, allowHelper = false }
  ) {
    const listHost = el('div', { className: 'reunion-role-editor-list' });
    let rows = (initialRows || []).map((r) => ({
      parte: r.parte || '',
      persona: r.persona || '',
      usuario_id: r.usuario_id || null,
      ayudante: r.ayudante || '',
      ayudante_usuario_id: r.ayudante_usuario_id || null,
      showHelper: Boolean(r.ayudante || r.ayudante_usuario_id),
    }));

    function render() {
      clearNode(listHost);
      if (!rows.length) {
        listHost.appendChild(
          el('p', { className: 'field-hint', style: { margin: '2px 0' }, text: 'Sin filas todavía. Usa el botón de abajo para agregar.' })
        );
        return;
      }
      rows.forEach((row, idx) => {
        const resolveRowFilter = (partText) =>
          smartGenderByPart ? (isBrotherOnlyMeetingPart(partText) ? 'M' : null) : genderFilter;

        const personPicker = createUserPicker({
          initialUsuarioId: row.usuario_id || null,
          initialName: row.persona || '',
          emptyLabel: personPlaceholder,
          placeholder: personPlaceholder,
          compact: true,
          genderFilter: resolveRowFilter(row.parte),
          groupByGender,
          onChange: (val) => {
            row.usuario_id = val.usuario_id;
            row.persona = val.nombre;
          },
        });
        const helperPicker = allowHelper && row.showHelper
          ? createUserPicker({
              initialUsuarioId: row.ayudante_usuario_id || null,
              initialName: row.ayudante || '',
              emptyLabel: 'Ayudante / pareja (opcional)',
              placeholder: 'Ayudante / pareja…',
              compact: true,
              genderFilter: null,
              groupByGender: true,
              onChange: (val) => {
                row.ayudante_usuario_id = val.usuario_id;
                row.ayudante = val.nombre;
              },
            })
          : null;
        const inParte = el('input', {
          type: 'text',
          className: 'input input-sm',
          value: row.parte,
          placeholder: partPlaceholder,
          ariaLabel: partPlaceholder,
          onInput: () => {
            row.parte = inParte.value;
            if (smartGenderByPart) {
              personPicker.setGenderFilter(resolveRowFilter(row.parte));
            }
          },
        });
        const btnHelperToggle = allowHelper
          ? el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-xs',
              text: row.showHelper ? '− Pareja' : '+ Pareja',
              title: row.showHelper ? 'Quitar ayudante / pareja' : 'Agregar ayudante / pareja',
              onClick: () => {
                if (row.showHelper) {
                  row.showHelper = false;
                  row.ayudante = '';
                  row.ayudante_usuario_id = null;
                } else {
                  row.showHelper = true;
                }
                render();
              },
            })
          : null;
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
        const rowWrap = el(
          'div',
          { className: 'reunion-role-editor-item' },
          el('div', { className: 'reunion-role-editor-row' }, inParte, personPicker.node, btnDel),
          allowHelper
            ? el(
                'div',
                { className: 'reunion-role-editor-helper-row' },
                helperPicker ? helperPicker.node : null,
                btnHelperToggle
              )
            : null
        );
        listHost.appendChild(rowWrap);
      });
    }

    render();

    const btnAdd = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        onClick: () => {
          rows.push({ parte: '', persona: '', usuario_id: null, ayudante: '', ayudante_usuario_id: null, showHelper: false });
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
          .map((r) => ({
            parte: String(r.parte || '').trim(),
            persona: String(r.persona || '').trim(),
            usuario_id: r.usuario_id || null,
            ayudante: String(r.ayudante || '').trim(),
            ayudante_usuario_id: r.ayudante_usuario_id || null,
          }))
          .filter((r) => r.parte || r.persona || r.usuario_id || r.ayudante || r.ayudante_usuario_id),
      setRows: (nextRows) => {
        rows = (nextRows || []).map((r) => ({
          parte: r.parte || '',
          persona: r.persona || '',
          usuario_id: r.usuario_id || null,
          ayudante: r.ayudante || '',
          ayudante_usuario_id: r.ayudante_usuario_id || null,
          showHelper: Boolean(r.ayudante || r.ayudante_usuario_id),
        }));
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

    const discursoOradorPicker = createUserPicker({
      id: 'reu-disc-orador',
      initialUsuarioId: existing?.discurso_orador_usuario_id || null,
      initialName: existing?.discurso_orador || '',
      emptyLabel: 'Sin asignar / Video',
      placeholder: 'Nombre del discursante o referencia del video',
      genderFilter: 'M',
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
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-disc-orador', text: 'Discursante / Video' }), discursoOradorPicker.node),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-disc-titulo', text: 'Tema (opcional)' }), inDiscursoTitulo)
      )
    );

    const interpretesEditor = createRoleRowsEditor(existing?.interpretes || [], {
      partPlaceholder: 'Parte (ej. Atalaya, Comentarios, Discurso)',
      personPlaceholder: 'Intérprete (hermanos o hermanas)',
      addLabel: 'Agregar intérprete',
      groupByGender: true,
    });

    const interpretesSection = el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('interpreter', { size: 15 }), el('span', { text: 'Intérpretes (hermanos y hermanas)' })),
      interpretesEditor.node
    );

    const asignacionesEditor = createRoleRowsEditor(existing?.asignaciones || [], {
      partPlaceholder: 'Asignación (ej. Presidente, Atalaya, Comentarios, Empecemos conversaciones…)',
      personPlaceholder: 'Hermano/a asignado',
      addLabel: 'Agregar asignación',
      smartGenderByPart: true,
      groupByGender: true,
      allowHelper: true,
    });

    const initialVz = resolveVideoZoomTech(existing?.equipo_tecnico);
    const videoZoomPicker = createUserPicker({
      id: 'reu-video',
      initialUsuarioId: initialVz.usuarioId,
      initialName: initialVz.name,
      emptyLabel: 'Sin asignar',
      placeholder: 'Quién maneja Video y Zoom',
      genderFilter: null,
      groupByGender: true,
    });
    const acomodadorPicker = createUserPicker({
      id: 'reu-acomodador',
      initialUsuarioId: existing?.equipo_tecnico?.acomodador_usuario_id || null,
      initialName: existing?.equipo_tecnico?.acomodador || '',
      emptyLabel: 'Sin asignar',
      placeholder: 'Apoyo / acomodador (opcional)',
      genderFilter: 'M',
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
                  { parte: 'Comentarios', persona: '' },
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

    const notifyToggle = createNotifyAssignedToggle({
      id: 'reu-notify-assigned',
      checked: true,
      label: 'Informar ahora a los asignados',
    });

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: requiresApproval
        ? isEdit
          ? 'Enviar cambios para confirmación'
          : 'Enviar para confirmación'
        : isEdit
          ? 'Guardar cambios'
          : 'Programar reunión',
      onClick: async () => {
        errorBox.classList.add('hidden');
        try {
          if (!inFecha.value) {
            throw new Error('Selecciona la fecha de la reunión.');
          }
          const tipoReu = tipoChips.getValue();
          const mod = modalidadChips.getValue();
          const oradorVal = discursoOradorPicker.getValue();
          const videoZoomVal = videoZoomPicker.getValue();
          const acomVal = acomodadorPicker.getValue();
          const shouldNotifyNow = notifyToggle.isChecked();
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
            discurso_orador: tipoReu === 'entre_semana' ? '' : oradorVal.nombre,
            discurso_orador_usuario_id: tipoReu === 'entre_semana' ? null : oradorVal.usuario_id,
            discurso_titulo: tipoReu === 'entre_semana' ? '' : inDiscursoTitulo.value.trim(),
            interpretes: mod === 'completa_senas' ? [] : interpretesEditor.getRows(),
            equipo_tecnico: {
              video: videoZoomVal.nombre,
              video_usuario_id: videoZoomVal.usuario_id,
              audio_zoom: '',
              audio_zoom_usuario_id: null,
              acomodador: acomVal.nombre,
              acomodador_usuario_id: acomVal.usuario_id,
            },
            asignaciones: asignacionesEditor.getRows(),
            notas: inNotas.value.trim(),
            estado: estadoChips.getValue(),
          };
          if (requiresApproval) {
            btnSave.disabled = true;
            await submitProposal({
              tipo: isEdit ? 'reunion_editar' : 'reunion_crear',
              payload: isEdit
                ? { reunion_id: existing.id, reunion: payload, notificar_asignados: shouldNotifyNow }
                : { reunion: payload, notificar_asignados: shouldNotifyNow },
            });
            await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
              state.meta = {
                ...(state.meta || {}),
                pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
              };
            });
            showToast('Propuesta enviada. Se publicará cuando el administrador la confirme.', 'success');
          } else {
            if (isEdit) {
              const updated = updateReunion(existing.id, payload);
              setItemImmediateNotify('reuniones', updated?.id || existing.id, shouldNotifyNow);
              showToast(
                shouldNotifyNow
                  ? 'Reunión actualizada.'
                  : 'Reunión actualizada (sin aviso inmediato; se mantienen los 3 recordatorios).',
                'success'
              );
            } else {
              const created = createReunion(payload);
              setItemImmediateNotify('reuniones', created?.id, shouldNotifyNow);
              showToast(
                shouldNotifyNow
                  ? 'Reunión agregada.'
                  : 'Reunión agregada (sin aviso inmediato; se mantienen los 3 recordatorios).',
                'success'
              );
            }
            await refreshReferenceData(false);
          }
          closeModal();
          await onMutated();
        } catch (err) {
          btnSave.disabled = false;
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
        requiresApproval
          ? el('div', {
              className: 'alert alert-info',
              style: { margin: 0 },
              text: 'Tus cambios se enviarán al administrador para su confirmación antes de quedar publicados en el programa oficial.',
            })
          : null,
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
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('list', { size: 15 }), el('span', { text: 'Asignaciones de la reunión' })),
          el('p', {
            className: 'field-hint',
            style: { margin: '0 0 8px' },
            text: 'Partes de dirección (Presidente, Oración, Discurso, Conductor, Lector) muestran solo hermanos; interpretación, Atalaya y comentarios permiten hermanos y hermanas.',
          }),
          asignacionesEditor.node
        ),
        interpretesSection,
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('video', { size: 15 }), el('span', { text: 'Video / Zoom y apoyo técnico' })),
          el(
            'div',
            { className: 'reunion-tech-grid' },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-video', text: 'Video / Zoom' }), videoZoomPicker.node),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reu-acomodador', text: 'Apoyo / Salón (opcional)' }), acomodadorPicker.node)
          )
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
        ),
        notifyToggle.node
      ),
      footer: [
        isEdit && canManageReuniones
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                style: { marginRight: 'auto' },
                onClick: () => confirmAndDeleteReunion(existing),
              },
              icon('trash', { size: 14 }),
              el('span', { text: requiresApproval ? 'Proponer eliminar' : 'Eliminar reunión' })
            )
          : null,
        el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ].filter(Boolean),
    });
  }

  // ==========================================================================
  // Modal para subir planilla Excel (.xlsx) o CSV con asignaciones de reuniones
  // ==========================================================================

  function openReunionesExcelImportModal() {
    let parsedResult = null;

    const errBox = el('div', { className: 'alert alert-error hidden' });
    const previewHost = el('div', { style: { display: 'grid', gap: '10px' } });
    const excelNotifyToggle = createNotifyAssignedToggle({
      id: 'reu-excel-notify-assigned',
      checked: true,
      label: 'Informar ahora a los asignados de esta planilla',
    });
    const inFile = el('input', {
      id: 'reu-excel-file',
      type: 'file',
      className: 'input',
      accept: '.xlsx,.csv,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv',
    });

    const btnImport = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        disabled: true,
        onClick: async () => {
          if (!parsedResult || !parsedResult.reuniones.length) return;
          errBox.classList.add('hidden');
          btnImport.disabled = true;
          const shouldNotifyNow = excelNotifyToggle.isChecked();
          try {
            if (requiresApproval) {
              await submitProposal({
                tipo: 'reuniones_lote',
                payload: {
                  archivo: parsedResult.archivo,
                  reuniones: parsedResult.reuniones,
                  notificar_asignados: shouldNotifyNow,
                },
              });
              await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                state.meta = {
                  ...(state.meta || {}),
                  pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                };
              });
              showToast(
                `Planilla con ${parsedResult.reuniones.length} reunión(es) enviada para confirmación del administrador.`,
                'success'
              );
            } else {
              const existingMap = new Map();
              for (const item of reunionesData?.items || []) {
                existingMap.set(`${item.fecha}::${item.tipo_reunion}`, item);
              }
              let createdCount = 0;
              let updatedCount = 0;
              for (const reu of parsedResult.reuniones) {
                const key = `${reu.fecha}::${reu.tipo_reunion}`;
                const match = existingMap.get(key);
                if (match) {
                  const updated = updateReunion(match.id, reu);
                  setItemImmediateNotify('reuniones', updated?.id || match.id, shouldNotifyNow);
                  existingMap.set(key, updated);
                  updatedCount += 1;
                } else {
                  const created = createReunion(reu);
                  setItemImmediateNotify('reuniones', created?.id, shouldNotifyNow);
                  existingMap.set(key, created);
                  createdCount += 1;
                }
              }
              await refreshReferenceData(false);
              showToast(
                shouldNotifyNow
                  ? `Planilla aplicada: ${createdCount} nueva(s) y ${updatedCount} actualizada(s).`
                  : `Planilla aplicada (${createdCount} nueva(s), ${updatedCount} actualizada(s)) sin aviso inmediato.`,
                'success'
              );
            }
            closeModal();
            await onMutated();
          } catch (err) {
            errBox.textContent = err.message || 'No se pudo procesar la planilla.';
            errBox.classList.remove('hidden');
            btnImport.disabled = false;
          }
        },
      },
      icon('upload', { size: 15 }),
      el('span', {
        text: requiresApproval ? 'Enviar planilla para confirmación' : 'Importar al programa',
      })
    );

    inFile.addEventListener('change', async () => {
      errBox.classList.add('hidden');
      clearNode(previewHost);
      parsedResult = null;
      btnImport.disabled = true;

      const file = inFile.files && inFile.files[0];
      if (!file) return;

      previewHost.appendChild(el('p', { className: 'field-hint', text: 'Leyendo planilla…' }));
      try {
        const result = await parseReunionesSpreadsheetFile(file);
        parsedResult = result;
        clearNode(previewHost);

        const dates = result.reuniones.map((r) => r.fecha).sort();
        previewHost.appendChild(
          el(
            'div',
            { className: 'outing-pills' },
            createBadge(`${result.reuniones.length} reunión(es) detectadas`, 'badge-success'),
            dates.length
              ? createBadge(
                  dates[0] === dates[dates.length - 1]
                    ? formatDate(dates[0])
                    : `${formatDate(dates[0])} al ${formatDate(dates[dates.length - 1])}`,
                  'badge-info'
                )
              : null
          )
        );

        if (result.warnings.length) {
          previewHost.appendChild(
            el(
              'div',
              { className: 'alert alert-warning', style: { margin: 0, fontSize: '0.84rem' } },
              el('strong', { text: `Avisos (${result.warnings.length}): ` }),
              el('span', { text: result.warnings.slice(0, 4).join(' · ') })
            )
          );
        }

        const listEl = el(
          'ul',
          {
            className: 'activity-list',
            style: { maxHeight: '260px', overflowY: 'auto', paddingRight: '4px' },
          },
          result.reuniones.map((r) => {
            const mod = MODALIDAD_META[r.modalidad] || MODALIDAD_META.interpretada_los_notros;
            const details = [];
            if (r.discurso_orador) details.push(`Discurso: ${r.discurso_orador}`);
            if (r.asignaciones?.length) details.push(`${r.asignaciones.length} asignación(es)`);
            if (r.interpretes?.length) details.push(`${r.interpretes.length} intérprete(s)`);
            const vzPrev = resolveVideoZoomTech(r.equipo_tecnico);
            if (vzPrev.name) details.push(`Video / Zoom: ${vzPrev.name}`);
            return el(
              'li',
              { className: 'activity-item' },
              el(
                'div',
                { style: { minWidth: 0 } },
                el('div', {
                  className: 'activity-title',
                  text: `${formatReunionDateLong(r.fecha)} · ${r.hora || '—'}`,
                }),
                el('div', {
                  className: 'activity-meta',
                  text: details.join(' · ') || r.lugar || 'Reunión programada',
                })
              ),
              createBadge(mod.shortLabel, mod.badgeClass)
            );
          })
        );
        previewHost.appendChild(listEl);
        btnImport.disabled = false;
      } catch (err) {
        clearNode(previewHost);
        errBox.textContent = err.message || 'No se pudo leer el archivo seleccionado.';
        errBox.classList.remove('hidden');
      }
    });

    openModal({
      title: 'Subir Excel de reuniones y asignaciones',
      size: 'lg',
      body: el(
        'div',
        { style: { display: 'grid', gap: '14px' } },
        requiresApproval
          ? el('div', {
              className: 'alert alert-info',
              style: { margin: 0 },
              text: 'La planilla completa se enviará al administrador para revisión y confirmación antes de publicarse.',
            })
          : null,
        el(
          'div',
          {
            className: 'detail-note-callout',
            style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', margin: 0 },
          },
          el(
            'div',
            { style: { flex: '1 1 240px' } },
            el('strong', { style: { fontSize: '0.88rem' }, text: 'Planilla Excel (.xlsx) o CSV' }),
            el('p', {
              className: 'field-hint',
              style: { margin: '2px 0 0' },
              text: 'Detecta fecha, hora, modalidad, discursante, intérpretes, video, Zoom y asignaciones, y vincula cada nombre a su cuenta.',
            })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-sm',
              onClick: () => {
                try {
                  downloadReunionesExcelTemplate();
                  showToast('Plantilla Excel descargada.', 'success');
                } catch (err) {
                  showToast(err.message || 'No se pudo generar la plantilla.', 'error');
                }
              },
            },
            icon('download', { size: 14 }),
            el('span', { text: 'Descargar plantilla (.xlsx)' })
          )
        ),
        el(
          'div',
          { className: 'form-group' },
          el('label', { className: 'label', htmlFor: 'reu-excel-file', text: 'Selecciona el archivo Excel o CSV' }),
          inFile
        ),
        errBox,
        previewHost,
        excelNotifyToggle.node
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnImport,
      ],
    });
  }

  // ==========================================================================
  // Tarjeta limpia de Reunión
  // ==========================================================================

  function renderReunionCard(reunion, { featured = false } = {}) {
    const uiMode = getUiMode();
    const isVisualMode = uiMode !== 'standard';
    const pureVisual = uiMode === 'visual';
    const discursoTxt = formatDiscursoSummary(reunion);
    const orderedAssignments = buildOrderedMeetingAssignments(reunion);
    const modDetalleLow = String(reunion.modalidad_detalle || '').toLowerCase();
    const sceneKey =
      reunion.modalidad === 'completa_senas'
        ? 'meeting_senas'
        : modDetalleLow.includes('zoom') || modDetalleLow.includes('poniente')
          ? 'meeting_zoom'
          : 'meeting_hall';

    const chipSize = pureVisual ? 'md' : isVisualMode ? 'sm' : 'xs';

    const assignmentsListEl = orderedAssignments.length
      ? el(
          'div',
          {
            className: `reunion-assign-list ${isVisualMode ? 'is-visual-mode' : ''} ${pureVisual ? 'is-pure-visual' : ''}`.trim(),
            ariaLabel: 'Asignaciones de la reunión',
          },
          orderedAssignments.map((item) => {
            if (pureVisual) {
              return el(
                'div',
                { className: `reunion-assign-row ${item.kind === 'video_zoom' || item.kind === 'acomodador' ? 'is-tech' : ''}`.trim() },
                renderMeetingPartPictogramSvg(item.label, item.kind, { size: 36 }),
                renderAssigneeChips(
                  {
                    usuarioId: item.usuarioId,
                    persona: item.persona,
                    ayudanteUsuarioId: item.ayudanteUsuarioId,
                    ayudante: item.ayudante,
                  },
                  'md'
                )
              );
            }
            const partIconName = isVisualMode ? getVisualIconForMeetingPart(item.label, item.kind) : item.iconName;
            const roleText = isVisualMode ? simplifyMeetingRoleLabel(item.label, { pureVisual: false }) : item.label;
            return el(
              'div',
              { className: `reunion-assign-row ${item.kind === 'video_zoom' || item.kind === 'acomodador' ? 'is-tech' : ''}`.trim() },
              el(
                'span',
                { className: 'reunion-assign-role' },
                icon(partIconName, { size: isVisualMode ? 17 : 13 }),
                el('span', { text: roleText })
              ),
              renderAssigneeChips(
                {
                  usuarioId: item.usuarioId,
                  persona: item.persona,
                  ayudanteUsuarioId: item.ayudanteUsuarioId,
                  ayudante: item.ayudante,
                },
                chipSize
              )
            );
          })
        )
      : null;

    const pills = [];
    if (!pureVisual && !reunion.zoom_url && reunion.zoom_id) {
      pills.push(el('span', { className: 'comm-chip is-muted' }, icon('video', { size: 13 }), el('span', { text: `Zoom ID: ${reunion.zoom_id}` })));
    }

    const visualHeader = isVisualMode
      ? el(
          'div',
          { className: 'visual-card-header' },
          el(
            'div',
            { className: 'visual-banner-top', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: 0 } },
              renderVisualSceneSvg(sceneKey, { size: 58 }),
              pureVisual
                ? el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    el('span', { className: 'visual-symbol-pill' }, icon('lsch', { size: 18 }), el('strong', { text: 'LSCh' })),
                    reunion.zoom_url || sceneKey === 'meeting_zoom'
                      ? el('span', { className: 'visual-symbol-pill is-blue' }, icon('video', { size: 18 }), el('strong', { text: 'Z' }))
                      : null,
                    reunion.discurso_tipo === 'video_grabado'
                      ? el('span', { className: 'visual-symbol-pill' }, icon('video', { size: 16 }), el('strong', { text: '▶' }))
                      : null
                  )
                : el(
                    'div',
                    { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                    featured ? el('span', { className: 'outing-featured-kicker', text: 'Próxima reunión' }) : null,
                    el('h3', {
                      className: 'outing-card-title',
                      text: formatReunionHeading(reunion),
                    }),
                    el('div', {
                      className: 'outing-card-date',
                      text: [
                        formatReunionDateLong(reunion.fecha),
                        formatEasyTimeLabel(reunion.hora),
                        reunion.lugar,
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    })
                  )
            ),
            pureVisual ? renderVisualStatusIcon(reunion.estado) : createStatusChip(reunion.estado)
          ),
          renderVisualScheduleStrip(reunion.fecha, reunion.hora, { pureVisual }),
          !pureVisual ? el('div', { className: 'reunion-mod-row' }, createModalidadChip(reunion)) : null
        )
      : null;

    return el(
      'article',
      { className: `${featured ? 'outing-hero-card' : 'outing-card'} ${isVisualMode ? 'is-visual-mode' : ''} ${pureVisual ? 'is-pure-visual' : ''}`.trim() },
      visualHeader ||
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
      !isVisualMode ? el('div', { className: 'reunion-mod-row' }, createModalidadChip(reunion)) : null,
      !isVisualMode
        ? el(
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
          )
        : !pureVisual && discursoTxt
          ? el(
              'div',
              { className: 'outing-fact', style: { fontWeight: 600 } },
              icon(reunion.discurso_tipo === 'video_grabado' ? 'video' : 'user', { size: 17 }),
              el('span', { text: discursoTxt })
            )
          : null,
      assignmentsListEl,
      pills.length ? el('div', { className: 'outing-pills' }, ...pills) : null,
      el(
        'div',
        { className: 'outing-card-actions' },
        reunion.zoom_url && isVisualMode
          ? el(
              'a',
              {
                href: reunion.zoom_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: `btn btn-primary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Entrar a Zoom',
                ariaLabel: 'Entrar a Zoom',
              },
              icon('video', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Entrar Zoom' }) : null
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: `btn ${!isVisualMode && featured ? 'btn-primary' : 'btn-secondary'} btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
            title: 'Ver programa',
            ariaLabel: 'Ver programa',
            onClick: () => openReunionDetailModal(reunion),
          },
          icon(pureVisual ? 'eye' : 'list', { size: pureVisual ? 20 : isVisualMode ? 16 : 14 }),
          !pureVisual ? el('span', { text: 'Ver programa' }) : null
        ),
        reunion.zoom_url && !isVisualMode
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
        reunion.estado !== 'cancelada'
          ? el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Añadir esta reunión a tu calendario',
                ariaLabel: 'Añadir esta reunión a tu calendario',
                onClick: () => openAddToCalendarModal(buildReunionCalendarEvent(reunion, orderedAssignments)),
              },
              icon('calendarPlus', { size: pureVisual ? 20 : 14 }),
              !pureVisual ? el('span', { text: 'Calendario' }) : null
            )
          : null,
        canManageReuniones
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: requiresApproval ? 'Proponer edición de reunión' : 'Editar reunión',
                ariaLabel: requiresApproval ? 'Proponer edición de reunión' : 'Editar reunión',
                onClick: () => openReunionFormModal(reunion),
              },
              icon('edit', { size: pureVisual ? 19 : 15 })
            )
          : null,
        canManageReuniones
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn is-danger',
                title: requiresApproval ? 'Proponer eliminar reunión' : 'Eliminar reunión',
                ariaLabel: requiresApproval ? 'Proponer eliminar reunión' : 'Eliminar reunión',
                onClick: () => confirmAndDeleteReunion(reunion),
              },
              icon('trash', { size: pureVisual ? 19 : 15 })
            )
          : null
      )
    );
  }

  // ==========================================================================
  // Sub-barra Próximas / Historial + Botón Nueva reunión
  // ==========================================================================

  const pureVisualSec = getUiMode() === 'visual';
  const btnProx = el(
    'button',
    {
      type: 'button',
      className: `segment-btn ${activeSubTab === 'proximas' ? 'is-active' : ''}`.trim(),
      title: `Próximas (${programadas.length})`,
      ariaLabel: `Próximas (${programadas.length})`,
      onClick: () => onSubTabChange('proximas'),
    },
    pureVisualSec ? icon('clock', { size: 18 }) : null,
    el('span', { text: pureVisualSec ? String(programadas.length) : `Próximas (${programadas.length})` })
  );
  const btnHist = el(
    'button',
    {
      type: 'button',
      className: `segment-btn ${activeSubTab === 'historial' ? 'is-active' : ''}`.trim(),
      title: `Historial (${historial.length})`,
      ariaLabel: `Historial (${historial.length})`,
      onClick: () => onSubTabChange('historial'),
    },
    pureVisualSec ? icon('checkCircle', { size: 18 }) : null,
    el('span', { text: pureVisualSec ? String(historial.length) : `Historial (${historial.length})` })
  );

  const topBar = el(
    'div',
    { className: 'predicacion-topbar' },
    el('div', { className: 'segment-control', role: 'tablist', ariaLabel: 'Filtro de reuniones' }, btnProx, btnHist),
    canManageReuniones
      ? el(
          'div',
          { className: 'row-actions', style: { flexWrap: 'wrap' } },
          requiresApproval && !pureVisualSec
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-outline btn-sm',
                  onClick: () => openProposalsInboxModal({ onResolved: onMutated }),
                },
                icon('clock', { size: 14 }),
                el('span', { text: 'Mis envíos' })
              )
            : null,
          !pureVisualSec
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  onClick: () => openReunionesExcelImportModal(),
                },
                icon('upload', { size: 15 }),
                el('span', { text: 'Subir Excel' })
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              className: `btn btn-primary btn-sm ${pureVisualSec ? 'visual-icon-btn' : ''}`.trim(),
              title: requiresApproval ? 'Proponer reunión' : 'Nueva reunión',
              ariaLabel: requiresApproval ? 'Proponer reunión' : 'Nueva reunión',
              onClick: () => openReunionFormModal(null),
            },
            icon('plus', { size: pureVisualSec ? 20 : 15 }),
            !pureVisualSec ? el('span', { text: requiresApproval ? 'Proponer reunión' : 'Nueva reunión' }) : null
          )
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
            canManageReuniones
              ? 'Programa la próxima reunión manualmente o sube una planilla Excel con todas las asignaciones.'
              : 'Cuando se publique el programa de la próxima reunión aparecerá aquí con sus asignaciones y enlace de Zoom.',
            canManageReuniones
              ? el(
                  'div',
                  { className: 'row-actions', style: { justifyContent: 'center', flexWrap: 'wrap' } },
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-secondary btn-sm',
                      onClick: () => openReunionesExcelImportModal(),
                    },
                    icon('upload', { size: 15 }),
                    el('span', { text: 'Subir Excel' })
                  ),
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-primary btn-sm',
                      onClick: () => openReunionFormModal(null),
                    },
                    icon('plus', { size: 15 }),
                    el('span', { text: requiresApproval ? 'Proponer reunión' : 'Programar reunión' })
                  )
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
