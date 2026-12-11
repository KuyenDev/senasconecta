/**
 * Vista del módulo de Mapa Territorial (SeñasConecta):
 * - Filtros por localidad, sector, estado, LSCh y búsqueda libre.
 * - Mapa interactivo gratuito (Leaflet OSM + Satélite) con marcadores por persona y capa de polígonos territoriales.
 * - GPS en vivo ("Mi ubicación") con ordenamiento por cercanía.
 * - En modo Administrador (@KuyenDev): clic para agregar persona, arrastrar pines, ubicar personas sin GPS y dibujar zonas territoriales.
 */

import {
  openPersonFormModal,
  openQuickVisitModal,
  openTerritorioFormModal,
} from '../adminModals.js';
import { apiFetch, refreshReferenceData } from '../api.js';
import { openPersonDetailModal, renderLoading, showToast } from '../components.js';
import { normalizeText, suggestTerritoryForPoint, updatePersona } from '../dataStore.js';
import { loadLeafletAssets } from '../leafletLoader.js';
import { state } from '../state.js';
import {
  buildGoogleMapsUrl,
  buildWazeUrl,
  clearNode,
  createBadge,
  el,
  formatDistanceKm,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
  hasCoords,
  haversineKm,
  triBoolLabel,
} from '../utils.js';

