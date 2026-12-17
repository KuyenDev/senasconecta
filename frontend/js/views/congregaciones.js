/**
 * Vista de Territorios y Manzanas por Congregación (Español de Osorno):
 * - Reúne los territorios numerados y tarjetas de manzanas de cada congregación (Mirasur, Francke, Rahue, etc.).
 * - Mapa interactivo con polígonos numerados, capa opcional de personas sordas y detector GPS "En qué territorio estoy".
 * - Visor de tarjetas oficiales de manzanas con pantalla completa + navegación Anterior/Siguiente.
 * - En Modo Administrador (@KuyenDev): agregar nuevas congregaciones, importar KML de Google My Maps,
 *   definir manzanas por territorio y marcar avance manzana por manzana con publicación atómica a GitHub.
 */

import { apiFetch, refreshReferenceData } from '../api.js';
import {
  closeModal,
  openModal,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import {
  createCongregacion,
  createCongregacionTerritorio,
  deleteCongregacion,
  deleteCongregacionTerritorio,
  importKmlIntoCongregacion,
  markTerritorioCompletado,
  normalizeText,
  reopenTerritorio,
  setTerritorioManzanas,
  toggleTerritorioManzana,
  updateCongregacion,
  updateCongregacionTerritorio,
} from '../dataStore.js';
import { getCurrentPositionResilient, watchLivePosition } from '../geolocation.js';
import { icon } from '../icons.js';
import { loadLeafletAssets } from '../leafletLoader.js';
import { state } from '../state.js';
import { createUserPicker, renderUserChip } from '../userDirectory.js';
import {
  appendBatch,
  clearNode,
  createBadge,
  debounce,
  distancePointToPolygonMeters,
  el,
  formatDate,
  fullName,
  getPolygonBBox,
  hasCoords,
  pointInPolygon,
  slugifyKey,
  todayIsoDate,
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

const TERR_STATUS_META = {
  pendiente: { label: 'Pendiente', badge: 'badge-warning' },
  en_progreso: { label: 'En progreso', badge: 'badge-info' },
  completado: { label: 'Completado', badge: 'badge-success' },
};

const CONG_COLORS = ['#123a69', '#245a8d', '#4e8d70', '#2e7d9b', '#1f593f', '#3574a8', '#3e7c63', '#527799'];

function resolveCardImageSrc(terr) {
  return terr.imagen_local || terr.imagen_url || '';
}

function terrShortLabel(terr) {
  const lbl = String(terr?.etiqueta ?? terr?.numero ?? '').trim();
  return lbl || String(terr?.numero ?? '');
}

function terrBadgeText(terr) {
  const lbl = terrShortLabel(terr);
  return /^[A-Za-z]+$/.test(lbl) ? `Sector ${lbl}` : `N° ${lbl}`;
}

function buildTerritoryMapsUrl(terr) {
  if (Array.isArray(terr.centro) && terr.centro.length >= 2) {
    return `https://www.google.com/maps/search/?api=1&query=${terr.centro[0]},${terr.centro[1]}`;
  }
  return '';
}

function buildTerritoryWazeUrl(terr) {
  if (Array.isArray(terr.centro) && terr.centro.length >= 2) {
    return `https://waze.com/ul?ll=${terr.centro[0]},${terr.centro[1]}&navigate=yes`;
  }
  return '';
}

function extractMyMapsMid(url) {
  const m = /[?&]mid=([A-Za-z0-9_-]+)/.exec(String(url || ''));
  return m ? m[1] : '';
}

function hasVectorManzanas(terr) {
  return Array.isArray(terr?.manzanas) && terr.manzanas.some((m) => Array.isArray(m.coordenadas) && m.coordenadas.length >= 3);
}

/**
 * Genera una miniatura SVG vectorial limpia (DOM SVG seguro) con el polígono del territorio
 * y todas sus manzanas numeradas (ideal para congregaciones vectoriales como Los Notros).
 */
function renderVectorTerritorySvg(terr) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ring = Array.isArray(terr?.coordenadas) ? terr.coordenadas : [];
  const manzanas = Array.isArray(terr?.manzanas) ? terr.manzanas : [];
  const allPts = [...ring];
  for (const m of manzanas) {
    if (Array.isArray(m.coordenadas)) allPts.push(...m.coordenadas);
  }
  if (allPts.length < 3) {
    return el('div', { className: 'cong-card-thumb-empty', text: `N° ${terr.numero}` });
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of allPts) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.2, Math.cos(midLatRad));
  const spanX = Math.max((maxLng - minLng) * cosLat, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);

  const W = 260;
  const H = 162;
  const PAD = 16;
  const scale = Math.min((W - PAD * 2) / spanX, (H - PAD * 2) / spanY);
  const offsetX = (W - spanX * scale) / 2;
  const offsetY = (H - spanY * scale) / 2;

  const project = ([lat, lng]) => [
    Math.round((offsetX + (lng - minLng) * cosLat * scale) * 10) / 10,
    Math.round((offsetY + (maxLat - lat) * scale) * 10) / 10,
  ];

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'cong-card-svg-thumb');
  svg.setAttribute('aria-hidden', 'true');

  if (ring.length >= 3) {
    const outer = document.createElementNS(SVG_NS, 'polygon');
    outer.setAttribute('points', ring.map((pt) => project(pt).join(',')).join(' '));
    outer.setAttribute('fill', terr.color || '#245a8d');
    outer.setAttribute('fill-opacity', '0.14');
    outer.setAttribute('stroke', terr.color || '#245a8d');
    outer.setAttribute('stroke-width', '2');
    svg.appendChild(outer);
  }

  for (const m of manzanas) {
    if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
    const poly = document.createElementNS(SVG_NS, 'polygon');
    poly.setAttribute('points', m.coordenadas.map((pt) => project(pt).join(',')).join(' '));
    poly.setAttribute('fill', m.completada ? '#4e8d70' : '#dcecf5');
    poly.setAttribute('fill-opacity', m.completada ? '0.45' : '0.68');
    poly.setAttribute('stroke', m.completada ? '#1f593f' : '#123a69');
    poly.setAttribute('stroke-width', '1.2');
    svg.appendChild(poly);

    if (Array.isArray(m.centro) && m.centro.length >= 2) {
      const [cx, cy] = project(m.centro);
      const lbl = document.createElementNS(SVG_NS, 'text');
      lbl.setAttribute('x', String(cx));
      lbl.setAttribute('y', String(cy + 3));
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('font-size', '9');
      lbl.setAttribute('font-weight', '700');
      lbl.setAttribute('fill', '#19324d');
      lbl.textContent = String(m.numero);
      svg.appendChild(lbl);
    }
  }

  return svg;
}

