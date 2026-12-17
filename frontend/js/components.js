/**
 * Componentes accesibles reutilizables: modales, notificaciones, estados y fichas de consulta/edición.
 */

import { apiFetch, refreshReferenceData } from './api.js';
import { isCloudBackendEnabled } from './cloudApi.js';
import { deletePersonaVisit, duplicatePersona } from './dataStore.js';
import { getInitials, icon } from './icons.js';
import { state } from './state.js';
import { canCurrentUserManagePersonas } from './userDirectory.js';
import {
  buildGoogleMapsUrl,
  buildWazeUrl,
  buildWhatsAppUrl,
  clearNode,
  copyToClipboard,
  downloadBlob,
  el,
  formatDate,
  formatDateTime,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
  hasCoords,
  triBoolLabel,
} from './utils.js';

const EXPORT_FORMAT_META = {
  xlsx_simple: {
    prefix: 'senas_osorno_directorio',
    ext: 'xlsx',
    label: 'Excel simplificado (.xlsx)',
  },
  xlsx: {
    prefix: 'senas_osorno_completo',
    ext: 'xlsx',
    label: 'Excel completo (.xlsx)',
  },
  json: {
    prefix: 'senas_osorno_respaldo',
    ext: 'json',
    label: 'respaldo JSON',
  },
  csv: {
    prefix: 'senas_osorno_personas',
    ext: 'csv',
    label: 'planilla CSV',
  },
  kml: {
    prefix: 'senas_osorno_mapa',
    ext: 'kml',
    label: 'mapa Google Earth / My Maps (.kml)',
  },
};

const VISIT_TYPE_LABELS = {
  visita_presencial: 'Visita presencial',
  videollamada_lsch: 'Videollamada LSCh',
  mensaje_whatsapp: 'Mensaje / WhatsApp',
  no_encontrado: 'No estaba en casa',
  revisita_estudio: 'Revisita / Estudio',
  otro: 'Otro contacto',
};

export async function downloadExportFile(formato = 'xlsx_simple', filters = {}) {
  const meta = EXPORT_FORMAT_META[formato] || EXPORT_FORMAT_META.csv;
  try {
    const params = new URLSearchParams();
    params.set('formato', formato);
    for (const key of ['q', 'localidad_id', 'sector', 'estado', 'usa_lsch', 'etiqueta', 'sin_gps', 'sin_visita_dias', 'ids', 'sort', 'order']) {
      const value = filters?.[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        params.set(key, String(value));
      }
    }
    const response = await apiFetch(`/api/respaldos/exportar?${params.toString()}`, {
      rawResponse: true,
    });
    const blob = await response.blob();
    const stamp = new Date().toISOString().slice(0, 10);
    downloadBlob(blob, `${meta.prefix}_${stamp}.${meta.ext}`);
    const countNote = typeof response.count === 'number' ? ` (${response.count} registros)` : '';
    showToast(`Descarga de ${meta.label}${countNote} generada.`, 'success');
  } catch (err) {
    showToast(err.message || 'No fue posible generar la descarga.', 'error');
  }
}

let activeModalCleanup = null;

export function showToast(message, type = 'info') {
  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = el(
    'div',
    {
      className: `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`,
      role: 'status',
    },
    el('span', { text: message }),
    el(
      'button',
      {
        type: 'button',
        className: 'btn btn-xs',
        style: { background: 'rgba(255,255,255,0.16)', color: '#fff', minHeight: '26px' },
        ariaLabel: 'Cerrar notificación',
        onClick: () => toast.remove(),
      },
      '✕'
    )
  );

  region.appendChild(toast);
  setTimeout(() => {
    if (toast.isConnected) toast.remove();
  }, 5200);
}

export function renderLoading(message = 'Cargando información…') {
  return el(
    'div',
    { className: 'loading-box', role: 'status', ariaLive: 'polite' },
    el('div', { className: 'spinner', ariaHidden: 'true' }),
    el('span', { text: message })
  );
}

export function renderEmptyState(title, description, actionButton = null) {
  return el(
    'div',
    { className: 'empty-state' },
    el('p', { className: 'empty-state-title', text: title }),
    el('p', { className: 'empty-state-desc', text: description }),
    actionButton
  );
}

export function closeModal() {
  if (activeModalCleanup) {
    activeModalCleanup();
    activeModalCleanup = null;
  }
}