const STATUS_MARKER_STYLE = {
  confirmado: { fill: '#2e6f40', label: 'Confirmado' },
  pendiente_actualizacion: { fill: '#c6932d', label: 'Pendiente / Por confirmar' },
  por_confirmar: { fill: '#c6932d', label: 'Pendiente / Por confirmar' },
  requiere_visita: { fill: '#b84a39', label: 'Requiere visita' },
  inactivo: { fill: '#6b7280', label: 'Inactivo / Trasladado' },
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

  container.appendChild(
    el(
      'div',
      { className: 'alert alert-info' },
      isAdmin
        ? 'Modo Editor en mapa activo: puedes tocar el mapa para agregar nuevas personas, activar "Mover pines" para reubicar casas arrastrando, ubicar personas sin GPS o dibujar zonas territoriales.'
        : 'Mapa territorial gratuito del Grupo Señas Osorno: visualiza marcadores por persona, límites de sectores (vista calles o satélite), activa tu GPS para ver personas cercanas y abre rutas en Google Maps o Waze.'
    )
  );

  // Estado de filtros y modos interactivos
  let selectedLocId = '';
  let selectedSector = '';
  let selectedEstado = '';
  let selectedLsch = '';
  let searchQuery = '';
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
  });

  const toolbar = el(
    'section',
    { className: 'toolbar', ariaLabel: 'Filtros territoriales' },
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-loc', text: 'Localidad' }), selLoc),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-sector-sel', text: 'Sector' }), selSector),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-estado', text: 'Estado' }), selEstado),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'map-filter-lsch', text: 'LSCh' }), selLsch),
    el('div', { className: 'field field-grow' }, el('label', { className: 'field-label', for: 'map-filter-sector', text: 'Nombre o dirección' }), inSearch)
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
  const mapHintEl = el('p', { className: 'field-hint', style: { marginTop: '8px' } });
  const unlocatedBox = el('div', { className: 'hidden', style: { marginTop: '10px' } });
  const locationsListBody = el('div', { className: 'card-body' });
  const cardsGrid = el('div', { className: 'grid-3' });

  const legend = el(
    'div',
    { className: 'map-legend', ariaLabel: 'Leyenda de colores de marcadores' },
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#2e6f40' } }), 'Confirmado'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#c6932d' } }), 'Pendiente / Por confirmar'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#b84a39' } }), 'Requiere visita'),
    el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#6b7280' } }), 'Inactivo')
  );

  const btnEnableMap = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    text: 'Activar mapa con marcadores (Gratuito)',
  });

  const btnToggleBoundaries = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Límites: ON',
    title: 'Mostrar u ocultar polígonos de límites territoriales',
  });

  const btnMyGps = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-sm',
    text: 'Mi ubicación',
    title: 'Mostrar tu ubicación GPS y ordenar personas cercanas',
  });

  const btnExpandMap = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Extender mapa',
    ariaExpanded: 'false',
    title: 'Ampliar el mapa a pantalla completa',
  });

  const btnToggleCollapse = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-sm',
    text: 'Ocultar mapa',
    ariaExpanded: 'true',
    title: 'Ocultar o volver a mostrar el panel del mapa',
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
            onClick: () => {
              const pts = [...drawPoints];
              setMapEditMode('view');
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
        color: '#163024',
        fillColor: '#dfc38a',
        fillOpacity: 1,
        weight: 2,
      }).addTo(drawLayer);
    }
    if (drawPoints.length >= 3) {
      L.polygon(drawPoints, {
        color: '#2b5742',
        fillColor: '#2b5742',
        fillOpacity: 0.2,
        dashArray: '6 4',
        weight: 2.5,
      }).addTo(drawLayer);
    } else if (drawPoints.length === 2) {
      L.polyline(drawPoints, { color: '#2b5742', dashArray: '6 4', weight: 2.5 }).addTo(drawLayer);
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
        color: zone.color || '#2b5742',
        fillColor: zone.color || '#2b5742',
        fillOpacity: focusId === zone.id ? 0.24 : 0.09,
        weight: focusId === zone.id ? 3 : 2,
      });

      const popup = el(
        'div',
        { className: 'map-popup-card' },
        el('strong', { text: zone.nombre }),
        el('div', {
          className: 'activity-meta',
          text: `${zone.localidad_nombre || 'Territorio'}${zone.sector ? ` · ${zone.sector}` : ''} · ${zone.personas_en_poligono || 0} persona(s)`,
        }),
        zone.descripcion ? el('div', { style: { fontSize: '0.8rem', marginTop: '4px' }, text: zone.descripcion.slice(0, 220) + (zone.descripcion.length > 220 ? '…' : '') }) : null,
        isAdmin
          ? el(
              'div',
              { className: 'map-popup-actions' },
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: 'Editar zona',
                onClick: () => openTerritorioFormModal({ territorio: zone, onSaved: refreshFromStoreAndRedraw }),
              })
            )
          : null
      );

      poly.bindTooltip(zone.nombre, { sticky: true });
      poly.bindPopup(popup);
      poly.addTo(boundariesLayer);

      if (focusId === zone.id) {
        focusBounds = poly.getBounds();
      }
    }

    if (focusBounds && focusBounds.isValid()) {
      mapInstance.fitBounds(focusBounds, { padding: [30, 30] });
    }
  }

  function renderUserLocationPin() {
    if (!mapInstance || !userLocationLayer || !window.L) return;
    userLocationLayer.clearLayers();
    if (!userLocation) return;
    const L = window.L;
    L.circleMarker([userLocation.lat, userLocation.lng], {
      radius: 10,
      color: '#ffffff',
      fillColor: '#2563eb',
      fillOpacity: 1,
      weight: 3,
    })
      .bindPopup('Tu ubicación actual (GPS)')
      .addTo(userLocationLayer);
    L.circle([userLocation.lat, userLocation.lng], {
      radius: 120,
      color: '#2563eb',
      fillColor: '#2563eb',
      fillOpacity: 0.12,
      weight: 1,
    }).addTo(userLocationLayer);
  }

  function renderMapMarkers(fit = true) {
    if (!mapInstance || !markersLayer || !window.L) return;
    const L = window.L;
    markersLayer.clearLayers();

    const filteredPeople = getFilteredPersonas();
    const peopleWithCoords = filteredPeople.filter(hasCoords);
    const locsWithCoords = getFilteredLocalidades().filter(hasCoords);
    const bounds = [];

    for (const loc of locsWithCoords) {
      const lat = Number(loc.latitud);
      const lng = Number(loc.longitud);
      bounds.push([lat, lng]);

      const circle = L.circleMarker([lat, lng], {
        radius: 16,
        color: '#163024',
        fillColor: '#496343',
        fillOpacity: peopleWithCoords.length ? 0.14 : 0.45,
        weight: 1.5,
      });

      const locPopup = el(
        'div',
        { className: 'map-popup-card' },
        el('strong', { text: `${loc.nombre} (centro referencial)` }),
        el('div', { text: `Personas registradas: ${loc.personas_count || 0}` }),
        loc.sectores?.length
          ? el('div', { text: `Sectores: ${loc.sectores.map((s) => s.nombre).join(', ')}` })
          : null
      );
      circle.bindPopup(locPopup);
      circle.addTo(markersLayer);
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

      bounds.push([lat, lng]);
      const style = getMarkerStyle(persona.estado);
      let marker;

      if (isAdmin && mapEditMode === 'move_pins') {
        const icon = L.divIcon({
          className: 'draggable-pin-icon',
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        marker = L.marker([lat, lng], { draggable: true, icon });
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

      const mapsUrl = buildGoogleMapsUrl(persona);
      const wazeUrl = buildWazeUrl(persona);
      const distText =
        userLocation && hasCoords(persona)
          ? ` · A ${formatDistanceKm(haversineKm(userLocation.lat, userLocation.lng, persona.latitud, persona.longitud))}`
          : '';

      const popupEl = el(
        'div',
        { className: 'map-popup-card' },
        el(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
          el('strong', { text: fullName(persona) }),
          createBadge(
            getCategoryLabel(state.categorias, 'estado_registro', persona.estado, persona.estado),
            getStatusBadgeClass(persona.estado)
          )
        ),
        el('div', {
          className: 'activity-meta',
          text: `${persona.codigo_interno} · ${persona.localidad_nombre}${persona.sector ? ` · ${persona.sector}` : ''}${distText}`,
        }),
        persona.direccion ? el('div', { text: `Dirección: ${persona.direccion}` }) : null,
        el('div', {
          text: `LSCh: ${triBoolLabel(persona.usa_lsch)}${persona.medio_comunicacion ? ` · ${getCategoryLabel(state.categorias, 'medio_comunicacion', persona.medio_comunicacion)}` : ''}`,
        }),
        persona.observaciones
          ? el('div', { className: 'activity-meta', text: `Notas: ${persona.observaciones}` })
          : persona.proxima_accion
            ? el('div', { className: 'activity-meta', text: `Próxima acción: ${persona.proxima_accion}` })
            : null,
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
                onClick: () => openQuickVisitModal(persona, { onSaved: refreshFromStoreAndRedraw }),
              })
            : null,
          isAdmin
            ? el('button', {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                text: 'Editar',
                onClick: () => openPersonFormModal({ person: persona, allPersonas: personas, onSaved: refreshFromStoreAndRedraw }),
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
      );

      marker.bindPopup(popupEl);
      marker.addTo(markersLayer);
    }

    if (fit) {
      if (bounds.length === 1) {
        mapInstance.setView(bounds[0], peopleWithCoords.length ? 15 : 11);
      } else if (bounds.length > 1) {
        mapInstance.fitBounds(bounds, { padding: [38, 38], maxZoom: 16 });
      }
    }
  }

  function renderStatusAndHints() {
    const filteredPeople = getFilteredPersonas();
    const withPersonCoords = filteredPeople.filter(hasCoords);
    const missingCoords = filteredPeople.filter((p) => !hasCoords(p));
    const withMapsOnly = missingCoords.filter((p) => Boolean(buildGoogleMapsUrl(p)));
    const locsWithCoords = getFilteredLocalidades().filter(hasCoords);

    mapSubtitle.textContent = `${withPersonCoords.length} marcador(es) · ${territorios.length} límite(s) territorial(es) · ${withMapsOnly.length} con dirección/enlace`;

    if (!withPersonCoords.length && !locsWithCoords.length) {
      mapHintEl.textContent = isAdmin
        ? 'Activa el mapa y usa "+ Agregar persona en mapa" o ubica fichas sin GPS tocando el mapa.'
        : 'Para ver marcadores en el mapa, agrega coordenadas o un enlace de Google Maps por persona.';
      mapHintEl.classList.remove('hidden');
    } else if (missingCoords.length > 0) {
      mapHintEl.textContent = `${missingCoords.length} persona(s) del filtro aún no tienen coordenadas GPS exactas.`;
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
    const filteredPeople = getFilteredPersonas();
    const withMaps = filteredPeople.filter((p) => Boolean(buildGoogleMapsUrl(p)) || isAdmin);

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
    const filtered = getFilteredLocalidades();

    if (!filtered.length) {
      cardsGrid.appendChild(
        el('p', { className: 'field-hint', text: 'No hay localidades o sectores que coincidan con el filtro.' })
      );
      return;
    }

    for (const loc of filtered) {
      const hasCoord = hasCoords(loc);
      const locLocatedPeople = personas.filter((p) => p.localidad_id === loc.id && hasCoords(p)).length;
      cardsGrid.appendChild(
        el(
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
            { style: { marginTop: 'auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid #eee8d8' } },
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
        )
      );
    }
  }

  function refreshAllSections(fit = true) {
    renderStatusAndHints();
    renderUbicacionesList();
    renderTerritoryCards();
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
    btnEnableMap.textContent = 'Cargando mapa gratuito…';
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

      mapInstance = L.map(mapHost).setView(initialCenter, 12);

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

      // Clic en el mapa para modos de edición
      mapInstance.on('click', async (ev) => {
        if (!isAdmin) return;
        const lat = Math.round(ev.latlng.lat * 1e6) / 1e6;
        const lng = Math.round(ev.latlng.lng * 1e6) / 1e6;

        if (mapEditMode === 'add_person') {
          const suggestion = suggestTerritoryForPoint(lat, lng);
          setMapEditMode('view');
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
      btnEnableMap.textContent = 'Centrar marcadores';
      btnEnableMap.classList.remove('btn-primary');
      btnEnableMap.classList.add('btn-secondary');

      if (preset?.startDrawZone && isAdmin) {
        setMapEditMode('draw_zone');
      }
    } catch (err) {
      btnEnableMap.disabled = false;
      btnEnableMap.textContent = 'Reintentar mapa gratuito';
      mapStatus.textContent = err.message;
      mapStatus.classList.remove('hidden');
      showToast('Mapa no disponible; usa el listado con enlaces directos a Google Maps.', 'info');
    }
  }

  btnEnableMap.addEventListener('click', activateMap);

  btnToggleBoundaries.addEventListener('click', () => {
    showBoundaries = !showBoundaries;
    btnToggleBoundaries.textContent = showBoundaries ? 'Límites: ON' : 'Límites: OFF';
    btnToggleBoundaries.classList.toggle('btn-secondary', showBoundaries);
    btnToggleBoundaries.classList.toggle('btn-outline', !showBoundaries);
    renderBoundaryPolygons();
  });

  btnMyGps.addEventListener('click', () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      showToast('Tu navegador no admite geolocalización GPS.', 'error');
      return;
    }
    btnMyGps.disabled = true;
    btnMyGps.textContent = 'Ubicando…';
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        btnMyGps.disabled = false;
        btnMyGps.textContent = 'Cerca de mí ✓';
        btnMyGps.classList.remove('btn-outline');
        btnMyGps.classList.add('btn-primary');
        userLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        sortByDistance = true;
        if (!mapInstance && isRealBrowser) await activateMap();
        renderUserLocationPin();
        renderUbicacionesList();
        renderMapMarkers(false);
        mapInstance?.setView([userLocation.lat, userLocation.lng], 14);
        showToast('Ubicación GPS activa. Listado ordenado por cercanía.', 'success');
      },
      () => {
        btnMyGps.disabled = false;
        btnMyGps.textContent = 'Mi ubicación';
        showToast('No se pudo leer tu ubicación GPS.', 'error');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  selLoc.addEventListener('change', () => {
    selectedLocId = selLoc.value;
    populateSectorOptions();
    refreshAllSections(true);
  });
  selSector.addEventListener('change', () => {
    selectedSector = selSector.value;
    refreshAllSections(true);
  });
  selEstado.addEventListener('change', () => {
    selectedEstado = selEstado.value;
    refreshAllSections(true);
  });
  selLsch.addEventListener('change', () => {
    selectedLsch = selLsch.value;
    refreshAllSections(true);
  });
  inSearch.addEventListener('input', () => {
    searchQuery = inSearch.value.trim();
    refreshAllSections(true);
  });

  renderAdminMapToolbar();
  refreshAllSections(true);

  const mapBody = el('div', { className: 'card-body' }, isAdmin ? adminMapTools : null, modeBanner, mapStatus, mapHost, legend, mapHintEl, unlocatedBox);

  const interactiveMapCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Mapa interactivo gratuito y marcadores' }),
        mapSubtitle
      ),
      el('div', { className: 'map-header-actions' }, btnEnableMap, btnToggleBoundaries, btnMyGps, btnExpandMap, btnToggleCollapse)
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
    btnToggleCollapse.textContent = isCollapsed ? 'Mostrar mapa' : 'Ocultar mapa';
    btnToggleCollapse.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    btnToggleCollapse.classList.toggle('btn-primary', isCollapsed);
    btnToggleCollapse.classList.toggle('btn-outline', !isCollapsed);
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
    btnExpandMap.textContent = isExpanded ? 'Contraer mapa' : 'Extender mapa';
    btnExpandMap.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    btnExpandMap.setAttribute(
      'title',
      isExpanded ? 'Volver el mapa al tamaño normal (Esc)' : 'Ampliar el mapa a pantalla completa'
    );
    btnExpandMap.classList.toggle('btn-primary', isExpanded);
    btnExpandMap.classList.toggle('btn-secondary', !isExpanded);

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

  const ubicacionesCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Ubicaciones y acceso directo a Google Maps / Waze' }),
        el('p', {
          className: 'card-subtitle',
          text: 'Cada persona con coordenadas o dirección permite abrir su ruta en un toque.',
        })
      )
    ),
    locationsListBody
  );

  const territoryCardSection = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      el('h2', { className: 'card-title', text: 'Localidades y sectores territoriales' })
    ),
    el('div', { className: 'card-body' }, cardsGrid)
  );

  container.appendChild(toolbar);
  container.appendChild(interactiveMapCard);
  container.appendChild(ubicacionesCard);
  container.appendChild(territoryCardSection);

  if (isRealBrowser && (personas.some(hasCoords) || territorios.length > 0)) {
    activateMap();
  }

  return () => {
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