export async function renderCongregacionesView(container) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  clearNode(container);
  container.appendChild(renderLoading('Cargando territorios y manzanas por congregación…'));

  let congregaciones = [];
  let allPersonas = [];

  async function loadData() {
    const [congRes, persRes] = await Promise.all([
      apiFetch('/api/congregaciones'),
      apiFetch('/api/personas?page=1&limit=1000&sort=nombre&order=asc'),
    ]);
    congregaciones = congRes.items || [];
    allPersonas = persRes.items || [];
  }

  try {
    await loadData();
  } catch (err) {
    clearNode(container);
    container.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    return;
  }

  let activeCongId = state.congregacionesPreset?.congId || congregaciones[0]?.id || '';
  state.congregacionesPreset = null;

  let searchQuery = '';
  let statusFilter = ''; // '' | 'con_sordos' | 'pendiente' | 'en_progreso' | 'completado'
  let showDeafOverlay = true;
  let showManzanasOverlay = true;
  let userLocation = null;

  let mapInstance = null;
  let polyLayer = null;
  let manzanasLayer = null;
  let deafLayer = null;
  let gpsLayer = null;
  let isExpanded = false;
  let isCollapsed = false;

  clearNode(container);

  function getActiveCong() {
    return congregaciones.find((c) => c.id === activeCongId) || congregaciones[0] || null;
  }

  function getFilteredTerritorios(cong) {
    if (!cong) return [];
    const q = normalizeText(searchQuery);
    return (cong.territorios || []).filter((t) => {
      if (statusFilter === 'con_sordos' && !(t.personas_dentro?.length > 0)) return false;
      if (['pendiente', 'en_progreso', 'completado'].includes(statusFilter) && t.estado !== statusFilter) {
        return false;
      }
      if (q) {
        const hay = normalizeText(
          `${t.numero} ${t.etiqueta || ''} ${t.nombre} ${t.sector} ${t.encargado} ${t.notas} ${(t.personas_dentro || []).map((p) => `${p.nombre} ${p.apellido}`).join(' ')}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  // ============================================================================
  // Modales administrativos de Congregaciones y Territorios
  // ============================================================================

  function openCongregacionFormModal(existing = null) {
    const isEdit = Boolean(existing);
    const errorBox = el('div', { className: 'alert alert-error hidden' });
    const inNombre = el('input', {
      id: 'cf-nombre',
      type: 'text',
      className: 'input',
      value: existing?.nombre || '',
      placeholder: 'Ej. Congregación Francke, Congregación Rahue…',
    });
    const inLoc = el('input', {
      id: 'cf-loc',
      type: 'text',
      className: 'input',
      value: existing?.localidad || 'Osorno',
      placeholder: 'Osorno, Río Negro, Purranque…',
    });
    const inUrl = el('input', {
      id: 'cf-url',
      type: 'url',
      className: 'input',
      value: existing?.fuente_url || '',
      placeholder: 'https://maps.app.goo.gl/... o https://www.google.com/maps/d/viewer?mid=...',
    });
    const kmlHelperBox = el('div', { className: 'hidden' });
    const updateMyMapsHelper = () => {
      clearNode(kmlHelperBox);
      const mid = extractMyMapsMid(inUrl.value.trim());
      if (mid) {
        const kmlDl = `https://www.google.com/maps/d/kml?mid=${encodeURIComponent(mid)}&forcekml=1`;
        kmlHelperBox.classList.remove('hidden');
        kmlHelperBox.appendChild(
          el(
            'div',
            { className: 'alert alert-info', style: { marginBottom: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            el('span', { text: 'Mapa de Google My Maps detectado. Descarga el KML y súbelo abajo para importar todos sus territorios:' }),
            el('a', {
              href: kmlDl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'btn btn-secondary btn-xs',
              text: 'Descargar KML ahora',
            })
          )
        );
      } else {
        kmlHelperBox.classList.add('hidden');
      }
    };
    inUrl.addEventListener('input', updateMyMapsHelper);
    updateMyMapsHelper();

    let chosenColor = existing?.color || CONG_COLORS[congregaciones.length % CONG_COLORS.length];
    const colorRow = el(
      'div',
      { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      CONG_COLORS.map((c) =>
        el('button', {
          type: 'button',
          className: 'color-swatch-btn',
          style: { background: c },
          ariaLabel: `Color ${c}`,
          onClick: () => {
            chosenColor = c;
          },
        })
      )
    );

    const inNotas = el('textarea', {
      id: 'cf-notas',
      className: 'textarea',
      rows: 2,
      value: existing?.notas || '',
      placeholder: 'Notas sobre esta congregación de español…',
    });

    const inKmlFile = el('input', {
      id: 'cf-kml',
      type: 'file',
      accept: '.kml,application/vnd.google-earth.kml+xml,application/xml,text/xml',
      className: 'input',
    });
    const kmlPreviewHint = el('p', { className: 'field-hint', style: { margin: 0 } });
    let parsedKmlTerrs = [];

    inKmlFile.addEventListener('change', async () => {
      parsedKmlTerrs = [];
      kmlPreviewHint.textContent = '';
      const file = inKmlFile.files?.[0];
      if (!file) return;
      try {
        const [{ parseCongregationKmlText }, txt] = await Promise.all([
          import('../fileImportClient.js'),
          file.text(),
        ]);
        const slug = slugifyKey(inNombre.value || file.name.replace(/\.kml$/i, '')).replace(/_/g, '-');
        const parsed = parseCongregationKmlText(txt, slug || 'congregacion');
        parsedKmlTerrs = parsed.territorios;
        if (!inNombre.value.trim() && parsed.docName) {
          inNombre.value = parsed.docName.replace(/^territorios\s+/i, '').trim();
        }
        kmlPreviewHint.textContent = parsedKmlTerrs.length
          ? `KML listo: se detectaron ${parsedKmlTerrs.length} territorio(s) con polígonos.`
          : 'No se encontraron polígonos de territorios en ese KML.';
      } catch (err) {
        kmlPreviewHint.textContent = err.message || 'No se pudo leer el archivo KML.';
      }
    });

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: isEdit ? 'Guardar congregación' : 'Crear congregación',
      onClick: async () => {
        errorBox.classList.add('hidden');
        try {
          const urlVal = inUrl.value.trim();
          const midVal = extractMyMapsMid(urlVal);
          if (isEdit) {
            updateCongregacion(existing.id, {
              nombre: inNombre.value.trim(),
              localidad: inLoc.value.trim(),
              fuente_url: urlVal,
              mymaps_mid: midVal || existing.mymaps_mid,
              color: chosenColor,
              notas: inNotas.value.trim(),
            });
            if (parsedKmlTerrs.length) {
              const res = importKmlIntoCongregacion(existing.id, parsedKmlTerrs);
              showToast(`Congregación actualizada (+${res.added} nuevos, ${res.updated} actualizados).`, 'success');
            } else {
              showToast('Congregación actualizada en el borrador.', 'success');
            }
          } else {
            const created = createCongregacion({
              nombre: inNombre.value.trim(),
              localidad: inLoc.value.trim(),
              fuente_url: urlVal,
              mymaps_mid: midVal,
              color: chosenColor,
              notas: inNotas.value.trim(),
              territorios: parsedKmlTerrs,
            });
            activeCongId = created.id;
            showToast(
              `Congregación "${created.nombre}" agregada con ${created.territorios.length} territorio(s).`,
              'success'
            );
          }
          await refreshReferenceData(false);
          closeModal();
          await refreshAllView();
        } catch (err) {
          errorBox.textContent = err.message;
          errorBox.classList.remove('hidden');
        }
      },
    });

    openModal({
      title: isEdit ? `Editar — ${existing.nombre}` : 'Agregar congregación de español',
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        errorBox,
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'cf-nombre', text: 'Nombre de la congregación *' }), inNombre),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'cf-loc', text: 'Localidad' }), inLoc)
        ),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'cf-url', text: 'Enlace Google My Maps (opcional)' }), inUrl),
        kmlHelperBox,
        el(
          'div',
          { className: 'field' },
          el('label', { className: 'field-label', for: 'cf-kml', text: isEdit ? 'Importar o actualizar territorios desde archivo .kml (opcional)' : 'Subir archivo .kml de Google My Maps (opcional)' }),
          inKmlFile,
          kmlPreviewHint
        ),
        el('div', { className: 'field' }, el('label', { className: 'field-label', text: 'Color identificador' }), colorRow),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'cf-notas', text: 'Notas' }), inNotas)
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }

  function openAddManualTerritoryModal(cong) {
    const nextNum = (cong.territorios || []).reduce((m, t) => Math.max(m, Number(t.numero || 0)), 0) + 1;
    const inNum = el('input', { id: 'mt-num', type: 'number', min: 1, className: 'input', value: String(nextNum) });
    const inNombre = el('input', { id: 'mt-nom', type: 'text', className: 'input', value: `Territorio N° ${nextNum}` });
    const inSector = el('input', { id: 'mt-sec', type: 'text', className: 'input', placeholder: 'Ej. Rahue Bajo, Población Quinto Centenario' });
    const inManzanas = el('input', { id: 'mt-mz', type: 'text', className: 'input', placeholder: 'Cantidad (ej. 5) o lista (ej. 1, 2, 3, 4, 5)' });
    const inImg = el('input', { id: 'mt-img', type: 'url', className: 'input', placeholder: 'URL opcional de imagen de la tarjeta' });
    const selEstado = el(
      'select',
      { id: 'mt-estado', className: 'select' },
      el('option', { value: 'pendiente', text: 'Pendiente' }),
      el('option', { value: 'en_progreso', text: 'En progreso' }),
      el('option', { value: 'completado', text: 'Completado' })
    );
    const inFechaUlt = el('input', { id: 'mt-fecha', type: 'date', className: 'input' });
    selEstado.addEventListener('change', () => {
      if (selEstado.value === 'completado' && !inFechaUlt.value) {
        inFechaUlt.value = todayIsoDate();
      }
    });
    const inNotas = el('textarea', { id: 'mt-notas', className: 'textarea', rows: 2, placeholder: 'Calles límite o notas…' });

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: 'Agregar territorio',
      onClick: async () => {
        try {
          const estadoVal = selEstado.value;
          const fechaVal = inFechaUlt.value || (estadoVal === 'completado' ? todayIsoDate() : '');
          const created = createCongregacionTerritorio(cong.id, {
            numero: Number(inNum.value) || nextNum,
            nombre: inNombre.value.trim(),
            sector: inSector.value.trim(),
            imagen_url: inImg.value.trim(),
            estado: estadoVal,
            fecha_ultimo_trabajo: fechaVal,
            notas: inNotas.value.trim(),
          });
          if (inManzanas.value.trim()) {
            setTerritorioManzanas(cong.id, created.id, inManzanas.value.trim());
            if (estadoVal === 'completado') {
              markTerritorioCompletado(cong.id, created.id, { fecha: fechaVal || todayIsoDate() });
            }
          }
          await refreshReferenceData(false);
          closeModal();
          showToast(`${created.nombre} agregado a ${cong.nombre}.`, 'success');
          await refreshAllView();
        } catch (err) {
          showToast(err.message, 'error');
        }
      },
    });

    openModal({
      title: `Nuevo territorio en ${cong.nombre}`,
      size: 'sm',
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-num', text: 'Número' }), inNum),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-nom', text: 'Nombre' }), inNombre)
        ),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-sec', text: 'Sector / Población' }), inSector),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-mz', text: 'Manzanas' }), inManzanas),
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-estado', text: 'Estado inicial' }), selEstado),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-fecha', text: 'Última visita' }), inFechaUlt)
        ),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-img', text: 'Imagen de tarjeta (URL opcional)' }), inImg),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'mt-notas', text: 'Notas / Calles' }), inNotas)
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }

  function openReferenceMapModal(cong, refMap) {
    const src = refMap.imagen_local || refMap.imagen_url;
    if (!src) return;
    openModal({
      title: `${cong.nombre} — ${refMap.titulo}`,
      size: 'lg',
      body: el(
        'div',
        { style: { display: 'grid', gap: '10px', textAlign: 'center' } },
        refMap.descripcion ? el('p', { className: 'field-hint', style: { margin: 0, textAlign: 'left' }, text: refMap.descripcion }) : null,
        el('img', {
          src,
          alt: refMap.titulo,
          className: 'territory-card-full-img',
          draggable: 'false',
        })
      ),
      footer: [
        el('a', {
          href: src,
          target: '_blank',
          rel: 'noopener noreferrer',
          className: 'btn btn-outline btn-sm',
          text: 'Abrir imagen en pestaña nueva (zoom máximo)',
        }),
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
      ],
    });
  }

  function openFullscreenCardModal(cong, terr) {
    const imgSrc = resolveCardImageSrc(terr);
    if (!imgSrc) return;
    openModal({
      title: `${cong.nombre} — ${terr.nombre}`,
      size: 'lg',
      body: el(
        'div',
        { style: { textAlign: 'center' } },
        el('img', {
          src: imgSrc,
          alt: `Tarjeta de manzanas ${terr.nombre}`,
          className: 'territory-card-full-img',
          draggable: 'false',
        })
      ),
      footer: [
        el('button', {
          type: 'button',
          className: 'btn btn-outline',
          text: 'Volver a la ficha',
          onClick: () => openTerritoryDetailModal(cong.id, terr.id),
        }),
        el('button', { type: 'button', className: 'btn btn-primary', text: 'Cerrar', onClick: closeModal }),
      ],
    });
  }

  // ============================================================================
  // Modal completo de Ficha de Territorio y Manzanas
  // ============================================================================

  function openTerritoryDetailModal(congId, terrId) {
    const cong = congregaciones.find((c) => c.id === congId);
    if (!cong) return;
    const list = cong.territorios || [];
    const idx = list.findIndex((t) => t.id === terrId);
    if (idx === -1) return;
    const terr = list[idx];
    const prevTerr = idx > 0 ? list[idx - 1] : null;
    const nextTerr = idx < list.length - 1 ? list[idx + 1] : null;

    const imgSrc = resolveCardImageSrc(terr);
    const mapsUrl = buildTerritoryMapsUrl(terr);
    const wazeUrl = buildTerritoryWazeUrl(terr);
    const stMeta = TERR_STATUS_META[terr.estado] || TERR_STATUS_META.pendiente;
    const manzanas = terr.manzanas || [];
    const doneCount = manzanas.filter((m) => m.completada).length;
    const pctDone = manzanas.length ? Math.round((doneCount / manzanas.length) * 100) : 0;

    // 1. Bloque visual principal: tarjeta de imagen (Mirasur) o mapa interactivo de manzanas (Los Notros)
    let cardVisualEl;
    let modalMiniMapHost = null;
    if (imgSrc) {
      cardVisualEl = el(
        'div',
        { className: 'territory-card-viewer' },
        el('img', {
          src: imgSrc,
          alt: `Tarjeta de territorio y manzanas — ${terr.nombre}`,
          className: 'territory-card-img',
          draggable: 'false',
          onError: (ev) => {
            if (terr.imagen_url && ev.target.src !== terr.imagen_url) {
              ev.target.src = terr.imagen_url;
            }
          },
          onClick: () => openFullscreenCardModal(cong, terr),
        }),
        el(
          'div',
          { className: 'row-actions', style: { justifyContent: 'space-between', marginTop: '8px' } },
          el('span', { className: 'field-hint', text: 'Toca la tarjeta para ver las calles y manzanas en grande' }),
          el(
            'div',
            { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Ampliar tarjeta',
              onClick: () => openFullscreenCardModal(cong, terr),
            }),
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
              : null
          )
        )
      );
    } else if (Array.isArray(terr.coordenadas) && terr.coordenadas.length >= 3) {
      modalMiniMapHost = el('div', { className: 'territory-modal-map-host' });
      cardVisualEl = el(
        'div',
        { className: 'territory-card-viewer' },
        modalMiniMapHost,
        el(
          'div',
          { className: 'row-actions', style: { justifyContent: 'space-between', marginTop: '8px' } },
          el('span', {
            className: 'field-hint',
            text: hasVectorManzanas(terr)
              ? isAdmin
                ? 'Mapa vectorial interactivo: toca cualquier manzana (M1, M2…) en el mapa o abajo para marcarla revisada.'
                : 'Mapa vectorial con los límites exactos de cada manzana (M1, M2…) y sus calles.'
              : 'Límite geográfico del territorio en el mapa.',
          }),
          el(
            'div',
            { className: 'row-actions' },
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
              : null
          )
        )
      );
    } else {
      cardVisualEl = el(
        'div',
        { className: 'alert alert-info', style: { marginBottom: 0 } },
        'Este territorio aún no tiene imagen de tarjeta ni polígono geográfico adjunto.'
      );
    }

    // 2. Personas sordas registradas dentro de este territorio
    const deafInside = terr.personas_dentro || [];
    const deafSection = el(
      'div',
      { className: 'form-section' },
      el('h3', {
        className: 'form-section-title',
        text: `Personas sordas registradas en este territorio (${deafInside.length})`,
      }),
      deafInside.length
        ? el(
            'ul',
            { className: 'activity-list' },
            deafInside.map((p) =>
              el(
                'li',
                { className: 'activity-item' },
                el(
                  'div',
                  {},
                  el(
                    'button',
                    {
                      type: 'button',
                      className: 'activity-title',
                      style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textDecoration: 'underline' },
                      onClick: () => openPersonDetailModal(p.id, refreshAllView),
                    },
                    `${fullName(p)} (${p.codigo_interno})`
                  ),
                  el('div', {
                    className: 'activity-meta',
                    text: [p.manzana_numero ? `Manzana ${p.manzana_numero}` : '', p.direccion, p.sector].filter(Boolean).join(' · ') || 'Sin dirección',
                  })
                ),
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Ver ficha',
                  onClick: () => openPersonDetailModal(p.id, refreshAllView),
                })
              )
            )
          )
        : el('p', {
            className: 'field-hint',
            style: { margin: 0 },
            text: 'No hay personas sordas registradas dentro de los límites de este territorio todavía.',
          })
    );

    // 3. Checklist interactivo de Manzanas
    const inManzanaSpec = el('input', {
      id: 'td-mz-spec',
      type: 'text',
      className: 'input input-sm',
      value: manzanas.length ? manzanas.map((m) => m.numero).join(', ') : '',
      placeholder: 'Escribe cantidad (ej. 6) o números (ej. 1, 2, 3, 4, 5)',
    });

    const manzanasSection = el(
      'div',
      { className: 'form-section' },
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
        el('h3', {
          className: 'form-section-title',
          style: { margin: 0 },
          text: manzanas.length
            ? `Manzanas (${doneCount} de ${manzanas.length} revisadas · ${pctDone}%)`
            : 'Manzanas del territorio',
        }),
        createBadge(stMeta.label, stMeta.badge)
      ),
      manzanas.length
        ? el(
            'div',
            { className: 'manzana-progress-track', ariaHidden: 'true' },
            el('div', { className: 'manzana-progress-fill', style: { width: `${pctDone}%` } })
          )
        : null,
      manzanas.length
        ? el(
            'div',
            { className: 'manzana-grid' },
            manzanas.map((m) =>
              el(
                'button',
                {
                  type: 'button',
                  className: `manzana-pill ${m.completada ? 'is-done' : ''}`,
                  disabled: !isAdmin,
                  title: isAdmin
                    ? m.completada
                      ? `Revisada el ${formatDate(m.fecha)} — clic para desmarcar`
                      : 'Clic para marcar manzana como revisada'
                    : m.completada
                      ? `Revisada el ${formatDate(m.fecha)}`
                      : 'Pendiente',
                  onClick: async () => {
                    if (!isAdmin) return;
                    toggleTerritorioManzana(cong.id, terr.id, m.numero);
                    await refreshReferenceData(false);
                    await refreshAllView();
                    openTerritoryDetailModal(cong.id, terr.id);
                  },
                },
                el('span', { className: 'manzana-check', text: m.completada ? '✓' : '☐' }),
                el('strong', { text: `Mz ${m.numero}` }),
                m.fecha ? el('span', { className: 'manzana-date', text: formatDate(m.fecha) }) : null
              )
            )
          )
        : el('p', {
            className: 'field-hint',
            style: { margin: '0 0 8px' },
            text: isAdmin
              ? 'Mira la tarjeta de arriba, escribe cuántas manzanas tiene (ej. 5) y presiona "Definir manzanas" para llevar el control manzana por manzana.'
              : 'Aún no se han definido las manzanas numeradas en este territorio.',
          }),
      isAdmin
        ? el(
            'div',
            { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
            inManzanaSpec,
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-xs',
              text: 'Definir manzanas',
              onClick: async () => {
                setTerritorioManzanas(cong.id, terr.id, inManzanaSpec.value);
                await refreshReferenceData(false);
                showToast('Manzanas actualizadas en el borrador.', 'success');
                await refreshAllView();
                openTerritoryDetailModal(cong.id, terr.id);
              },
            })
          )
        : null
    );

    // 4. Datos y edición rápida del territorio (Modo Admin o vista lectura)
    let adminEditSection = null;
    if (isAdmin) {
      const selEstado = el(
        'select',
        { id: 'td-estado', className: 'select' },
        el('option', { value: 'pendiente', text: 'Pendiente' }),
        el('option', { value: 'en_progreso', text: 'En progreso' }),
        el('option', { value: 'completado', text: 'Completado' })
      );
      selEstado.value = terr.estado || 'pendiente';

      const inSector = el('input', {
        id: 'td-sector',
        type: 'text',
        className: 'input',
        value: terr.sector || '',
        placeholder: 'Ej. Rahue Bajo, Población Bellavista…',
      });
      const encargadoPicker = createUserPicker({
        id: 'td-encargado',
        initialUsuarioId: terr.encargado_usuario_id || null,
        initialName: terr.encargado || '',
        emptyLabel: 'Sin asignar',
        placeholder: 'Nombre del hermano encargado…',
        genderFilter: 'M',
      });
      const inFecha = el('input', {
        id: 'td-fecha',
        type: 'date',
        className: 'input',
        value: terr.fecha_ultimo_trabajo || '',
      });
      const inNotas = el('textarea', {
        id: 'td-notas',
        className: 'textarea',
        rows: 2,
        value: terr.notas || '',
        placeholder: 'Observaciones de búsqueda de sordos en este territorio…',
      });

      adminEditSection = el(
        'div',
        { className: 'form-section' },
        el('h3', { className: 'form-section-title', text: 'Seguimiento del territorio (Modo Editor)' }),
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'td-estado', text: 'Estado' }), selEstado),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'td-sector', text: 'Sector / Barrio' }), inSector)
        ),
        el(
          'div',
          { className: 'form-grid-2', style: { marginTop: '8px' } },
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'td-encargado', text: 'Encargado (hermanos)' }), encargadoPicker.node),
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'td-fecha', text: 'Última fecha trabajada' }), inFecha)
        ),
        el(
          'div',
          { className: 'field', style: { marginTop: '8px' } },
          el('label', { className: 'field-label', for: 'td-notas', text: 'Notas del territorio' }),
          inNotas
        ),
        el(
          'div',
          { className: 'row-actions', style: { marginTop: '10px', justifyContent: 'space-between' } },
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-xs',
            text: 'Eliminar territorio',
            onClick: async () => {
              const { openConfirmModal } = await loadAdminModals();
              openConfirmModal({
                title: 'Eliminar territorio',
                message: `¿Seguro que deseas quitar "${terr.nombre}" de ${cong.nombre}?`,
                confirmLabel: 'Eliminar',
                danger: true,
                onConfirm: async () => {
                  deleteCongregacionTerritorio(cong.id, terr.id);
                  await refreshReferenceData(false);
                  showToast(`${terr.nombre} eliminado del borrador.`, 'info');
                  await refreshAllView();
                },
              });
            },
          }),
          el(
            'div',
            { className: 'row-actions' },
            terr.estado === 'completado'
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Nueva vuelta (reabrir)',
                  onClick: async () => {
                    reopenTerritorio(cong.id, terr.id, { resetManzanas: true, conservarFecha: true });
                    await refreshReferenceData(false);
                    showToast(`${terr.nombre} reabierto para nueva vuelta (se conserva su fecha de última visita).`, 'info');
                    await refreshAllView();
                    openTerritoryDetailModal(cong.id, terr.id);
                  },
                })
              : el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Marcar hoy completado',
                  onClick: async () => {
                    const encVal = encargadoPicker.getValue();
                    markTerritorioCompletado(cong.id, terr.id, {
                      fecha: inFecha.value || todayIsoDate(),
                      sector: inSector.value.trim(),
                      encargado: encVal.nombre,
                      encargado_usuario_id: encVal.usuario_id,
                      notas: inNotas.value.trim(),
                    });
                    await refreshReferenceData(false);
                    showToast(`${terr.nombre} marcado como completado.`, 'success');
                    await refreshAllView();
                    openTerritoryDetailModal(cong.id, terr.id);
                  },
                }),
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-xs',
              text: 'Guardar cambios',
              onClick: async () => {
                const encVal = encargadoPicker.getValue();
                updateCongregacionTerritorio(cong.id, terr.id, {
                  estado: selEstado.value,
                  sector: inSector.value.trim(),
                  encargado: encVal.nombre,
                  encargado_usuario_id: encVal.usuario_id,
                  fecha_ultimo_trabajo: inFecha.value,
                  notas: inNotas.value.trim(),
                });
                await refreshReferenceData(false);
                showToast(`${terr.nombre} guardado en borrador.`, 'success');
                await refreshAllView();
                openTerritoryDetailModal(cong.id, terr.id);
              },
            })
          )
        )
      );
    } else if (terr.sector || terr.encargado || terr.encargado_usuario_id || terr.fecha_ultimo_trabajo || terr.notas) {
      adminEditSection = el(
        'div',
        { className: 'form-section' },
        el('h3', { className: 'form-section-title', text: 'Información del territorio' }),
        el(
          'div',
          { className: 'detail-grid' },
          terr.sector ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Sector' }), el('span', { className: 'detail-val', text: terr.sector })) : null,
          terr.encargado || terr.encargado_usuario_id
            ? el(
                'div',
                { className: 'detail-item' },
                el('span', { className: 'detail-label', text: 'Asignado a' }),
                el('span', { className: 'detail-val' }, renderUserChip({ usuarioId: terr.encargado_usuario_id, name: terr.encargado, size: 'sm' }))
              )
            : null,
          terr.fecha_ultimo_trabajo ? el('div', { className: 'detail-item' }, el('span', { className: 'detail-label', text: 'Último trabajo' }), el('span', { className: 'detail-val', text: formatDate(terr.fecha_ultimo_trabajo) })) : null
        ),
        terr.notas ? el('p', { style: { marginTop: '8px', fontSize: '0.9rem' }, text: terr.notas }) : null
      );
    }

    const footer = [
      prevTerr
        ? el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: `← ${terrBadgeText(prevTerr)}`,
            onClick: () => openTerritoryDetailModal(cong.id, prevTerr.id),
          })
        : null,
      nextTerr
        ? el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            style: { marginRight: 'auto' },
            text: `${terrBadgeText(nextTerr)} →`,
            onClick: () => openTerritoryDetailModal(cong.id, nextTerr.id),
          })
        : el('span', { style: { marginRight: 'auto' } }),
      el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
    ].filter(Boolean);

    let activeMiniMap = null;
    let modalClosed = false;

    openModal({
      title: `${cong.nombre} — ${terr.nombre}`,
      size: 'lg',
      body: el('div', { className: 'admin-form-stack' }, cardVisualEl, manzanasSection, deafSection, adminEditSection),
      footer,
      onClose: () => {
        modalClosed = true;
        if (activeMiniMap) {
          try {
            activeMiniMap.remove();
          } catch {
            // Ignorar
          }
          activeMiniMap = null;
        }
      },
    });

    // Inicializar mini-mapa interactivo Leaflet cuando el territorio es vectorial (ej. Los Notros)
    if (modalMiniMapHost && typeof window !== 'undefined' && typeof window.XMLHttpRequest === 'function') {
      loadLeafletAssets()
        .then((L) => {
          if (modalClosed || !modalMiniMapHost.isConnected) return;
          const center = Array.isArray(terr.centro) ? terr.centro : [-40.5739, -73.1335];
          const miniMap = L.map(modalMiniMapHost, { preferCanvas: true }).setView(center, 16);
          activeMiniMap = miniMap;
          const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap',
            maxZoom: 19,
          });
          const sat = L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            { attribution: '&copy; Esri', maxZoom: 19 }
          );
          osm.addTo(miniMap);
          L.control.layers({ Calles: osm, Satélite: sat }, null, { position: 'topright' }).addTo(miniMap);

          const outer = L.polygon(terr.coordenadas, {
            color: terr.color || '#245a8d',
            fillColor: terr.color || '#245a8d',
            fillOpacity: hasVectorManzanas(terr) ? 0.08 : 0.22,
            weight: 3,
          }).addTo(miniMap);

          for (const m of manzanas) {
            if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
            const mzPoly = L.polygon(m.coordenadas, {
              color: m.completada ? '#1f593f' : '#123a69',
              fillColor: m.completada ? '#4e8d70' : '#92c5e6',
              fillOpacity: m.completada ? 0.42 : 0.22,
              weight: 1.8,
            }).addTo(miniMap);
            mzPoly.bindTooltip(
              `${m.nombre || `Manzana ${m.numero}`}${m.completada ? ' · Revisada ✓' : ' · Pendiente'}`,
              { sticky: true }
            );
            if (isAdmin) {
              mzPoly.on('click', async () => {
                toggleTerritorioManzana(cong.id, terr.id, m.numero);
                await refreshReferenceData(false);
                await refreshAllView();
                openTerritoryDetailModal(cong.id, terr.id);
              });
            }
            if (Array.isArray(m.centro) && m.centro.length >= 2) {
              const icon = L.divIcon({
                className: `mz-map-label ${m.completada ? 'is-done' : ''}`,
                html: el('span', { text: `M${m.numero}` }),
                iconSize: [28, 18],
                iconAnchor: [14, 9],
              });
              const lbl = L.marker(m.centro, { icon, interactive: isAdmin }).addTo(miniMap);
              if (isAdmin) {
                lbl.on('click', async () => {
                  toggleTerritorioManzana(cong.id, terr.id, m.numero);
                  await refreshReferenceData(false);
                  await refreshAllView();
                  openTerritoryDetailModal(cong.id, terr.id);
                });
              }
            }
          }

          for (const p of deafInside) {
            const fullP = allPersonas.find((x) => x.id === p.id);
            if (!fullP || !hasCoords(fullP)) continue;
            L.circleMarker([fullP.latitud, fullP.longitud], {
              radius: 7,
              color: '#ffffff',
              fillColor: '#b84a39',
              fillOpacity: 0.96,
              weight: 2,
            })
              .bindTooltip(`${fullName(fullP)} (${fullP.codigo_interno})${p.manzana_numero ? ` · Mz ${p.manzana_numero}` : ''}`)
              .on('click', () => openPersonDetailModal(fullP.id, refreshAllView))
              .addTo(miniMap);
          }

          miniMap.fitBounds(outer.getBounds(), { padding: [22, 22], maxZoom: 18 });
          setTimeout(() => miniMap.invalidateSize(), 120);
        })
        .catch(() => {
          clearNode(modalMiniMapHost);
          modalMiniMapHost.appendChild(renderVectorTerritorySvg(terr));
        });
    }
  }

  // ============================================================================
  // Render principal de la vista
  // ============================================================================

  const congTabsBar = el('div', { className: 'cong-tabs-bar' });
  const congMobilePicker = el('div', { className: 'cong-mobile-picker' });
  const summaryRibbon = el('section', { className: 'cong-summary-ribbon', ariaLabel: 'Resumen de la congregación' });
  const summaryMetrics = el('div', { className: 'cong-metrics-inline' });
  const mapHost = el('div', { id: 'cong-leaflet-host', className: 'map-canvas-box hidden' });
  const mapStatus = el('div', { className: 'alert alert-warning hidden' });
  const mapSubtitle = el('p', { className: 'card-subtitle' });
  const gpsNotice = el('div', { className: 'alert alert-info hidden', style: { margin: '10px 14px' } });
  const gridContainer = el('div', { className: 'territory-cards-grid' });
  const gridHeaderTitle = el('h2', { className: 'card-title' });
  const congActionsWrap = el('div', { className: 'row-actions' });

  summaryRibbon.appendChild(summaryMetrics);
  summaryRibbon.appendChild(congActionsWrap);

  const btnEnableMapLabel = el('span', { text: 'Ver mapa' });
  const btnEnableMap = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      title: 'Centrar o activar el mapa de territorios',
    },
    icon('map', { size: 15 }),
    btnEnableMapLabel
  );

  const btnToggleManzanasLabel = el('span', { text: 'Manzanas' });
  const btnToggleManzanas = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm hidden',
      title: 'Mostrar u ocultar manzanas',
    },
    icon('grid', { size: 15 }),
    btnToggleManzanasLabel
  );

  const btnToggleDeafLabel = el('span', { text: 'Sordos' });
  const btnToggleDeaf = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      title: 'Mostrar u ocultar personas sordas en el mapa',
    },
    icon('users', { size: 15 }),
    btnToggleDeafLabel
  );

  const btnFindMyTerrLabel = el('span', { text: '¿Dónde estoy?' });
  const btnFindMyTerr = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      title: 'Detectar en qué territorio y manzana te encuentras por GPS',
    },
    icon('compass', { size: 15 }),
    btnFindMyTerrLabel
  );

  const btnExpandMapLabel = el('span', { text: 'Ampliar' });
  const btnExpandMap = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-outline btn-sm',
      title: 'Ampliar mapa a pantalla completa',
    },
    icon('expand', { size: 15 }),
    btnExpandMapLabel
  );

  const btnToggleCollapse = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: 'Ocultar',
  });

  const inSearch = el('input', {
    id: 'cong-search',
    type: 'search',
    className: 'input',
    placeholder: 'Buscar N°, sector o persona sorda…',
    ariaLabel: 'Buscar territorio o manzana',
  });
  const filterPills = el('div', { className: 'quick-filter-bar' });

  function selectCongregacion(congId) {
    if (!congId || congId === activeCongId) return;
    activeCongId = congId;
    searchQuery = '';
    inSearch.value = '';
    statusFilter = '';
    renderAllActiveCong();
  }

  function renderCongTabs() {
    clearNode(congTabsBar);
    clearNode(congMobilePicker);

    const activeCong = getActiveCong();

    for (const c of congregaciones) {
      const active = c.id === activeCong?.id;
      congTabsBar.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `cong-tab-btn ${active ? 'is-active' : ''}`,
            onClick: () => selectCongregacion(c.id),
          },
          el('span', { className: 'map-legend-dot', style: { background: c.color || '#245a8d' } }),
          el('span', { text: c.nombre }),
          createBadge(String(c.resumen?.total_territorios ?? c.territorios.length), active ? 'badge-gold' : 'badge-neutral')
        )
      );
    }

    if (isAdmin) {
      congTabsBar.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: '+ Agregar congregación',
          onClick: () => openCongregacionFormModal(null),
        })
      );
    }

    // Selector compacto y elegante para teléfono móvil
    if (congregaciones.length) {
      const activeCount = activeCong?.resumen?.total_territorios ?? activeCong?.territorios?.length ?? 0;
      const sel = el(
        'select',
        {
          id: 'cong-mobile-select',
          className: 'cong-mobile-select',
          ariaLabel: 'Seleccionar congregación',
          onChange: (ev) => selectCongregacion(ev.target.value),
        },
        congregaciones.map((c) =>
          el('option', {
            value: c.id,
            text: c.nombre,
            selected: c.id === activeCong?.id,
          })
        )
      );
      sel.value = activeCong?.id || congregaciones[0].id;

      const selectShell = el(
        'div',
        { className: 'cong-mobile-select-shell' },
        el(
          'label',
          { className: 'cong-mobile-label', for: 'cong-mobile-select' },
          el('span', { text: 'Congregación' }),
          el('span', { className: 'cong-mobile-total', text: `${congregaciones.length} disponibles` })
        ),
        el(
          'div',
          { className: 'cong-mobile-control' },
          el('span', {
            className: 'cong-mobile-dot',
            style: { background: activeCong?.color || '#245a8d' },
            ariaHidden: 'true',
          }),
          sel,
          el(
            'span',
            { className: 'cong-mobile-trail', ariaHidden: 'true' },
            el('span', { className: 'cong-mobile-count-pill', text: String(activeCount) }),
            icon('chevronDown', { size: 17, className: 'cong-mobile-chevron' })
          )
        )
      );

      congMobilePicker.appendChild(selectShell);

      if (isAdmin) {
        congMobilePicker.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary cong-mobile-add-btn',
              title: 'Agregar congregación',
              ariaLabel: 'Agregar congregación',
              onClick: () => openCongregacionFormModal(null),
            },
            icon('plus', { size: 18 })
          )
        );
      }
    }
  }

  function renderSummary(cong) {
    clearNode(summaryMetrics);
    clearNode(congActionsWrap);
    if (!cong) return;
    const r = cong.resumen || {};

    summaryMetrics.appendChild(
      el('span', {}, el('strong', { text: String(r.total_territorios || 0) }), ' territorios')
    );
    summaryMetrics.appendChild(
      el('span', {}, el('strong', { text: String(r.personas_dentro_total || 0) }), ' sordos')
    );
    if (r.total_manzanas > 0) {
      summaryMetrics.appendChild(
        el(
          'span',
          {},
          el('strong', { text: `${r.manzanas_completadas || 0}/${r.total_manzanas}` }),
          ' manzanas'
        )
      );
    }
    if ((r.completados || 0) > 0 || (r.en_progreso || 0) > 0) {
      summaryMetrics.appendChild(
        el(
          'span',
          {},
          el('strong', { text: String(r.completados || 0) }),
          ` completados · `,
          el('strong', { text: String(r.en_progreso || 0) }),
          ' en curso'
        )
      );
    }

    for (const refMap of cong.mapas_referencia || []) {
      congActionsWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-xs',
            onClick: () => openReferenceMapModal(cong, refMap),
          },
          icon('map', { size: 13 }),
          el('span', { text: refMap.titulo })
        )
      );
    }
    if (cong.fuente_url) {
      congActionsWrap.appendChild(
        el(
          'a',
          {
            href: cong.fuente_url,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'btn btn-outline btn-xs',
          },
          icon('navigation', { size: 13 }),
          el('span', { text: 'My Maps' })
        )
      );
    }
    if (isAdmin) {
      congActionsWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-xs',
            onClick: () => openAddManualTerritoryModal(cong),
          },
          icon('plus', { size: 13 }),
          el('span', { text: 'Territorio' })
        )
      );
      congActionsWrap.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            onClick: () => openCongregacionFormModal(cong),
          },
          icon('edit', { size: 13 }),
          el('span', { text: 'KML / Editar' })
        )
      );
      congActionsWrap.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-xs',
          text: 'Eliminar',
          onClick: async () => {
            const { openConfirmModal } = await loadAdminModals();
            openConfirmModal({
              title: 'Eliminar congregación',
              message: `¿Deseas quitar "${cong.nombre}" y sus ${cong.territorios.length} territorios del borrador?`,
              confirmLabel: 'Eliminar',
              danger: true,
              onConfirm: async () => {
                deleteCongregacion(cong.id);
                await refreshReferenceData(false);
                activeCongId = '';
                showToast(`Congregación "${cong.nombre}" eliminada del borrador.`, 'info');
                await refreshAllView();
              },
            });
          },
        })
      );
    }
  }

  function renderFilterPills() {
    clearNode(filterPills);
    const opts = [
      { key: '', label: 'Todos' },
      { key: 'con_sordos', label: 'Con sordos' },
      { key: 'pendiente', label: 'Pendientes' },
      { key: 'en_progreso', label: 'En progreso' },
      { key: 'completado', label: 'Completados' },
    ];
    for (const o of opts) {
      filterPills.appendChild(
        el('button', {
          type: 'button',
          className: `chip-btn ${statusFilter === o.key ? 'chip-btn-active' : ''}`,
          text: o.label,
          onClick: () => {
            statusFilter = o.key;
            renderFilterPills();
            const cong = getActiveCong();
            renderGrid(cong);
            renderMapPolygons(cong, false);
          },
        })
      );
    }
  }

  function renderGrid(cong) {
    clearNode(gridContainer);
    if (!cong) return;
    const filtered = getFilteredTerritorios(cong);
    gridHeaderTitle.textContent = `Tarjetas (${filtered.length} de ${cong.territorios.length})`;

    if (!filtered.length) {
      gridContainer.appendChild(
        renderEmptyState(
          'Sin territorios para ese filtro',
          'Prueba limpiando el buscador o seleccionando "Todos".'
        )
      );
      return;
    }

    const cards = filtered.map((t) => {
      const imgSrc = resolveCardImageSrc(t);
      const stMeta = TERR_STATUS_META[t.estado] || TERR_STATUS_META.pendiente;
      const mzTotal = (t.manzanas || []).length;
      const mzDone = (t.manzanas || []).filter((m) => m.completada).length;
      const deafCount = (t.personas_dentro || []).length;

      return el(
        'article',
        {
          className: 'cong-territory-card',
          onClick: () => openTerritoryDetailModal(cong.id, t.id),
        },
        el(
          'div',
          { className: 'cong-card-thumb-wrap' },
          imgSrc
            ? el('img', {
                src: imgSrc,
                alt: `Tarjeta ${t.nombre}`,
                className: 'cong-card-thumb',
                loading: 'lazy',
                decoding: 'async',
                fetchpriority: 'low',
                draggable: 'false',
                onError: (ev) => {
                  if (t.imagen_url && ev.target.src !== t.imagen_url) {
                    ev.target.src = t.imagen_url;
                  }
                },
              })
            : hasVectorManzanas(t) || (Array.isArray(t.coordenadas) && t.coordenadas.length >= 3)
              ? renderVectorTerritorySvg(t)
              : el('div', { className: 'cong-card-thumb-empty', text: `N° ${t.numero}` }),
          el('span', {
            className: 'cong-card-num-badge',
            style: { borderLeftColor: t.color || '#245a8d' },
            text: terrBadgeText(t),
          }),
          deafCount > 0
            ? el('span', { className: 'cong-card-deaf-badge', text: `${deafCount} sordo${deafCount > 1 ? 's' : ''}` })
            : null
        ),
        el(
          'div',
          { className: 'cong-card-info' },
          el(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
            el('strong', { style: { fontSize: '0.92rem' }, text: t.nombre }),
            createBadge(stMeta.label, stMeta.badge)
          ),
          t.sector ? el('div', { className: 'activity-meta', text: t.sector }) : null,
          mzTotal > 0 || deafCount > 0
            ? el('div', {
                className: 'activity-meta',
                text: [
                  mzTotal > 0 ? `Mz ${mzDone}/${mzTotal}` : '',
                  deafCount > 0 ? `${deafCount} sordo${deafCount > 1 ? 's' : ''}` : '',
                ]
                  .filter(Boolean)
                  .join(' · '),
              })
            : null
        )
      );
    });
    appendBatch(gridContainer, cards);
  }

  let lastMapCong = null;
  let lastMapFiltered = [];

  function renderManzanasOverlay(cong, filtered) {
    if (!mapInstance || !manzanasLayer || !window.L || !cong) return;
    manzanasLayer.clearLayers();
    if (!showManzanasOverlay) return;
    const zoom = typeof mapInstance.getZoom === 'function' ? mapInstance.getZoom() : 14;
    // Al estar muy alejado las manzanas no son legibles y dibujar cientos/miles de polígonos ralentiza móviles
    if (zoom < 14 && filtered.length > 6) return;

    const L = window.L;
    const viewBounds = typeof mapInstance.getBounds === 'function' ? mapInstance.getBounds().pad(0.25) : null;
    const vSouth = viewBounds ? viewBounds.getSouth() : -90;
    const vNorth = viewBounds ? viewBounds.getNorth() : 90;
    const vWest = viewBounds ? viewBounds.getWest() : -180;
    const vEast = viewBounds ? viewBounds.getEast() : 180;

    for (const t of filtered) {
      if (!hasVectorManzanas(t)) continue;
      const tBox = getPolygonBBox(t.coordenadas);
      if (tBox && (tBox.maxLat < vSouth || tBox.minLat > vNorth || tBox.maxLng < vWest || tBox.minLng > vEast)) {
        continue;
      }
      for (const m of t.manzanas) {
        if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
        const mBox = getPolygonBBox(m.coordenadas);
        if (mBox && (mBox.maxLat < vSouth || mBox.minLat > vNorth || mBox.maxLng < vWest || mBox.minLng > vEast)) {
          continue;
        }
        const mzPoly = L.polygon(m.coordenadas, {
          color: m.completada ? '#1f593f' : '#245a8d',
          fillColor: m.completada ? '#4e8d70' : '#dcecf5',
          fillOpacity: m.completada ? 0.42 : 0.22,
          weight: 1.2,
          dashArray: m.completada ? null : '3 2',
        });
        mzPoly.bindTooltip(
          `${m.nombre || `T${t.numero} M${m.numero}`} (${t.nombre})${m.completada ? ' · Revisada ✓' : ''}`,
          { sticky: true }
        );
        mzPoly.on('click', () => openTerritoryDetailModal(cong.id, t.id));
        mzPoly.addTo(manzanasLayer);
      }
    }
  }

  function renderMapPolygons(cong, fit = true) {
    if (!mapInstance || !polyLayer || !window.L || !cong) return;
    const L = window.L;
    polyLayer.clearLayers();
    manzanasLayer?.clearLayers();
    deafLayer.clearLayers();

    const filtered = getFilteredTerritorios(cong);
    lastMapCong = cong;
    lastMapFiltered = filtered;
    const congHasVectorMz = filtered.some(hasVectorManzanas);
    btnToggleManzanas.classList.toggle('hidden', !congHasVectorMz);
    const bounds = [];

    for (const t of filtered) {
      if (!Array.isArray(t.coordenadas) || t.coordenadas.length < 3) continue;
      for (const pt of t.coordenadas) bounds.push(pt);

      const fillOpacity = t.estado === 'completado' ? 0.36 : t.estado === 'en_progreso' ? 0.28 : 0.16;
      const poly = L.polygon(t.coordenadas, {
        color: t.color || '#245a8d',
        fillColor: t.color || '#245a8d',
        fillOpacity,
        weight: t.personas_dentro?.length ? 2.6 : 1.8,
      });

      const mzCount = (t.manzanas || []).length;
      const deafNote = t.personas_dentro?.length ? ` · ${t.personas_dentro.length} sordo(s)` : '';
      const mzNote = mzCount ? ` · ${mzCount} manzanas` : '';
      poly.bindTooltip(`${t.nombre}${t.sector ? ` (${t.sector})` : ''}${mzNote}${deafNote}`, { sticky: true });
      poly.on('click', () => openTerritoryDetailModal(cong.id, t.id));
      poly.addTo(polyLayer);

      // Etiqueta numérica o letra en el centro del territorio
      if (Array.isArray(t.centro) && t.centro.length >= 2) {
        const labelIcon = L.divIcon({
          className: `terr-num-label ${t.estado === 'completado' ? 'is-done' : ''}`,
          html: el('span', { text: terrShortLabel(t) }),
          iconSize: [24, 18],
          iconAnchor: [12, 9],
        });
        const labelMarker = L.marker(t.centro, { icon: labelIcon, interactive: true });
        labelMarker.on('click', () => openTerritoryDetailModal(cong.id, t.id));
        labelMarker.addTo(polyLayer);
      }
    }

    if (showDeafOverlay) {
      for (const p of allPersonas) {
        if (!hasCoords(p)) continue;
        const marker = L.circleMarker([p.latitud, p.longitud], {
          radius: 7,
          color: '#ffffff',
          fillColor: '#123a69',
          fillOpacity: 0.95,
          weight: 2,
        });
        marker.bindTooltip(`${fullName(p)} (${p.codigo_interno})`);
        marker.on('click', () => openPersonDetailModal(p.id, refreshAllView));
        marker.addTo(deafLayer);
      }
    }

    mapSubtitle.textContent = `${filtered.length} territorio(s) visibles · Toca un número para abrir su ficha`;

    if (fit && bounds.length) {
      mapInstance.fitBounds(bounds, { padding: [26, 26], maxZoom: 16 });
    }
    renderManzanasOverlay(cong, filtered);
  }

  function renderUserGps(cong) {
    if (!gpsLayer || !window.L || !userLocation) return;
    gpsLayer.clearLayers();
    const L = window.L;
    L.circleMarker([userLocation.lat, userLocation.lng], {
      radius: 9,
      color: '#ffffff',
      fillColor: '#2563eb',
      fillOpacity: 1,
      weight: 3,
    })
      .bindPopup('Tu ubicación actual (GPS)')
      .addTo(gpsLayer);

    if (cong) {
      const findTerrInCong = (targetCong) => {
        const list = targetCong?.territorios || [];
        const strict = list.find(
          (t) => Array.isArray(t.coordenadas) && t.coordenadas.length >= 3 && pointInPolygon(userLocation.lat, userLocation.lng, t.coordenadas)
        );
        if (strict) return strict;
        let closest = null;
        let bestDist = 12;
        for (const t of list) {
          if (!Array.isArray(t.coordenadas) || t.coordenadas.length < 3) continue;
          const d = distancePointToPolygonMeters(userLocation.lat, userLocation.lng, t.coordenadas, bestDist);
          if (d <= bestDist) {
            bestDist = d;
            closest = t;
          }
        }
        return closest;
      };

      const findMzInTerr = (terrObj) => {
        const list = terrObj?.manzanas || [];
        const strict = list.find(
          (m) => Array.isArray(m.coordenadas) && m.coordenadas.length >= 3 && pointInPolygon(userLocation.lat, userLocation.lng, m.coordenadas)
        );
        if (strict) return strict;
        let closest = null;
        let bestDist = 12;
        for (const m of list) {
          if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
          const d = distancePointToPolygonMeters(userLocation.lat, userLocation.lng, m.coordenadas, bestDist);
          if (d <= bestDist) {
            bestDist = d;
            closest = m;
          }
        }
        return closest;
      };

      let hitCong = cong;
      let hit = findTerrInCong(cong);
      if (!hit) {
        for (const other of congregaciones) {
          if (other.id === cong.id) continue;
          const otherHit = findTerrInCong(other);
          if (otherHit) {
            hitCong = other;
            hit = otherHit;
            break;
          }
        }
      }

      clearNode(gpsNotice);
      gpsNotice.classList.remove('hidden');
      if (hit) {
        const mzHit = findMzInTerr(hit);
        const mzText = mzHit ? ` · Manzana ${mzHit.numero}` : '';
        gpsNotice.appendChild(el('strong', { text: `Estás dentro de ${hit.nombre}${mzText} (${hitCong.nombre}) ` }));
        gpsNotice.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            style: { marginLeft: '8px' },
            text: hitCong.id === cong.id ? 'Abrir tarjeta de manzanas' : `Ir a ${hitCong.nombre} · ${terrBadgeText(hit)}`,
            onClick: () => {
              if (hitCong.id !== cong.id) {
                activeCongId = hitCong.id;
                renderAllActiveCong();
              }
              openTerritoryDetailModal(hitCong.id, hit.id);
            },
          })
        );
      } else {
        gpsNotice.appendChild(
          el('span', { text: `Tu ubicación GPS está fuera de los polígonos cargados (${congregaciones.map((c) => c.nombre).join(', ')}).` })
        );
      }
    }
  }

  function syncMapSize() {
    if (!mapInstance) return;
    setTimeout(() => mapInstance?.invalidateSize({ pan: false }), 60);
    setTimeout(() => mapInstance?.invalidateSize({ pan: false }), 200);
  }

  async function activateMap() {
    const cong = getActiveCong();
    if (!cong) return;
    if (mapInstance) {
      renderMapPolygons(cong, true);
      return;
    }

    btnEnableMap.disabled = true;
    btnEnableMapLabel.textContent = 'Cargando…';
    mapStatus.classList.add('hidden');

    try {
      const L = await loadLeafletAssets();
      if (!mapHost.isConnected) return;
      mapHost.classList.remove('hidden');
      clearNode(mapHost);

      const firstCenter = cong.territorios.find((t) => Array.isArray(t.centro))?.centro || [-40.5739, -73.1335];
      mapInstance = L.map(mapHost, { preferCanvas: true }).setView(firstCenter, 13);

      const osmLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      });
      const satLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        { attribution: '&copy; Esri', maxZoom: 19 }
      );
      osmLayer.addTo(mapInstance);
      L.control.layers({ 'Mapa de calles (OSM)': osmLayer, 'Vista satélite': satLayer }, null, { position: 'topright' }).addTo(mapInstance);

      polyLayer = L.layerGroup().addTo(mapInstance);
      manzanasLayer = L.layerGroup().addTo(mapInstance);
      deafLayer = L.layerGroup().addTo(mapInstance);
      gpsLayer = L.layerGroup().addTo(mapInstance);

      const handleViewportMz = debounce(() => {
        if (mapInstance && lastMapCong) {
          renderManzanasOverlay(lastMapCong, lastMapFiltered);
        }
      }, 100);
      mapInstance.on('zoomend moveend', handleViewportMz);

      renderMapPolygons(cong, true);
      renderUserGps(cong);
      syncMapSize();

      btnEnableMap.disabled = false;
      btnEnableMapLabel.textContent = 'Centrar';
      btnEnableMap.classList.remove('btn-primary');
      btnEnableMap.classList.add('btn-outline');
    } catch (err) {
      btnEnableMap.disabled = false;
      btnEnableMapLabel.textContent = 'Reintentar';
      mapStatus.textContent = err.message;
      mapStatus.classList.remove('hidden');
    }
  }

  function renderAllActiveCong() {
    renderCongTabs();
    const cong = getActiveCong();
    renderSummary(cong);
    renderFilterPills();
    renderGrid(cong);
    if (mapInstance) {
      renderMapPolygons(cong, true);
      renderUserGps(cong);
    } else if (cong) {
      mapSubtitle.textContent = `${cong.territorios.length} territorio(s) en ${cong.nombre}`;
    }
  }

  async function refreshAllView() {
    await loadData();
    if (!congregaciones.some((c) => c.id === activeCongId)) {
      activeCongId = congregaciones[0]?.id || '';
    }
    renderAllActiveCong();
  }

  btnEnableMap.addEventListener('click', activateMap);
  btnToggleManzanas.addEventListener('click', () => {
    showManzanasOverlay = !showManzanasOverlay;
    btnToggleManzanasLabel.textContent = showManzanasOverlay ? 'Manzanas' : 'Sin manzanas';
    btnToggleManzanas.classList.toggle('btn-secondary', showManzanasOverlay);
    btnToggleManzanas.classList.toggle('btn-outline', !showManzanasOverlay);
    renderMapPolygons(getActiveCong(), false);
  });
  btnToggleDeaf.addEventListener('click', () => {
    showDeafOverlay = !showDeafOverlay;
    btnToggleDeafLabel.textContent = showDeafOverlay ? 'Sordos' : 'Sin sordos';
    btnToggleDeaf.classList.toggle('btn-secondary', showDeafOverlay);
    btnToggleDeaf.classList.toggle('btn-outline', !showDeafOverlay);
    renderMapPolygons(getActiveCong(), false);
  });

  let gpsWatchHandle = null;

  function stopGpsWatch() {
    gpsWatchHandle?.stop?.();
    gpsWatchHandle = null;
  }

  btnFindMyTerr.addEventListener('click', async () => {
    btnFindMyTerr.disabled = true;
    btnFindMyTerrLabel.textContent = 'Ubicando…';
    try {
      const point = await getCurrentPositionResilient();
      btnFindMyTerr.disabled = false;
      btnFindMyTerrLabel.textContent = '¿Dónde estoy?';
      userLocation = point;
      if (!mapInstance && isRealBrowser) await activateMap();
      renderUserGps(getActiveCong());
      mapInstance?.setView([userLocation.lat, userLocation.lng], 16);

      stopGpsWatch();
      gpsWatchHandle = watchLivePosition((livePoint) => {
        userLocation = livePoint;
        renderUserGps(getActiveCong());
      });
    } catch (err) {
      btnFindMyTerr.disabled = false;
      btnFindMyTerrLabel.textContent = '¿Dónde estoy?';
      showToast(err?.userMessage || 'No se pudo obtener tu ubicación GPS.', 'error');
    }
  });

  const debouncedCongSearch = debounce(() => {
    searchQuery = inSearch.value.trim();
    const cong = getActiveCong();
    renderGrid(cong);
    renderMapPolygons(cong, false);
  }, 180);
  inSearch.addEventListener('input', debouncedCongSearch);

  const mapBody = el('div', { className: 'card-body', style: { padding: 0 } }, gpsNotice, mapStatus, mapHost);
  const mapCard = el(
    'section',
    { className: 'map-protagonist-card' },
    el(
      'div',
      { className: 'card-header' },
      el(
        'div',
        {},
        el('h2', { className: 'card-title', text: 'Mapa de territorios' }),
        mapSubtitle
      ),
      el('div', { className: 'map-header-actions' }, btnFindMyTerr, btnToggleDeaf, btnToggleManzanas, btnEnableMap, btnExpandMap, btnToggleCollapse)
    ),
    mapBody
  );

  function isAnyModalOpen() {
    const modalRoot = document.getElementById('modal-root');
    return Boolean(modalRoot && !modalRoot.classList.contains('hidden'));
  }

  function setExpanded(nextExpanded) {
    isExpanded = Boolean(nextExpanded);
    if (isExpanded && isCollapsed) {
      isCollapsed = false;
      mapBody.classList.remove('hidden');
      btnToggleCollapse.textContent = 'Ocultar';
    }
    mapCard.classList.toggle('map-card-expanded', isExpanded);
    document.body?.classList?.toggle('map-expanded-open', isExpanded);
    btnExpandMapLabel.textContent = isExpanded ? 'Contraer' : 'Ampliar';
    btnExpandMap.classList.toggle('btn-primary', isExpanded);
    btnExpandMap.classList.toggle('btn-outline', !isExpanded);
    if (isExpanded) {
      document.addEventListener('keydown', handleExpandEscape);
    } else {
      document.removeEventListener('keydown', handleExpandEscape);
    }
    syncMapSize();
  }

  function handleExpandEscape(ev) {
    if (!mapCard.isConnected) {
      document.removeEventListener('keydown', handleExpandEscape);
      document.body?.classList?.remove('map-expanded-open');
      return;
    }
    if (ev.key === 'Escape' && isExpanded && !isAnyModalOpen()) {
      ev.preventDefault?.();
      setExpanded(false);
    }
  }

  btnExpandMap.addEventListener('click', () => setExpanded(!isExpanded));

  btnToggleCollapse.addEventListener('click', () => {
    isCollapsed = !isCollapsed;
    if (isCollapsed && isExpanded) {
      setExpanded(false);
    }
    mapBody.classList.toggle('hidden', isCollapsed);
    btnToggleCollapse.textContent = isCollapsed ? 'Mostrar' : 'Ocultar';
    btnToggleCollapse.classList.toggle('btn-primary', isCollapsed);
    btnToggleCollapse.classList.toggle('btn-ghost', !isCollapsed);
    if (!isCollapsed) syncMapSize();
  });

  const gridCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-header' },
      gridHeaderTitle,
      filterPills
    ),
    el(
      'div',
      { className: 'card-body', style: { display: 'grid', gap: '14px' } },
      el('div', { className: 'search-input-wrap' }, icon('search', { size: 16 }), inSearch),
      gridContainer
    )
  );

  // Construir layout limpio (sin banners repetitivos)
  container.appendChild(congTabsBar);
  container.appendChild(congMobilePicker);

  if (!congregaciones.length) {
    container.appendChild(
      el(
        'section',
        { className: 'card' },
        renderEmptyState(
          'Aún no hay congregaciones cargadas',
          isAdmin
            ? 'Presiona "+ Agregar congregación" para subir un KML de Google My Maps o crear una congregación.'
            : 'Inicia sesión como administrador para cargar territorios de congregaciones.',
          isAdmin
            ? el('button', {
                type: 'button',
                className: 'btn btn-primary',
                text: '+ Agregar congregación',
                onClick: () => openCongregacionFormModal(null),
              })
            : null
        )
      )
    );
    return;
  }

  container.appendChild(summaryRibbon);
  container.appendChild(mapCard);
  container.appendChild(gridCard);

  renderAllActiveCong();

  const isRealBrowser =
    typeof HTMLElement === 'function' && mapHost instanceof HTMLElement && typeof window.XMLHttpRequest === 'function';
  if (isRealBrowser && getActiveCong()?.territorios?.some((t) => t.coordenadas?.length >= 3)) {
    activateMap();
  }

  return () => {
    stopGpsWatch();
    debouncedCongSearch.cancel();
    document.removeEventListener('keydown', handleExpandEscape);
    document.body?.classList?.remove('map-expanded-open');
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