export function openModal({ title, body, footer = null, size = 'md', onClose = null }) {
  closeModal();

  const root = document.getElementById('modal-root');
  if (!root) return;

  const previousFocus = document.activeElement;
  clearNode(root);
  root.classList.remove('hidden');
  root.setAttribute('aria-hidden', 'false');

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'icon-btn',
      ariaLabel: 'Cerrar ventana',
      onClick: () => closeModal(),
    },
    '✕'
  );

  const sizeClass = size === 'sm' ? 'modal-sm' : size === 'lg' ? 'modal-lg' : '';

  const dialog = el(
    'div',
    {
      className: `modal-dialog ${sizeClass}`.trim(),
      role: 'dialog',
      ariaModal: 'true',
      ariaLabelledby: 'modal-title-heading',
    },
    el(
      'div',
      { className: 'modal-header' },
      el('h2', { id: 'modal-title-heading', className: 'modal-title', text: title }),
      closeBtn
    ),
    el('div', { className: 'modal-body' }, body),
    footer ? el('div', { className: 'modal-footer' }, footer) : null
  );

  const onBackdropClick = (e) => {
    if (e.target === root) closeModal();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = dialog.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  root.addEventListener('click', onBackdropClick);
  document.addEventListener('keydown', onKeyDown);
  root.appendChild(dialog);

  const firstInput = dialog.querySelector('input, select, textarea, button.btn-primary');
  if (firstInput) {
    firstInput.focus();
  } else {
    closeBtn.focus();
  }

  activeModalCleanup = () => {
    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch {
        // Ignorar errores al liberar recursos del modal
      }
    }
    root.removeEventListener('click', onBackdropClick);
    document.removeEventListener('keydown', onKeyDown);
    clearNode(root);
    root.classList.add('hidden');
    root.setAttribute('aria-hidden', 'true');
    if (previousFocus && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
  };
}

const STATUS_ICON_MAP = {
  confirmado: 'checkCircle',
  completado: 'checkCircle',
  requiere_visita: 'flag',
  en_curso: 'flag',
  por_confirmar: 'clock',
  pendiente_actualizacion: 'clock',
  pendiente: 'clock',
  inactivo: 'user',
};

const STATUS_SHORT_LABEL = {
  confirmado: 'Confirmado',
  requiere_visita: 'Visitar',
  por_confirmar: 'Por confirmar',
  pendiente_actualizacion: 'Actualizar',
  inactivo: 'Inactivo',
};

const MEDIO_VISUAL_META = {
  lsch: { iconName: 'lsch', label: 'LSCh', highlight: true },
  escrito: { iconName: 'writtenText', label: 'Escrita' },
  lectura_labial: { iconName: 'lipReading', label: 'Lectura labial' },
  bimodal: { iconName: 'bimodal', label: 'Bimodal', highlight: true },
  senas_caseras: { iconName: 'naturalSigns', label: 'Señas naturales', highlight: true },
  videollamada: { iconName: 'video', label: 'Videollamada', highlight: true },
  otro: { iconName: 'chat', label: 'Otro medio' },
};

/**
 * Chip visual de estado con icono + etiqueta (no depende solo del color).
 */
export function createStatusChip(estado, categorias = state.categorias, { compact = true } = {}) {
  const fullLabel = getCategoryLabel(categorias, 'estado_registro', estado, estado || 'Sin estado');
  const label = compact ? (STATUS_SHORT_LABEL[estado] || fullLabel) : fullLabel;
  const iconName = STATUS_ICON_MAP[estado] || 'tag';
  const badgeTone = estado === 'requiere_visita' ? 'badge-clay' : getStatusBadgeClass(estado);
  return el(
    'span',
    { className: `status-chip ${badgeTone}`, title: fullLabel },
    icon(iconName, { size: 12 }),
    el('span', { text: label })
  );
}

/**
 * Etiquetas visuales compactas de comunicación real de la persona (LSCh, escrita, intérprete, medio).
 * En tarjetas compactas (hideEmpty: true) evita repetir ruido cuando aún no hay datos cargados.
 */
