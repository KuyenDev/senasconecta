/**
 * Vista del módulo de Registro de Personas:
 * búsqueda, filtros rápidos, vista tabla/tarjetas, fichas completas,
 * y herramientas administrativas (crear, editar, visita rápida y acciones en lote).
 */

import {
  openBulkEditModal,
  openConfirmModal,
  openPersonFormModal,
  openPrintTerritorySheet,
  openQuickVisitModal,
} from '../adminModals.js';
import { apiFetch, refreshReferenceData } from '../api.js';
import {
  downloadExportFile,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import { bulkDeletePersonas } from '../dataStore.js';
import { state } from '../state.js';
import {
  buildGoogleMapsUrl,
  buildWhatsAppUrl,
  clearNode,
  createBadge,
  daysSinceDate,
  el,
  formatDate,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
  hasCoords,
  triBoolLabel,
} from '../utils.js';

export async function renderPersonasView(container) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);

  const filters = {
    q: state.personasFilterPreset?.q || '',
    localidad_id: state.personasFilterPreset?.localidad_id || '',
    sector: state.personasFilterPreset?.sector || '',
    estado: state.personasFilterPreset?.estado || '',
    usa_lsch: state.personasFilterPreset?.usa_lsch || '',
    sin_gps: state.personasFilterPreset?.sin_gps || '',
    sin_visita_dias: state.personasFilterPreset?.sin_visita_dias || '',
    etiqueta: state.personasFilterPreset?.etiqueta || '',
    sort: 'fecha_actualizacion',
    order: 'desc',
    page: 1,
  };
  state.personasFilterPreset = null;

  let viewMode = 'table'; // 'table' | 'cards'
  const selectedIds = new Set();
  let lastLoadedItems = [];
  let allPersonasCache = [];

  clearNode(container);

  async function refreshAllPersonasCache() {
    try {
      const res = await apiFetch('/api/personas?page=1&limit=1000&sort=nombre&order=asc');
      allPersonasCache = res.items || [];
    } catch {
      allPersonasCache = [];
    }
  }
  await refreshAllPersonasCache();

  // Chips de filtros rápidos
  const quickFiltersBar = el('div', { className: 'quick-filter-bar', role: 'group', ariaLabel: 'Filtros rápidos' });

  const inputSearch = el('input', {
    id: 'filter-q',
    type: 'search',
    className: 'input',
    value: filters.q,
    placeholder: 'Buscar por nombre, dirección, sector, teléfono, etiqueta o código…',
  });

  const selLoc = el(
    'select',
    { id: 'filter-loc', className: 'select' },
    el('option', { value: '', text: 'Todas las localidades' }),
    el('option', { value: 'none', text: 'Sin localidad asignada' }),
    state.localidades.map((l) => el('option', { value: String(l.id), text: l.nombre }))
  );
  selLoc.value = filters.localidad_id;

  const selEstado = el(
    'select',
    { id: 'filter-estado', className: 'select' },
    el('option', { value: '', text: 'Todos los estados' }),
    (state.categorias.estado_registro || []).map((c) =>
      el('option', { value: c.clave, text: c.etiqueta })
    )
  );
  selEstado.value = filters.estado;

  const selLsch = el(
    'select',
    { id: 'filter-lsch', className: 'select' },
    el('option', { value: '', text: 'LSCh: todos' }),
    el('option', { value: '1', text: 'Utiliza LSCh: Sí' }),
    el('option', { value: '0', text: 'Utiliza LSCh: No' }),
    el('option', { value: 'null', text: 'LSCh: Por confirmar' })
  );
  selLsch.value = filters.usa_lsch;

  const selSort = el(
    'select',
    { id: 'filter-sort', className: 'select' },
    el('option', { value: 'fecha_actualizacion', text: 'Orden: Actualización' }),
    el('option', { value: 'fecha_dato', text: 'Orden: Fecha del dato' }),
    el('option', { value: 'nombre', text: 'Orden: Nombre' }),
    el('option', { value: 'localidad', text: 'Orden: Localidad' }),
    el('option', { value: 'estado', text: 'Orden: Estado' }),
    el('option', { value: 'fecha_ultima_visita', text: 'Orden: Última visita' })
  );
  selSort.value = filters.sort;

  const selOrder = el(
    'select',
    { id: 'filter-order', className: 'select' },
    el('option', { value: 'desc', text: 'Descendente' }),
    el('option', { value: 'asc', text: 'Ascendente' })
  );
  selOrder.value = filters.order;

  function renderQuickFilters() {
    clearNode(quickFiltersBar);
    const presets = [
      {
        label: 'Todos',
        active: !filters.estado && !filters.sin_gps && !filters.sin_visita_dias && !filters.sector && !filters.etiqueta,
        apply: () => {
          filters.estado = '';
          filters.sin_gps = '';
          filters.sin_visita_dias = '';
          filters.sector = '';
          filters.etiqueta = '';
          selEstado.value = '';
        },
      },
      {
        label: 'Requieren visita',
        active: filters.estado === 'requiere_visita',
        apply: () => {
          filters.estado = filters.estado === 'requiere_visita' ? '' : 'requiere_visita';
          filters.sin_gps = '';
          filters.sin_visita_dias = '';
          selEstado.value = filters.estado;
        },
      },
      {
        label: 'Por confirmar',
        active: filters.estado === 'por_confirmar',
        apply: () => {
          filters.estado = filters.estado === 'por_confirmar' ? '' : 'por_confirmar';
          filters.sin_gps = '';
          filters.sin_visita_dias = '';
          selEstado.value = filters.estado;
        },
      },
      {
        label: 'Sin ubicación GPS',
        active: filters.sin_gps === '1',
        apply: () => {
          filters.sin_gps = filters.sin_gps === '1' ? '' : '1';
        },
      },
      {
        label: 'Sin visita (+90 días)',
        active: filters.sin_visita_dias === '90',
        apply: () => {
          filters.sin_visita_dias = filters.sin_visita_dias === '90' ? '' : '90';
        },
      },
    ];

    for (const preset of presets) {
      quickFiltersBar.appendChild(
        el('button', {
          type: 'button',
          className: `chip-btn ${preset.active ? 'chip-btn-active' : ''}`,
          text: preset.label,
          onClick: () => {
            preset.apply();
            filters.page = 1;
            renderQuickFilters();
            loadTable();
          },
        })
      );
    }

    if (filters.sector) {
      quickFiltersBar.appendChild(
        el('button', {
          type: 'button',
          className: 'chip-btn chip-btn-active',
          text: `Sector: ${filters.sector} ✕`,
          onClick: () => {
            filters.sector = '';
            filters.page = 1;
            renderQuickFilters();
            loadTable();
          },
        })
      );
    }
    if (filters.etiqueta) {
      quickFiltersBar.appendChild(
        el('button', {
          type: 'button',
          className: 'chip-btn chip-btn-active',
          text: `Etiqueta: ${filters.etiqueta} ✕`,
          onClick: () => {
            filters.etiqueta = '';
            filters.page = 1;
            renderQuickFilters();
            loadTable();
          },
        })
      );
    }
  }

  const toolbar = el(
    'section',
    { className: 'toolbar', ariaLabel: 'Filtros de búsqueda de personas' },
    el('div', { className: 'field field-grow' }, el('label', { className: 'field-label', for: 'filter-q', text: 'Buscar' }), inputSearch),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'filter-loc', text: 'Localidad' }), selLoc),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'filter-estado', text: 'Estado' }), selEstado),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'filter-lsch', text: 'LSCh' }), selLsch),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'filter-sort', text: 'Ordenar por' }), selSort),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'filter-order', text: 'Dirección' }), selOrder),
    el(
      'div',
      { className: 'field' },
      el('button', {
        type: 'button',
        className: 'btn btn-outline',
        text: 'Limpiar',
        onClick: () => {
          inputSearch.value = '';
          selLoc.value = '';
          selEstado.value = '';
          selLsch.value = '';
          selSort.value = 'fecha_actualizacion';
          selOrder.value = 'desc';
          Object.assign(filters, {
            q: '',
            localidad_id: '',
            sector: '',
            estado: '',
            usa_lsch: '',
            sin_gps: '',
            sin_visita_dias: '',
            etiqueta: '',
            sort: 'fecha_actualizacion',
            order: 'desc',
            page: 1,
          });
          selectedIds.clear();
          renderQuickFilters();
          loadTable();
        },
      })
    )
  );

  const bulkBar = el('div', { className: 'bulk-action-bar hidden', role: 'region', ariaLabel: 'Acciones sobre personas seleccionadas' });
  const listCard = el('section', { className: 'card' });

  container.appendChild(quickFiltersBar);
  container.appendChild(toolbar);
  if (isAdmin) container.appendChild(bulkBar);
  container.appendChild(listCard);

  renderQuickFilters();

  function updateBulkBar() {
    if (!isAdmin) return;
    if (!selectedIds.size) {
      bulkBar.classList.add('hidden');
      clearNode(bulkBar);
      return;
    }
    bulkBar.classList.remove('hidden');
    clearNode(bulkBar);
    const idsArr = Array.from(selectedIds);
    bulkBar.appendChild(
      el('strong', { text: `${idsArr.length} persona(s) seleccionada(s)` })
    );
    bulkBar.appendChild(
      el(
        'div',
        { className: 'row-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-xs',
          text: 'Editar en lote',
          onClick: () =>
            openBulkEditModal(idsArr, {
              onSaved: async () => {
                selectedIds.clear();
                await refreshAllPersonasCache();
                await loadTable();
              },
            }),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-xs',
          text: 'Excel selección',
          onClick: () => downloadExportFile('xlsx_simple', { ids: idsArr.join(',') }),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Imprimir selección',
          onClick: () => {
            const chosen = allPersonasCache.filter((p) => selectedIds.has(p.id));
            openPrintTerritorySheet({
              title: 'Selección personalizada',
              subtitle: `${chosen.length} ficha(s) seleccionadas`,
              personas: chosen,
            });
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-xs',
          text: 'Eliminar selección',
          onClick: () =>
            openConfirmModal({
              title: 'Eliminar fichas seleccionadas',
              message: `¿Seguro que deseas eliminar ${idsArr.length} ficha(s) de tu borrador? Podrás deshacerlo antes de publicar en GitHub.`,
              confirmLabel: `Eliminar ${idsArr.length} ficha(s)`,
              danger: true,
              onConfirm: async () => {
                const n = bulkDeletePersonas(idsArr);
                await refreshReferenceData(false);
                selectedIds.clear();
                showToast(`${n} ficha(s) eliminadas del borrador.`, 'info');
                await refreshAllPersonasCache();
                await loadTable();
              },
            }),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Deseleccionar',
          onClick: () => {
            selectedIds.clear();
            loadTable();
          },
        })
      )
    );
  }

  let searchTimer = null;

  async function onAnyMutation() {
    await refreshAllPersonasCache();
    await loadTable();
  }

  async function loadTable() {
    clearNode(listCard);
    listCard.appendChild(renderLoading('Consultando registros…'));

    const params = new URLSearchParams();
    if (filters.q) params.set('q', filters.q);
    if (filters.localidad_id) params.set('localidad_id', filters.localidad_id);
    if (filters.sector) params.set('sector', filters.sector);
    if (filters.estado) params.set('estado', filters.estado);
    if (filters.usa_lsch) params.set('usa_lsch', filters.usa_lsch);
    if (filters.sin_gps) params.set('sin_gps', filters.sin_gps);
    if (filters.sin_visita_dias) params.set('sin_visita_dias', filters.sin_visita_dias);
    if (filters.etiqueta) params.set('etiqueta', filters.etiqueta);
    params.set('sort', filters.sort);
    params.set('order', filters.order);
    params.set('page', String(filters.page));
    params.set('limit', '50');

    try {
      const data = await apiFetch(`/api/personas?${params.toString()}`);
      lastLoadedItems = data.items || [];
      renderTableData(data);
      updateBulkBar();
    } catch (err) {
      clearNode(listCard);
      listCard.appendChild(
        el('div', { className: 'card-body' }, el('div', { className: 'alert alert-error', text: err.message }))
      );
    }
  }

  function renderCardsGrid(items) {
    return el(
      'div',
      { className: 'card-body' },
      el(
        'div',
        { className: 'grid-3' },
        items.map((p) => {
          const mapsUrl = buildGoogleMapsUrl(p);
          const waUrl = buildWhatsAppUrl(p.telefono);
          const isChecked = selectedIds.has(p.id);
          const elapsed = daysSinceDate(p.fecha_ultima_visita);

          return el(
            'article',
            { className: `territory-card person-mobile-card ${isChecked ? 'is-selected' : ''}` },
            el(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' } },
              el(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                isAdmin
                  ? el('input', {
                      type: 'checkbox',
                      checked: isChecked,
                      ariaLabel: `Seleccionar ${fullName(p)}`,
                      onChange: (ev) => {
                        if (ev.target.checked) selectedIds.add(p.id);
                        else selectedIds.delete(p.id);
                        updateBulkBar();
                      },
                    })
                  : null,
                el(
                  'div',
                  {},
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'activity-title',
                      style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline' },
                      onClick: () => openPersonDetailModal(p.id, onAnyMutation),
                    },
                    fullName(p)
                  ),
                  el('div', { className: 'activity-meta', text: `${p.codigo_interno} · ${p.localidad_nombre}${p.sector ? ` · ${p.sector}` : ''}` })
                )
              ),
              createBadge(
                getCategoryLabel(state.categorias, 'estado_registro', p.estado, p.estado),
                getStatusBadgeClass(p.estado)
              )
            ),
            p.direccion ? el('div', { style: { fontSize: '0.88rem' }, text: p.direccion }) : null,
            p.observaciones ? el('div', { className: 'activity-meta', text: p.observaciones }) : null,
            Array.isArray(p.etiquetas) && p.etiquetas.length
              ? el(
                  'div',
                  { className: 'chip-group' },
                  p.etiquetas.map((t) =>
                    el('button', {
                      type: 'button',
                      className: 'chip-btn',
                      text: t,
                      onClick: () => {
                        filters.etiqueta = t;
                        filters.page = 1;
                        renderQuickFilters();
                        loadTable();
                      },
                    })
                  )
                )
              : null,
            el(
              'div',
              { className: 'activity-meta' },
              `LSCh: ${triBoolLabel(p.usa_lsch, 'Por confirmar')} · Últ. visita: ${
                p.fecha_ultima_visita
                  ? `${formatDate(p.fecha_ultima_visita)}${elapsed !== null && elapsed > 90 ? ` (${elapsed}d)` : ''}`
                  : 'Sin registro'
              }${hasCoords(p) ? '' : ' · Sin GPS'}`
            ),
            el(
              'div',
              { className: 'row-actions', style: { marginTop: 'auto', paddingTop: '8px', borderTop: '1px solid #eee8d8' } },
              el('button', {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                text: 'Ver ficha',
                onClick: () => openPersonDetailModal(p.id, onAnyMutation),
              }),
              isAdmin
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-xs',
                    text: 'Visita',
                    onClick: () => openQuickVisitModal(p, { onSaved: onAnyMutation }),
                  })
                : null,
              isAdmin
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    text: 'Editar',
                    onClick: () => openPersonFormModal({ person: p, allPersonas: allPersonasCache, onSaved: onAnyMutation }),
                  })
                : null,
              mapsUrl
                ? el('a', {
                    href: mapsUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-outline btn-xs',
                    text: 'Maps',
                  })
                : null,
              waUrl
                ? el('a', {
                    href: waUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-outline btn-xs',
                    text: 'WA',
                  })
                : null
            )
          );
        })
      )
    );
  }

  function renderTableData(data) {
    clearNode(listCard);
    const items = data.items || [];
    const total = Number(data.total || 0);

    const headerActions = el(
      'div',
      { className: 'row-actions' },
      isAdmin
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: '+ Nueva persona',
            onClick: () =>
              openPersonFormModal({
                presetLocalidadId: filters.localidad_id && filters.localidad_id !== 'none' ? Number(filters.localidad_id) : null,
                presetSector: filters.sector || '',
                allPersonas: allPersonasCache,
                onSaved: onAnyMutation,
              }),
          })
        : null,
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: viewMode === 'table' ? 'Vista tarjetas' : 'Vista tabla',
        onClick: () => {
          viewMode = viewMode === 'table' ? 'cards' : 'table';
          renderTableData(data);
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: 'Imprimir lista',
        disabled: total === 0,
        onClick: async () => {
          const allParams = new URLSearchParams();
          if (filters.q) allParams.set('q', filters.q);
          if (filters.localidad_id) allParams.set('localidad_id', filters.localidad_id);
          if (filters.sector) allParams.set('sector', filters.sector);
          if (filters.estado) allParams.set('estado', filters.estado);
          if (filters.usa_lsch) allParams.set('usa_lsch', filters.usa_lsch);
          if (filters.sin_gps) allParams.set('sin_gps', filters.sin_gps);
          if (filters.sin_visita_dias) allParams.set('sin_visita_dias', filters.sin_visita_dias);
          if (filters.etiqueta) allParams.set('etiqueta', filters.etiqueta);
          allParams.set('sort', filters.sort);
          allParams.set('order', filters.order);
          allParams.set('limit', '1000');
          const full = await apiFetch(`/api/personas?${allParams.toString()}`);
          openPrintTerritorySheet({
            title: 'Directorio territorial filtrado',
            subtitle: filters.sector ? `Sector: ${filters.sector}` : 'Listado listo para trabajo en terreno',
            personas: full.items || [],
          });
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Descargar Excel simple',
        disabled: total === 0,
        onClick: () => downloadExportFile('xlsx_simple', filters),
      })
    );

    const header = el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: `Personas registradas (${total})` }),
        el('p', {
          className: 'card-subtitle',
          text: isAdmin
            ? 'Modo Editor activo: haz clic en cualquier ficha para editar, registrar visitas o selecciona varias para acciones en lote'
            : 'Haz clic en cualquier nombre para consultar su ficha completa, notas y mapa',
        })
      ),
      headerActions
    );
    listCard.appendChild(header);

    if (!items.length) {
      const hasFilters = Boolean(
        filters.q || filters.localidad_id || filters.sector || filters.estado || filters.usa_lsch || filters.sin_gps || filters.sin_visita_dias || filters.etiqueta
      );
      listCard.appendChild(
        renderEmptyState(
          hasFilters ? 'Sin coincidencias para los filtros aplicados' : 'No hay personas registradas todavía',
          hasFilters
            ? 'Prueba limpiando o combinando otros criterios de búsqueda.'
            : isAdmin
              ? 'Usa el botón "+ Nueva persona" para agregar el primer registro.'
              : 'Todavía no existen registros publicados. Agrega tus archivos en datos/ o inicia sesión como @KuyenDev.',
          isAdmin && !hasFilters
            ? el('button', {
                type: 'button',
                className: 'btn btn-primary',
                text: '+ Agregar primera persona',
                onClick: () => openPersonFormModal({ allPersonas: allPersonasCache, onSaved: onAnyMutation }),
              })
            : null
        )
      );
      return;
    }

    if (viewMode === 'cards') {
      listCard.appendChild(renderCardsGrid(items));
    } else {
      const allPageSelected = items.length > 0 && items.every((p) => selectedIds.has(p.id));
      const chkSelectAll = el('input', {
        type: 'checkbox',
        checked: allPageSelected,
        ariaLabel: 'Seleccionar todas las personas de esta página',
        onChange: (ev) => {
          for (const p of items) {
            if (ev.target.checked) selectedIds.add(p.id);
            else selectedIds.delete(p.id);
          }
          renderTableData(data);
          updateBulkBar();
        },
      });

      const tbody = el(
        'tbody',
        {},
        items.map((p) => {
          const commParts = [];
          if (p.medio_comunicacion) {
            commParts.push(getCategoryLabel(state.categorias, 'medio_comunicacion', p.medio_comunicacion));
          }
          if (p.usa_lsch !== null && p.usa_lsch !== undefined) {
            commParts.push(`LSCh: ${triBoolLabel(p.usa_lsch)}`);
          }
          if (p.necesita_interpretacion === 1) {
            commParts.push('Req. interpretación');
          }
          const mapsUrl = buildGoogleMapsUrl(p);
          const locationDetail = [p.sector, p.direccion].filter(Boolean).join(' · ');
          const elapsed = daysSinceDate(p.fecha_ultima_visita);

          return el(
            'tr',
            { className: selectedIds.has(p.id) ? 'row-selected' : '' },
            isAdmin
              ? el(
                  'td',
                  { style: { width: '34px' } },
                  el('input', {
                    type: 'checkbox',
                    checked: selectedIds.has(p.id),
                    ariaLabel: `Seleccionar ${fullName(p)}`,
                    onChange: (ev) => {
                      if (ev.target.checked) selectedIds.add(p.id);
                      else selectedIds.delete(p.id);
                      updateBulkBar();
                    },
                  })
                )
              : null,
            el('td', {}, el('span', { className: 'code-pill', text: p.codigo_interno })),
            el(
              'td',
              {},
              el(
                'button',
                {
                  type: 'button',
                  className: 'activity-title',
                  style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', textDecoration: 'underline' },
                  onClick: () => openPersonDetailModal(p.id, onAnyMutation),
                },
                fullName(p)
              ),
              Array.isArray(p.etiquetas) && p.etiquetas.length
                ? el(
                    'div',
                    { className: 'chip-group', style: { marginTop: '4px' } },
                    p.etiquetas.slice(0, 3).map((t) =>
                      el('button', {
                        type: 'button',
                        className: 'chip-btn chip-xs',
                        text: t,
                        onClick: () => {
                          filters.etiqueta = t;
                          filters.page = 1;
                          renderQuickFilters();
                          loadTable();
                        },
                      })
                    )
                  )
                : null,
              p.observaciones ? el('div', { className: 'activity-meta', text: p.observaciones }) : null,
              p.proxima_accion ? el('div', { className: 'activity-meta', text: `Próx.: ${p.proxima_accion}` }) : null
            ),
            el(
              'td',
              {},
              el('div', { text: p.localidad_nombre || 'Sin localidad' }),
              locationDetail ? el('div', { className: 'activity-meta', text: locationDetail }) : null,
              !hasCoords(p) ? el('div', { className: 'activity-meta', style: { color: 'var(--warning-text)' }, text: 'Sin coordenadas GPS' }) : null
            ),
            el(
              'td',
              {},
              commParts.length
                ? el('div', { className: 'activity-meta', style: { color: 'var(--text-primary)' }, text: commParts.join(' · ') })
                : el('span', { className: 'field-hint', text: 'Por confirmar' })
            ),
            el(
              'td',
              {},
              createBadge(
                getCategoryLabel(state.categorias, 'estado_registro', p.estado, p.estado),
                getStatusBadgeClass(p.estado)
              )
            ),
            el(
              'td',
              {},
              el('div', {
                text: p.fecha_ultima_visita
                  ? `${formatDate(p.fecha_ultima_visita)}${elapsed !== null && elapsed > 90 ? ` (${elapsed}d)` : ''}`
                  : '—',
              }),
              el('div', {
                className: 'activity-meta',
                text: p.fecha_dato ? `Dato ${formatDate(p.fecha_dato)}` : `Act. ${formatDate(p.fecha_actualizacion)}`,
              })
            ),
            el(
              'td',
              {},
              el(
                'div',
                { className: 'row-actions' },
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Ver',
                  onClick: () => openPersonDetailModal(p.id, onAnyMutation),
                }),
                isAdmin
                  ? el('button', {
                      type: 'button',
                      className: 'btn btn-secondary btn-xs',
                      text: 'Visita',
                      onClick: () => openQuickVisitModal(p, { onSaved: onAnyMutation }),
                    })
                  : null,
                isAdmin
                  ? el('button', {
                      type: 'button',
                      className: 'btn btn-primary btn-xs',
                      text: 'Editar',
                      onClick: () => openPersonFormModal({ person: p, allPersonas: allPersonasCache, onSaved: onAnyMutation }),
                    })
                  : null,
                mapsUrl
                  ? el('a', {
                      href: mapsUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      className: 'btn btn-outline btn-xs',
                      text: 'Maps',
                    })
                  : null
              )
            )
          );
        })
      );

      const table = el(
        'table',
        { className: 'data-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            isAdmin ? el('th', { scope: 'col', style: { width: '34px' } }, chkSelectAll) : null,
            el('th', { scope: 'col', text: 'Código' }),
            el('th', { scope: 'col', text: 'Nombre / Notas' }),
            el('th', { scope: 'col', text: 'Localidad / Dirección' }),
            el('th', { scope: 'col', text: 'Comunicación' }),
            el('th', { scope: 'col', text: 'Estado' }),
            el('th', { scope: 'col', text: 'Visita / Dato' }),
            el('th', { scope: 'col', text: 'Acciones' })
          )
        ),
        tbody
      );

      listCard.appendChild(el('div', { className: 'table-wrap' }, table));
    }

    const totalPages = Math.ceil(total / 50);
    if (totalPages > 1) {
      listCard.appendChild(
        el(
          'div',
          { className: 'card-header', style: { borderTop: '1px solid var(--border-subtle)', borderBottom: 0 } },
          el('span', { className: 'field-hint', text: `Página ${filters.page} de ${totalPages}` }),
          el(
            'div',
            { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              disabled: filters.page <= 1,
              text: 'Anterior',
              onClick: () => {
                filters.page -= 1;
                loadTable();
              },
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              disabled: filters.page >= totalPages,
              text: 'Siguiente',
              onClick: () => {
                filters.page += 1;
                loadTable();
              },
            })
          )
        )
      );
    }
  }

  inputSearch.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      filters.q = inputSearch.value.trim();
      filters.page = 1;
      loadTable();
    }, 240);
  });

  for (const [selectEl, key] of [
    [selLoc, 'localidad_id'],
    [selEstado, 'estado'],
    [selLsch, 'usa_lsch'],
    [selSort, 'sort'],
    [selOrder, 'order'],
  ]) {
    selectEl.addEventListener('change', () => {
      filters[key] = selectEl.value;
      filters.page = 1;
      renderQuickFilters();
      loadTable();
    });
  }

  await loadTable();
}
