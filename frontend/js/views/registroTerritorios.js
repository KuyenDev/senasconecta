/**
 * Control de Territorios (sección privada exclusiva del administrador @KuyenDev):
 * - Vista tipo lista por congregación (o todas), SIN mapa interactivo, enfocada en
 *   las imágenes/esquemas de manzanas, estado de completado, manzanas pendientes,
 *   fecha de última visita, tiempo transcurrido ("hace cuánto") e historial de vueltas.
 * - Permite marcar completado o iniciar nueva vuelta en 1 toque, marcar manzanas
 *   individuales, anotar observaciones y exportar el registro en CSV.
 */

import { apiFetch, refreshReferenceData, syncRemoteDataFromCloud } from '../api.js';
import { isCloudBackendEnabled, submitProposal } from '../cloudApi.js';
import {
  closeModal,
  openModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import {
  markTerritorioCompletado,
  normalizeText,
  reopenTerritorio,
  setTerritorioManzanas,
  toggleTerritorioManzana,
  updateCongregacionTerritorio,
} from '../dataStore.js';
import { icon } from '../icons.js';
import { renderPendingProposalsBanner } from '../proposalsPanel.js';
import { state } from '../state.js';
import { canCurrentUserManageTerritorios, createUserPicker, renderUserChip } from '../userDirectory.js';
import {
  appendBatch,
  clearNode,
  createBadge,
  daysSinceDate,
  debounce,
  downloadBlob,
  el,
  formatDate,
  todayIsoDate,
} from '../utils.js';

const PAGE_CHUNK = 60;

const TERR_STATUS_META = {
  pendiente: { label: 'Pendiente', badge: 'badge-warning' },
  en_progreso: { label: 'En progreso', badge: 'badge-info' },
  completado: { label: 'Completado', badge: 'badge-success' },
};

function resolveCardImageSrc(terr) {
  return terr?.imagen_local || terr?.imagen_url || '';
}

function terrShortLabel(terr) {
  const lbl = String(terr?.etiqueta ?? terr?.numero ?? '').trim();
  return lbl || String(terr?.numero ?? '');
}

function terrBadgeText(terr) {
  const lbl = terrShortLabel(terr);
  return /^[A-Za-z]+$/.test(lbl) ? `Sector ${lbl}` : `N° ${lbl}`;
}

function formatRelativeElapsed(isoDate) {
  if (!isoDate) return { label: 'Nunca visitado', tone: 'is-stale', days: Infinity };
  const days = daysSinceDate(isoDate);
  if (days === null) return { label: 'Fecha sin formato', tone: 'is-muted', days: Infinity };
  if (days < 0) {
    const abs = Math.abs(days);
    return { label: abs === 1 ? 'Mañana' : `En ${abs} días`, tone: 'is-fresh', days };
  }
  if (days === 0) return { label: 'Hoy', tone: 'is-fresh', days };
  if (days === 1) return { label: 'Ayer', tone: 'is-fresh', days };
  if (days < 14) return { label: `Hace ${days} días`, tone: 'is-fresh', days };
  if (days < 60) {
    const weeks = Math.floor(days / 7);
    return {
      label: weeks === 1 ? 'Hace 1 semana' : `Hace ${weeks} semanas`,
      tone: days < 30 ? 'is-fresh' : 'is-mid',
      days,
    };
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return {
      label: months === 1 ? 'Hace 1 mes' : `Hace ${months} meses`,
      tone: days >= 90 ? 'is-stale' : 'is-mid',
      days,
    };
  }
  const years = Math.floor(days / 365);
  const remMonths = Math.floor((days % 365) / 30);
  const yrTxt = years === 1 ? '1 año' : `${years} años`;
  return {
    label: remMonths > 0 ? `Hace ${yrTxt} y ${remMonths} m` : `Hace ${yrTxt}`,
    tone: 'is-stale',
    days,
  };
}

function getPendingManzanas(terr) {
  return (terr?.manzanas || []).filter((m) => !m.completada);
}

function formatPendingManzanasSummary(terr) {
  const all = terr?.manzanas || [];
  if (!all.length) {
    return terr.estado === 'completado' ? 'Territorio completado (sin manzanas numeradas)' : 'Sin manzanas numeradas';
  }
  const pending = all.filter((m) => !m.completada);
  const done = all.length - pending.length;
  if (pending.length === 0) {
    return `${done}/${all.length} manzanas · Todas completadas`;
  }
  const shown = pending.slice(0, 8).map((m) => m.numero).join(', ');
  const extra = pending.length > 8 ? ` (+${pending.length - 8})` : '';
  return `${done}/${all.length} manzanas · Pendientes: ${shown}${extra}`;
}

/**
 * Esquema vectorial limpio de manzanas (SVG DOM puro, sin mapas Leaflet),
 * utilizado cuando un territorio no tiene imagen PNG propia (ej. Los Notros).
 */
function renderVectorManzanasSvg(terr, { width = 220, height = 148, large = false } = {}) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ring = Array.isArray(terr?.coordenadas) ? terr.coordenadas : [];
  const manzanas = Array.isArray(terr?.manzanas) ? terr.manzanas : [];
  const allPts = [...ring];
  for (const m of manzanas) {
    if (Array.isArray(m.coordenadas)) allPts.push(...m.coordenadas);
  }
  if (allPts.length < 3) {
    return el('div', { className: 'reg-thumb-empty', text: terrBadgeText(terr) });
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

  const PAD = large ? 22 : 12;
  const scale = Math.min((width - PAD * 2) / spanX, (height - PAD * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;

  const project = ([lat, lng]) => [
    Math.round((offsetX + (lng - minLng) * cosLat * scale) * 10) / 10,
    Math.round((offsetY + (maxLat - lat) * scale) * 10) / 10,
  ];

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', large ? 'reg-svg-large' : 'reg-svg-thumb');
  svg.setAttribute('aria-hidden', 'true');

  if (ring.length >= 3) {
    const outer = document.createElementNS(SVG_NS, 'polygon');
    outer.setAttribute('points', ring.map((pt) => project(pt).join(',')).join(' '));
    outer.setAttribute('fill', terr.color || '#245a8d');
    outer.setAttribute('fill-opacity', '0.11');
    outer.setAttribute('stroke', terr.color || '#245a8d');
    outer.setAttribute('stroke-width', large ? '2.4' : '1.8');
    svg.appendChild(outer);
  }

  for (const m of manzanas) {
    if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
    const poly = document.createElementNS(SVG_NS, 'polygon');
    poly.setAttribute('points', m.coordenadas.map((pt) => project(pt).join(',')).join(' '));
    poly.setAttribute('fill', m.completada ? '#4e8d70' : '#dcecf5');
    poly.setAttribute('fill-opacity', m.completada ? '0.52' : '0.78');
    poly.setAttribute('stroke', m.completada ? '#1f593f' : '#123a69');
    poly.setAttribute('stroke-width', large ? '1.6' : '1.1');
    svg.appendChild(poly);

    if (Array.isArray(m.centro) && m.centro.length >= 2) {
      const [cx, cy] = project(m.centro);
      const lbl = document.createElementNS(SVG_NS, 'text');
      lbl.setAttribute('x', String(cx));
      lbl.setAttribute('y', String(cy + (large ? 4 : 3)));
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('font-size', large ? '12' : '8.5');
      lbl.setAttribute('font-weight', '700');
      lbl.setAttribute('fill', m.completada ? '#123828' : '#123a69');
      lbl.textContent = String(m.numero);
      svg.appendChild(lbl);
    }
  }

  return svg;
}

function escapeCsvField(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (/[",;]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function renderRegistroTerritoriosView(container, { navigateTo } = {}) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const canManageTerritorios = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManageTerritorios()));
  const requiresApproval = Boolean(!isAdmin && canManageTerritorios);
  clearNode(container);

  if (!canManageTerritorios) {
    container.appendChild(
      el(
        'section',
        { className: 'card' },
        renderEmptyState(
          'Sección de control territorial',
          'Esta vista está habilitada para el administrador y para hermanos con privilegio de Encargado de territorios.',
          navigateTo
            ? el('button', {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                text: 'Volver a Inicio',
                onClick: () => navigateTo('dashboard'),
              })
            : null
        )
      )
    );
    return;
  }

  container.appendChild(renderLoading('Cargando registro de territorios…'));

  let congregaciones = [];
  async function loadData() {
    const res = await apiFetch('/api/congregaciones');
    congregaciones = res.items || [];
  }

  try {
    await loadData();
  } catch (err) {
    clearNode(container);
    container.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    return;
  }

  clearNode(container);

  if (!congregaciones.length) {
    container.appendChild(
      el(
        'section',
        { className: 'card' },
        renderEmptyState(
          'No hay congregaciones cargadas todavía',
          'Carga primero las congregaciones y territorios en la sección Manzanas.'
        )
      )
    );
    return;
  }

  let activeCongId = congregaciones[0].id; // cong.id o '__all__'
  let statusFilter = 'todos'; // todos | pendiente | mz_pendientes | completado | antiguos
  let sortMode = 'numero'; // numero | mas_antiguos | recientes | mz_pendientes
  let searchQuery = '';
  let visibleLimit = PAGE_CHUNK;

  function getScopeEntries() {
    if (activeCongId === '__all__') {
      const out = [];
      for (const c of congregaciones) {
        for (const t of c.territorios || []) {
          out.push({ cong: c, terr: t });
        }
      }
      return out;
    }
    const cong = congregaciones.find((c) => c.id === activeCongId) || congregaciones[0];
    return (cong?.territorios || []).map((t) => ({ cong, terr: t }));
  }

  function hasPendingWork(terr) {
    const all = terr.manzanas || [];
    if (all.length > 0) {
      const done = all.filter((m) => m.completada).length;
      return done > 0 && done < all.length;
    }
    return terr.estado === 'en_progreso';
  }

  function isStaleOrNever(terr) {
    if (!terr.fecha_ultimo_trabajo) return true;
    const d = daysSinceDate(terr.fecha_ultimo_trabajo);
    return d === null || d >= 90;
  }

  function getFilteredAndSortedEntries() {
    const base = getScopeEntries();
    const q = normalizeText(searchQuery);

    const filtered = base.filter(({ cong, terr }) => {
      if (statusFilter === 'pendiente' && terr.estado !== 'pendiente') return false;
      if (statusFilter === 'mz_pendientes' && !hasPendingWork(terr)) return false;
      if (statusFilter === 'completado' && terr.estado !== 'completado') return false;
      if (statusFilter === 'antiguos' && !isStaleOrNever(terr)) return false;

      if (q) {
        const pendingNums = getPendingManzanas(terr).map((m) => m.numero).join(' ');
        const hay = normalizeText(
          `${cong.nombre} ${terr.numero} ${terr.etiqueta || ''} ${terr.nombre} ${terr.sector} ${terr.encargado} ${terr.notas} ${pendingNums}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (sortMode === 'mas_antiguos') {
      sorted.sort((a, b) => {
        const fa = a.terr.fecha_ultimo_trabajo || '';
        const fb = b.terr.fecha_ultimo_trabajo || '';
        if (!fa && fb) return -1;
        if (fa && !fb) return 1;
        if (fa !== fb) return fa.localeCompare(fb);
        return a.cong.nombre.localeCompare(b.cong.nombre, 'es') || a.terr.numero - b.terr.numero;
      });
    } else if (sortMode === 'recientes') {
      sorted.sort((a, b) => {
        const fa = a.terr.fecha_ultimo_trabajo || '';
        const fb = b.terr.fecha_ultimo_trabajo || '';
        if (fa && !fb) return -1;
        if (!fa && fb) return 1;
        if (fa !== fb) return fb.localeCompare(fa);
        return a.terr.numero - b.terr.numero;
      });
    } else if (sortMode === 'mz_pendientes') {
      sorted.sort((a, b) => {
        const pa = hasPendingWork(a.terr) ? 0 : a.terr.estado === 'pendiente' ? 1 : 2;
        const pb = hasPendingWork(b.terr) ? 0 : b.terr.estado === 'pendiente' ? 1 : 2;
        if (pa !== pb) return pa - pb;
        const pendA = getPendingManzanas(a.terr).length;
        const pendB = getPendingManzanas(b.terr).length;
        if (pendA !== pendB) return pendB - pendA;
        return a.terr.numero - b.terr.numero;
      });
    } else {
      sorted.sort(
        (a, b) =>
          a.cong.nombre.localeCompare(b.cong.nombre, 'es') ||
          a.terr.numero - b.terr.numero ||
          a.terr.nombre.localeCompare(b.terr.nombre, 'es')
      );
    }

    return { base, items: sorted };
  }

  function exportCurrentCsv() {
    const { items } = getFilteredAndSortedEntries();
    const header = [
      'Congregacion',
      'Territorio',
      'Sector',
      'Estado',
      'Ultima visita',
      'Hace cuanto',
      'Manzanas completadas',
      'Total manzanas',
      'Manzanas pendientes',
      'Vueltas registradas',
      'Encargado',
      'Notas',
    ];
    const rows = [header.join(';')];
    for (const { cong, terr } of items) {
      const mzs = terr.manzanas || [];
      const pending = mzs.filter((m) => !m.completada).map((m) => m.numero).join(', ');
      const done = mzs.length - mzs.filter((m) => !m.completada).length;
      const elapsed = formatRelativeElapsed(terr.fecha_ultimo_trabajo);
      const stLabel = (TERR_STATUS_META[terr.estado] || TERR_STATUS_META.pendiente).label;
      rows.push(
        [
          cong.nombre,
          terr.nombre,
          terr.sector || '',
          stLabel,
          terr.fecha_ultimo_trabajo ? formatDate(terr.fecha_ultimo_trabajo) : '',
          elapsed.label,
          mzs.length ? done : '',
          mzs.length ? mzs.length : '',
          pending,
          Array.isArray(terr.historial_trabajo) ? terr.historial_trabajo.length : terr.fecha_ultimo_trabajo ? 1 : 0,
          terr.encargado || '',
          terr.notas || '',
        ]
          .map(escapeCsvField)
          .join(';')
      );
    }
    const blob = new Blob([`\uFEFF${rows.join('\n')}\n`], { type: 'text/csv;charset=utf-8' });
    const slug = activeCongId === '__all__' ? 'todas' : activeCongId;
    downloadBlob(blob, `control_territorios_${slug}_${todayIsoDate()}.csv`);
    showToast(`Exportados ${items.length} territorio(s) en CSV.`, 'success');
  }

  // ==========================================================================
  // Modales limpios SIN mapa (Imagen ampliada + Ficha de registro y manzanas)
  // ==========================================================================

  function openImageZoomModal(cong, terr, backToDetail = false) {
    const imgSrc = resolveCardImageSrc(terr);
    const visual = imgSrc
      ? el('img', {
          src: imgSrc,
          alt: `Manzanas de ${terr.nombre}`,
          className: 'territory-card-full-img',
          draggable: 'false',
        })
      : el(
          'div',
          { className: 'reg-svg-zoom-wrap' },
          renderVectorManzanasSvg(terr, { width: 520, height: 360, large: true }),
          el(
            'div',
            { className: 'reg-svg-legend' },
            el('span', { className: 'reg-legend-item' }, el('span', { className: 'reg-legend-swatch is-done' }), 'Completada'),
            el('span', { className: 'reg-legend-item' }, el('span', { className: 'reg-legend-swatch is-pending' }), 'Pendiente')
          )
        );

    const footer = [];
    if (backToDetail) {
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: 'Volver al registro',
          onClick: () => openTerritorioRegistryModal(cong.id, terr.id),
        })
      );
    }
    if (imgSrc) {
      footer.push(
        el('a', {
          href: imgSrc,
          target: '_blank',
          rel: 'noopener noreferrer',
          className: 'btn btn-outline btn-sm',
          text: 'Abrir imagen aparte',
        })
      );
    }
    footer.push(el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }));

    openModal({
      title: `${cong.nombre} — ${terr.nombre}`,
      size: 'lg',
      body: el('div', { style: { textAlign: 'center' } }, visual),
      footer,
    });
  }

  function openReferenceMapImageModal(cong, refMap) {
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
          text: 'Abrir imagen completa',
        }),
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
      ],
    });
  }

  function openTerritorioRegistryModal(congId, terrId) {
    const { items } = getFilteredAndSortedEntries();
    const cong = congregaciones.find((c) => c.id === congId);
    const terr = cong?.territorios?.find((t) => t.id === terrId);
    if (!cong || !terr) return;

    const currentIndex = items.findIndex((x) => x.cong.id === congId && x.terr.id === terrId);
    const prevItem = currentIndex > 0 ? items[currentIndex - 1] : null;
    const nextItem = currentIndex >= 0 && currentIndex < items.length - 1 ? items[currentIndex + 1] : null;

    const imgSrc = resolveCardImageSrc(terr);
    const manzanas = terr.manzanas || [];
    const doneCount = manzanas.filter((m) => m.completada).length;
    const pctDone = manzanas.length ? Math.round((doneCount / manzanas.length) * 100) : terr.estado === 'completado' ? 100 : 0;
    const stMeta = TERR_STATUS_META[terr.estado] || TERR_STATUS_META.pendiente;
    const elapsed = formatRelativeElapsed(terr.fecha_ultimo_trabajo);
    const historyList = Array.isArray(terr.historial_trabajo) ? terr.historial_trabajo : [];

    // 1. Visualización limpia de la imagen o esquema SVG de las manzanas (SIN mapa)
    const visualCard = el(
      'div',
      { className: 'territory-card-viewer' },
      imgSrc
        ? el('img', {
            src: imgSrc,
            alt: `Tarjeta de manzanas ${terr.nombre}`,
            className: 'territory-card-img',
            draggable: 'false',
            onClick: () => openImageZoomModal(cong, terr, true),
          })
        : el(
            'div',
            {
              className: 'reg-svg-modal-box',
              onClick: () => openImageZoomModal(cong, terr, true),
            },
            renderVectorManzanasSvg(terr, { width: 420, height: 240, large: true })
          ),
      el(
        'div',
        { className: 'row-actions', style: { justifyContent: 'space-between', marginTop: '8px' } },
        el(
          'div',
          { className: 'reg-modal-meta-pills' },
          createBadge(stMeta.label, stMeta.badge),
          el(
            'span',
            { className: `reg-age-pill ${elapsed.tone}` },
            icon('calendar', { size: 12 }),
            el('span', {
              text: terr.fecha_ultimo_trabajo
                ? `${formatDate(terr.fecha_ultimo_trabajo)} (${elapsed.label})`
                : elapsed.label,
            })
          )
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          text: 'Ampliar imagen',
          onClick: () => openImageZoomModal(cong, terr, true),
        })
      )
    );

    // 2. Checklist interactivo de manzanas + acciones rápidas
    const draftDoneSet = new Set(manzanas.filter((m) => m.completada).map((m) => String(m.numero)));
    const mzGridHost = el('div', { className: 'manzana-grid' });
    const mzTitleEl = el('h3', {
      className: 'form-section-title',
      style: { margin: 0 },
      text: manzanas.length
        ? `Manzanas (${doneCount}/${manzanas.length} completadas · ${manzanas.length - doneCount} pend.)`
        : 'Manzanas del territorio',
    });

    function renderDraftMzGrid() {
      clearNode(mzGridHost);
      const curDone = requiresApproval ? draftDoneSet.size : doneCount;
      mzTitleEl.textContent = manzanas.length
        ? `Manzanas (${curDone}/${manzanas.length} completadas · ${manzanas.length - curDone} pend.)`
        : 'Manzanas del territorio';
      for (const m of manzanas) {
        const isMzDone = requiresApproval ? draftDoneSet.has(String(m.numero)) : Boolean(m.completada);
        mzGridHost.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `manzana-pill ${isMzDone ? 'is-done' : ''}`,
              title: isMzDone
                ? `Completada${m.fecha ? ` el ${formatDate(m.fecha)}` : ''} — tocar para marcar pendiente`
                : 'Tocar para marcar manzana completada',
              onClick: async () => {
                if (requiresApproval) {
                  const key = String(m.numero);
                  if (draftDoneSet.has(key)) draftDoneSet.delete(key);
                  else draftDoneSet.add(key);
                  selEstado.value =
                    draftDoneSet.size === manzanas.length
                      ? 'completado'
                      : draftDoneSet.size > 0
                        ? 'en_progreso'
                        : 'pendiente';
                  renderDraftMzGrid();
                  return;
                }
                toggleTerritorioManzana(cong.id, terr.id, m.numero);
                await refreshReferenceData(false);
                await refreshAll();
                openTerritorioRegistryModal(cong.id, terr.id);
              },
            },
            el('span', { className: 'manzana-check', text: isMzDone ? '✓' : '☐' }),
            el('strong', { text: `Mz ${m.numero}` }),
            m.fecha && !requiresApproval ? el('span', { className: 'manzana-date', text: formatDate(m.fecha) }) : null
          )
        );
      }
    }

    const inMzSpec = el('input', {
      id: 'reg-mz-spec',
      type: 'text',
      className: 'input input-sm',
      value: manzanas.length ? manzanas.map((m) => m.numero).join(', ') : '',
      placeholder: 'Cantidad (ej. 6) o números (1, 2, 3, 4…)',
    });

    const mzSection = el(
      'div',
      { className: 'form-section' },
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
        mzTitleEl,
        manzanas.length
          ? el(
              'div',
              { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: 'Marcar todas',
                onClick: async () => {
                  if (requiresApproval) {
                    manzanas.forEach((m) => draftDoneSet.add(String(m.numero)));
                    selEstado.value = 'completado';
                    renderDraftMzGrid();
                    return;
                  }
                  markTerritorioCompletado(cong.id, terr.id, { fecha: todayIsoDate() });
                  await refreshReferenceData(false);
                  showToast(`Todas las manzanas de ${terr.nombre} marcadas.`, 'success');
                  await refreshAll();
                  openTerritorioRegistryModal(cong.id, terr.id);
                },
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                text: 'Desmarcar todas',
                onClick: async () => {
                  if (requiresApproval) {
                    draftDoneSet.clear();
                    selEstado.value = 'pendiente';
                    renderDraftMzGrid();
                    return;
                  }
                  reopenTerritorio(cong.id, terr.id, { resetManzanas: true, conservarFecha: true });
                  await refreshReferenceData(false);
                  showToast(`Manzanas de ${terr.nombre} reiniciadas para nueva vuelta.`, 'info');
                  await refreshAll();
                  openTerritorioRegistryModal(cong.id, terr.id);
                },
              })
            )
          : null
      ),
      manzanas.length
        ? el(
            'div',
            { className: 'manzana-progress-track', ariaHidden: 'true' },
            el('div', { className: 'manzana-progress-fill', style: { width: `${pctDone}%` } })
          )
        : null,
      manzanas.length
        ? mzGridHost
        : el('p', {
            className: 'field-hint',
            style: { margin: '0 0 8px' },
            text: isAdmin
              ? 'Mira la imagen de arriba y escribe cuántas manzanas tiene (ej. 5) para llevar el control manzana por manzana.'
              : 'Este territorio usa tarjeta visual; puedes indicar en notas qué manzanas quedaron pendientes.',
          }),
      isAdmin
        ? el(
            'details',
            { className: 'clean-disclosure', open: !manzanas.length, style: { marginTop: '10px' } },
            el('summary', {}, el('span', { text: manzanas.length ? 'Editar lista de manzanas' : 'Definir manzanas numeradas' }), icon('chevronDown', { size: 15 })),
            el(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              inMzSpec,
              el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: 'Guardar manzanas',
                onClick: async () => {
                  setTerritorioManzanas(cong.id, terr.id, inMzSpec.value);
                  await refreshReferenceData(false);
                  showToast('Manzanas actualizadas en borrador.', 'success');
                  await refreshAll();
                  openTerritorioRegistryModal(cong.id, terr.id);
                },
              })
            )
          )
        : null
    );

    // 3. Datos de visita y notas
    const selEstado = el(
      'select',
      { id: 'reg-estado', className: 'select' },
      el('option', { value: 'pendiente', text: 'Pendiente' }),
      el('option', { value: 'en_progreso', text: 'En progreso (manzanas pendientes)' }),
      el('option', { value: 'completado', text: 'Completado' })
    );
    selEstado.value = terr.estado || 'pendiente';
    renderDraftMzGrid();

    const inFecha = el('input', {
      id: 'reg-fecha',
      type: 'date',
      className: 'input',
      value: terr.fecha_ultimo_trabajo || '',
    });
    const encargadoPicker = createUserPicker({
      id: 'reg-encargado',
      initialUsuarioId: terr.encargado_usuario_id || null,
      initialName: terr.encargado || '',
      emptyLabel: 'Sin asignar',
      placeholder: 'Nombre del hermano encargado…',
      genderFilter: 'M',
    });
    const inNotas = el('textarea', {
      id: 'reg-notas',
      className: 'textarea',
      rows: 2,
      value: terr.notas || '',
      placeholder: 'Ej. Faltó pasaje norte, casas sin atender en Mz 3…',
    });

    const editSection = el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', text: 'Registro de visita y estado' }),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'reg-estado', text: 'Estado' }), selEstado),
        el(
          'div',
          { className: 'field' },
          el('label', { className: 'field-label', for: 'reg-fecha', text: 'Fecha última visita' }),
          el(
            'div',
            { style: { display: 'flex', gap: '6px' } },
            inFecha,
            el('button', {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              text: 'Hoy',
              onClick: () => {
                inFecha.value = todayIsoDate();
              },
            })
          )
        )
      ),
      el('div', { className: 'field', style: { marginTop: '8px' } }, el('label', { className: 'field-label', for: 'reg-encargado', text: 'Encargado de territorio (hermanos)' }), encargadoPicker.node),
      el('div', { className: 'field', style: { marginTop: '8px' } }, el('label', { className: 'field-label', for: 'reg-notas', text: 'Notas / pendientes' }), inNotas),
      requiresApproval
        ? el('div', {
            className: 'alert alert-info',
            style: { margin: '10px 0 0' },
            text: 'Tus cambios se enviarán al administrador para confirmación antes de quedar aplicados en el registro oficial.',
          })
        : null,
      el(
        'div',
        { className: 'row-actions', style: { marginTop: '12px', justifyContent: 'space-between', flexWrap: 'wrap' } },
        terr.estado === 'completado'
          ? el('button', {
              type: 'button',
              className: 'btn btn-outline btn-sm',
              text: requiresApproval ? 'Proponer nueva vuelta' : 'Iniciar nueva vuelta',
              title: 'Vuelve a Pendiente y desmarca manzanas conservando la última fecha',
              onClick: async () => {
                if (requiresApproval) {
                  await submitProposal({
                    tipo: 'reporte_territorio',
                    payload: {
                      accion: 'reabrir',
                      congregacion_id: cong.id,
                      territorio_id: terr.id,
                      notas: inNotas.value.trim(),
                    },
                  });
                  await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                    state.meta = {
                      ...(state.meta || {}),
                      pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                    };
                  });
                  closeModal();
                  showToast('Propuesta de nueva vuelta enviada para confirmación.', 'success');
                  await refreshAll();
                  return;
                }
                reopenTerritorio(cong.id, terr.id, { resetManzanas: true, conservarFecha: true });
                await refreshReferenceData(false);
                showToast(`${terr.nombre} reabierto para nueva vuelta.`, 'info');
                await refreshAll();
                openTerritorioRegistryModal(cong.id, terr.id);
              },
            })
          : el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: async () => {
                  if (requiresApproval) {
                    await submitProposal({
                      tipo: 'reporte_territorio',
                      payload: {
                        congregacion_id: cong.id,
                        territorio_id: terr.id,
                        estado_territorio: 'completado',
                        fecha: inFecha.value || todayIsoDate(),
                        manzanas_completadas: manzanas.map((m) => String(m.numero)),
                        notas: inNotas.value.trim(),
                      },
                    });
                    await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                      state.meta = {
                        ...(state.meta || {}),
                        pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                      };
                    });
                    closeModal();
                    showToast(`Propuesta de ${terr.nombre} completado enviada para confirmación.`, 'success');
                    await refreshAll();
                    return;
                  }
                  const encVal = encargadoPicker.getValue();
                  markTerritorioCompletado(cong.id, terr.id, {
                    fecha: inFecha.value || todayIsoDate(),
                    encargado: encVal.nombre,
                    encargado_usuario_id: encVal.usuario_id,
                    notas: inNotas.value.trim(),
                  });
                  await refreshReferenceData(false);
                  showToast(`${terr.nombre} marcado como completado.`, 'success');
                  await refreshAll();
                  openTerritorioRegistryModal(cong.id, terr.id);
                },
              },
              icon('checkCircle', { size: 14 }),
              el('span', { text: requiresApproval ? 'Proponer completado' : 'Marcar completado' })
            ),
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: requiresApproval ? 'Enviar reporte para confirmación' : 'Guardar cambios',
          onClick: async () => {
            if (requiresApproval) {
              const mode = selEstado.value === 'completado' ? 'completado' : selEstado.value === 'pendiente' ? 'reabrir' : 'en_progreso';
              await submitProposal({
                tipo: 'reporte_territorio',
                payload:
                  mode === 'reabrir'
                    ? {
                        accion: 'reabrir',
                        congregacion_id: cong.id,
                        territorio_id: terr.id,
                        notas: inNotas.value.trim(),
                      }
                    : {
                        congregacion_id: cong.id,
                        territorio_id: terr.id,
                        estado_territorio: mode,
                        fecha: inFecha.value || todayIsoDate(),
                        manzanas_completadas: mode === 'completado' ? manzanas.map((m) => String(m.numero)) : Array.from(draftDoneSet),
                        notas: inNotas.value.trim(),
                      },
              });
              await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                state.meta = {
                  ...(state.meta || {}),
                  pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                };
              });
              closeModal();
              showToast(`Reporte de ${terr.nombre} enviado para confirmación.`, 'success');
              await refreshAll();
              return;
            }
            const encVal = encargadoPicker.getValue();
            updateCongregacionTerritorio(cong.id, terr.id, {
              estado: selEstado.value,
              fecha_ultimo_trabajo: inFecha.value,
              encargado: encVal.nombre,
              encargado_usuario_id: encVal.usuario_id,
              notas: inNotas.value.trim(),
            });
            await refreshReferenceData(false);
            showToast(`Registro de ${terr.nombre} guardado en borrador.`, 'success');
            await refreshAll();
            openTerritorioRegistryModal(cong.id, terr.id);
          },
        })
      )
    );

    // 4. Historial de visitas / vueltas completadas
    const historySection = historyList.length
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: `Historial de visitas (${historyList.length})` }),
          el(
            'ul',
            { className: 'activity-list' },
            historyList.map((h, hIdx) =>
              el(
                'li',
                { className: 'activity-item' },
                el(
                  'div',
                  {},
                  el('strong', { text: `${formatDate(h.fecha)} · ${h.tipo === 'parcial' ? 'Parcial' : 'Completado'}` }),
                  el('div', {
                    className: 'activity-meta',
                    text: [
                      formatRelativeElapsed(h.fecha).label,
                      h.encargado,
                      h.manzanas_total ? `${h.manzanas_completadas ?? h.manzanas_total}/${h.manzanas_total} mz` : '',
                      h.notas,
                    ]
                      .filter(Boolean)
                      .join(' · '),
                  })
                ),
                isAdmin
                  ? el('button', {
                      type: 'button',
                      className: 'btn btn-ghost btn-xs',
                      text: 'Quitar',
                      title: 'Quitar entrada del historial',
                      onClick: async () => {
                        const nextHist = historyList.filter((_, i) => i !== hIdx);
                        updateCongregacionTerritorio(cong.id, terr.id, { historial_trabajo: nextHist });
                        await refreshReferenceData(false);
                        showToast('Entrada quitada del historial.', 'info');
                        await refreshAll();
                        openTerritorioRegistryModal(cong.id, terr.id);
                      },
                    })
                  : null
              )
            )
          )
        )
      : null;

    const footer = [
      prevItem
        ? el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: `← ${terrBadgeText(prevItem.terr)}`,
            onClick: () => openTerritorioRegistryModal(prevItem.cong.id, prevItem.terr.id),
          })
        : null,
      nextItem
        ? el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            style: { marginRight: 'auto' },
            text: `${terrBadgeText(nextItem.terr)} →`,
            onClick: () => openTerritorioRegistryModal(nextItem.cong.id, nextItem.terr.id),
          })
        : el('span', { style: { marginRight: 'auto' } }),
      el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
    ].filter(Boolean);

    openModal({
      title: `${cong.nombre} — ${terr.nombre}`,
      size: 'lg',
      body: el('div', { className: 'admin-form-stack' }, visualCard, mzSection, editSection, historySection),
      footer,
    });
  }

  // ==========================================================================
  // Construcción de la interfaz principal (SIN mapa)
  // ==========================================================================

  const congTabsBar = el('div', { className: 'cong-tabs-bar', role: 'tablist', ariaLabel: 'Congregación a controlar' });
  const congMobilePicker = el('div', { className: 'cong-mobile-picker' });
  const summaryHost = el('section', { className: 'card reg-summary-card' });
  const filterChipsHost = el('div', { className: 'reg-filter-chips' });

  const inSearch = el('input', {
    type: 'search',
    className: 'input',
    placeholder: 'Buscar territorio, sector, manzana o nota…',
    ariaLabel: 'Buscar territorio en el registro',
  });

  const selSort = el(
    'select',
    { className: 'select reg-sort-select', ariaLabel: 'Ordenar territorios' },
    el('option', { value: 'numero', text: 'Orden: Número' }),
    el('option', { value: 'mas_antiguos', text: 'Más tiempo sin visitar' }),
    el('option', { value: 'recientes', text: 'Última visita reciente' }),
    el('option', { value: 'mz_pendientes', text: 'Manzanas pendientes primero' })
  );
  selSort.value = sortMode;

  const listCountHint = el('span', { className: 'field-hint', style: { margin: 0 } });
  const listHost = el('div', { className: 'reg-terr-list' });
  const loadMoreHost = el('div', { className: 'reg-load-more' });

  function renderCongSelectors() {
    clearNode(congTabsBar);
    clearNode(congMobilePicker);

    const totalAll = congregaciones.reduce((s, c) => s + (c.territorios?.length || 0), 0);
    const doneAll = congregaciones.reduce(
      (s, c) => s + (c.territorios || []).filter((t) => t.estado === 'completado').length,
      0
    );

    // 1. Pestañas de escritorio
    for (const c of congregaciones) {
      const done = (c.territorios || []).filter((t) => t.estado === 'completado').length;
      const total = (c.territorios || []).length;
      const active = activeCongId === c.id;
      congTabsBar.appendChild(
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            ariaSelected: active ? 'true' : 'false',
            className: `cong-tab-btn ${active ? 'is-active' : ''}`,
            onClick: () => {
              activeCongId = c.id;
              visibleLimit = PAGE_CHUNK;
              renderAll();
            },
          },
          el('span', { className: 'map-legend-dot', style: { background: c.color } }),
          el('span', { text: c.nombre }),
          createBadge(`${done}/${total}`, active ? 'badge-gold' : 'badge-neutral')
        )
      );
    }

    congTabsBar.appendChild(
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          ariaSelected: activeCongId === '__all__' ? 'true' : 'false',
          className: `cong-tab-btn ${activeCongId === '__all__' ? 'is-active' : ''}`,
          onClick: () => {
            activeCongId = '__all__';
            visibleLimit = PAGE_CHUNK;
            renderAll();
          },
        },
        el('span', { text: 'Todas' }),
        createBadge(`${doneAll}/${totalAll}`, activeCongId === '__all__' ? 'badge-gold' : 'badge-neutral')
      )
    );

    // 2. Selector elegante nativo para móvil
    const activeCongObj = congregaciones.find((c) => c.id === activeCongId) || null;
    const activeDone = activeCongObj
      ? (activeCongObj.territorios || []).filter((t) => t.estado === 'completado').length
      : doneAll;
    const activeTotal = activeCongObj ? (activeCongObj.territorios || []).length : totalAll;
    const activeColor = activeCongObj?.color || '#123a69';

    const sel = el(
      'select',
      {
        id: 'reg-mobile-cong-select',
        className: 'cong-mobile-select',
        ariaLabel: 'Seleccionar congregación',
        onChange: () => {
          activeCongId = sel.value;
          visibleLimit = PAGE_CHUNK;
          renderAll();
        },
      },
      [
        ...congregaciones.map((c) =>
          el('option', {
            value: c.id,
            text: c.nombre,
          })
        ),
        el('option', { value: '__all__', text: 'Todas las congregaciones' }),
      ]
    );
    sel.value = activeCongId;

    congMobilePicker.appendChild(
      el(
        'div',
        { className: 'cong-mobile-select-shell' },
        el(
          'label',
          { className: 'cong-mobile-label', for: 'reg-mobile-cong-select' },
          el('span', { text: 'Congregación' }),
          el('span', { className: 'cong-mobile-total', text: `${activeDone}/${activeTotal} completados` })
        ),
        el(
          'div',
          { className: 'cong-mobile-control' },
          el('span', {
            className: 'cong-mobile-dot',
            style: { background: activeColor },
            ariaHidden: 'true',
          }),
          sel,
          el(
            'span',
            { className: 'cong-mobile-trail', ariaHidden: 'true' },
            el('span', { className: 'cong-mobile-count-pill', text: `${activeDone}/${activeTotal}` }),
            icon('chevronDown', { size: 17, className: 'cong-mobile-chevron' })
          )
        )
      )
    );
  }

  function renderSummaryAndFilters(baseEntries) {
    clearNode(summaryHost);
    clearNode(filterChipsHost);

    const total = baseEntries.length;
    const completed = baseEntries.filter(({ terr }) => terr.estado === 'completado').length;
    const pending = baseEntries.filter(({ terr }) => terr.estado === 'pendiente').length;
    const mzPend = baseEntries.filter(({ terr }) => hasPendingWork(terr)).length;
    const stale = baseEntries.filter(({ terr }) => isStaleOrNever(terr)).length;
    const pct = total ? Math.round((completed / total) * 100) : 0;

    const totalMz = baseEntries.reduce((s, { terr }) => s + (terr.manzanas?.length || 0), 0);
    const doneMz = baseEntries.reduce(
      (s, { terr }) => s + (terr.manzanas || []).filter((m) => m.completada).length,
      0
    );

    const activeCong = activeCongId === '__all__' ? null : congregaciones.find((c) => c.id === activeCongId);

    const headerActions = el('div', { className: 'row-actions' });
    if (activeCong?.mapas_referencia?.length) {
      for (const refMap of activeCong.mapas_referencia) {
        headerActions.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => openReferenceMapImageModal(activeCong, refMap),
            },
            icon('eye', { size: 13 }),
            el('span', { text: refMap.titulo })
          )
        );
      }
    }
    headerActions.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-outline btn-xs',
          title: 'Descargar registro actual en archivo CSV (Excel)',
          onClick: exportCurrentCsv,
        },
        icon('download', { size: 13 }),
        el('span', { text: 'CSV' })
      )
    );

    summaryHost.appendChild(
      el(
        'div',
        { className: 'card-body reg-summary-body' },
        el(
          'div',
          { className: 'reg-summary-head' },
          el(
            'div',
            {},
            el('h2', {
              className: 'reg-summary-title',
              text: activeCong ? activeCong.nombre : 'Todas las congregaciones',
            }),
            el('div', {
              className: 'reg-summary-sub',
              text: totalMz
                ? `${completed} de ${total} territorios completados (${pct}%) · ${doneMz}/${totalMz} manzanas revisadas`
                : `${completed} de ${total} territorios completados (${pct}%)`,
            })
          ),
          headerActions
        ),
        el(
          'div',
          { className: 'manzana-progress-track', style: { marginBottom: 0 }, ariaHidden: 'true' },
          el('div', { className: 'manzana-progress-fill', style: { width: `${pct}%` } })
        )
      )
    );

    const chips = [
      { key: 'todos', label: `Todos (${total})` },
      { key: 'pendiente', label: `Pendientes (${pending})` },
      { key: 'mz_pendientes', label: `Con mz. pendientes (${mzPend})` },
      { key: 'completado', label: `Completados (${completed})` },
      { key: 'antiguos', label: `Sin visita / +90 d (${stale})` },
    ];

    for (const ch of chips) {
      filterChipsHost.appendChild(
        el('button', {
          type: 'button',
          className: `chip-btn ${statusFilter === ch.key ? 'chip-btn-active' : ''}`,
          text: ch.label,
          onClick: () => {
            statusFilter = ch.key;
            visibleLimit = PAGE_CHUNK;
            renderAll();
          },
        })
      );
    }
  }

  function renderTerritoryRow({ cong, terr }) {
    const imgSrc = resolveCardImageSrc(terr);
    const stMeta = TERR_STATUS_META[terr.estado] || TERR_STATUS_META.pendiente;
    const elapsed = formatRelativeElapsed(terr.fecha_ultimo_trabajo);
    const mzSummary = formatPendingManzanasSummary(terr);
    const pendingMzs = getPendingManzanas(terr);
    const hasPendingMzHighlight = (terr.manzanas?.length || 0) > 0 && pendingMzs.length > 0 && pendingMzs.length < terr.manzanas.length;
    const roundsCount = Array.isArray(terr.historial_trabajo) ? terr.historial_trabajo.length : 0;

    const thumbNode = el(
      'button',
      {
        type: 'button',
        className: 'reg-terr-thumb-btn',
        title: `Ver imagen de manzanas — ${terr.nombre}`,
        ariaLabel: `Ampliar imagen de manzanas de ${terr.nombre}`,
        onClick: () => openImageZoomModal(cong, terr, false),
      },
      imgSrc
        ? el('img', {
            src: imgSrc,
            alt: `Manzanas ${terr.nombre}`,
            className: 'reg-terr-thumb-img',
            loading: 'lazy',
            decoding: 'async',
            draggable: 'false',
            onError: (ev) => {
              if (terr.imagen_url && ev.target.src !== terr.imagen_url) {
                ev.target.src = terr.imagen_url;
              }
            },
          })
        : renderVectorManzanasSvg(terr, { width: 220, height: 148, large: false }),
      el('span', {
        className: 'reg-thumb-badge',
        style: { borderLeftColor: cong.color || '#123a69' },
        text: terrBadgeText(terr),
      })
    );

    const isDone = terr.estado === 'completado';

    const quickActionBtn = isDone
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            title: 'Iniciar una nueva vuelta (desmarca manzanas y conserva la última fecha)',
            onClick: async () => {
              if (requiresApproval) {
                await submitProposal({
                  tipo: 'reporte_territorio',
                  payload: { accion: 'reabrir', congregacion_id: cong.id, territorio_id: terr.id },
                });
                await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                  state.meta = {
                    ...(state.meta || {}),
                    pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                  };
                });
                showToast(`Propuesta de nueva vuelta para ${terr.nombre} enviada para confirmación.`, 'success');
                await refreshAll();
                return;
              }
              reopenTerritorio(cong.id, terr.id, { resetManzanas: true, conservarFecha: true });
              await refreshReferenceData(false);
              showToast(`${terr.nombre} reabierto para nueva vuelta.`, 'info');
              await refreshAll();
            },
          },
          el('span', { text: requiresApproval ? 'Proponer vuelta' : 'Nueva vuelta' })
        )
      : el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            title: 'Marcar territorio como completado hoy',
            onClick: async () => {
              if (requiresApproval) {
                await submitProposal({
                  tipo: 'reporte_territorio',
                  payload: {
                    congregacion_id: cong.id,
                    territorio_id: terr.id,
                    estado_territorio: 'completado',
                    fecha: todayIsoDate(),
                    manzanas_completadas: (terr.manzanas || []).map((m) => String(m.numero)),
                  },
                });
                await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                  state.meta = {
                    ...(state.meta || {}),
                    pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                  };
                });
                showToast(`Propuesta de ${terr.nombre} completado enviada para confirmación.`, 'success');
                await refreshAll();
                return;
              }
              markTerritorioCompletado(cong.id, terr.id, { fecha: todayIsoDate() });
              await refreshReferenceData(false);
              showToast(`${terr.nombre} marcado como completado.`, 'success');
              await refreshAll();
            },
          },
          icon('check', { size: 13 }),
          el('span', { text: requiresApproval ? 'Proponer completo' : 'Completar' })
        );

    return el(
      'article',
      { className: `reg-terr-row ${isDone ? 'is-completed' : ''}` },
      thumbNode,
      el(
        'div',
        { className: 'reg-terr-info' },
        el(
          'div',
          { className: 'reg-terr-title-row' },
          el('strong', { className: 'reg-terr-name', text: terr.nombre }),
          createBadge(stMeta.label, stMeta.badge),
          activeCongId === '__all__'
            ? el(
                'span',
                { className: 'reg-cong-tag' },
                el('span', { className: 'map-legend-dot', style: { background: cong.color } }),
                el('span', { text: cong.nombre })
              )
            : null
        ),
        terr.sector ? el('div', { className: 'reg-terr-sector', text: terr.sector }) : null,
        el(
          'div',
          { className: 'reg-terr-meta-line' },
          el(
            'span',
            { className: `reg-age-pill ${elapsed.tone}` },
            icon('calendar', { size: 12 }),
            el('span', {
              text: terr.fecha_ultimo_trabajo
                ? `Última visita: ${formatDate(terr.fecha_ultimo_trabajo)} · ${elapsed.label}`
                : elapsed.label,
            })
          ),
          roundsCount > 1
            ? el('span', { className: 'reg-rounds-tag', text: `${roundsCount} vueltas` })
            : null
        ),
        el(
          'div',
          { className: `reg-terr-mz-line ${hasPendingMzHighlight ? 'is-pending-alert' : ''}` },
          icon('grid', { size: 13 }),
          el('span', { text: mzSummary })
        ),
        terr.encargado || terr.encargado_usuario_id || terr.notas
          ? el(
              'div',
              { className: 'reg-terr-notes-line' },
              terr.encargado || terr.encargado_usuario_id
                ? el('span', { className: 'reg-note-item' }, renderUserChip({ usuarioId: terr.encargado_usuario_id, name: terr.encargado, size: 'xs' }))
                : null,
              terr.notas ? el('span', { className: 'reg-note-item' }, icon('tag', { size: 12 }), el('span', { text: terr.notas })) : null
            )
          : null
      ),
      el(
        'div',
        { className: 'reg-terr-actions' },
        quickActionBtn,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-xs',
            onClick: () => openTerritorioRegistryModal(cong.id, terr.id),
          },
          icon('edit', { size: 13 }),
          el('span', { text: 'Manzanas' })
        )
      )
    );
  }

  function renderList(items) {
    clearNode(listHost);
    clearNode(loadMoreHost);

    listCountHint.textContent =
      items.length === 1 ? '1 territorio mostrado' : `${items.length} territorios mostrados`;

    if (!items.length) {
      listHost.appendChild(
        renderEmptyState(
          'No hay territorios que coincidan con este filtro',
          'Prueba cambiar el filtro o limpiar el texto de búsqueda.'
        )
      );
      return;
    }

    const slice = items.slice(0, visibleLimit);
    appendBatch(listHost, slice.map(renderTerritoryRow));

    if (items.length > visibleLimit) {
      const rem = items.length - visibleLimit;
      loadMoreHost.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          text: `Mostrar más (quedan ${rem})`,
          onClick: () => {
            visibleLimit += PAGE_CHUNK;
            renderList(items);
          },
        })
      );
    }
  }

  function renderAll() {
    renderPendingBanner();
    renderCongSelectors();
    const { base, items } = getFilteredAndSortedEntries();
    renderSummaryAndFilters(base);
    renderList(items);
  }

  async function refreshAll() {
    await loadData();
    renderAll();
  }

  const debouncedSearch = debounce(() => {
    searchQuery = inSearch.value.trim();
    visibleLimit = PAGE_CHUNK;
    renderAll();
  }, 160);
  inSearch.addEventListener('input', debouncedSearch);

  selSort.addEventListener('change', () => {
    sortMode = selSort.value;
    visibleLimit = PAGE_CHUNK;
    renderAll();
  });

  const controlsCard = el(
    'section',
    { className: 'card' },
    el(
      'div',
      { className: 'card-body reg-controls-body' },
      el(
        'div',
        { className: 'reg-toolbar-row' },
        el('div', { className: 'search-input-wrap reg-search-wrap' }, icon('search', { size: 16 }), inSearch),
        selSort
      ),
      filterChipsHost,
      el('div', { className: 'reg-list-meta' }, listCountHint),
      listHost,
      loadMoreHost
    )
  );

  const pendingBannerHost = el('div', { style: { marginBottom: '10px' } });
  function renderPendingBanner() {
    clearNode(pendingBannerHost);
    const b = renderPendingProposalsBanner({ onResolved: refreshAll });
    if (b) pendingBannerHost.appendChild(b);
  }

  container.appendChild(pendingBannerHost);
  container.appendChild(congTabsBar);
  container.appendChild(congMobilePicker);
  container.appendChild(summaryHost);
  container.appendChild(controlsCard);

  renderAll();

  return () => {
    debouncedSearch.cancel();
  };
}