export function buildCommChips(persona, categorias = state.categorias, { compact = true, hideEmpty = false } = {}) {
  const baseClass = compact ? 'comm-chip' : 'detail-comm-pill';
  const iconSize = compact ? 13 : 15;
  const chips = [];

  if (persona.usa_lsch === 1) {
    const nivelLabel =
      persona.nivel_lsch && persona.nivel_lsch !== 'no_aplica'
        ? getCategoryLabel(categorias, 'nivel_lsch', persona.nivel_lsch, '')
        : '';
    const text = nivelLabel ? `LSCh · ${nivelLabel}` : 'LSCh';
    chips.push(
      el(
        'span',
        { className: `${baseClass} ${compact ? 'is-lsch' : 'is-highlight'}` },
        icon('lsch', { size: iconSize }),
        el('span', { text })
      )
    );
  } else if (persona.usa_lsch === 0) {
    chips.push(
      el(
        'span',
        { className: `${baseClass} ${compact ? 'is-muted' : ''}`.trim() },
        icon('lsch', { size: iconSize }),
        el('span', { text: 'No usa LSCh' })
      )
    );
  }

  if (persona.medio_comunicacion) {
    const skipDupLsch = persona.medio_comunicacion === 'lsch' && persona.usa_lsch === 1;
    if (!skipDupLsch) {
      const meta = MEDIO_VISUAL_META[persona.medio_comunicacion];
      const fullLabel = getCategoryLabel(categorias, 'medio_comunicacion', persona.medio_comunicacion);
      const label = compact && meta ? meta.label : fullLabel;
      const highlightClass = meta?.highlight ? (compact ? 'is-lsch' : 'is-highlight') : '';
      chips.push(
        el(
          'span',
          { className: `${baseClass} ${highlightClass}`.trim() },
          icon(meta?.iconName || 'chat', { size: iconSize }),
          el('span', { text: label })
        )
      );
    }
  }

  if (persona.prefiere_escrita === 1 && persona.medio_comunicacion !== 'escrito') {
    chips.push(
      el(
        'span',
        { className: baseClass },
        icon('writtenText', { size: iconSize }),
        el('span', { text: 'Escrita' })
      )
    );
  }

  if (persona.necesita_interpretacion === 1) {
    chips.push(
      el(
        'span',
        { className: `${baseClass} ${compact ? 'is-interp' : 'is-highlight'}` },
        icon('interpreter', { size: iconSize }),
        el('span', { text: 'Intérprete' })
      )
    );
  }

  if (!chips.length && !hideEmpty) {
    chips.push(
      el(
        'span',
        { className: `${baseClass} is-muted` },
        icon('pendingCircle', { size: iconSize }),
        el('span', { text: compact ? 'Comunicación por confirmar' : 'Sin preferencias registradas aún' })
      )
    );
  }

  return chips;
}

function detailKv(label, value) {
  return el(
    'div',
    {},
    el('span', { className: 'detail-label', text: label }),
    el('span', { className: 'detail-val', text: value })
  );
}

