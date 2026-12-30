/**
 * Vista de Inicio (SeñasConecta — Grupo Señas Osorno):
 * Diseño ligero, visual e inmediato: buscador directo, tarjetas de acceso a módulos,
 * indicadores discretos clicables y resumen equilibrado sin saturación.
 */

import {
  getUiMode,
  renderVisualSceneSvg,
  renderVisualScheduleStrip,
  renderVisualStatusIcon,
} from '../accessibility.js';
import { apiFetch, refreshReferenceData, syncRemoteDataFromCloud } from '../api.js';
import {
  buildEventoCalendarEvent,
  buildReunionCalendarEvent,
  buildSalidaCalendarEvent,
  openAddToCalendarModal,
} from '../calendarExport.js';
import { renderHorizontalBarChart } from '../charts.js';
import { isCloudBackendEnabled, submitProposal } from '../cloudApi.js';
import {
  closeModal,
  createStatusChip,
  openModal,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import { createAnuncio, deleteAnuncio, updateAnuncio } from '../dataStore.js';
import { getInitials, icon } from '../icons.js';
import { renderNotificationsOptInBanner } from '../notifications.js';
import { renderPendingProposalsBanner } from '../proposalsPanel.js';
import { state } from '../state.js';
import {
  canCurrentUserManageAnuncios,
  canCurrentUserManagePersonas,
  renderUserChip,
} from '../userDirectory.js';
import {
  clearNode,
  createBadge,
  el,
  formatDate,
  fullName,
} from '../utils.js';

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

export async function renderDashboardView(container, { navigateTo }) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const canManageAnuncios = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManageAnuncios()));
  const anunciosRequireApproval = Boolean(!isAdmin && canManageAnuncios);
  const canManagePersonas = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManagePersonas()));
  clearNode(container);
  container.appendChild(renderLoading('Cargando inicio…'));

  let data;
  let congs = [];
  let salidasRes = { programadas: [], proxima: null };
  let reunionesRes = { programadas: [], proxima: null };
  let eventosRes = { programados: [], proximo: null };
  let anunciosRes = { items: [], activos: [], archivados: [] };
  try {
    const [dashRes, congRes, salRes, reuRes, evtRes, anuRes] = await Promise.all([
      apiFetch('/api/dashboard'),
      apiFetch('/api/congregaciones?resumen=1').catch(() => ({ items: [] })),
      apiFetch('/api/salidas').catch(() => ({ programadas: [], proxima: null })),
      apiFetch('/api/reuniones').catch(() => ({ programadas: [], proxima: null })),
      apiFetch('/api/eventos').catch(() => ({ programados: [], proximo: null })),
      apiFetch('/api/anuncios').catch(() => ({ items: [], activos: [], archivados: [] })),
    ]);
    data = dashRes;
    congs = congRes.items || [];
    salidasRes = salRes || { programadas: [], proxima: null };
    reunionesRes = reuRes || { programadas: [], proxima: null };
    eventosRes = evtRes || { programados: [], proximo: null };
    anunciosRes = anuRes || { items: [], activos: [], archivados: [] };
  } catch (err) {
    clearNode(container);
    container.appendChild(
      el('div', { className: 'alert alert-error', role: 'alert', text: err.message })
    );
    return;
  }

  clearNode(container);
  const r = data.resumen || {};
  const totalTerrCong = congs.reduce((acc, c) => acc + (c.resumen?.total_territorios || c.territorios?.length || 0), 0);
  const rerender = () => renderDashboardView(container, { navigateTo });

  // ==========================================================================
  // Mural de anuncios (crear, editar, fijar, archivar y eliminar)
  // ==========================================================================

  const ANUNCIO_PRIO_META = {
    informativo: { label: 'Aviso', badgeClass: 'badge-info' },
    importante: { label: 'Importante', badgeClass: 'badge-warning' },
    urgente: { label: 'Urgente', badgeClass: 'badge-danger' },
  };

  function openAnuncioFormModal(existing = null) {
    const isEdit = Boolean(existing);
    let selectedPrio = existing?.prioridad || 'informativo';
    const errBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const inTitulo = el('input', {
      id: 'anu-titulo',
      type: 'text',
      className: 'input',
      value: existing?.titulo || '',
      placeholder: 'Ej. Cambio en la predicación, Asamblea, Recordatorio…',
      maxlength: '140',
      required: true,
    });
    const inMensaje = el('textarea', {
      id: 'anu-mensaje',
      className: 'textarea',
      rows: 4,
      value: existing?.mensaje || '',
      placeholder: 'Escribe aquí la información importante que verán los hermanos en Inicio…',
      maxlength: '2000',
    });
    const inExpira = el('input', {
      id: 'anu-expira',
      type: 'date',
      className: 'input',
      value: existing?.expira_en || '',
    });
    const chkFijado = el('input', {
      id: 'anu-fijado',
      type: 'checkbox',
      checked: Boolean(existing?.fijado),
    });
    const inUrl = el('input', {
      id: 'anu-url',
      type: 'url',
      className: 'input',
      value: existing?.enlace_url || '',
      placeholder: 'https://… (opcional: Zoom, Google Maps, etc.)',
    });
    const inUrlTexto = el('input', {
      id: 'anu-url-texto',
      type: 'text',
      className: 'input',
      value: existing?.enlace_texto || '',
      placeholder: 'Ej. Abrir Zoom o Ver documento',
      maxlength: '80',
    });

    const prioButtons = [];
    const prioRow = el('div', { className: 'choice-chips', role: 'radiogroup', ariaLabel: 'Prioridad del anuncio' });
    for (const [val, label] of [
      ['informativo', 'Aviso'],
      ['importante', 'Importante'],
      ['urgente', 'Urgente'],
    ]) {
      const btn = el('button', {
        type: 'button',
        className: `choice-chip ${selectedPrio === val ? 'is-active' : ''}`.trim(),
        role: 'radio',
        ariaChecked: String(selectedPrio === val),
        text: label,
        onClick: () => {
          selectedPrio = val;
          for (const b of prioButtons) {
            const act = b.val === selectedPrio;
            b.node.classList.toggle('is-active', act);
            b.node.setAttribute('aria-checked', String(act));
          }
        },
      });
      prioButtons.push({ val, node: btn });
      prioRow.appendChild(btn);
    }

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: anunciosRequireApproval
        ? isEdit
          ? 'Enviar cambios para confirmación'
          : 'Enviar anuncio para confirmación'
        : isEdit
          ? 'Guardar cambios'
          : 'Publicar en mural',
      onClick: async () => {
        errBox.classList.add('hidden');
        try {
          const payload = {
            titulo: inTitulo.value.trim(),
            mensaje: inMensaje.value.trim(),
            prioridad: selectedPrio,
            fijado: Boolean(chkFijado.checked),
            activo: true,
            expira_en: inExpira.value || '',
            enlace_url: inUrl.value.trim(),
            enlace_texto: inUrlTexto.value.trim(),
            autor: state.auth?.user?.fullName || existing?.autor || 'Administrador',
            autor_usuario_id: state.auth?.user?.id || existing?.autor_usuario_id || null,
          };
          if (!payload.titulo && !payload.mensaje) {
            throw new Error('Escribe al menos un título o un mensaje para publicar.');
          }
          if (anunciosRequireApproval) {
            btnSave.disabled = true;
            await submitProposal({
              tipo: isEdit ? 'anuncio_editar' : 'anuncio_crear',
              payload: isEdit ? { anuncio_id: existing.id, anuncio: payload } : { anuncio: payload },
            });
            await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
              state.meta = {
                ...(state.meta || {}),
                pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
              };
            });
            showToast('Anuncio enviado. Se publicará cuando el administrador lo confirme.', 'success');
          } else {
            if (isEdit) {
              updateAnuncio(existing.id, payload);
              showToast('Anuncio actualizado en el mural.', 'success');
            } else {
              createAnuncio(payload);
              showToast('Anuncio publicado en el mural.', 'success');
            }
            await refreshReferenceData(false);
          }
          closeModal();
          await rerender();
        } catch (err) {
          btnSave.disabled = false;
          errBox.textContent = err.message || 'No se pudo guardar el anuncio.';
          errBox.classList.remove('hidden');
        }
      },
    });

    openModal({
      title: isEdit ? 'Editar anuncio del mural' : 'Publicar en el mural',
      size: 'md',
      body: el(
        'div',
        { className: 'admin-form-stack' },
        anunciosRequireApproval
          ? el('div', {
              className: 'alert alert-info',
              style: { margin: 0 },
              text: 'Tu anuncio quedará pendiente hasta que el administrador lo confirme.',
            })
          : null,
        errBox,
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'anu-titulo', text: 'Título *' }), inTitulo),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'anu-mensaje', text: 'Mensaje' }), inMensaje),
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: 'Importancia' }), prioRow),
        el(
          'div',
          { className: 'form-grid-2' },
          el(
            'div',
            { className: 'field' },
            el('label', { className: 'field-label', for: 'anu-expira', text: 'Visible hasta (opcional)' }),
            inExpira
          ),
          el(
            'label',
            { className: 'checkbox-row', for: 'anu-fijado', style: { alignSelf: 'end', paddingBottom: '8px' } },
            chkFijado,
            el('span', { text: 'Fijar arriba en el mural' })
          )
        ),
        el(
          'details',
          { className: 'clean-disclosure', open: Boolean(existing?.enlace_url) },
          el('summary', {}, el('span', { text: 'Enlace opcional (Zoom, documento o mapa)' }), icon('chevronDown', { size: 15 })),
          el(
            'div',
            { className: 'form-grid-2' },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'anu-url', text: 'URL' }), inUrl),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'anu-url-texto', text: 'Texto del botón' }), inUrlTexto)
          )
        )
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }

  function renderAnuncioItem(a, { archived = false } = {}) {
    const pMeta = ANUNCIO_PRIO_META[a.prioridad] || ANUNCIO_PRIO_META.informativo;
    const postedDate = String(a.fecha_actualizacion || a.fecha_creacion || '').slice(0, 10);

    return el(
      'article',
      { className: `mural-item tone-${a.prioridad || 'informativo'}` },
      el(
        'div',
        { className: 'mural-item-top' },
        el(
          'div',
          { className: 'mural-item-badges' },
          createBadge(pMeta.label, pMeta.badgeClass),
          a.fijado
            ? el(
                'span',
                { className: 'comm-chip' },
                icon('bookmark', { size: 12 }),
                el('span', { text: 'Fijado' })
              )
            : null,
          archived ? createBadge(a.activo === false ? 'Oculto' : 'Vencido', 'badge-neutral') : null
        ),
        canManageAnuncios
          ? el(
              'div',
              { className: 'row-actions' },
              archived && isAdmin
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-xs',
                    text: 'Reactivar',
                    onClick: async () => {
                      updateAnuncio(a.id, { activo: true, expira_en: '' });
                      await refreshReferenceData(false);
                      showToast('Anuncio reactivado en el mural.', 'success');
                      await rerender();
                    },
                  })
                : !archived && isAdmin
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'icon-action-btn',
                        title: a.fijado ? 'Desfijar anuncio' : 'Fijar arriba',
                        ariaLabel: a.fijado ? 'Desfijar anuncio' : 'Fijar arriba',
                        onClick: async () => {
                          updateAnuncio(a.id, { fijado: !a.fijado });
                          await refreshReferenceData(false);
                          await rerender();
                        },
                      },
                      icon('bookmark', { size: 14 })
                    )
                  : null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'icon-action-btn',
                  title: anunciosRequireApproval ? 'Proponer edición de anuncio' : 'Editar anuncio',
                  ariaLabel: anunciosRequireApproval ? 'Proponer edición de anuncio' : 'Editar anuncio',
                  onClick: () => openAnuncioFormModal(a),
                },
                icon('edit', { size: 14 })
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'icon-action-btn',
                  title: anunciosRequireApproval ? 'Proponer quitar anuncio' : 'Eliminar anuncio',
                  ariaLabel: anunciosRequireApproval ? 'Proponer quitar anuncio' : 'Eliminar anuncio',
                  onClick: async () => {
                    const { openConfirmModal } = await loadAdminModals();
                    openConfirmModal({
                      title: anunciosRequireApproval ? 'Proponer eliminar anuncio' : 'Eliminar anuncio',
                      message: anunciosRequireApproval
                        ? `¿Enviar solicitud al administrador para quitar "${a.titulo}" del mural?`
                        : `¿Quitar "${a.titulo}" del mural de Inicio?`,
                      confirmLabel: anunciosRequireApproval ? 'Enviar solicitud' : 'Eliminar',
                      danger: true,
                      onConfirm: async () => {
                        if (anunciosRequireApproval) {
                          await submitProposal({
                            tipo: 'anuncio_eliminar',
                            payload: { anuncio_id: a.id },
                          });
                          await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                            state.meta = {
                              ...(state.meta || {}),
                              pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                            };
                          });
                          showToast('Solicitud de eliminación enviada para confirmación.', 'success');
                        } else {
                          deleteAnuncio(a.id);
                          await refreshReferenceData(false);
                          showToast('Anuncio eliminado del mural.', 'info');
                        }
                        await rerender();
                      },
                    });
                  },
                },
                icon('trash', { size: 14 })
              )
            )
          : null
      ),
      a.titulo ? el('h3', { className: 'mural-item-title', text: a.titulo }) : null,
      a.mensaje ? el('p', { className: 'mural-item-body', text: a.mensaje }) : null,
      el(
        'div',
        { className: 'mural-item-foot' },
        el(
          'div',
          { className: 'mural-item-meta' },
          a.autor || a.autor_usuario_id
            ? renderUserChip({ usuarioId: a.autor_usuario_id, name: a.autor, size: 'xs', inline: true })
            : null,
          postedDate ? el('span', { text: formatDate(postedDate) }) : null,
          a.expira_en ? el('span', { text: `· Hasta ${formatDate(a.expira_en)}` }) : null
        ),
        a.enlace_url
          ? el(
              'a',
              {
                href: a.enlace_url,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-secondary btn-xs',
              },
              icon('arrowRight', { size: 13 }),
              el('span', { text: a.enlace_texto || 'Abrir enlace' })
            )
          : null
      )
    );
  }

  const anunciosActivos = anunciosRes.activos || [];
  const anunciosArchivados = anunciosRes.archivados || [];
  const muralUiMode = getUiMode();
  const muralPureVisual = muralUiMode === 'visual';
  const muralSection =
    anunciosActivos.length || (isAdmin && anunciosArchivados.length)
      ? el(
          'section',
          { className: `mural-card ${muralPureVisual ? 'is-pure-visual' : ''}`.trim(), ariaLabel: 'Mural de anuncios' },
          el(
            'div',
            { className: 'mural-head' },
            el(
              'h2',
              { className: 'mural-head-title' },
              muralUiMode !== 'standard' ? renderVisualSceneSvg('announcement', { size: 42 }) : icon('megaphone', { size: 17 }),
              !muralPureVisual ? el('span', { text: 'Mural de anuncios' }) : null,
              anunciosActivos.length > 0 && (muralPureVisual || anunciosActivos.length > 1)
                ? createBadge(String(anunciosActivos.length), 'badge-info')
                : null
            ),
            canManageAnuncios
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-secondary btn-xs',
                    onClick: () => openAnuncioFormModal(null),
                  },
                  icon('plus', { size: 13 }),
                  el('span', { text: anunciosRequireApproval ? 'Proponer anuncio' : 'Nuevo anuncio' })
                )
              : null
          ),
          anunciosActivos.length
            ? el('div', { className: 'mural-list' }, anunciosActivos.map((a) => renderAnuncioItem(a)))
            : el('p', {
                className: 'field-hint',
                style: { margin: 0 },
                text: 'No hay anuncios visibles actualmente para los hermanos.',
              }),
          isAdmin && anunciosArchivados.length
            ? el(
                'details',
                { className: 'helper-details' },
                el('summary', { text: `Anuncios vencidos u ocultos (${anunciosArchivados.length})` }),
                el(
                  'div',
                  { className: 'mural-list', style: { marginTop: '8px' } },
                  anunciosArchivados.map((a) => renderAnuncioItem(a, { archived: true }))
                )
              )
            : null
        )
      : null;

  // 1. Cabecera ligera: buscador directo + acciones esenciales
  const quickSearchInput = el('input', {
    type: 'search',
    className: 'home-search-input',
    placeholder: 'Buscar persona, calle o sector…',
    ariaLabel: 'Buscar persona, calle o sector',
  });

  const searchForm = el(
    'form',
    {
      className: 'home-search-form',
      onSubmit: (ev) => {
        ev.preventDefault();
        const q = quickSearchInput.value.trim();
        state.personasFilterPreset = q ? { q } : null;
        navigateTo('personas');
      },
    },
    icon('search', { size: 18, className: 'home-search-icon' }),
    quickSearchInput
  );

  const heroActions = el(
    'div',
    { className: 'home-hero-actions' },
    canManagePersonas
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              const { openPersonFormModal } = await loadAdminModals();
              openPersonFormModal({ onSaved: rerender });
            },
          },
          icon('plus', { size: 15 }),
          el('span', { text: isAdmin ? 'Nueva persona' : 'Proponer persona' })
        )
      : el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => navigateTo('mapa'),
          },
          icon('map', { size: 15 }),
          el('span', { text: 'Ver mapa' })
        ),
    canManageAnuncios
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            title: anunciosRequireApproval
              ? 'Proponer un anuncio importante en el mural de Inicio'
              : 'Publicar un anuncio importante en el mural de Inicio',
            onClick: () => openAnuncioFormModal(null),
          },
          icon('megaphone', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Anuncio' })
        )
      : null,
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Agregar nueva localidad',
            onClick: async () => {
              const { openLocalidadFormModal } = await loadAdminModals();
              openLocalidadFormModal({ onSaved: rerender });
            },
          },
          icon('building', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Localidad' })
        )
      : null,
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Imprimir directorio completo',
            onClick: async () => {
              const [{ openPrintTerritorySheet }, all] = await Promise.all([
                loadAdminModals(),
                apiFetch('/api/personas?page=1&limit=1000&sort=localidad&order=asc'),
              ]);
              openPrintTerritorySheet({
                title: 'Directorio completo del territorio',
                subtitle: state.meta?.grupo || 'Grupo Señas Osorno',
                personas: all.items || [],
              });
            },
          },
          icon('printer', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Imprimir' })
        )
      : null,
    isAdmin
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Importar datos o revisar duplicados',
            onClick: () => navigateTo('respaldos'),
          },
          icon('download', { size: 15 }),
          el('span', { className: 'hide-xs', text: 'Datos' })
        )
      : null
  );

  // 2. Tarjetas de acceso rápido a los 4 módulos principales de terreno
  const uiMode = getUiMode();
  const isVisualMode = uiMode !== 'standard';
  const pureVisual = uiMode === 'visual';
  const proxSalida = salidasRes.proxima || null;
  const programadasCount = (salidasRes.programadas || []).length;
  const proxReunion = reunionesRes.proxima || null;
  const reunionesCount = (reunionesRes.programadas || []).length;

  const outingSceneKey = (sal) =>
    sal?.tipo === 'zoom_cartas' ? 'outing_zoom' : sal?.tipo === 'datos_sordos' ? 'outing_deaf' : 'outing_car';
  const reunionSceneKey = (reu) => {
    if (!reu) return 'meeting_hall';
    const det = String(reu.modalidad_detalle || '').toLowerCase();
    if (reu.modalidad === 'completa_senas') return 'meeting_senas';
    if (det.includes('zoom') || det.includes('poniente')) return 'meeting_zoom';
    return 'meeting_hall';
  };

  const nextOutingBanner = proxSalida
    ? isVisualMode
      ? el(
          'section',
          { className: `home-next-outing is-visual-mode ${pureVisual ? 'is-pure-visual' : ''}`.trim(), ariaLabel: 'Próxima salida de predicación' },
          el(
            'div',
            { className: 'visual-banner-top', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: 0 } },
              renderVisualSceneSvg(outingSceneKey(proxSalida), { size: 58 }),
              el(
                'div',
                { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                !pureVisual ? el('span', { className: 'outing-featured-kicker', text: 'Próxima predicación' }) : null,
                !pureVisual
                  ? el('strong', {
                      className: 'visual-banner-title',
                      text:
                        proxSalida.tipo === 'zoom_cartas'
                          ? 'Cartas · Zoom'
                          : proxSalida.tipo === 'datos_sordos'
                            ? 'Visitar sordos'
                            : proxSalida.territorio
                              ? `${proxSalida.territorio.nombre} · Auto`
                              : 'Auto · Territorio',
                    })
                  : null,
                proxSalida.encargado || proxSalida.encargado_usuario_id
                  ? renderUserChip({
                      usuarioId: proxSalida.encargado_usuario_id,
                      name: proxSalida.encargado,
                      size: pureVisual ? 'md' : 'sm',
                    })
                  : null
              )
            ),
            pureVisual ? renderVisualStatusIcon(proxSalida.estado) : null
          ),
          renderVisualScheduleStrip(proxSalida.fecha, proxSalida.hora, { pureVisual }),
          el(
            'div',
            { className: 'row-actions', style: { flexWrap: 'wrap' } },
            proxSalida.territorio
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: `btn btn-primary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                    title: 'Ver mapa del territorio',
                    ariaLabel: 'Ver mapa del territorio',
                    onClick: () => {
                      state.predicacionPreset = { salidaId: proxSalida.id };
                      navigateTo('predicacion');
                    },
                  },
                  icon('map', { size: pureVisual ? 22 : 16 }),
                  !pureVisual ? el('span', { text: 'Ver mapa' }) : null
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Añadir salida al calendario',
                ariaLabel: 'Añadir salida al calendario',
                onClick: () => openAddToCalendarModal(buildSalidaCalendarEvent(proxSalida)),
              },
              icon('calendarPlus', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Calendario' }) : null
            ),
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Ver salidas',
                ariaLabel: 'Ver salidas',
                onClick: () => navigateTo('predicacion'),
              },
              icon(pureVisual ? 'eye' : 'compass', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Ver salidas' }) : null
            )
          )
        )
      : el(
          'section',
          { className: 'home-next-outing', ariaLabel: 'Próxima salida de predicación' },
          el(
            'div',
            { className: 'home-next-outing-info' },
            el('span', { className: 'outing-featured-kicker', text: 'Próxima predicación' }),
            el(
              'div',
              { className: 'home-next-outing-main' },
              el('strong', { text: `${formatDate(proxSalida.fecha)} · ${proxSalida.hora}` }),
              proxSalida.encargado || proxSalida.encargado_usuario_id
                ? renderUserChip({ usuarioId: proxSalida.encargado_usuario_id, name: proxSalida.encargado, size: 'xs', inline: true })
                : null,
              el('span', {
                text: /^\s*(por definir|sin definir|pendiente|a confirmar|por confirmar)\s*$/i.test(proxSalida.punto_encuentro || '')
                  ? ' · Punto de salida por definir'
                  : ` · ${proxSalida.punto_encuentro}`,
              }),
              proxSalida.tipo === 'zoom_cartas'
                ? el('span', { className: 'text-muted', text: ' · Cartas / llamadas por Zoom' })
                : proxSalida.tipo === 'datos_sordos'
                  ? el('span', {
                      className: 'text-muted',
                      text: (proxSalida.personas_visitar || []).length
                        ? ` · Lista de sordos (${proxSalida.personas_visitar.length} a visitar)`
                        : ' · Lista de sordos por definir',
                    })
                  : proxSalida.territorio
                    ? el('span', { className: 'text-muted', text: ` · ${proxSalida.territorio.nombre} (${proxSalida.congregacion_nombre})` })
                    : el('span', {
                        className: 'text-muted',
                        text: proxSalida.congregacion_nombre
                          ? ` · ${proxSalida.congregacion_nombre} (territorio por definir)`
                          : ' · Territorio por definir',
                      }),
              proxSalida.notas && proxSalida.tipo !== 'zoom_cartas'
                ? el('span', {
                    className: 'text-muted',
                    text: ` · ${proxSalida.notas.length > 42 ? `${proxSalida.notas.slice(0, 41).trim()}…` : proxSalida.notas}`,
                  })
                : null
            )
          ),
          el(
            'div',
            { className: 'row-actions' },
            proxSalida.territorio
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    onClick: () => {
                      state.predicacionPreset = { salidaId: proxSalida.id };
                      navigateTo('predicacion');
                    },
                  },
                  icon('map', { size: 13 }),
                  el('span', { text: 'Ver territorio' })
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: 'Añadir salida al calendario',
                ariaLabel: 'Añadir salida al calendario',
                onClick: () => openAddToCalendarModal(buildSalidaCalendarEvent(proxSalida)),
              },
              icon('calendarPlus', { size: 15 })
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Ver salidas',
              onClick: () => navigateTo('predicacion'),
            })
          )
        )
    : null;

  const nextReunionBanner = proxReunion
    ? isVisualMode
      ? el(
          'section',
          { className: `home-next-outing is-visual-mode ${pureVisual ? 'is-pure-visual' : ''}`.trim(), ariaLabel: 'Próxima reunión' },
          el(
            'div',
            { className: 'visual-banner-top', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: 0 } },
              renderVisualSceneSvg(reunionSceneKey(proxReunion), { size: 58 }),
              pureVisual
                ? el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    el('span', { className: 'visual-symbol-pill' }, icon('lsch', { size: 18 }), el('strong', { text: 'LSCh' })),
                    proxReunion.zoom_url
                      ? el('span', { className: 'visual-symbol-pill is-blue' }, icon('video', { size: 18 }), el('strong', { text: 'Z' }))
                      : null
                  )
                : el(
                    'div',
                    { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                    el('span', { className: 'outing-featured-kicker', text: 'Próxima reunión' }),
                    el('strong', {
                      className: 'visual-banner-title',
                      text:
                        proxReunion.modalidad === 'completa_senas'
                          ? '100% Señas'
                          : proxReunion.modalidad === 'interpretada_los_notros'
                            ? `${proxReunion.lugar || 'Salón'} · Con señas`
                            : proxReunion.modalidad_detalle || proxReunion.lugar || 'Reunión',
                    })
                  )
            ),
            pureVisual ? renderVisualStatusIcon(proxReunion.estado) : null
          ),
          renderVisualScheduleStrip(proxReunion.fecha, proxReunion.hora, { pureVisual }),
          el(
            'div',
            { className: 'row-actions', style: { flexWrap: 'wrap' } },
            proxReunion.zoom_url
              ? el(
                  'a',
                  {
                    href: proxReunion.zoom_url,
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
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Añadir reunión al calendario',
                ariaLabel: 'Añadir reunión al calendario',
                onClick: () => openAddToCalendarModal(buildReunionCalendarEvent(proxReunion)),
              },
              icon('calendarPlus', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Calendario' }) : null
            ),
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Ver programa de reunión',
                ariaLabel: 'Ver programa de reunión',
                onClick: () => {
                  state.predicacionPreset = { section: 'reuniones' };
                  navigateTo('predicacion');
                },
              },
              icon(pureVisual ? 'eye' : 'calendar', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Ver reunión' }) : null
            )
          )
        )
      : el(
          'section',
          { className: 'home-next-outing', ariaLabel: 'Próxima reunión' },
          el(
            'div',
            { className: 'home-next-outing-info' },
            el('span', { className: 'outing-featured-kicker', text: 'Próxima reunión' }),
            el(
              'div',
              { className: 'home-next-outing-main' },
              el('strong', { text: `${formatDate(proxReunion.fecha)} · ${proxReunion.hora}` }),
              el('span', {
                text:
                  proxReunion.modalidad === 'completa_senas'
                    ? ' · 100% en Señas'
                    : proxReunion.modalidad === 'interpretada_los_notros'
                      ? ' · Interpretada (Los Notros)'
                      : proxReunion.modalidad_detalle
                        ? ` · ${proxReunion.modalidad_detalle}`
                        : '',
              }),
              proxReunion.lugar ? el('span', { className: 'text-muted', text: ` · ${proxReunion.lugar}` }) : null
            )
          ),
          el(
            'div',
            { className: 'row-actions' },
            proxReunion.zoom_url
              ? el(
                  'a',
                  {
                    href: proxReunion.zoom_url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-primary btn-xs',
                  },
                  icon('video', { size: 13 }),
                  el('span', { text: 'Zoom' })
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: 'Añadir reunión al calendario',
                ariaLabel: 'Añadir reunión al calendario',
                onClick: () => openAddToCalendarModal(buildReunionCalendarEvent(proxReunion)),
              },
              icon('calendarPlus', { size: 15 })
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Ver programa',
              onClick: () => {
                state.predicacionPreset = { section: 'reuniones' };
                navigateTo('predicacion');
              },
            })
          )
        )
    : null;

  const proxEvento = eventosRes.proximo || null;
  const eventosCount = (eventosRes.programados || []).length;

  const nextEventoBanner = proxEvento
    ? isVisualMode
      ? el(
          'section',
          { className: `home-next-outing is-visual-mode ${pureVisual ? 'is-pure-visual' : ''}`.trim(), ariaLabel: 'Próximo evento especial' },
          el(
            'div',
            { className: 'visual-banner-top', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: 0 } },
              renderVisualSceneSvg(
                proxEvento.modalidad === 'zoom' || proxEvento.tipo === 'broadcasting' ? 'meeting_zoom' : 'meeting_hall',
                { size: 58 }
              ),
              el(
                'div',
                { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                !pureVisual ? el('span', { className: 'outing-featured-kicker', text: 'Próximo evento especial' }) : null,
                !pureVisual
                  ? el('strong', {
                      className: 'visual-banner-title',
                      text: proxEvento.tipo === 'asamblea' && proxEvento.nombre_asamblea ? proxEvento.nombre_asamblea : proxEvento.titulo,
                    })
                  : null,
                proxEvento.anfitrion_nombre || proxEvento.anfitrion_usuario_id
                  ? renderUserChip({
                      usuarioId: proxEvento.anfitrion_usuario_id,
                      name: proxEvento.anfitrion_nombre,
                      size: pureVisual ? 'md' : 'sm',
                    })
                  : null
              )
            ),
            pureVisual ? renderVisualStatusIcon('programada') : null
          ),
          renderVisualScheduleStrip(proxEvento.fecha, proxEvento.hora || '', { pureVisual }),
          el(
            'div',
            { className: 'row-actions', style: { flexWrap: 'wrap' } },
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Añadir evento al calendario',
                ariaLabel: 'Añadir evento al calendario',
                onClick: () => openAddToCalendarModal(buildEventoCalendarEvent(proxEvento)),
              },
              icon('calendarPlus', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Calendario' }) : null
            ),
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-primary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Ver eventos especiales',
                ariaLabel: 'Ver eventos especiales',
                onClick: () => {
                  state.predicacionPreset = { section: 'eventos' };
                  navigateTo('predicacion');
                },
              },
              icon('sparkles', { size: pureVisual ? 22 : 16 }),
              !pureVisual ? el('span', { text: 'Ver evento' }) : null
            )
          )
        )
      : el(
          'section',
          { className: 'home-next-outing home-next-evento', ariaLabel: 'Próximo evento especial' },
          el(
            'div',
            { className: 'home-next-outing-info' },
            el('span', { className: 'outing-featured-kicker', text: 'Próximo evento especial' }),
            el(
              'div',
              { className: 'home-next-outing-main' },
              el('strong', {
                text: `${formatDate(proxEvento.fecha)}${proxEvento.hora ? ` · ${proxEvento.hora}` : ''}`,
              }),
              el('span', { text: ` · ${proxEvento.titulo}` }),
              proxEvento.tipo === 'asamblea' &&
              proxEvento.nombre_asamblea &&
              proxEvento.nombre_asamblea.toLowerCase() !== String(proxEvento.titulo || '').toLowerCase()
                ? el('span', { className: 'text-muted', text: ` · «${proxEvento.nombre_asamblea}»` })
                : null,
              proxEvento.anfitrion_nombre || proxEvento.anfitrion_usuario_id
                ? el(
                    'span',
                    { className: 'text-muted', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                    el('span', { text: ' · Casa de' }),
                    renderUserChip({ usuarioId: proxEvento.anfitrion_usuario_id, name: proxEvento.anfitrion_nombre, size: 'xs', inline: true })
                  )
                : null,
              proxEvento.direccion || proxEvento.lugar
                ? el('span', { className: 'text-muted', text: ` · ${proxEvento.direccion || proxEvento.lugar}` })
                : null
            )
          ),
          el(
            'div',
            { className: 'row-actions' },
            el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: 'Añadir evento al calendario',
                ariaLabel: 'Añadir evento al calendario',
                onClick: () => openAddToCalendarModal(buildEventoCalendarEvent(proxEvento)),
              },
              icon('calendarPlus', { size: 15 })
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Ver eventos',
              onClick: () => {
                state.predicacionPreset = { section: 'eventos' };
                navigateTo('predicacion');
              },
            })
          )
        )
    : null;

  const programasSubParts = [];
  if (programadasCount) programasSubParts.push(`${programadasCount} salida${programadasCount > 1 ? 's' : ''}`);
  if (reunionesCount) programasSubParts.push(`${reunionesCount} reunión${reunionesCount > 1 ? 'es' : ''}`);
  if (eventosCount) programasSubParts.push(`${eventosCount} evento${eventosCount > 1 ? 's' : ''}`);

  const moduleCards = [
    {
      route: 'predicacion',
      iconName: 'compass',
      tone: 'tone-gold',
      count: String(programadasCount + reunionesCount + eventosCount),
      title: 'Programas',
      sub: pureVisual ? '' : isVisualMode ? 'Predicar · Reunión · Eventos' : programasSubParts.length ? programasSubParts.join(' · ') : 'Predicación, reuniones y eventos',
    },
    {
      route: 'personas',
      iconName: 'users',
      tone: 'tone-forest',
      count: String(r.total_personas || 0),
      title: 'Personas',
      sub: pureVisual ? '' : isVisualMode ? 'Personas sordas' : 'Fichas visuales LSCh',
    },
    {
      route: 'mapa',
      iconName: 'map',
      tone: 'tone-olive',
      count: String(r.con_ubicacion || 0),
      title: 'Mapa',
      sub: pureVisual ? '' : isVisualMode ? 'Lugares · GPS' : 'Pines y rutas GPS',
    },
    {
      route: 'congregaciones',
      iconName: 'grid',
      tone: '',
      count: String(totalTerrCong || congs.length),
      title: 'Manzanas',
      sub: pureVisual ? '' : isVisualMode ? 'Territorios' : `${congs.length} congregaciones`,
    },
  ];

  const modulesGrid = el(
    'section',
    { className: 'home-module-grid', ariaLabel: 'Accesos principales' },
    moduleCards.map((m) =>
      el(
        'button',
        {
          type: 'button',
          className: `home-module-card ${pureVisual ? 'is-pure-visual' : ''}`.trim(),
          title: m.title,
          ariaLabel: `${m.title} (${m.count})`,
          onClick: () => navigateTo(m.route),
        },
        el(
          'div',
          { className: 'home-module-top' },
          el('span', { className: `home-module-icon ${m.tone}`.trim() }, icon(m.iconName, { size: pureVisual ? 26 : 20 })),
          el('span', { className: 'home-module-count', text: m.count })
        ),
        !pureVisual
          ? el(
              'div',
              {},
              el('div', { className: 'home-module-title', text: m.title }),
              m.sub ? el('div', { className: 'home-module-sub', text: m.sub }) : null
            )
          : null
      )
    )
  );

  // 3. Cinta compacta de estados e indicadores accionables
  const statusPills = [];
  if (Number(r.confirmados || 0) > 0) {
    statusPills.push({
      dot: 'dot-success',
      count: r.confirmados,
      label: 'Confirmados',
      preset: { estado: 'confirmado' },
    });
  }
  if (Number(r.usan_lsch || 0) > 0) {
    statusPills.push({
      dot: 'dot-info',
      count: r.usan_lsch,
      label: 'Usan LSCh',
      preset: { usa_lsch: '1' },
    });
  }
  if (Number(r.requieren_visita || 0) > 0) {
    statusPills.push({
      dot: 'dot-danger',
      count: r.requieren_visita,
      label: 'Visitar',
      preset: { estado: 'requiere_visita' },
    });
  }
  if (Number(r.por_confirmar || 0) > 0) {
    statusPills.push({
      dot: 'dot-warn',
      count: r.por_confirmar,
      label: 'Por confirmar',
      preset: { estado: 'por_confirmar' },
    });
  }
  if (Number(r.sin_visita_90d || 0) > 0) {
    statusPills.push({
      dot: 'dot-warn',
      count: r.sin_visita_90d,
      label: '+90d sin visita',
      preset: { sin_visita_dias: '90' },
    });
  }
  if (Number(r.sin_ubicacion || 0) > 0) {
    statusPills.push({
      dot: 'dot-muted',
      count: r.sin_ubicacion,
      label: 'Sin GPS',
      preset: { sin_gps: '1' },
    });
  }

  const statusStrip = statusPills.length
    ? el(
        'section',
        { className: 'home-status-strip', ariaLabel: 'Filtros rápidos por estado' },
        statusPills.map((sp) =>
          el(
            'button',
            {
              type: 'button',
              className: 'status-pill-btn',
              onClick: () => {
                state.personasFilterPreset = sp.preset;
                navigateTo('personas');
              },
            },
            el('span', { className: `status-dot ${sp.dot}`, ariaHidden: 'true' }),
            el('strong', { text: String(sp.count) }),
            el('span', { text: sp.label })
          )
        )
      )
    : null;

  // 4. Cuerpo principal equilibrado (2 paneles ligeros)
  let mainBottomSection;
  if (Number(r.total_personas || 0) === 0) {
    mainBottomSection = el(
      'section',
      { className: 'home-panel' },
      renderEmptyState(
        'Sin personas registradas todavía',
        isAdmin ? 'Agrega la primera ficha o importa un archivo.' : 'Aún no hay fichas publicadas.',
        isAdmin
          ? el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              text: '+ Nueva persona',
              onClick: async () => {
                const { openPersonFormModal } = await loadAdminModals();
                openPersonFormModal({ onSaved: rerender });
              },
            })
          : null
      )
    );
  } else {
    const locPanel = el(
      'section',
      { className: 'home-panel' },
      el(
        'div',
        { className: 'home-panel-head' },
        el('h2', { className: 'home-panel-title', text: 'Por localidad' }),
        el(
          'div',
          { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Territorio',
            onClick: () => navigateTo('territorio'),
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Estadísticas',
            onClick: () => navigateTo('estadisticas'),
          })
        )
      ),
      renderHorizontalBarChart(data.distribucion_localidades, {
        labelKey: 'localidad_nombre',
        valueKey: 'total',
        emptyText: 'Sin localidades asignadas.',
        goldHighlight: true,
        onItemClick: (item) => {
          state.personasFilterPreset = {
            localidad_id: item.localidad_id === null ? 'none' : String(item.localidad_id),
          };
          navigateTo('personas');
        },
      })
    );

    // Panel de actividad unificado (toggle Actualizados / Agregados)
    let recentMode = 'updated';
    const recentListWrap = el('div');
    const btnTabUpdated = el('button', { type: 'button', className: 'segment-btn is-active', text: 'Actualizados' });
    const btnTabAdded = el('button', { type: 'button', className: 'segment-btn', text: 'Recientes' });

    function renderRecentList() {
      clearNode(recentListWrap);
      btnTabUpdated.classList.toggle('is-active', recentMode === 'updated');
      btnTabAdded.classList.toggle('is-active', recentMode === 'added');

      const items =
        recentMode === 'updated'
          ? data.ultimas_modificaciones || []
          : data.ultimos_agregados || [];

      if (!items.length) {
        recentListWrap.appendChild(el('p', { className: 'field-hint', text: 'Sin movimientos recientes.' }));
        return;
      }

      recentListWrap.appendChild(
        el(
          'ul',
          { className: 'activity-list' },
          items.map((p) => {
            const locText = [p.sector || p.localidad_nombre, p.fecha_dato ? formatDate(p.fecha_dato) : '']
              .filter(Boolean)
              .join(' · ');
            return el(
              'li',
              { className: 'activity-item' },
              el(
                'button',
                {
                  type: 'button',
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: 'none',
                    border: 0,
                    padding: 0,
                    cursor: 'pointer',
                    textAlign: 'left',
                    minWidth: 0,
                    flex: '1',
                  },
                  onClick: () => openPersonDetailModal(p.id, rerender),
                },
                el('span', {
                  className: `person-avatar tone-${p.estado || 'por_confirmar'}`,
                  style: { width: '34px', height: '34px', fontSize: '0.8rem', borderRadius: '10px' },
                  text: getInitials(p.nombre, p.apellido),
                }),
                el(
                  'div',
                  { style: { minWidth: 0 } },
                  el('div', { className: 'person-card-name', style: { fontSize: '0.92rem' }, text: fullName(p) }),
                  el('div', { className: 'activity-meta', text: locText || p.codigo_interno })
                )
              ),
              el(
                'div',
                { className: 'row-actions' },
                canManagePersonas
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'icon-action-btn',
                        title: isAdmin ? 'Registrar visita' : 'Proponer visita',
                        ariaLabel: `Registrar visita para ${fullName(p)}`,
                        onClick: async () => {
                          const { openQuickVisitModal } = await loadAdminModals();
                          openQuickVisitModal(p, { onSaved: rerender });
                        },
                      },
                      icon('calendar', { size: 15 })
                    )
                  : null,
                createStatusChip(p.estado, state.categorias, { compact: true })
              )
            );
          })
        )
      );
    }

    btnTabUpdated.addEventListener('click', () => {
      recentMode = 'updated';
      renderRecentList();
    });
    btnTabAdded.addEventListener('click', () => {
      recentMode = 'added';
      renderRecentList();
    });
    renderRecentList();

    const recentPanel = el(
      'section',
      { className: 'home-panel' },
      el(
        'div',
        { className: 'home-panel-head' },
        el('h2', { className: 'home-panel-title', text: 'Actividad' }),
        el('div', { className: 'segment-control' }, btnTabUpdated, btnTabAdded)
      ),
      recentListWrap
    );

    mainBottomSection = el('div', { className: 'home-section-grid' }, locPanel, recentPanel);
  }

  const pendingProposalsBanner = renderPendingProposalsBanner({ onResolved: rerender });
  const notifOptInBanner = renderNotificationsOptInBanner();

  container.appendChild(
    pureVisual
      ? el(
          'div',
          { className: 'home-stack is-pure-visual' },
          notifOptInBanner,
          muralSection,
          nextEventoBanner,
          nextReunionBanner,
          nextOutingBanner,
          modulesGrid
        )
      : el(
          'div',
          { className: 'home-stack' },
          el(
            'div',
            { className: 'home-brand-kicker' },
            el('span', { className: 'home-brand-dot', ariaHidden: 'true' }),
            el('span', { text: 'Señas Osorno · Territorio · Comunicación · Predicación' })
          ),
          el('div', { className: 'home-hero' }, searchForm, heroActions),
          pendingProposalsBanner,
          notifOptInBanner,
          muralSection,
          nextEventoBanner,
          nextOutingBanner,
          nextReunionBanner,
          modulesGrid,
          statusStrip,
          mainBottomSection
        )
  );
}
