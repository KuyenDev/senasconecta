/**
 * Vista del módulo de Personas:
 * tarjetas visuales minimalistas (por defecto) + tabla opcional,
 * buscador limpio, panel de filtros plegable y herramientas administrativas.
 */

import { apiFetch, refreshReferenceData } from '../api.js';
import { isCloudBackendEnabled } from '../cloudApi.js';
import {
  buildCommChips,
  createStatusChip,
  downloadExportFile,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import { bulkDeletePersonas } from '../dataStore.js';
import { getInitials, icon } from '../icons.js';
import { state } from '../state.js';
import { canCurrentUserManagePersonas } from '../userDirectory.js';
import {
  appendBatch,
  buildGoogleMapsUrl,
  buildWhatsAppUrl,
  clearNode,
  daysSinceDate,
  el,
  formatDate,
  fullName,
  getCategoryLabel,
  hasCoords,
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

export async function renderPersonasView(container) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const canManagePersonas = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManagePersonas()));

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

  let viewMode = 'cards'; // 'cards' | 'table'
  let filtersOpen = false;
  const selectedIds = new Set();
  let lastData = null;
  let allPersonasCache = [];

  clearNode(container);

  async function refreshAllPersonasCache() {
    if (!isAdmin) {
      allPersonasCache = [];
      return;
    }
    try {
      const res = await apiFetch('/api/personas?page=1&limit=1000&sort=nombre&order=asc');
      allPersonasCache = res.items || [];
    } catch {
      allPersonasCache = [];
    }
  }
  if (isAdmin) {
    await refreshAllPersonasCache();
  }

  // Controles de búsqueda y filtros (todos conservados)
  const inputSearch = el('input', {
    id: 'filter-q',
    type: 'search',
    className: 'input',
    value: filters.q,
    placeholder: 'Buscar nombre, sector, dirección o código…',
    ariaLabel: 'Buscar personas',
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
    el('option', { value: 'fecha_actualizacion', text: 'Actualización' }),
    el('option', { value: 'fecha_dato', text: 'Fecha del dato' }),
    el('option', { value: 'nombre', text: 'Nombre' }),
    el('option', { value: 'localidad', text: 'Localidad' }),
    el('option', { value: 'estado', text: 'Estado' }),
    el('option', { value: 'fecha_ultima_visita', text: 'Última visita' })
  );
  selSort.value = filters.sort;

  const selOrder = el(
    'select',
    { id: 'filter-order', className: 'select' },
    el('option', { value: 'desc', text: 'Descendente' }),
    el('option', { value: 'asc', text: 'Ascendente' })
  );
  selOrder.value = filters.order;

  function countActiveDrawerFilters() {
    let n = 0;
    if (filters.localidad_id) n += 1;
    if (filters.estado) n += 1;
    if (filters.usa_lsch) n += 1;
    if (filters.sin_gps) n += 1;
    if (filters.sin_visita_dias) n += 1;
    if (filters.sector) n += 1;
    if (filters.etiqueta) n += 1;
    return n;
  }

  function resetAllFilters() {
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
    renderFilterState();
    loadTable();
  }

  // Botón desplegable de filtros con contador discreto
  const filterCountBadge = el('span', { className: 'filter-count-dot hidden', text: '0' });
  const btnToggleFilters = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm filter-toggle-btn',
      ariaExpanded: 'false',
      onClick: () => {
        filtersOpen = !filtersOpen;
        filterDrawer.classList.toggle('hidden', !filtersOpen);
        btnToggleFilters.setAttribute('aria-expanded', String(filtersOpen));
      },
    },
    icon('sliders', { size: 15 }),
    el('span', { text: 'Filtros' }),
    filterCountBadge
  );

  // Selector visual Tarjetas | Tabla
  const btnModeCards = el(
    'button',
    {
      type: 'button',
      className: 'segment-btn is-active',
      ariaLabel: 'Vista en tarjetas',
      onClick: () => {
        if (viewMode === 'cards') return;
        viewMode = 'cards';
        syncViewToggle();
        if (lastData) renderTableData(lastData);
      },
    },
    icon('grid', { size: 14 }),
    el('span', { text: 'Tarjetas' })
  );

  const btnModeTable = el(
    'button',
    {
      type: 'button',
      className: 'segment-btn',
      ariaLabel: 'Vista en tabla',
      onClick: () => {
        if (viewMode === 'table') return;
        viewMode = 'table';
        syncViewToggle();
        if (lastData) renderTableData(lastData);
      },
    },
    icon('list', { size: 14 }),
    el('span', { text: 'Tabla' })
  );

  function syncViewToggle() {
    btnModeCards.classList.toggle('is-active', viewMode === 'cards');
    btnModeTable.classList.toggle('is-active', viewMode === 'table');
  }

  const btnPrint = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      title: 'Imprimir listado filtrado',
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
        const [{ openPrintTerritorySheet }, full] = await Promise.all([
          loadAdminModals(),
          apiFetch(`/api/personas?${allParams.toString()}`),
        ]);
        openPrintTerritorySheet({
          title: 'Directorio territorial filtrado',
          subtitle: filters.sector ? `Sector: ${filters.sector}` : 'Listado listo para trabajo en terreno',
          personas: full.items || [],
        });
      },
    },
    icon('printer', { size: 15 }),
    el('span', { className: 'hide-xs', text: 'Imprimir' })
  );

  const btnExport = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      title: 'Descargar Excel simplificado',
      onClick: () => downloadExportFile('xlsx_simple', filters),
    },
    icon('download', { size: 15 }),
    el('span', { className: 'hide-xs', text: 'Excel' })
  );

  const topToolbar = el(
    'section',
    { className: 'search-toolbar-clean', ariaLabel: 'Búsqueda y acciones de personas' },
    el('div', { className: 'search-input-wrap' }, icon('search', { size: 16 }), inputSearch),
    btnToggleFilters,
    el('div', { className: 'segment-control', role: 'group', ariaLabel: 'Modo de vista' }, btnModeCards, btnModeTable),
    btnPrint,
    btnExport,
    canManagePersonas
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: async () => {
              const { openPersonFormModal } = await loadAdminModals();
              openPersonFormModal({
                presetLocalidadId: filters.localidad_id && filters.localidad_id !== 'none' ? Number(filters.localidad_id) : null,
                presetSector: filters.sector || '',
                allPersonas: allPersonasCache,
                onSaved: onAnyMutation,
              });
            },
          },
          icon('plus', { size: 15 }),
          el('span', { text: isAdmin ? 'Nueva' : 'Proponer' })
        )
      : null
  );

  // Panel de filtros plegable (contiene todos los selectores y ordenación)
  const filterDrawer = el(
    'section',
    { className: 'filter-drawer hidden', ariaLabel: 'Filtros avanzados' },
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
        className: 'btn btn-outline btn-sm',
        text: 'Limpiar todo',
        onClick: resetAllFilters,
      })
    )
  );

  // Fila compacta de accesos rápidos + chips de filtros activos
  const chipsRow = el('div', { className: 'active-filters-row', role: 'group', ariaLabel: 'Filtros rápidos y activos' });
  const resultsSummary = el('span', { className: 'field-hint', style: { marginLeft: 'auto' }, text: '' });

  function renderFilterState() {
    clearNode(chipsRow);

    const activeCount = countActiveDrawerFilters();
    filterCountBadge.textContent = String(activeCount);
    filterCountBadge.classList.toggle('hidden', activeCount === 0);

    const quickPresets = [
      {
        label: 'Todos',
        active:
          !filters.estado &&
          !filters.usa_lsch &&
          !filters.sin_gps &&
          !filters.sin_visita_dias &&
          !filters.localidad_id &&
          !filters.sector &&
          !filters.etiqueta,
        apply: () => {
          filters.estado = '';
          filters.usa_lsch = '';
          filters.sin_gps = '';
          filters.sin_visita_dias = '';
          filters.localidad_id = '';
          filters.sector = '';
          filters.etiqueta = '';
          selLoc.value = '';
          selEstado.value = '';
          selLsch.value = '';
        },
      },
      {
        label: 'Visitar',
        iconName: 'flag',
        active: filters.estado === 'requiere_visita',
        apply: () => {
          filters.estado = filters.estado === 'requiere_visita' ? '' : 'requiere_visita';
          selEstado.value = filters.estado;
        },
      },
      {
        label: 'Por confirmar',
        iconName: 'clock',
        active: filters.estado === 'por_confirmar',
        apply: () => {
          filters.estado = filters.estado === 'por_confirmar' ? '' : 'por_confirmar';
          selEstado.value = filters.estado;
        },
      },
      {
        label: 'LSCh',
        iconName: 'lsch',
        active: filters.usa_lsch === '1',
        apply: () => {
          filters.usa_lsch = filters.usa_lsch === '1' ? '' : '1';
          selLsch.value = filters.usa_lsch;
        },
      },
      {
        label: 'Sin GPS',
        iconName: 'pin',
        active: filters.sin_gps === '1',
        apply: () => {
          filters.sin_gps = filters.sin_gps === '1' ? '' : '1';
        },
      },
      {
        label: '+90 días',
        iconName: 'calendar',
        active: filters.sin_visita_dias === '90',
        apply: () => {
          filters.sin_visita_dias = filters.sin_visita_dias === '90' ? '' : '90';
        },
      },
    ];

    for (const preset of quickPresets) {
      chipsRow.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `chip-btn ${preset.active ? 'chip-btn-active' : ''}`,
            onClick: () => {
              preset.apply();
              filters.page = 1;
              renderFilterState();
              loadTable();
            },
          },
          preset.iconName ? icon(preset.iconName, { size: 13 }) : null,
          el('span', { text: preset.label })
        )
      );
    }

    // Chips removibles para filtros específicos activos desde el panel o navegación
    if (filters.localidad_id) {
      const locName =
        filters.localidad_id === 'none'
          ? 'Sin localidad'
          : state.localidades.find((l) => String(l.id) === String(filters.localidad_id))?.nombre || 'Localidad';
      chipsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: `${locName} ✕`,
          onClick: () => {
            filters.localidad_id = '';
            selLoc.value = '';
            filters.page = 1;
            renderFilterState();
            loadTable();
          },
        })
      );
    }

    if (filters.estado && filters.estado !== 'requiere_visita' && filters.estado !== 'por_confirmar') {
      const estLabel = getCategoryLabel(state.categorias, 'estado_registro', filters.estado, filters.estado);
      chipsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: `${estLabel} ✕`,
          onClick: () => {
            filters.estado = '';
            selEstado.value = '';
            filters.page = 1;
            renderFilterState();
            loadTable();
          },
        })
      );
    }

    if (filters.usa_lsch === '0' || filters.usa_lsch === 'null') {
      chipsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: filters.usa_lsch === '0' ? 'No usa LSCh ✕' : 'LSCh sin dato ✕',
          onClick: () => {
            filters.usa_lsch = '';
            selLsch.value = '';
            filters.page = 1;
            renderFilterState();
            loadTable();
          },
        })
      );
    }

    if (filters.sector) {
      chipsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: `Sector: ${filters.sector} ✕`,
          onClick: () => {
            filters.sector = '';
            filters.page = 1;
            renderFilterState();
            loadTable();
          },
        })
      );
    }

    if (filters.etiqueta) {
      chipsRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: `#${filters.etiqueta} ✕`,
          onClick: () => {
            filters.etiqueta = '';
            filters.page = 1;
            renderFilterState();
            loadTable();
          },
        })
      );
    }

    chipsRow.appendChild(resultsSummary);
  }

  const bulkBar = el('div', { className: 'bulk-action-bar hidden', role: 'region', ariaLabel: 'Acciones sobre personas seleccionadas' });
  const resultsHost = el('div', {});

  container.appendChild(topToolbar);
  container.appendChild(filterDrawer);
  container.appendChild(chipsRow);
  if (isAdmin) container.appendChild(bulkBar);
  container.appendChild(resultsHost);

  renderFilterState();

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
    bulkBar.appendChild(el('strong', { text: `${idsArr.length} seleccionada(s)` }));
    bulkBar.appendChild(
      el(
        'div',
        { className: 'row-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-xs',
          text: 'Editar en lote',
          onClick: async () => {
            const { openBulkEditModal } = await loadAdminModals();
            openBulkEditModal(idsArr, {
              onSaved: async () => {
                selectedIds.clear();
                await refreshAllPersonasCache();
                await loadTable();
              },
            });
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-xs',
          text: 'Excel',
          onClick: () => downloadExportFile('xlsx_simple', { ids: idsArr.join(',') }),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Imprimir',
          onClick: async () => {
            const { openPrintTerritorySheet } = await loadAdminModals();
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
          text: 'Eliminar',
          onClick: async () => {
            const { openConfirmModal } = await loadAdminModals();
            openConfirmModal({
              title: 'Eliminar fichas seleccionadas',
              message: `¿Seguro que deseas eliminar ${idsArr.length} ficha(s)? Podrás deshacerlo con Ctrl+Z.`,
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
            });
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Cancelar',
          onClick: () => {
            selectedIds.clear();
            if (lastData) renderTableData(lastData);
            updateBulkBar();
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
    clearNode(resultsHost);
    resultsHost.appendChild(renderLoading('Consultando fichas…'));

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
      lastData = data;
      renderTableData(data);
      updateBulkBar();
    } catch (err) {
      clearNode(resultsHost);
      resultsHost.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    }
  }

  function renderCardsGrid(items) {
    const grid = el('div', { className: 'person-cards-grid' });
    const cards = items.map((p) => {
        const mapsUrl = buildGoogleMapsUrl(p);
        const waUrl = buildWhatsAppUrl(p.telefono);
        const isChecked = selectedIds.has(p.id);
        const initials = getInitials(p.nombre, p.apellido);
        const toneClass = p.estado ? `tone-${p.estado}` : '';
        const locMain = [p.localidad_nombre || 'Sin localidad', p.sector].filter(Boolean).join(' · ');
        const commChips = buildCommChips(p, state.categorias, { compact: true, hideEmpty: true });
        const tags = Array.isArray(p.etiquetas) ? p.etiquetas.slice(0, 2) : [];
        const hasChips = commChips.length > 0 || tags.length > 0;
        const fieldCue = p.disponibilidad
          ? { iconName: 'clock', text: p.disponibilidad }
          : p.fecha_ultima_visita
            ? { iconName: 'calendar', text: `Visita ${formatDate(p.fecha_ultima_visita)}` }
            : null;

        const card = el(
          'article',
          {
            className: `person-card ${isChecked ? 'is-selected' : ''}`.trim(),
            onClick: () => openPersonDetailModal(p.id, onAnyMutation),
          },
          // Cabecera: avatar + nombre + estado visual
          el(
            'div',
            { className: 'person-card-top' },
            el(
              'div',
              { className: 'person-card-head-left' },
              isAdmin
                ? el('input', {
                    type: 'checkbox',
                    checked: isChecked,
                    ariaLabel: `Seleccionar ${fullName(p)}`,
                    onClick: (ev) => ev.stopPropagation(),
                    onChange: (ev) => {
                      if (ev.target.checked) selectedIds.add(p.id);
                      else selectedIds.delete(p.id);
                      card.classList.toggle('is-selected', ev.target.checked);
                      updateBulkBar();
                    },
                  })
                : null,
              el('div', { className: `person-avatar ${toneClass}`.trim(), text: initials }),
              el(
                'div',
                { className: 'person-card-identity' },
                el('div', { className: 'person-card-name', text: fullName(p), title: fullName(p) }),
                el('div', { className: 'person-card-code', text: p.codigo_interno })
              )
            ),
            createStatusChip(p.estado, state.categorias, { compact: true })
          ),

          // Ubicación resumida en 1-2 líneas limpias
          el(
            'div',
            { className: 'person-card-loc' },
            icon('pin', { size: 15 }),
            el(
              'div',
              { style: { minWidth: 0, flex: '1' } },
              el('div', { className: 'person-card-loc-main', text: locMain }),
              p.direccion || !hasCoords(p)
                ? el('span', {
                    className: 'person-card-loc-addr',
                    text: [p.direccion, !hasCoords(p) ? 'Sin GPS' : ''].filter(Boolean).join(' · '),
                    title: p.direccion || '',
                  })
                : null
            )
          ),

          // Indicadores visuales de comunicación + etiquetas (solo si hay datos reales)
          hasChips
            ? el(
                'div',
                { className: 'person-comm-chips' },
                commChips,
                tags.map((t) =>
                  el('button', {
                    type: 'button',
                    className: 'comm-chip is-tag',
                    text: t,
                    onClick: (ev) => {
                      ev.stopPropagation();
                      filters.etiqueta = t;
                      filters.page = 1;
                      renderFilterState();
                      loadTable();
                    },
                  })
                )
              )
            : fieldCue
              ? el(
                  'div',
                  { className: 'person-card-note-pill' },
                  icon(fieldCue.iconName, { size: 13 }),
                  el('span', { text: fieldCue.text })
                )
              : null,

          // Pie con acción principal y accesos por icono
          el(
            'div',
            { className: 'person-card-footer' },
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                onClick: (ev) => {
                  ev.stopPropagation();
                  openPersonDetailModal(p.id, onAnyMutation);
                },
              },
              el('span', { text: 'Ver ficha' }),
              icon('arrowRight', { size: 13 })
            ),
            el(
              'div',
              { className: 'person-card-actions' },
              mapsUrl
                ? el(
                    'a',
                    {
                      href: mapsUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      className: 'icon-action-btn',
                      title: 'Abrir en Google Maps',
                      ariaLabel: `Abrir ubicación de ${fullName(p)} en Maps`,
                      onClick: (ev) => ev.stopPropagation(),
                    },
                    icon('navigation', { size: 15 })
                  )
                : null,
              waUrl
                ? el(
                    'a',
                    {
                      href: waUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      className: 'icon-action-btn',
                      title: 'Escribir por WhatsApp',
                      ariaLabel: `Escribir a ${fullName(p)} por WhatsApp`,
                      onClick: (ev) => ev.stopPropagation(),
                    },
                    icon('chat', { size: 15 })
                  )
                : null,
              isAdmin
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'icon-action-btn',
                      title: 'Registrar visita',
                      ariaLabel: `Registrar visita a ${fullName(p)}`,
                      onClick: async (ev) => {
                        ev.stopPropagation();
                        const { openQuickVisitModal } = await loadAdminModals();
                        openQuickVisitModal(p, { onSaved: onAnyMutation });
                      },
                    },
                    icon('calendar', { size: 15 })
                  )
                : null,
              isAdmin
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'icon-action-btn is-primary',
                      title: 'Editar ficha',
                      ariaLabel: `Editar ficha de ${fullName(p)}`,
                      onClick: async (ev) => {
                        ev.stopPropagation();
                        const { openPersonFormModal } = await loadAdminModals();
                        openPersonFormModal({ person: p, allPersonas: allPersonasCache, onSaved: onAnyMutation });
                      },
                    },
                    icon('edit', { size: 15 })
                  )
                : null
            )
          )
        );

        return card;
      });
    appendBatch(grid, cards);
    return grid;
  }

  function renderTableView(items, data) {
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
          el(
            'td',
            {},
            el(
              'button',
              {
                type: 'button',
                className: 'activity-title',
                style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' },
                onClick: () => openPersonDetailModal(p.id, onAnyMutation),
              },
              fullName(p)
            ),
            el('div', { className: 'activity-meta', text: p.codigo_interno })
          ),
          el(
            'td',
            {},
            el('div', { text: p.localidad_nombre || 'Sin localidad' }),
            locationDetail ? el('div', { className: 'activity-meta', text: locationDetail }) : null,
            !hasCoords(p) ? el('div', { className: 'activity-meta', style: { color: 'var(--warning-text)' }, text: 'Sin GPS' }) : null
          ),
          el('td', {}, el('div', { className: 'person-comm-chips' }, buildCommChips(p, state.categorias, { compact: true }))),
          el('td', {}, createStatusChip(p.estado, state.categorias, { compact: true })),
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
              text: p.fecha_dato ? formatDate(p.fecha_dato) : formatDate(p.fecha_actualizacion),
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
                    onClick: async () => {
                      const { openQuickVisitModal } = await loadAdminModals();
                      openQuickVisitModal(p, { onSaved: onAnyMutation });
                    },
                  })
                : null,
              isAdmin
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    text: 'Editar',
                    onClick: async () => {
                      const { openPersonFormModal } = await loadAdminModals();
                      openPersonFormModal({ person: p, allPersonas: allPersonasCache, onSaved: onAnyMutation });
                    },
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
          el('th', { scope: 'col', text: 'Persona' }),
          el('th', { scope: 'col', text: 'Ubicación' }),
          el('th', { scope: 'col', text: 'Comunicación' }),
          el('th', { scope: 'col', text: 'Estado' }),
          el('th', { scope: 'col', text: 'Visita' }),
          el('th', { scope: 'col', text: 'Acciones' })
        )
      ),
      tbody
    );

    return el('section', { className: 'card' }, el('div', { className: 'table-wrap' }, table));
  }

  function renderTableData(data) {
    clearNode(resultsHost);
    const items = data.items || [];
    const total = Number(data.total || 0);

    resultsSummary.textContent = `${total} ${total === 1 ? 'ficha' : 'fichas'}`;
    btnPrint.disabled = total === 0;
    btnExport.disabled = total === 0;

    if (!items.length) {
      const hasFilters = Boolean(
        filters.q ||
          filters.localidad_id ||
          filters.sector ||
          filters.estado ||
          filters.usa_lsch ||
          filters.sin_gps ||
          filters.sin_visita_dias ||
          filters.etiqueta
      );
      resultsHost.appendChild(
        el(
          'section',
          { className: 'card' },
          renderEmptyState(
            hasFilters ? 'Sin coincidencias' : 'No hay fichas registradas',
            hasFilters
              ? 'Prueba limpiando o ajustando los filtros.'
              : isAdmin
                ? 'Usa "+ Nueva" para agregar la primera ficha.'
                : 'Aún no hay fichas publicadas.',
            hasFilters
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-sm',
                  text: 'Limpiar filtros',
                  onClick: resetAllFilters,
                })
              : isAdmin
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-primary btn-sm',
                    text: '+ Nueva ficha',
                    onClick: async () => {
                      const { openPersonFormModal } = await loadAdminModals();
                      openPersonFormModal({ allPersonas: allPersonasCache, onSaved: onAnyMutation });
                    },
                  })
                : null
          )
        )
      );
      return;
    }

    if (viewMode === 'cards') {
      resultsHost.appendChild(renderCardsGrid(items));
    } else {
      resultsHost.appendChild(renderTableView(items, data));
    }

    const totalPages = Math.ceil(total / 50);
    if (totalPages > 1) {
      resultsHost.appendChild(
        el(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              marginTop: '16px',
              padding: '10px 4px',
            },
          },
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
      renderFilterState();
      loadTable();
    });
  }

  await loadTable();

  return () => {
    if (searchTimer !== null) clearTimeout(searchTimer);
  };
}