export async function openPersonDetailModal(personId, onMutated = null) {
  openModal({
    title: 'Ficha',
    body: renderLoading('Cargando ficha…'),
  });

  try {
    const { persona } = await apiFetch(`/api/personas/${personId}`);
    const mapsUrl = buildGoogleMapsUrl(persona);
    const wazeUrl = buildWazeUrl(persona);
    const waUrl = buildWhatsAppUrl(persona.telefono);
    const coordsText = hasCoords(persona) ? `${persona.latitud}, ${persona.longitud}` : 'Sin coordenadas';
    const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);

    const visits = Array.isArray(persona.historial_visitas) ? persona.historial_visitas : [];
    const initials = getInitials(persona.nombre, persona.apellido);
    const toneClass = persona.estado ? `tone-${persona.estado}` : '';
    const commPills = buildCommChips(persona, state.categorias, { compact: false });

    const heroActions = el(
      'div',
      { className: 'detail-actions-bar' },
      mapsUrl
        ? el(
            'a',
            {
              href: mapsUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-secondary btn-xs',
            },
            icon('navigation', { size: 13 }),
            el('span', { text: 'Maps' })
          )
        : null,
      wazeUrl
        ? el(
            'a',
            {
              href: wazeUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-outline btn-xs',
            },
            icon('compass', { size: 13 }),
            el('span', { text: 'Waze' })
          )
        : null,
      waUrl
        ? el(
            'a',
            {
              href: waUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-secondary btn-xs',
            },
            icon('chat', { size: 13 }),
            el('span', { text: 'WhatsApp' })
          )
        : null
    );

    const locationItems = [
      detailKv('Localidad', persona.localidad_nombre || 'Sin asignar'),
      persona.sector ? detailKv('Sector', persona.sector) : null,
      detailKv('Dirección', persona.direccion || 'Sin dirección'),
      persona.referencia_acceso ? detailKv('Referencia', persona.referencia_acceso) : null,
      persona.disponibilidad ? detailKv('Disponibilidad', persona.disponibilidad) : null,
      persona.telefono ? detailKv('Teléfono', persona.telefono) : null,
      persona.fecha_ultima_visita ? detailKv('Última visita', formatDate(persona.fecha_ultima_visita)) : null,
    ].filter(Boolean);

    const body = el(
      'div',
      { className: 'detail-stack' },
      el(
        'div',
        { className: 'detail-hero' },
        el(
          'div',
          { className: 'detail-hero-id' },
          el('div', { className: `person-avatar detail-avatar ${toneClass}`.trim(), text: initials }),
          el(
            'div',
            {},
            el('div', { className: 'detail-name', text: fullName(persona) }),
            el(
              'div',
              { className: 'detail-subline' },
              el('span', { className: 'code-pill', text: persona.codigo_interno }),
              createStatusChip(persona.estado, state.categorias, { compact: false })
            )
          )
        ),
        heroActions
      ),
      Array.isArray(persona.etiquetas) && persona.etiquetas.length
        ? el(
            'div',
            { className: 'chip-group' },
            persona.etiquetas.map((t) =>
              el('span', { className: 'badge badge-gold' }, icon('tag', { size: 11 }), el('span', { text: t }))
            )
          )
        : null,
      el(
        'section',
        { className: 'detail-section-clean' },
        el('div', { className: 'detail-section-heading' }, icon('lsch', { size: 14 }), el('span', { text: 'Comunicación' })),
        el('div', { className: 'detail-comm-strip' }, commPills),
        persona.observaciones_comunicacion
          ? el(
              'div',
              { className: 'detail-note-callout' },
              el('span', { className: 'detail-label', text: 'Notas de comunicación' }),
              el('span', { text: persona.observaciones_comunicacion })
            )
          : null
      ),
      el(
        'section',
        { className: 'detail-section-clean' },
        el('div', { className: 'detail-section-heading' }, icon('pin', { size: 14 }), el('span', { text: 'Ubicación y contacto' })),
        el('div', { className: 'detail-kv-grid' }, locationItems)
      ),
      persona.observaciones || persona.proxima_accion
        ? el(
            'section',
            { className: 'detail-section-clean' },
            el('div', { className: 'detail-section-heading' }, icon('chat', { size: 14 }), el('span', { text: 'Notas y seguimiento' })),
            el(
              'div',
              { className: 'detail-note-callout' },
              persona.observaciones ? el('div', { text: persona.observaciones }) : null,
              persona.proxima_accion
                ? el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600', color: 'var(--forest-900)' } },
                    icon('flag', { size: 14 }),
                    el('span', { text: `Próxima acción: ${persona.proxima_accion}` })
                  )
                : null
            )
          )
        : null,
      visits.length || isAdmin
        ? el(
            'section',
            { className: 'detail-section-clean' },
            el(
              'div',
              { className: 'detail-section-heading' },
              icon('calendar', { size: 14 }),
              el('span', { text: `Historial de visitas (${visits.length})` })
            ),
            visits.length
              ? el(
                  'ul',
                  { className: 'activity-list' },
                  visits.map((v) =>
                    el(
                      'li',
                      { className: 'activity-item' },
                      el(
                        'div',
                        {},
                        el('strong', {
                          style: { fontSize: '0.88rem' },
                          text: `${formatDate(v.fecha)} · ${VISIT_TYPE_LABELS[v.tipo] || v.tipo}`,
                        }),
                        v.notas ? el('div', { className: 'activity-meta', text: v.notas }) : null,
                        v.proxima_accion
                          ? el('div', { className: 'activity-meta', text: `Próxima acción: ${v.proxima_accion}` })
                          : null
                      ),
                      isAdmin
                        ? el('button', {
                            type: 'button',
                            className: 'btn btn-outline btn-xs',
                            text: 'Quitar',
                            onClick: async () => {
                              deletePersonaVisit(persona.id, v.id);
                              await refreshReferenceData(false);
                              showToast('Registro de visita eliminado.', 'info');
                              await openPersonDetailModal(persona.id, onMutated);
                              if (onMutated) await onMutated();
                            },
                          })
                        : null
                    )
                  )
                )
              : el('p', { className: 'field-hint', text: 'Sin visitas registradas aún.' })
          )
        : null,
      el(
        'details',
        { className: 'clean-disclosure' },
        el(
          'summary',
          {},
          el('span', { text: 'Más detalles y origen del dato' }),
          icon('chevronDown', { size: 15 })
        ),
        el(
          'div',
          { className: 'detail-kv-grid', style: { padding: '4px 0 2px', background: 'transparent' } },
          detailKv('Coordenadas GPS', coordsText),
          detailKv('Medio preferido', getCategoryLabel(state.categorias, 'medio_comunicacion', persona.medio_comunicacion)),
          detailKv('Utiliza LSCh', triBoolLabel(persona.usa_lsch)),
          detailKv('Nivel de LSCh', getCategoryLabel(state.categorias, 'nivel_lsch', persona.nivel_lsch)),
          detailKv('Prefiere escrita', triBoolLabel(persona.prefiere_escrita)),
          detailKv('Interpretación', triBoolLabel(persona.necesita_interpretacion)),
          detailKv('Última visita', formatDate(persona.fecha_ultima_visita)),
          detailKv('Incorporación', formatDate(persona.fecha_incorporacion)),
          detailKv('Fecha del dato', persona.fecha_dato ? formatDate(persona.fecha_dato) : '—'),
          detailKv('Archivo fuente', persona.archivo_fuente || '—'),
          detailKv('Actualización', formatDateTime(persona.fecha_actualizacion)),
          detailKv(
            'Consentimiento',
            persona.consentimiento_registrado ? `Registrado (${formatDate(persona.fecha_consentimiento)})` : 'Pendiente'
          )
        )
      )
    );

    const footer = [];
    if (isAdmin) {
      const adminModals = await import('./adminModals.js');
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          style: { marginRight: 'auto' },
          text: 'Eliminar',
          onClick: () =>
            adminModals.openDeletePersonaConfirm(persona, {
              onDeleted: async () => {
                if (onMutated) await onMutated();
              },
            }),
        }),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: async () => {
              const summary = [
                `${fullName(persona)} (${persona.codigo_interno})`,
                `Territorio: ${persona.localidad_nombre}${persona.sector ? ` · ${persona.sector}` : ''}`,
                persona.direccion ? `Dirección: ${persona.direccion}` : '',
                persona.referencia_acceso ? `Ref: ${persona.referencia_acceso}` : '',
                persona.telefono ? `Teléfono: ${persona.telefono}` : '',
                mapsUrl ? `Mapa: ${mapsUrl}` : '',
                persona.observaciones ? `Notas: ${persona.observaciones}` : '',
              ]
                .filter(Boolean)
                .join('\n');
              const ok = await copyToClipboard(summary);
              showToast(ok ? 'Resumen copiado al portapapeles.' : 'No se pudo copiar.', ok ? 'success' : 'error');
            },
          },
          icon('copy', { size: 14 }),
          el('span', { text: 'Copiar' })
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Duplicar',
          onClick: async () => {
            const copy = duplicatePersona(persona.id);
            await refreshReferenceData(false);
            showToast(`Ficha duplicada como ${copy.codigo_interno}.`, 'success');
            if (onMutated) await onMutated();
            adminModals.openPersonFormModal({
              person: copy,
              onSaved: onMutated,
            });
          },
        }),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () =>
              adminModals.openQuickVisitModal(persona, {
                onSaved: async () => {
                  if (onMutated) await onMutated();
                  await openPersonDetailModal(persona.id, onMutated);
                },
              }),
          },
          icon('calendar', { size: 14 }),
          el('span', { text: 'Visita' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () =>
              adminModals.openPersonFormModal({
                person: persona,
                onSaved: async () => {
                  if (onMutated) await onMutated();
                  await openPersonDetailModal(persona.id, onMutated);
                },
              }),
          },
          icon('edit', { size: 14 }),
          el('span', { text: 'Editar' })
        )
      );
    } else if (isCloudBackendEnabled() && canCurrentUserManagePersonas()) {
      const adminModals = await import('./adminModals.js');
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () =>
              adminModals.openQuickVisitModal(persona, {
                onSaved: async () => {
                  if (onMutated) await onMutated();
                },
              }),
          },
          icon('calendar', { size: 14 }),
          el('span', { text: 'Proponer visita' })
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () =>
              adminModals.openPersonFormModal({
                person: persona,
                onSaved: async () => {
                  if (onMutated) await onMutated();
                },
              }),
          },
          icon('edit', { size: 14 }),
          el('span', { text: 'Proponer edición' })
        )
      );
    } else {
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: 'Cerrar',
          onClick: () => closeModal(),
        })
      );
    }

    openModal({
      title: `Ficha · ${persona.codigo_interno}`,
      body,
      footer,
    });
  } catch (err) {
    closeModal();
    showToast(err.message || 'No se pudo cargar la ficha.', 'error');
  }
}
