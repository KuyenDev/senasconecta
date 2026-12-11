/**
 * Componentes accesibles reutilizables: modales, notificaciones, estados y fichas de consulta/edición.
 */

import { apiFetch, refreshReferenceData } from './api.js';
import { deletePersonaVisit, duplicatePersona } from './dataStore.js';
import { state } from './state.js';
import {
  buildGoogleMapsUrl,
  buildWazeUrl,
  buildWhatsAppUrl,
  clearNode,
  copyToClipboard,
  createBadge,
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
    prefix: 'senasconecta_directorio_simple',
    ext: 'xlsx',
    label: 'Excel simplificado (.xlsx)',
  },
  xlsx: {
    prefix: 'senasconecta_completo',
    ext: 'xlsx',
    label: 'Excel completo (.xlsx)',
  },
  json: {
    prefix: 'senasconecta_respaldo',
    ext: 'json',
    label: 'respaldo JSON',
  },
  csv: {
    prefix: 'senasconecta_personas',
    ext: 'csv',
    label: 'planilla CSV',
  },
  kml: {
    prefix: 'senasconecta_mapa',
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

export async function openPersonDetailModal(personId, onMutated = null) {
  openModal({
    title: 'Ficha de persona',
    body: renderLoading('Cargando ficha completa…'),
  });

  try {
    const { persona } = await apiFetch(`/api/personas/${personId}`);
    const mapsUrl = buildGoogleMapsUrl(persona);
    const wazeUrl = buildWazeUrl(persona);
    const waUrl = buildWhatsAppUrl(persona.telefono);
    const coordsText = hasCoords(persona) ? `${persona.latitud}, ${persona.longitud}` : '—';
    const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);

    const visits = Array.isArray(persona.historial_visitas) ? persona.historial_visitas : [];

    const body = el(
      'div',
      {},
      el(
        'div',
        { className: 'form-section' },
        el(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' } },
          el('div', {}, el('span', { className: 'code-pill', text: persona.codigo_interno }), ' ', el('strong', { style: { fontSize: '1.15rem', marginLeft: '6px' }, text: fullName(persona) })),
          el(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            mapsUrl
              ? el('a', {
                  href: mapsUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn-secondary btn-xs',
                  text: 'Google Maps',
                })
              : null,
            wazeUrl
              ? el('a', {
                  href: wazeUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn-outline btn-xs',
                  text: 'Waze',
                })
              : null,
            waUrl
              ? el('a', {
                  href: waUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'btn btn-secondary btn-xs',
                  text: 'WhatsApp',
                })
              : null,
            createBadge(
              getCategoryLabel(state.categorias, 'estado_registro', persona.estado, persona.estado),
              getStatusBadgeClass(persona.estado)
            )
          )
        ),
        Array.isArray(persona.etiquetas) && persona.etiquetas.length
          ? el(
              'div',
              { className: 'chip-group', style: { marginBottom: '12px' } },
              persona.etiquetas.map((t) => createBadge(t, 'badge-gold'))
            )
          : null,
        el(
          'div',
          { className: 'detail-grid' },
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Localidad' }), el('span', { className: 'detail-val', text: persona.localidad_nombre || 'Sin asignar' })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Sector o barrio' }), el('span', { className: 'detail-val', text: persona.sector || '—' })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Dirección' }), el('span', { className: 'detail-val', text: persona.direccion || '—' })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Coordenadas' }), el('span', { className: 'detail-val', text: coordsText })),
          persona.telefono
            ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Teléfono / WhatsApp' }), el('span', { className: 'detail-val', text: persona.telefono }))
            : null,
          persona.referencia_acceso
            ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Referencia de acceso' }), el('span', { className: 'detail-val', text: persona.referencia_acceso }))
            : null,
          persona.disponibilidad
            ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Disponibilidad' }), el('span', { className: 'detail-val', text: persona.disponibilidad }))
            : null,
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Fecha incorporación' }), el('span', { className: 'detail-val', text: formatDate(persona.fecha_incorporacion) }))
        )
      ),
      el(
        'div',
        { className: 'form-section' },
        el('h3', { className: 'form-section-title', text: 'Preferencias de comunicación' }),
        el(
          'div',
          { className: 'detail-grid' },
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Medio preferido' }), el('span', { className: 'detail-val', text: getCategoryLabel(state.categorias, 'medio_comunicacion', persona.medio_comunicacion) })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Utiliza LSCh' }), el('span', { className: 'detail-val', text: triBoolLabel(persona.usa_lsch) })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Nivel de LSCh' }), el('span', { className: 'detail-val', text: getCategoryLabel(state.categorias, 'nivel_lsch', persona.nivel_lsch) })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Prefiere escrita' }), el('span', { className: 'detail-val', text: triBoolLabel(persona.prefiere_escrita) })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Necesita interpretación' }), el('span', { className: 'detail-val', text: triBoolLabel(persona.necesita_interpretacion) }))
        ),
        persona.observaciones_comunicacion
          ? el('p', { style: { marginTop: '10px', fontSize: '0.9rem' }, text: `Notas de comunicación: ${persona.observaciones_comunicacion}` })
          : null
      ),
      el(
        'div',
        { className: 'form-section' },
        el('h3', { className: 'form-section-title', text: 'Notas, fechas y origen del dato' }),
        el(
          'div',
          { className: 'detail-grid' },
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Última visita' }), el('span', { className: 'detail-val', text: formatDate(persona.fecha_ultima_visita) })),
          persona.proxima_accion
            ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Nota / Próxima acción' }), el('span', { className: 'detail-val', text: persona.proxima_accion }))
            : null,
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Fecha del dato' }), el('span', { className: 'detail-val', text: persona.fecha_dato ? formatDate(persona.fecha_dato) : '—' })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Archivo fuente' }), el('span', { className: 'detail-val', text: persona.archivo_fuente || '—' })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Última actualización' }), el('span', { className: 'detail-val', text: formatDateTime(persona.fecha_actualizacion) })),
          el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Consentimiento' }), el('span', { className: 'detail-val', text: persona.consentimiento_registrado ? `Registrado (${formatDate(persona.fecha_consentimiento)})` : 'Pendiente' }))
        ),
        persona.observaciones
          ? el('p', { style: { marginTop: '10px', fontSize: '0.9rem' }, text: `Observaciones: ${persona.observaciones}` })
          : null
      ),
      visits.length || isAdmin
        ? el(
            'div',
            { className: 'form-section' },
            el('h3', { className: 'form-section-title', text: `Historial de visitas (${visits.length})` }),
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
              : el('p', { className: 'field-hint', text: 'Sin visitas registradas en el historial aún. Usa "Registrar visita" abajo.' })
          )
        : null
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
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Copiar resumen',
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
        }),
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
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Registrar visita',
          onClick: () =>
            adminModals.openQuickVisitModal(persona, {
              onSaved: async () => {
                if (onMutated) await onMutated();
                await openPersonDetailModal(persona.id, onMutated);
              },
            }),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'Editar ficha',
          onClick: () =>
            adminModals.openPersonFormModal({
              person: persona,
              onSaved: async () => {
                if (onMutated) await onMutated();
                await openPersonDetailModal(persona.id, onMutated);
              },
            }),
        })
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
      title: `Ficha — ${fullName(persona)}`,
      body,
      footer,
    });
  } catch (err) {
    closeModal();
    showToast(err.message || 'No se pudo cargar la ficha.', 'error');
  }
}
