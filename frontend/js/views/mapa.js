/**
 * Vista del módulo de Mapa Territorial (SeñasConecta):
 * - Filtros por localidad, sector, estado, LSCh y búsqueda libre.
 * - Mapa interactivo gratuito (Leaflet OSM + Satélite) con marcadores por persona y capa de polígonos territoriales.
 * - GPS en vivo ("Mi ubicación") con ordenamiento por cercanía.
 * - En modo Administrador (@KuyenDev): clic para agregar persona, arrastrar pines, ubicar personas sin GPS y dibujar zonas territoriales.
 */

import { apiFetch, refreshReferenceData } from '../api.js';
import {
  buildCommChips,
  createStatusChip,
  openPersonDetailModal,
  renderLoading,
  showToast,
} from '../components.js';
import { normalizeText, suggestTerritoryForPoint, updatePersona } from '../dataStore.js';
import { getCurrentPositionResilient, watchLivePosition } from '../geolocation.js';
import { icon } from '../icons.js';
import { loadLeafletAssets } from '../leafletLoader.js';
import { state } from '../state.js';
import {
  appendBatch,
  buildGoogleMapsUrl,
  buildWazeUrl,
  clearNode,
  createBadge,
  debounce,
  el,
  formatDistanceKm,
  fullName,
  getCategoryLabel,
  hasCoords,
  haversineKm,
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

const STATUS_MARKER_STYLE = {
  confirmado: { fill: '#4e8d70', label: 'Confirmado' },
  pendiente_actualizacion: { fill: '#c88d26', label: 'Pendiente / Por confirmar' },
  por_confirmar: { fill: '#c88d26', label: 'Pendiente / Por confirmar' },
  requiere_visita: { fill: '#c24141', label: 'Requiere visita' },
  inactivo: { fill: '#647789', label: 'Inactivo / Trasladado' },
};

async function fetchAllPersonas() {
  const all = [];
  let page = 1;
  while (true) {
    const res = await apiFetch(`/api/personas?page=${page}&limit=1000&sort=nombre&order=asc`);
    const chunk = Array.isArray(res.items) ? res.items : [];
    all.push(...chunk);
    if (all.length >= Number(res.total || 0) || !chunk.length) break;
    page += 1;
  }
  return all;
}

function getMarkerStyle(estado) {
  return STATUS_MARKER_STYLE[estado] || STATUS_MARKER_STYLE.por_confirmar;
}

export async function renderMapaView(container, { navigateTo }) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const preset = state.mapActionPreset || null;
  state.mapActionPreset = null;

  clearNode(container);
  container.appendChild(renderLoading('Cargando información territorial y ubicaciones…'));

  let localidades = [];
  let personas = [];
  let territorios = [];

  async function reloadDataFromStore() {
    const [locRes, allPersonas, terrRes] = await Promise.all([
      apiFetch('/api/localidades?incluir_inactivas=0'),
      fetchAllPersonas(),
      apiFetch('/api/territorios?incluir_inactivos=0'),
    ]);
    localidades = locRes.items || [];
    personas = allPersonas;
    territorios = terrRes.items || [];
  }

  try {
    await reloadDataFromStore();
  } catch (err) {
    clearNode(container);
    container.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    return;
  }

  clearNode(container);

  // Estado de filtros y modos interactivos
  let selectedLocId = '';
  let selectedSector = '';
  let selectedEstado = '';
  let selectedLsch = '';
  let searchQuery = '';
  let filtersOpen = false;
  let bottomTab = 'rutas'; // 'rutas' | 'localidades'
  let showBoundaries = true;
  let userLocation = null; // { lat, lng }
  let sortByDistance = false;

  // Modos admin del mapa: 'view' | 'add_person' | 'move_pins' | 'pin_existing' | 'draw_zone'
  let mapEditMode = 'view';
  let pendingPinPerson = null;
  let drawPoints = [];

  const selLoc = el(
    'select',
    { id: 'map-filter-loc', className: 'select' },
    el('option', { value: '', text: 'Todas las localidades' }),
    localidades.map((l) => el('option', { value: String(l.id), text: `${l.nombre} (${l.personas_count || 0})` }))
  );

  const selSector = el('select', { id: 'map-filter-sector-sel', className: 'select' });
  function populateSectorOptions() {
    clearNode(selSector);
    selSector.appendChild(el('option', { value: '', text: 'Todos los sectores' }));
    const set = new Set();
    for (const p of personas) {
      if (selectedLocId && String(p.localidad_id ?? '') !== selectedLocId) continue;
      if (p.sector) set.add(p.sector);
    }
    for (const s of Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))) {
      selSector.appendChild(el('option', { value: s, text: s }));
    }
    selSector.value = set.has(selectedSector) ? selectedSector : '';
    selectedSector = selSector.value;
  }
  populateSectorOptions();

  const selEstado = el(
    'select',
    { id: 'map-filter-estado', className: 'select' },
    el('option', { value: '', text: 'Todos los estados' }),
    (state.categorias.estado_registro || []).map((c) => el('option', { value: c.clave, text: c.etiqueta }))
  );

  const selLsch = el(
    'select',
    { id: 'map-filter-lsch', className: 'select' },
    el('option', { value: '', text: 'LSCh: todos' }),
    el('option', { value: '1', text: 'Usa LSCh: Sí' }),
    el('option', { value: '0', text: 'Usa LSCh: No' }),
    el('option', { value: 'null', text: 'LSCh: Por confirmar' })
  );

  const inSearch = el('input', {
    id: 'map-filter-sector',
    type: 'search',
    className: 'input',
    placeholder: 'Buscar persona, sector o dirección…',
    ariaLabel: 'Buscar en el mapa',
  });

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

  const activeFiltersRow = el('div', { className: 'active-filters-row hidden', role: 'group', ariaLabel: 'Filtros activos' });

  function clearAllMapFilters() {
    selectedLocId = '';
    selectedSector = '';
    selectedEstado = '';
    selectedLsch = '';
    searchQuery = '';
    selLoc.value = '';
    populateSectorOptions();
    selEstado.value = '';
    selLsch.value = '';
    inSearch.value = '';
    renderActiveFilterChips();
    refreshAllSections(true);
  }

  function renderActiveFilterChips() {
    clearNode(activeFiltersRow);
    const chips = [];
    if (selectedLocId) {
      const locName = localidades.find((l) => String(l.id) === selectedLocId)?.nombre || 'Localidad';
      chips.push({
        label: locName,
        clear: () => {
          selectedLocId = '';
          selLoc.value = '';
          populateSectorOptions();
        },
      });
    }
    if (selectedSector) {
      chips.push({
        label: `Sector: ${selectedSector}`,
        clear: () => {
          selectedSector = '';
          selSector.value = '';
        },
      });
    }
    if (selectedEstado) {
      chips.push({
        label: getCategoryLabel(state.categorias, 'estado_registro', selectedEstado, selectedEstado),
        clear: () => {
          selectedEstado = '';
          selEstado.value = '';
        },
      });
    }
    if (selectedLsch) {
      chips.push({
        label: selectedLsch === '1' ? 'Usa LSCh' : selectedLsch === '0' ? 'No usa LSCh' : 'LSCh sin dato',
        clear: () => {
          selectedLsch = '';
          selLsch.value = '';
        },
      });
    }

    filterCountBadge.textContent = String(chips.length);
    filterCountBadge.classList.toggle('hidden', chips.length === 0);
    activeFiltersRow.classList.toggle('hidden', chips.length === 0);

    for (const c of chips) {
      activeFiltersRow.appendChild(
        el('button', {
          type: 'button',
          className: 'active-filter-chip',
          text: `${c.label} ✕`,
          onClick: () => {
            c.clear();
            renderActiveFilterChips();
            refreshAllSections(true);
          },
        })
      );
    }
  }

  const filterDrawer = el(
    'section',
    { className: 'filter-drawer hidden', ariaLabel: 'Filtros territoriales' },
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-loc', text: 'Localidad' }), selLoc),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-sector-sel', text: 'Sector' }), selSector),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-estado', text: 'Estado' }), selEstado),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-lsch', text: 'LSCh' }), selLsch),
    el(
      'div',
      { className: 'field' },
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: 'Limpiar',
        onClick: clearAllMapFilters,
      })
    )
  );

  const toolbar = el(
    'section',
    { className: 'search-toolbar-clean', ariaLabel: 'Búsqueda en el mapa' },
    el('div', { className: 'search-input-wrap' }, icon('search', { size: 16 }), inSearch),
    btnToggleFilters
  );

  function getFilteredLocalidades() {
    const q = normalizeText(searchQuery);
    return localidades.filter((l) => {
      if (selectedLocId && String(l.id) !== selectedLocId) return false;
      if (q) {
        const nameMatch = normalizeText(l.nombre).includes(q);
        const secMatch = (l.sectores || []).some((s) => normalizeText(s.nombre).includes(q));
        return nameMatch || secMatch;
      }
      return true;
    });
  }

  function getFilteredPersonas() {
    const q = normalizeText(searchQuery);
    const list = personas.filter((p) => {
      if (selectedLocId && String(p.localidad_id ?? '') !== selectedLocId) return false;
      if (selectedSector && normalizeText(p.sector) !== normalizeText(selectedSector)) return false;
      if (selectedEstado && p.estado !== selectedEstado) return false;
      if (selectedLsch === '1' && p.usa_lsch !== 1) return false;
      if (selectedLsch === '0' && p.usa_lsch !== 0) return false;
      if (selectedLsch === 'null' && p.usa_lsch !== null) return false;
      if (q) {
        const haystack = normalizeText(
          `${p.codigo_interno} ${p.nombre} ${p.apellido} ${p.localidad_nombre} ${p.sector} ${p.direccion} ${p.observaciones}`
        );
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    if (sortByDistance && userLocation) {
      return [...list].sort((a, b) => {
        const da = hasCoords(a) ? haversineKm(userLocation.lat, userLocation.lng, a.latitud, a.longitud) : 99999;
        const db = hasCoords(b) ? haversineKm(userLocation.lat, userLocation.lng, b.latitud, b.longitud) : 99999;
        return da - db;
      });
    }
    return list;
  }

  // Contenedores dinámicos
  const mapHost = el('div', { id: 'leaflet-map-host', className: 'map-canvas-box hidden' });
  const mapStatus = el('div', { className: 'alert alert-warning hidden' });
  const modeBanner = el('div', { className: 'map-mode-banner hidden', role: 'status' });
  const adminMapTools = el('div', { className: 'map-admin-toolbar' });
  const mapSubtitle = el('p', { className: 'card-subtitle' });
  const mapHintEl = el('p', { className: 'field-hint', style: { margin: 0 } });
  const unlocatedBox = el('div', { className: 'hidden' });
  const locationsListBody = el('div', { className: 'card-body' });
  const cardsGrid = el('div', { className: 'grid-3' });

  const legend = el(
    'div',
    { className: 'map-legend', style: { marginTop: 0 }, ariaLabel: 'Leyenda de colores de marcadores' },
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#4e8d70' } }), 'Confirmado'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#c88d26' } }), 'Por confirmar'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#c24141' } }), 'Visitar'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#647789' } }), 'Inactivo')
  );

  const btnEnableMapLabel = el('span', { text: 'Activar mapa' });
  const btnEnableMap = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      title: 'Centrar o activar el mapa interactivo',
    },
    icon('map', { size: 15 }),
    btnEnableMapLabel
  );

  const btnToggleBoundariesLabel = el('span', { text: 'Límites' });
  const btnToggleBoundaries = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      title: 'Mostrar u ocultar límites territoriales',
    },
    icon('layers', { size: 15 }),
    btnToggleBoundariesLabel
  );

  const btnMyGpsLabel = el('span', { text: 'Mi GPS' });
  const btnMyGps = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      title: 'Mostrar tu ubicación GPS y ordenar personas cercanas',
    },
    icon('compass', { size: 15 }),
    btnMyGpsLabel
  );

  const btnExpandMapLabel = el('span', { text: 'Ampliar' });
  const btnExpandMap = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      ariaExpanded: 'false',
      title: 'Ampliar el mapa a pantalla completa',
    },
    icon('expand', { size: 15 }),
    btnExpandMapLabel
  );

  const btnToggleCollapse = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: 'Ocultar',
    ariaExpanded: 'true',
    title: 'Ocultar o volver a mostrar el mapa',
  });

  let mapInstance = null;
  let markersLayer = null;
  let boundariesLayer = null;
  let userLocationLayer = null;
  let drawLayer = null;
  let isExpanded = false;
  let isCollapsed = false;

  async function refreshFromStoreAndRedraw() {
    await reloadDataFromStore();
    populateSectorOptions();
    refreshAllSections();
  }

  function renderModeBanner() {
    clearNode(modeBanner);
    if (mapEditMode === 'view') {
      modeBanner.classList.add('hidden');
      mapHost.classList.remove('map-crosshair');
      return;
    }
    modeBanner.classList.remove('hidden');

    if (mapEditMode === 'add_person') {
      mapHost.classList.add('map-crosshair');
      modeBanner.appendChild(
        el('span', { text: 'Toca cualquier punto del mapa para agregar una persona nueva justo ahí.' })
      );
      modeBanner.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Cancelar',
          onClick: () => setMapEditMode('view'),
        })
      );
    } else if (mapEditMode === 'move_pins') {
      mapHost.classList.remove('map-crosshair');
      modeBanner.appendChild(
        el('span', { text: 'Modo Mover pines activo: arrastra cualquier marcador para corregir su ubicación exacta.' })
      );
      modeBanner.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-xs',
          text: 'Terminar de mover',
          onClick: () => setMapEditMode('view'),
        })
      );
    } else if (mapEditMode === 'pin_existing' && pendingPinPerson) {
      mapHost.classList.add('map-crosshair');
      modeBanner.appendChild(
        el('span', { text: `Toca el mapa para fijar la ubicación de ${fullName(pendingPinPerson)} (${pendingPinPerson.codigo_interno}).` })
      );
      modeBanner.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Cancelar',
          onClick: () => setMapEditMode('view'),
        })
      );
    } else if (mapEditMode === 'draw_zone') {
      mapHost.classList.add('map-crosshair');
      modeBanner.appendChild(
        el('span', { text: `Dibujando zona territorial: toca el mapa para agregar vértices (${drawPoints.length} punto(s), mínimo 3).` })
      );
      modeBanner.appendChild(
        el(
          'div',
          { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            disabled: !drawPoints.length,
            text: 'Deshacer punto',
            onClick: () => {
              drawPoints.pop();
              renderDrawPreview();
              renderModeBanner();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            disabled: drawPoints.length < 3,
            text: 'Guardar zona',
            onClick: async () => {
              const pts = [...drawPoints];
              setMapEditMode('view');
              const { openTerritorioFormModal } = await loadAdminModals();
              openTerritorioFormModal({
                presetCoords: pts,
                onSaved: refreshFromStoreAndRedraw,
              });
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Cancelar',
            onClick: () => setMapEditMode('view'),
          })
        )
      );
    }
  }

  function renderDrawPreview() {
    if (!drawLayer || !window.L) return;
    drawLayer.clearLayers();
    if (!drawPoints.length) return;
    const L = window.L;
    for (const pt of drawPoints) {
      L.circleMarker(pt, {
        radius: 6,
        color: '#123a69',
        fillColor: '#dcecf5',
        fillOpacity: 1,
        weight: 2,
      }).addTo(drawLayer);
    }
    if (drawPoints.length >= 3) {
      L.polygon(drawPoints, {
        color: '#245a8d',
        fillColor: '#245a8d',
        fillOpacity: 0.18,
        dashArray: '6 4',
        weight: 2.5,
      }).addTo(drawLayer);
    } else if (drawPoints.length === 2) {
      L.polyline(drawPoints, { color: '#245a8d', dashArray: '6 4', weight: 2.5 }).addTo(drawLayer);
    }
  }

  function setMapEditMode(nextMode, extraPerson = null) {
    mapEditMode = nextMode;
    pendingPinPerson = extraPerson;
    if (nextMode !== 'draw_zone') {
      drawPoints = [];
      renderDrawPreview();
    }
    renderAdminMapToolbar();
    renderModeBanner();
    renderMapMarkers();
  }

  function renderAdminMapToolbar() {
    clearNode(adminMapTools);
    if (!isAdmin) {
      adminMapTools.classList.add('hidden');
      return;
    }
    adminMapTools.classList.remove('hidden');

    adminMapTools.appendChild(
      el('button', {
        type: 'button',
        className: `btn btn-xs ${mapEditMode === 'add_person' ? 'btn-primary' : 'btn-outline'}`,
        text: '+ Agregar persona en mapa',
        onClick: async () => {
          if (!mapInstance) await activateMap();
          setMapEditMode(mapEditMode === 'add_person' ? 'view' : 'add_person');
        },
      })
    );
    adminMapTools.appendChild(
      el('button', {
        type: 'button',
        className: `btn btn-xs ${mapEditMode === 'move_pins' ? 'btn-primary' : 'btn-outline'}`,
        text: mapEditMode === 'move_pins' ? 'Moviendo pines ✓' : 'Mover pines (arrastrar)',
        onClick: async () => {
          if (!mapInstance) await activateMap();
          setMapEditMode(mapEditMode === 'move_pins' ? 'view' : 'move_pins');
        },
      })
    );
    adminMapTools.appendChild(
      el('button', {
        type: 'button',
        className: `btn btn-xs ${mapEditMode === 'draw_zone' ? 'btn-primary' : 'btn-outline'}`,
        text: 'Dibujar zona territorial',
        onClick: async () => {
          if (!mapInstance) await activateMap();
          setMapEditMode(mapEditMode === 'draw_zone' ? 'view' : 'draw_zone');
        },
      })
    );
  }

  function buildZonePopup(zone) {
    return el(
      'div',
      { className: 'map-popup-card' },
      el('strong', { text: zone.nombre }),
      el('div', {
        className: 'activity-meta',
        text: `${zone.localidad_nombre || 'Territorio'}${zone.sector ? ` · ${zone.sector}` : ''} · ${zone.personas_en_poligono || 0} persona(s)`,
      }),
      zone.descripcion
        ? el('div', { style: { fontSize: '0.8rem', marginTop: '4px' }, text: zone.descripcion.slice(0, 220) + (zone.descripcion.length > 220 ? '…' : '') })
        : null,
      isAdmin
        ? el(
            'div',
            { className: 'map-popup-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-xs',
              text: 'Editar zona',
              onClick: async () => {
                const { openTerritorioFormModal } = await loadAdminModals();
                openTerritorioFormModal({ territorio: zone, onSaved: refreshFromStoreAndRedraw });
              },
            })
          )
        : null
    );
  }

  function renderBoundaryPolygons(focusId = null) {
    if (!mapInstance || !boundariesLayer || !window.L) return;
    boundariesLayer.clearLayers();
    if (!showBoundaries) return;

    const L = window.L;
    let focusBounds = null;

    for (const zone of territorios) {
      if (!zone.activo || !Array.isArray(zone.coordenadas) || zone.coordenadas.length < 3) continue;
      if (selectedLocId && zone.localidad_id && String(zone.localidad_id) !== selectedLocId) continue;

      const poly = L.polygon(zone.coordenadas, {
        color: zone.color || '#245a8d',
        fillColor: zone.color || '#245a8d',
        fillOpacity: focusId === zone.id ? 0.24 : 0.09,
        weight: focusId === zone.id ? 3 : 2,
      });

      poly.bindTooltip(zone.nombre, { sticky: true });
      poly.bindPopup(() => buildZonePopup(zone));
      poly.addTo(boundariesLayer);

      if (focusId === zone.id) {
        focusBounds = poly.getBounds();
      }
    }

    if (focusBounds && focusBounds.isValid()) {
      mapInstance.fitBounds(focusBounds, { padding: [30, 30] });
    }
  }

  let gpsWatchHandle = null;

  function stopGpsWatch() {
    gpsWatchHandle?.stop?.();
    gpsWatchHandle = null;
  }

  function renderUserLocationPin() {
    if (!mapInstance || !userLocationLayer || !window.L) return;
    userLocationLayer.clearLayers();
    if (!userLocation) return;
    const L = window.L;
    const accuracyMeters = Number.isFinite(userLocation.accuracy)
      ? Math.max(20, Math.min(250, userLocation.accuracy))
      : 80;
    const popupLabel = Number.isFinite(userLocation.accuracy)
      ? `Tu ubicación actual (~${userLocation.accuracy} m)`
      : 'Tu ubicación actual (GPS)';
    L.circleMarker([userLocation.lat, userLocation.lng], {
      radius: 10,
      color: '#ffffff',
      fillColor: '#2563eb',
      fillOpacity: 1,
      weight: 3,
    })
      .bindPopup(popupLabel)
      .addTo(userLocationLayer);
    L.circle([userLocation.lat, userLocation.lng], {
      radius: accuracyMeters,
      color: '#2563eb',
      fillColor: '#2563eb',
      fillOpacity: 0.12,
      weight: 1,
    }).addTo(userLocationLayer);
  }

  function buildPersonPopup(persona) {
    const mapsUrl = buildGoogleMapsUrl(persona);
    const wazeUrl = buildWazeUrl(persona);
    const distText =
      userLocation && hasCoords(persona)
        ? ` · A ${formatDistanceKm(haversineKm(userLocation.lat, userLocation.lng, persona.latitud, persona.longitud))}`
        : '';
    const popupComm = buildCommChips(persona, state.categorias, { compact: true, hideEmpty: true });

    return el(
      'div',
      { className: 'map-popup-card' },
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
        el('strong', { text: fullName(persona) }),
        createStatusChip(persona.estado, state.categorias, { compact: true })
      ),
      el('div', {
        className: 'activity-meta',
        text: `${persona.localidad_nombre}${persona.sector ? ` · ${persona.sector}` : ''}${distText}`,
      }),
      persona.direccion ? el('div', { style: { fontSize: '0.82rem' }, text: persona.direccion }) : null,
      popupComm.length ? el('div', { className: 'person-comm-chips' }, popupComm.slice(0, 2)) : null,
      el(
        'div',
        { className: 'map-popup-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-xs',
          text: 'Ver ficha',
          onClick: () => openPersonDetailModal(persona.id, refreshFromStoreAndRedraw),
        }),
        isAdmin
          ? el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Visita',
              onClick: async () => {
                const { openQuickVisitModal } = await loadAdminModals();
                openQuickVisitModal(persona, { onSaved: refreshFromStoreAndRedraw });
              },
            })
          : null,
        isAdmin
          ? el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Editar',
              onClick: async () => {
                const { openPersonFormModal } = await loadAdminModals();
                openPersonFormModal({ person: persona, allPersonas: personas, onSaved: refreshFromStoreAndRedraw });
              },
            })
          : null,
        mapsUrl
          ? el('a', {
              href: mapsUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-primary btn-xs',
              text: 'Maps',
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
          : null
      )
    );
  }

  let cachedFilteredPeople = null;
  let cachedFilteredLocs = null;
  let localitiesTabDirty = true;

  function computeFilteredSets() {
    cachedFilteredPeople = getFilteredPersonas();
    cachedFilteredLocs = getFilteredLocalidades();
  }

  function renderMapMarkers(fit = true) {
    if (!mapInstance || !markersLayer || !window.L) return;
    const L = window.L;
    markersLayer.clearLayers();

    const filteredPeople = cachedFilteredPeople || getFilteredPersonas();
    const peopleWithCoords = filteredPeople.filter(hasCoords);
    const locsWithCoords = (cachedFilteredLocs || getFilteredLocalidades()).filter(hasCoords);
    const bounds = [];

    for (const loc of locsWithCoords) {
      const lat = Number(loc.latitud);
      const lng = Number(loc.longitud);
      bounds.push([lat, lng]);

      const circle = L.circleMarker([lat, lng], {
        radius: 16,
        color: '#123a69',
        fillColor: '#245a8d',
        fillOpacity: peopleWithCoords.length ? 0.14 : 0.42,
        weight: 1.5,
      });

      circle.bindPopup(() =>
        el(
          'div',
          { className: 'map-popup-card' },
          el('strong', { text: `${loc.nombre} (centro referencial)` }),
          el('div', { text: `Personas registradas: ${loc.personas_count || 0}` }),
          loc.sectores?.length
            ? el('div', { text: `Sectores: ${loc.sectores.map((s) => s.nombre).join(', ')}` })
            : null
        )
      );
      circle.addTo(markersLayer);
    }

    for (const persona of peopleWithCoords) {
      bounds.push([Number(persona.latitud), Number(persona.longitud)]);
    }

    if (fit) {
      if (bounds.length === 1) {
        mapInstance.setView(bounds[0], peopleWithCoords.length ? 15 : 11);
      } else if (bounds.length > 1) {
        mapInstance.fitBounds(bounds, { padding: [38, 38], maxZoom: 16 });
      }
    }

    const zoom = typeof mapInstance.getZoom === 'function' ? mapInstance.getZoom() : 14;
    const shouldCluster =
      !(isAdmin && mapEditMode === 'move_pins') &&
      peopleWithCoords.length > 18 &&
      zoom < 15 &&
      typeof mapInstance.latLngToContainerPoint === 'function';

    if (shouldCluster) {
      const CELL_PX = 42;
      const cells = new Map();
      for (const persona of peopleWithCoords) {
        const pt = mapInstance.latLngToContainerPoint([Number(persona.latitud), Number(persona.longitud)]);
        const cellKey = `${Math.floor(pt.x / CELL_PX)}:${Math.floor(pt.y / CELL_PX)}`;
        let group = cells.get(cellKey);
        if (!group) {
          group = [];
          cells.set(cellKey, group);
        }
        group.push(persona);
      }

      for (const group of cells.values()) {
        if (group.length === 1) {
          const persona = group[0];
          const style = getMarkerStyle(persona.estado);
          const marker = L.circleMarker([Number(persona.latitud), Number(persona.longitud)], {
            radius: 9,
            color: '#ffffff',
            fillColor: style.fill,
            fillOpacity: 0.94,
            weight: 2.5,
          });
          marker.bindPopup(() => buildPersonPopup(persona));
          marker.addTo(markersLayer);
        } else {
          let sumLat = 0;
          let sumLng = 0;
          const groupCoords = [];
          for (const p of group) {
            const la = Number(p.latitud);
            const lo = Number(p.longitud);
            sumLat += la;
            sumLng += lo;
            groupCoords.push([la, lo]);
          }
          const cLat = sumLat / group.length;
          const cLng = sumLng / group.length;
          const size = group.length >= 20 ? 36 : group.length >= 10 ? 32 : 28;
          const clusterIcon = L.divIcon({
            className: 'map-cluster-pin',
            html: el('span', { text: String(group.length) }),
            iconSize: [size, size],
            iconAnchor: [size / 2, size / 2],
          });
          const clusterMarker = L.marker([cLat, cLng], { icon: clusterIcon });
          clusterMarker.bindTooltip(`${group.length} personas en este sector — toca para acercar`, { direction: 'top' });
          clusterMarker.on('click', () => {
            const nextZoom = Math.min(16, zoom + 2);
            if (groupCoords.length > 1) {
              mapInstance.fitBounds(groupCoords, { padding: [46, 46], maxZoom: 16 });
            } else {
              mapInstance.setView([cLat, cLng], nextZoom);
            }
          });
          clusterMarker.addTo(markersLayer);
        }
      }
      return;
    }

    const coordSeenCount = new Map();
    for (const persona of peopleWithCoords) {
      const baseLat = Number(persona.latitud);
      const baseLng = Number(persona.longitud);
      const key = `${baseLat.toFixed(6)},${baseLng.toFixed(6)}`;
      const dupIndex = coordSeenCount.get(key) || 0;
      coordSeenCount.set(key, dupIndex + 1);

      let lat = baseLat;
      let lng = baseLng;
      if (dupIndex > 0 && mapEditMode !== 'move_pins') {
        const angle = (dupIndex * 2 * Math.PI) / 6;
        const offset = 0.00012 * (1 + Math.floor((dupIndex - 1) / 6));
        lat += Math.sin(angle) * offset;
        lng += Math.cos(angle) * offset;
      }

      const style = getMarkerStyle(persona.estado);
      let marker;

      if (isAdmin && mapEditMode === 'move_pins') {
        const dragIcon = L.divIcon({
          className: 'draggable-pin-icon',
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        marker = L.marker([lat, lng], { draggable: true, icon: dragIcon });
        marker.bindTooltip(`Arrastrar: ${fullName(persona)}`, { direction: 'top' });
        marker.on('dragend', async () => {
          const pos = marker.getLatLng();
          const newLat = Math.round(pos.lat * 1e6) / 1e6;
          const newLng = Math.round(pos.lng * 1e6) / 1e6;
          const patch = {
            latitud: newLat,
            longitud: newLng,
            mapa_url: `https://www.google.com/maps/search/?api=1&query=${newLat},${newLng}`,
          };
          const zoneSuggestion = suggestTerritoryForPoint(newLat, newLng);
          if (zoneSuggestion && !persona.sector && zoneSuggestion.sector) {
            patch.sector = zoneSuggestion.sector;
          }
          updatePersona(persona.id, patch);
          await refreshReferenceData(false);
          await reloadDataFromStore();
          computeFilteredSets();
          renderStatusAndHints();
          renderUbicacionesList();
          showToast(`Ubicación de ${fullName(persona)} actualizada en el borrador.`, 'success');
        });
      } else {
        marker = L.circleMarker([lat, lng], {
          radius: 9,
          color: '#ffffff',
          fillColor: style.fill,
          fillOpacity: 0.94,
          weight: 2.5,
        });
      }

      marker.bindPopup(() => buildPersonPopup(persona));
      marker.addTo(markersLayer);
    }
  }

  function renderStatusAndHints() {
    const filteredPeople = cachedFilteredPeople || getFilteredPersonas();
    const withPersonCoords = filteredPeople.filter(hasCoords);
    const missingCoords = filteredPeople.filter((p) => !hasCoords(p));
    const withMapsOnly = missingCoords.filter((p) => Boolean(buildGoogleMapsUrl(p)));
    const locsWithCoords = (cachedFilteredLocs || getFilteredLocalidades()).filter(hasCoords);

    mapSubtitle.textContent = `${withPersonCoords.length} marcador(es) · ${territorios.length} límite(s)${missingCoords.length ? ` · ${missingCoords.length} sin GPS` : ''}`;

    if (!withPersonCoords.length && !locsWithCoords.length) {
      mapHintEl.textContent = isAdmin
        ? 'Usa "+ Persona" o ubica fichas sin GPS tocando el mapa.'
        : 'Agrega coordenadas o enlaces de Google Maps para mostrar pines.';
      mapHintEl.classList.remove('hidden');
    } else if (missingCoords.length > 0 && !isAdmin) {
      mapHintEl.textContent = `${missingCoords.length} ficha(s) sin GPS exacto (${withMapsOnly.length} con dirección).`;
      mapHintEl.classList.remove('hidden');
    } else {
      mapHintEl.classList.add('hidden');
    }

    clearNode(unlocatedBox);
    if (isAdmin && missingCoords.length > 0) {
      unlocatedBox.classList.remove('hidden');
      unlocatedBox.appendChild(
        el(
          'div',
          { className: 'chip-group' },
          el('span', { className: 'field-label', style: { alignSelf: 'center', marginRight: '4px' }, text: 'Ubicar en mapa:' }),
          missingCoords.slice(0, 8).map((p) =>
            el('button', {
              type: 'button',
              className: `chip-btn ${pendingPinPerson?.id === p.id ? 'chip-btn-active' : ''}`,
              text: `${fullName(p)} (${p.localidad_nombre})`,
              onClick: async () => {
                if (!mapInstance) await activateMap();
                setMapEditMode('pin_existing', p);
              },
            })
          )
        )
      );
    } else {
      unlocatedBox.classList.add('hidden');
    }
  }

  function renderUbicacionesList() {
    clearNode(locationsListBody);
    const filteredPeople = cachedFilteredPeople || getFilteredPersonas();
    const withMaps = filteredPeople.filter((p) => Boolean(buildGoogleMapsUrl(p)) || isAdmin);

    btnTabRutas.textContent = `Rutas (${withMaps.length})`;
    if (!filteredPeople.length) {
      locationsListBody.appendChild(
        el('p', { className: 'field-hint', text: 'No hay personas que coincidan con los filtros seleccionados.' })
      );
      return;
    }

    if (!withMaps.length) {
      locationsListBody.appendChild(
        el('p', {
          className: 'field-hint',
          text: 'Ninguna de las personas filtradas tiene aún Dirección, Latitud/Longitud o Link Google Maps cargado.',
        })
      );
      return;
    }

    const tbody = el(
      'tbody',
      {},
      withMaps.map((p) => {
        const mapsUrl = buildGoogleMapsUrl(p);
        const wazeUrl = buildWazeUrl(p);
        const dist =
          userLocation && hasCoords(p)
            ? formatDistanceKm(haversineKm(userLocation.lat, userLocation.lng, p.latitud, p.longitud))
            : '';
        const ubicText = hasCoords(p)
          ? `${p.latitud}, ${p.longitud}${dist ? ` · ${dist}` : ''}`
          : p.direccion || 'Sin coordenadas';
        return el(
          'tr',
          {},
          el(
            'td',
            {},
            el('strong', { text: fullName(p) }),
            el('div', { className: 'activity-meta', text: p.codigo_interno })
          ),
          el(
            'td',
            {},
            el('div', { text: p.localidad_nombre }),
            p.sector ? el('div', { className: 'activity-meta', text: p.sector }) : null
          ),
          el(
            'td',
            {},
            p.direccion ? el('div', { text: p.direccion }) : null,
            el('div', { className: 'activity-meta', text: ubicText })
          ),
          el('td', {}, createStatusChip(p.estado, state.categorias, { compact: true })),
          el(
            'td',
            {},
            el(
              'div',
              { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: 'Ver ficha',
                onClick: () => openPersonDetailModal(p.id, refreshFromStoreAndRedraw),
              }),
              isAdmin && !hasCoords(p)
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    text: 'Ubicar pin',
                    onClick: async () => {
                      if (!mapInstance) await activateMap();
                      setMapEditMode('pin_existing', p);
                      mapHost.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                    },
                  })
                : null,
              mapsUrl
                ? el('a', {
                    href: mapsUrl,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-primary btn-xs',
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
                : null
            )
          )
        );
      })
    );

    locationsListBody.appendChild(
      el(
        'div',
        { className: 'table-wrap' },
        el(
          'table',
          { className: 'data-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', { text: 'Persona' }),
              el('th', { text: 'Localidad / Sector' }),
              el('th', { text: userLocation ? 'Dirección / Distancia' : 'Dirección / Coordenadas' }),
              el('th', { text: 'Estado' }),
              el('th', { text: 'Acciones' })
            )
          ),
          tbody
        )
      )
    );
  }

  function renderTerritoryCards() {
    clearNode(cardsGrid);
    const filtered = cachedFilteredLocs || getFilteredLocalidades();
    btnTabLocs.textContent = `Localidades (${filtered.length})`;
    localitiesTabDirty = false;

    if (!filtered.length) {
      cardsGrid.appendChild(
        el('p', { className: 'field-hint', text: 'No hay localidades o sectores que coincidan con el filtro.' })
      );
      return;
    }

    const locLocatedCounts = new Map();
    for (const p of personas) {
      if (p.localidad_id !== null && hasCoords(p)) {
        locLocatedCounts.set(p.localidad_id, (locLocatedCounts.get(p.localidad_id) || 0) + 1);
      }
    }

    const cards = filtered.map((loc) => {
      const hasCoord = hasCoords(loc);
      const locLocatedPeople = locLocatedCounts.get(loc.id) || 0;
      return el(
          'article',
          { className: 'territory-card' },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' } },
            el(
              'div',
              {},
              el('h3', { className: 'card-title', text: loc.nombre }),
              loc.region ? el('p', { className: 'activity-meta', text: loc.region }) : null
            ),
            createBadge(`${loc.personas_count || 0} reg.`, 'badge-gold')
          ),
          el(
            'div',
            { className: 'activity-meta' },
            `${loc.confirmados_count || 0} confirmados · ${locLocatedPeople} con marcador en mapa`
          ),
          loc.sectores?.length
            ? el(
                'div',
                {},
                el('div', { className: 'field-label', style: { marginBottom: '6px' }, text: 'Sectores informados:' }),
                el(
                  'div',
                  { className: 'chip-group' },
                  loc.sectores.map((sec) =>
                    el('button', {
                      type: 'button',
                      className: 'chip-btn',
                      text: `${sec.nombre} (${sec.total})`,
                      onClick: () => {
                        state.personasFilterPreset = { localidad_id: String(loc.id), sector: sec.nombre };
                        navigateTo('personas');
                      },
                    })
                  )
                )
              )
            : el('p', { className: 'field-hint', text: 'Aún no hay sectores registrados en esta localidad.' }),
          el(
            'div',
            { style: { marginTop: 'auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid rgba(18, 58, 105, 0.1)' } },
            el('span', {
              className: 'field-hint',
              text: hasCoord ? `Centro ref.: ${loc.latitud}, ${loc.longitud}` : 'Sin centro referencial',
            }),
            el(
              'div',
              { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: 'Ver personas',
                onClick: () => {
                  state.personasFilterPreset = { localidad_id: String(loc.id) };
                  navigateTo('personas');
                },
              })
            )
          )
        );
    });
    appendBatch(cardsGrid, cards);
  }

  function refreshAllSections(fit = true) {
    computeFilteredSets();
    renderStatusAndHints();
    renderUbicacionesList();
    if (bottomTab === 'localidades') {
      renderTerritoryCards();
    } else {
      localitiesTabDirty = true;
      btnTabLocs.textContent = `Localidades (${(cachedFilteredLocs || []).length})`;
    }
    renderBoundaryPolygons();
    renderMapMarkers(fit);
  }

  async function activateMap() {
    if (mapInstance) {
      renderBoundaryPolygons();
      renderMapMarkers(true);
      return;
    }

    const filteredPeople = getFilteredPersonas();
    const hasAnyCoord =
      filteredPeople.some(hasCoords) || getFilteredLocalidades().some(hasCoords) || territorios.length > 0 || isAdmin;
    if (!hasAnyCoord) {
      mapStatus.textContent =
        'Ninguna persona ni localidad tiene coordenadas configuradas todavía. Agrega Latitud/Longitud o inicia sesión como administrador para ubicar puntos.';
      mapStatus.classList.remove('hidden');
      return;
    }

    btnEnableMap.disabled = true;
    btnEnableMapLabel.textContent = 'Cargando…';
    mapStatus.classList.add('hidden');

    try {
      const L = await loadLeafletAssets();
      if (mapHost.isConnected === false) return;
      mapHost.classList.remove('hidden');
      clearNode(mapHost);

      const firstPerson = filteredPeople.find(hasCoords);
      const firstLoc = getFilteredLocalidades().find(hasCoords);
      const initialCenter = firstPerson
        ? [Number(firstPerson.latitud), Number(firstPerson.longitud)]
        : firstLoc
          ? [Number(firstLoc.latitud), Number(firstLoc.longitud)]
          : [-40.5739, -73.1335];

      mapInstance = L.map(mapHost, { preferCanvas: true }).setView(initialCenter, 12);

      const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      });
      const satLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: '&copy; Esri / Earthstar Geographics',
          maxZoom: 19,
        }
      );

      osmLayer.addTo(mapInstance);
      L.control
        .layers(
          {
            'Mapa de calles (OSM)': osmLayer,
            'Vista satélite': satLayer,
          },
          null,
          { position: 'topright' }
        )
        .addTo(mapInstance);

      boundariesLayer = L.layerGroup().addTo(mapInstance);
      markersLayer = L.layerGroup().addTo(mapInstance);
      userLocationLayer = L.layerGroup().addTo(mapInstance);
      drawLayer = L.layerGroup().addTo(mapInstance);

      const handleZoomCluster = debounce(() => {
        if (mapInstance) renderMapMarkers(false);
      }, 90);
      mapInstance.on('zoomend', handleZoomCluster);

      // Clic en el mapa para modos de edición
      mapInstance.on('click', async (ev) => {
        if (!isAdmin) return;
        const lat = Math.round(ev.latlng.lat * 1e6) / 1e6;
        const lng = Math.round(ev.latlng.lng * 1e6) / 1e6;

        if (mapEditMode === 'add_person') {
          const suggestion = suggestTerritoryForPoint(lat, lng);
          setMapEditMode('view');
          const { openPersonFormModal } = await loadAdminModals();
          openPersonFormModal({
            presetCoords: { latitud: lat, longitud: lng },
            presetLocalidadId: suggestion?.localidad_id ?? (selectedLocId ? Number(selectedLocId) : null),
            presetSector: suggestion?.sector || selectedSector || '',
            allPersonas: personas,
            onSaved: refreshFromStoreAndRedraw,
          });
        } else if (mapEditMode === 'pin_existing' && pendingPinPerson) {
          const target = pendingPinPerson;
          const suggestion = suggestTerritoryForPoint(lat, lng);
          const patch = {
            latitud: lat,
            longitud: lng,
            mapa_url: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
          };
          if (suggestion) {
            if (!target.localidad_id && suggestion.localidad_id) patch.localidad_id = suggestion.localidad_id;
            if (!target.sector && suggestion.sector) patch.sector = suggestion.sector;
          }
          updatePersona(target.id, patch);
          await refreshReferenceData(false);
          setMapEditMode('view');
          await refreshFromStoreAndRedraw();
          showToast(`Pin de ${fullName(target)} fijado en el mapa.`, 'success');
        } else if (mapEditMode === 'draw_zone') {
          drawPoints.push([lat, lng]);
          renderDrawPreview();
          renderModeBanner();
        }
      });

      renderBoundaryPolygons(preset?.focusTerritorioId || null);
      renderMapMarkers(!preset?.focusTerritorioId);
      renderUserLocationPin();
      syncMapSize();

      btnEnableMap.disabled = false;
      btnEnableMapLabel.textContent = 'Centrar';
      btnEnableMap.classList.remove('btn-primary');
      btnEnableMap.classList.add('btn-outline');

      if (preset?.startDrawZone && isAdmin) {
        setMapEditMode('draw_zone');
      }
    } catch (err) {
      btnEnableMap.disabled = false;
      btnEnableMapLabel.textContent = 'Reintentar';
      mapStatus.textContent = err.message;
      mapStatus.classList.remove('hidden');
      showToast('Mapa no disponible; usa el listado con enlaces directos a Google Maps.', 'info');
    }
  }

  btnEnableMap.addEventListener('click', activateMap);

  btnToggleBoundaries.addEventListener('click', () => {
    showBoundaries = !showBoundaries;
    btnToggleBoundariesLabel.textContent = showBoundaries ? 'Límites' : 'Sin límites';
    btnToggleBoundaries.classList.toggle('btn-secondary', showBoundaries);
    btnToggleBoundaries.classList.toggle('btn-outline', !showBoundaries);
    renderBoundaryPolygons();
  });

  btnMyGps.addEventListener('click', async () => {
    btnMyGps.disabled = true;
    btnMyGpsLabel.textContent = 'Ubicando…';
    try {
      const point = await getCurrentPositionResilient();
      btnMyGps.disabled = false;
      btnMyGpsLabel.textContent = 'GPS activo';
      btnMyGps.classList.remove('btn-outline');
      btnMyGps.classList.add('btn-primary');
      userLocation = point;
      sortByDistance = true;
      if (!mapInstance && isRealBrowser) await activateMap();
      renderUserLocationPin();
      renderUbicacionesList();
      renderMapMarkers(false);
      mapInstance?.setView([userLocation.lat, userLocation.lng], 15);
      showToast('Ubicación GPS activa. Listado ordenado por cercanía.', 'success');

      stopGpsWatch();
      gpsWatchHandle = watchLivePosition((livePoint) => {
        userLocation = livePoint;
        renderUserLocationPin();
      });
    } catch (err) {
      btnMyGps.disabled = false;
      btnMyGpsLabel.textContent = userLocation ? 'GPS activo' : 'Mi GPS';
      showToast(err?.userMessage || 'No se pudo leer tu ubicación GPS.', 'error');
    }
  });

  selLoc.addEventListener('change', () => {
    selectedLocId = selLoc.value;
    populateSectorOptions();
    renderActiveFilterChips();
    refreshAllSections(true);
  });
  selSector.addEventListener('change', () => {
    selectedSector = selSector.value;
    renderActiveFilterChips();
    refreshAllSections(true);
  });
  selEstado.addEventListener('change', () => {
    selectedEstado = selEstado.value;
    renderActiveFilterChips();
    refreshAllSections(true);
  });
  selLsch.addEventListener('change', () => {
    selectedLsch = selLsch.value;
    renderActiveFilterChips();
    refreshAllSections(true);
  });
  const debouncedMapSearch = debounce(() => {
    searchQuery = inSearch.value.trim();
    refreshAllSections(true);
  }, 180);
  inSearch.addEventListener('input', debouncedMapSearch);

  const mapControlsWrap = el(
    'div',
    { style: { padding: isAdmin ? '10px 16px' : '0', display: isAdmin ? 'grid' : 'none', gap: '8px', borderBottom: isAdmin ? '1px solid var(--border-subtle)' : '0', background: 'var(--bg-cream)' } },
    adminMapTools,
    modeBanner,
    unlocatedBox
  );

  const mapFooterBar = el(
    'div',
    { className: 'map-footer-bar' },
    legend,
    mapHintEl
  );

  const mapBody = el(
    'div',
    { className: 'card-body', style: { padding: 0 } },
    mapControlsWrap,
    mapStatus,
    mapHost,
    mapFooterBar
  );

  const interactiveMapCard = el(
    'section',
    { className: 'map-protagonist-card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Mapa territorial' }),
        mapSubtitle
      ),
      el('div', { className: 'map-header-actions' }, btnMyGps, btnToggleBoundaries, btnEnableMap, btnExpandMap, btnToggleCollapse)
    ),
    mapBody
  );

  const isRealBrowser =
    typeof HTMLElement === 'function' && mapHost instanceof HTMLElement && typeof window.XMLHttpRequest === 'function';

  function syncMapSize() {
    if (!mapInstance) return;
    setTimeout(() => mapInstance?.invalidateSize({ pan: false }), 60);
    setTimeout(() => mapInstance?.invalidateSize({ pan: false }), 200);
  }

  function isDetailModalOpen() {
    const modalRoot = document.getElementById('modal-root');
    return Boolean(modalRoot && !modalRoot.classList.contains('hidden'));
  }

  function detachGlobalExpandListeners() {
    document.removeEventListener('keydown', handleExpandEscape);
    window.removeEventListener?.('hashchange', handleRouteLeaveCleanup);
    document.body?.classList?.remove('map-expanded-open');
  }

  function handleRouteLeaveCleanup() {
    if (isExpanded) setExpanded(false);
    else detachGlobalExpandListeners();
  }

  function handleExpandEscape(ev) {
    if (!interactiveMapCard.isConnected) {
      isExpanded = false;
      detachGlobalExpandListeners();
      return;
    }
    if (ev.key === 'Escape' && isExpanded && !isDetailModalOpen()) {
      ev.preventDefault?.();
      setExpanded(false);
    }
  }

  function setCollapsed(nextCollapsed) {
    isCollapsed = Boolean(nextCollapsed);
    if (isCollapsed && isExpanded) {
      setExpanded(false);
    }
    mapBody.classList.toggle('hidden', isCollapsed);
    btnEnableMap.classList.toggle('hidden', isCollapsed);
    btnToggleBoundaries.classList.toggle('hidden', isCollapsed);
    btnMyGps.classList.toggle('hidden', isCollapsed);
    btnExpandMap.classList.toggle('hidden', isCollapsed);
    btnToggleCollapse.textContent = isCollapsed ? 'Mostrar' : 'Ocultar';
    btnToggleCollapse.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    btnToggleCollapse.classList.toggle('btn-primary', isCollapsed);
    btnToggleCollapse.classList.toggle('btn-ghost', !isCollapsed);
    if (!isCollapsed) {
      syncMapSize();
    }
  }

  function setExpanded(nextExpanded) {
    const target = Boolean(nextExpanded);
    if (target && isCollapsed) {
      setCollapsed(false);
    }
    isExpanded = target;
    interactiveMapCard.classList.toggle('map-card-expanded', isExpanded);
    document.body?.classList?.toggle('map-expanded-open', isExpanded);
    btnExpandMapLabel.textContent = isExpanded ? 'Contraer' : 'Ampliar';
    btnExpandMap.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    btnExpandMap.setAttribute(
      'title',
      isExpanded ? 'Volver al tamaño normal (Esc)' : 'Ampliar el mapa a pantalla completa'
    );
    btnExpandMap.classList.toggle('btn-primary', isExpanded);
    btnExpandMap.classList.toggle('btn-outline', !isExpanded);

    if (isExpanded) {
      document.addEventListener('keydown', handleExpandEscape);
      window.addEventListener('hashchange', handleRouteLeaveCleanup);
      if (!mapInstance && isRealBrowser) {
        activateMap();
      }
    } else {
      detachGlobalExpandListeners();
    }
    syncMapSize();
  }

  btnExpandMap.addEventListener('click', () => setExpanded(!isExpanded));
  btnToggleCollapse.addEventListener('click', () => {
    const reopening = isCollapsed;
    setCollapsed(!isCollapsed);
    if (reopening && !mapInstance && isRealBrowser) {
      activateMap();
    }
  });

  // Panel inferior consolidado con selector Rutas | Localidades
  const localitiesBodyWrap = el('div', { className: 'card-body hidden' }, cardsGrid);
  const btnTabRutas = el('button', {
    type: 'button',
    className: 'segment-btn is-active',
    text: 'Rutas',
    onClick: () => {
      bottomTab = 'rutas';
      syncBottomTabs();
    },
  });
  const btnTabLocs = el('button', {
    type: 'button',
    className: 'segment-btn',
    text: 'Localidades',
    onClick: () => {
      bottomTab = 'localidades';
      syncBottomTabs();
    },
  });

  function syncBottomTabs() {
    btnTabRutas.classList.toggle('is-active', bottomTab === 'rutas');
    btnTabLocs.classList.toggle('is-active', bottomTab === 'localidades');
    locationsListBody.classList.toggle('hidden', bottomTab !== 'rutas');
    localitiesBodyWrap.classList.toggle('hidden', bottomTab !== 'localidades');
    if (bottomTab === 'localidades' && localitiesTabDirty) {
      renderTerritoryCards();
    }
  }

  const bottomPanelCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Directorio del mapa' }),
      el('div', { className: 'segment-control', role: 'tablist', ariaLabel: 'Vista inferior del mapa' }, btnTabRutas, btnTabLocs)
    ),
    locationsListBody,
    localitiesBodyWrap
  );

  renderAdminMapToolbar();
  renderActiveFilterChips();
  refreshAllSections(true);

  container.appendChild(toolbar);
  container.appendChild(filterDrawer);
  container.appendChild(activeFiltersRow);
  container.appendChild(interactiveMapCard);
  container.appendChild(bottomPanelCard);

  if (isRealBrowser && (personas.some(hasCoords) || territorios.length > 0)) {
    activateMap();
  }

  return () => {
    stopGpsWatch();
    debouncedMapSearch.cancel();
    detachGlobalExpandListeners();
    if (mapInstance) {
      try {
        mapInstance.remove();
      } catch {
        // Ignorar
      }
      mapInstance = null;
    }
  };
}
