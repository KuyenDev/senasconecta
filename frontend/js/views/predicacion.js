/**
 * Vista de Predicación (EnSeñas · Grupo Señas Osorno):
 * - Salidas programadas en tarjetas minimalistas (próxima salida destacada + otras salidas + historial).
 * - Vista enfocada del territorio asignado con mapa interactivo de manzanas, GPS en vivo,
 *   tarjeta oficial ampliable y ficha visual de cada manzana con acceso autorizado a personas sordas.
 * - Administración exclusiva para @KuyenDev: crear, editar, marcar realizada, cancelar y eliminar salidas,
 *   seleccionando siempre congregaciones y territorios reales ya cargados.
 */

import {
  formatEasyTimeLabel,
  getUiMode,
  renderVisualSceneSvg,
  renderVisualScheduleStrip,
  renderVisualStatusIcon,
} from '../accessibility.js';
import { apiFetch, refreshReferenceData, syncRemoteDataFromCloud } from '../api.js';
import { buildSalidaCalendarEvent, openAddToCalendarModal } from '../calendarExport.js';
import { isCloudBackendEnabled, submitProposal } from '../cloudApi.js';
import {
  buildCommChips,
  closeModal,
  createStatusChip,
  openModal,
  openPersonDetailModal,
  renderEmptyState,
  renderLoading,
  showToast,
} from '../components.js';
import {
  createSalida,
  deleteSalida,
  markTerritorioCompletado,
  normalizeText,
  reopenTerritorio,
  setItemImmediateNotify,
  setTerritorioManzanas,
  toggleTerritorioManzana,
  updateSalida,
} from '../dataStore.js';
import { getCurrentPositionResilient, watchLivePosition } from '../geolocation.js';
import { icon } from '../icons.js';
import { loadLeafletAssets } from '../leafletLoader.js';
import { createNotifyAssignedToggle } from '../notifications.js';
import { renderPendingProposalsBanner } from '../proposalsPanel.js';
import { state } from '../state.js';
import {
  canCurrentUserManagePredicacion,
  canCurrentUserManageTerritorios,
  createUserPicker,
  isCurrentUserCaptainOfSalida,
  renderUserChip,
} from '../userDirectory.js';
import { renderEventosSection } from './eventosPanel.js';
import { renderReunionesSection } from './reunionesPanel.js';
import {
  appendBatch,
  buildGoogleMapsUrl,
  clearNode,
  distancePointToPolygonMeters,
  el,
  formatDate,
  fullName,
  pointInPolygon,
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

const SALIDA_STATUS_META = {
  programada: { label: 'Programada', badgeClass: 'badge-info', iconName: 'calendar' },
  realizada: { label: 'Realizada', badgeClass: 'badge-success', iconName: 'checkCircle' },
  cancelada: { label: 'Cancelada', badgeClass: 'badge-neutral', iconName: 'clock' },
};

const WEEKDAYS_ES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

function parseIsoParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').slice(0, 10));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatOutingHeading(iso) {
  const d = parseIsoParts(iso);
  if (!d) return 'Predicación';
  return `Predicación — ${WEEKDAYS_ES[d.getDay()]}`;
}

function formatOutingDateLong(iso) {
  const d = parseIsoParts(iso);
  if (!d) return formatDate(iso);
  return `${d.getDate()} de ${MONTHS_ES[d.getMonth()]}`;
}

function formatOutingDayShort(iso) {
  const d = parseIsoParts(iso);
  if (!d) return formatDate(iso);
  return `${WEEKDAYS_ES[d.getDay()]} ${d.getDate()} ${MONTHS_ES[d.getMonth()].slice(0, 3)}`;
}

function nextWeekdayIso(targetDay) {
  const now = new Date();
  const day = now.getDay();
  const delta = (targetDay - day + 7) % 7;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, '0');
  const d = String(target.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nextSaturdayIso() {
  return nextWeekdayIso(6);
}

function hasVectorManzanas(terr) {
  return Array.isArray(terr?.manzanas) && terr.manzanas.some((m) => Array.isArray(m.coordenadas) && m.coordenadas.length >= 3);
}

function resolveCardImageSrc(terr) {
  return terr?.imagen_local || terr?.imagen_url || '';
}

function isPendingText(value) {
  return /^\s*(por definir|sin definir|pendiente|a confirmar|por confirmar)\s*$/i.test(String(value || ''));
}

function formatOutingPointLabel(salida) {
  const raw = String(salida.punto_encuentro || '').trim();
  if (salida.tipo === 'zoom_cartas') return raw || 'Zoom';
  if (!raw || isPendingText(raw)) return 'Punto de salida por definir';
  return raw;
}

function formatOutingTargetLabel(salida) {
  if (salida.tipo === 'zoom_cartas') {
    return 'Cartas / llamadas por Zoom';
  }
  if (salida.tipo === 'datos_sordos') {
    const count = (salida.personas_visitar || []).length;
    if (count > 0) {
      return `Lista de sordos (${count} persona${count > 1 ? 's' : ''} a visitar)`;
    }
    return 'Lista de sordos por definir';
  }
  return formatOutingTerritoryLabel(salida);
}

function formatOutingTerritoryLabel(salida) {
  if (salida.territorio) {
    return `${salida.territorio.nombre} — ${salida.congregacion_nombre}`;
  }
  if (salida.congregacion_nombre) {
    return `${salida.congregacion_nombre} — Territorio por definir`;
  }
  return 'Territorio por definir';
}

function buildMeetingMapsUrl(salida) {
  if (salida.punto_mapa_url) return salida.punto_mapa_url;
  if (salida.tipo === 'zoom_cartas') return '';
  if (typeof salida.punto_lat === 'number' && typeof salida.punto_lng === 'number') {
    return `https://www.google.com/maps/search/?api=1&query=${salida.punto_lat},${salida.punto_lng}`;
  }
  if (salida.punto_encuentro && !isPendingText(salida.punto_encuentro)) {
    const q = `${salida.punto_encuentro}, ${salida.congregacion_localidad || 'Osorno'}, Chile`;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  }
  return '';
}

function buildTerritoryMapsUrl(terr) {
  if (Array.isArray(terr?.centro) && terr.centro.length >= 2) {
    return `https://www.google.com/maps/search/?api=1&query=${terr.centro[0]},${terr.centro[1]}`;
  }
  return '';
}

function buildTerritoryWazeUrl(terr) {
  if (Array.isArray(terr?.centro) && terr.centro.length >= 2) {
    return `https://waze.com/ul?ll=${terr.centro[0]},${terr.centro[1]}&navigate=yes`;
  }
  return '';
}

function createOutingStatusChip(estado) {
  const meta = SALIDA_STATUS_META[estado] || SALIDA_STATUS_META.programada;
  return el(
    'span',
    { className: `status-chip ${meta.badgeClass}` },
    icon(meta.iconName, { size: 12 }),
    el('span', { text: meta.label })
  );
}

function latestUpdateIso(peopleList) {
  let latest = '';
  for (const p of peopleList || []) {
    const cand = String(p.fecha_actualizacion || p.fecha_ultima_visita || '').slice(0, 10);
    if (cand && cand > latest) latest = cand;
  }
  return latest;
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

export async function renderPredicacionView(container, { navigateTo } = {}) {
  const isAdmin = Boolean(state.auth?.isAdmin && !state.previewMode);
  const canManagePredicacion = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManagePredicacion()));
  const predicacionRequiresApproval = Boolean(!isAdmin && canManagePredicacion);
  const canManageTerritorios = Boolean(isAdmin || (isCloudBackendEnabled() && canCurrentUserManageTerritorios()));
  const canReportOutingTerritory = (salida) =>
    Boolean(!isAdmin && isCloudBackendEnabled() && salida?.territorio && (isCurrentUserCaptainOfSalida(salida) || canManageTerritorios));
  const canProposeMarkOutingDone = (salida) =>
    Boolean(
      !isAdmin &&
        isCloudBackendEnabled() &&
        salida?.estado === 'programada' &&
        (isCurrentUserCaptainOfSalida(salida) || canManagePredicacion)
    );
  const canEditOutingGroupPhoto = (salida) =>
    Boolean(
      !state.previewMode &&
        (isAdmin || (isCloudBackendEnabled() && isCurrentUserCaptainOfSalida(salida)))
    );

  function compressOutingPhotoFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !String(file.type || '').startsWith('image/')) {
        reject(new Error('Selecciona una imagen válida (JPG, PNG o WebP).'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('No se pudo procesar la foto seleccionada.'));
        img.onload = () => {
          const maxDim = 960;
          let w = img.naturalWidth || img.width || 960;
          let h = img.naturalHeight || img.height || 720;
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.max(1, Math.round((h * maxDim) / w));
              w = maxDim;
            } else {
              w = Math.max(1, Math.round((w * maxDim) / h));
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Tu navegador no permite optimizar la imagen.'));
            return;
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);

          let quality = 0.78;
          let dataUrl = canvas.toDataURL('image/jpeg', quality);
          while (dataUrl.length > 420000 && quality > 0.42) {
            quality -= 0.08;
            dataUrl = canvas.toDataURL('image/jpeg', quality);
          }
          if (dataUrl.length > 460000) {
            reject(new Error('La foto sigue siendo demasiado pesada. Intenta con otra imagen.'));
            return;
          }
          resolve(dataUrl);
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  function createOutingPhotoField(initialData = '') {
    let currentData = String(initialData || '').trim();
    let changed = false;

    const previewWrap = el('div', { className: 'outing-photo-picker-preview hidden' });
    const statusHint = el('p', {
      className: 'field-hint',
      style: { margin: 0 },
      text: currentData ? 'Foto del grupo cargada.' : 'Opcional: sube o toma una foto recuerdo del grupo.',
    });
    const fileInput = el('input', {
      type: 'file',
      accept: 'image/*',
      className: 'hidden',
    });
    const btnPick = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-outline btn-xs',
        onClick: () => fileInput.click(),
      },
      icon('camera', { size: 14 }),
      el('span', { text: currentData ? 'Cambiar foto' : 'Elegir / tomar foto' })
    );
    const btnRemove = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-ghost btn-xs hidden',
        text: 'Quitar foto',
        onClick: () => {
          currentData = '';
          changed = true;
          fileInput.value = '';
          syncUi();
        },
      }
    );

    function syncUi() {
      clearNode(previewWrap);
      if (currentData) {
        previewWrap.classList.remove('hidden');
        previewWrap.appendChild(
          el('img', {
            src: currentData,
            alt: 'Vista previa foto del grupo',
            className: 'outing-group-photo-full',
            draggable: 'false',
          })
        );
        btnRemove.classList.remove('hidden');
        btnPick.lastChild.textContent = 'Cambiar foto';
        statusHint.textContent = 'Foto lista (optimizada automáticamente para carga rápida).';
      } else {
        previewWrap.classList.add('hidden');
        btnRemove.classList.add('hidden');
        btnPick.lastChild.textContent = 'Elegir / tomar foto';
        statusHint.textContent = 'Opcional: sube o toma una foto recuerdo del grupo.';
      }
    }

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      btnPick.disabled = true;
      statusHint.textContent = 'Optimizando foto…';
      try {
        currentData = await compressOutingPhotoFile(file);
        changed = true;
        syncUi();
      } catch (err) {
        statusHint.textContent = err?.message || 'No se pudo cargar la foto.';
      } finally {
        btnPick.disabled = false;
      }
    });

    syncUi();

    const node = el(
      'div',
      { className: 'outing-photo-picker' },
      fileInput,
      previewWrap,
      el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } }, btnPick, btnRemove),
      statusHint
    );

    return {
      node,
      getValue: () => currentData,
      hasChanged: () => changed,
    };
  }

  function openOutingPhotoLightbox(salida) {
    if (!salida?.foto_grupo_data) return;
    openModal({
      title: `Foto del grupo · ${formatOutingDateLong(salida.fecha)}`,
      size: 'lg',
      body: el(
        'div',
        { style: { display: 'grid', gap: '10px' } },
        el('img', {
          src: salida.foto_grupo_data,
          alt: `Foto del grupo — ${formatOutingHeading(salida.fecha)}`,
          className: 'outing-group-photo-lightbox',
          draggable: 'false',
        }),
        el('p', {
          className: 'field-hint',
          style: { margin: 0, textAlign: 'center' },
          text: [
            `${formatOutingHeading(salida.fecha)} · ${formatOutingDateLong(salida.fecha)} (${salida.hora})`,
            salida.punto_encuentro,
            salida.encargado ? `Capitán: ${salida.encargado}` : '',
          ]
            .filter(Boolean)
            .join(' · '),
        })
      ),
      footer: [
        canEditOutingGroupPhoto(salida)
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-outline btn-sm',
                onClick: () => {
                  closeModal();
                  openOutingPhotoModal(salida);
                },
              },
              icon('camera', { size: 14 }),
              el('span', { text: 'Cambiar / quitar foto' })
            )
          : null,
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
      ],
    });
  }

  function openOutingPhotoModal(salida) {
    if (!salida) return;
    const requiresPhotoApproval = Boolean(!isAdmin);
    const photoField = createOutingPhotoField(salida.foto_grupo_data || '');
    const errBox = el('div', { className: 'alert alert-error hidden' });

    const btnSave = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          errBox.classList.add('hidden');
          const nextPhoto = photoField.getValue();
          if (!photoField.hasChanged()) {
            closeModal();
            return;
          }
          btnSave.disabled = true;
          try {
            if (requiresPhotoApproval) {
              await submitProposal({
                tipo: 'salida_editar',
                payload: {
                  salida_id: salida.id,
                  solo_foto: true,
                  salida: { foto_grupo_data: nextPhoto },
                  foto_grupo_data: nextPhoto,
                },
              });
              await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                state.meta = {
                  ...(state.meta || {}),
                  pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                };
              });
              showToast('Foto enviada. Aparecerá en la salida cuando el administrador la confirme.', 'success');
            } else {
              updateSalida(salida.id, { foto_grupo_data: nextPhoto });
              await refreshReferenceData(false);
              showToast(nextPhoto ? 'Foto del grupo guardada.' : 'Foto del grupo quitada.', 'success');
            }
            closeModal();
            await refreshAndRender();
          } catch (err) {
            errBox.textContent = err?.message || 'No se pudo guardar la foto.';
            errBox.classList.remove('hidden');
            btnSave.disabled = false;
          }
        },
      },
      icon('camera', { size: 15 }),
      el('span', { text: requiresPhotoApproval ? 'Enviar foto para confirmación' : 'Guardar foto' })
    );

    openModal({
      title: `Foto del grupo · ${formatOutingDateLong(salida.fecha)}`,
      size: 'sm',
      body: el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        requiresPhotoApproval
          ? el('div', {
              className: 'alert alert-info',
              style: { margin: 0 },
              text: 'La foto quedará publicada en esta salida apenas el administrador la confirme.',
            })
          : null,
        errBox,
        photoField.node
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ],
    });
  }
  const preset = state.predicacionPreset || null;
  state.predicacionPreset = null;

  clearNode(container);
  container.appendChild(renderLoading('Cargando programas…'));

  let salidasData = { items: [], programadas: [], historial: [], proxima: null };
  let reunionesData = { items: [], programadas: [], historial: [], proxima: null };
  let eventosData = { items: [], programados: [], historial: [], proximo: null };
  let congregaciones = null;
  let allPersonas = null;

  async function loadSalidasOnly() {
    const [salRes, reuRes, evtRes] = await Promise.all([
      apiFetch('/api/salidas'),
      apiFetch('/api/reuniones').catch(() => ({ items: [], programadas: [], historial: [], proxima: null })),
      apiFetch('/api/eventos').catch(() => ({ items: [], programados: [], historial: [], proximo: null })),
    ]);
    salidasData = salRes || { items: [], programadas: [], historial: [], proxima: null };
    reunionesData = reuRes || { items: [], programadas: [], historial: [], proxima: null };
    eventosData = evtRes || { items: [], programados: [], historial: [], proximo: null };
  }

  async function ensureCongregacionesLoaded(force = false) {
    if (congregaciones && !force) return congregaciones;
    const congRes = await apiFetch('/api/congregaciones');
    congregaciones = congRes.items || [];
    return congregaciones;
  }

  async function ensurePersonasLoaded(force = false) {
    if (allPersonas && !force) return allPersonas;
    const res = await apiFetch('/api/personas?page=1&limit=1000&sort=nombre&order=asc');
    allPersonas = res.items || [];
    return allPersonas;
  }

  try {
    await loadSalidasOnly();
  } catch (err) {
    clearNode(container);
    container.appendChild(el('div', { className: 'alert alert-error', text: err.message }));
    return;
  }

  let activeSection =
    preset?.section === 'reuniones'
      ? 'reuniones'
      : preset?.section === 'eventos'
        ? 'eventos'
        : 'predicacion'; // 'predicacion' | 'reuniones' | 'eventos'
  let activeTab = 'proximas'; // 'proximas' | 'historial'
  let activeReunionesTab = 'proximas'; // 'proximas' | 'historial'
  let activeEventosTab = 'proximos'; // 'proximos' | 'historial'
  let activeTerritorySalidaId = preset?.salidaId || null;
  let activeManzanaNum = null;
  let showDeafList = false;

  // Referencias del mapa de territorio (limpiadas al salir o volver)
  let territoryMap = null;
  let territoryPolyLayer = null;
  let territoryMzLayer = null;
  let territoryGpsLayer = null;
  let territoryExpanded = false;
  let userLocation = null;
  let territoryGpsWatch = null;

  function stopTerritoryGpsWatch() {
    territoryGpsWatch?.stop?.();
    territoryGpsWatch = null;
  }

  function destroyTerritoryMap() {
    stopTerritoryGpsWatch();
    document.removeEventListener('keydown', handleTerritoryEscape);
    document.body?.classList?.remove('map-expanded-open');
    territoryExpanded = false;
    if (territoryMap) {
      try {
        territoryMap.remove();
      } catch {
        // Ignorar
      }
      territoryMap = null;
      territoryPolyLayer = null;
      territoryMzLayer = null;
      territoryGpsLayer = null;
    }
  }

  function isAnyModalOpen() {
    const root = document.getElementById('modal-root');
    return Boolean(root && !root.classList.contains('hidden'));
  }

  let territoryMapCardRef = null;
  let territoryExpandLabelRef = null;
  let territoryExpandBtnRef = null;

  function handleTerritoryEscape(ev) {
    if (!territoryMapCardRef?.isConnected) {
      document.removeEventListener('keydown', handleTerritoryEscape);
      document.body?.classList?.remove('map-expanded-open');
      return;
    }
    if (ev.key === 'Escape' && territoryExpanded && !isAnyModalOpen()) {
      ev.preventDefault?.();
      setTerritoryMapExpanded(false);
    }
  }

  function setTerritoryMapExpanded(next) {
    territoryExpanded = Boolean(next);
    territoryMapCardRef?.classList?.toggle('map-card-expanded', territoryExpanded);
    document.body?.classList?.toggle('map-expanded-open', territoryExpanded);
    if (territoryExpandLabelRef) {
      territoryExpandLabelRef.textContent = territoryExpanded ? 'Contraer' : 'Ampliar';
    }
    if (territoryExpandBtnRef) {
      territoryExpandBtnRef.classList.toggle('btn-primary', territoryExpanded);
      territoryExpandBtnRef.classList.toggle('btn-outline', !territoryExpanded);
    }
    if (territoryExpanded) {
      document.addEventListener('keydown', handleTerritoryEscape);
    } else {
      document.removeEventListener('keydown', handleTerritoryEscape);
    }
    if (territoryMap) {
      setTimeout(() => territoryMap?.invalidateSize({ pan: false }), 80);
      setTimeout(() => territoryMap?.invalidateSize({ pan: false }), 220);
    }
  }

  async function refreshAndRender() {
    congregaciones = null;
    await loadSalidasOnly();
    renderCurrentScreen();
  }

  // ==========================================================================
  // Modales: Imagen tarjeta completa, Detalle de Salida y Formulario Admin
  // ==========================================================================

  function openFullscreenCard(salida) {
    const terr = salida.territorio;
    const src = resolveCardImageSrc(terr);
    if (!src) return;
    openModal({
      title: `${terr.nombre} — ${salida.congregacion_nombre}`,
      size: 'lg',
      body: el(
        'div',
        { style: { textAlign: 'center' } },
        el('img', {
          src,
          alt: `Tarjeta oficial ${terr.nombre}`,
          className: 'territory-card-full-img',
          draggable: 'false',
        })
      ),
      footer: [
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal }),
      ],
    });
  }

  async function confirmAndDeleteSalida(salida) {
    if (!salida?.id) return;
    const { openConfirmModal } = await loadAdminModals();
    openConfirmModal({
      title: predicacionRequiresApproval ? 'Proponer eliminar salida' : 'Eliminar salida',
      message: predicacionRequiresApproval
        ? `¿Enviar solicitud al administrador para eliminar la salida del ${formatOutingDayShort(salida.fecha)} (${salida.punto_encuentro || 'sin punto'})?`
        : `¿Seguro que deseas eliminar la salida del ${formatOutingDayShort(salida.fecha)} (${salida.punto_encuentro || 'sin punto'})? Esta acción la quitará de la programación.`,
      confirmLabel: predicacionRequiresApproval ? 'Enviar solicitud' : 'Sí, eliminar',
      danger: true,
      onConfirm: async () => {
        if (predicacionRequiresApproval) {
          await submitProposal({ tipo: 'salida_eliminar', payload: { salida_id: salida.id } });
          await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
            state.meta = {
              ...(state.meta || {}),
              pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
            };
          });
          showToast('Solicitud de eliminación enviada para confirmación.', 'success');
        } else {
          deleteSalida(salida.id);
          await refreshReferenceData(false);
          if (activeTerritorySalidaId === salida.id) activeTerritorySalidaId = null;
          showToast('Salida eliminada.', 'info');
        }
        await refreshAndRender();
      },
    });
  }

  function openSalidaDetailModal(salida) {
    const isDatosSordos = salida.tipo === 'datos_sordos';
    const isZoomCartas = salida.tipo === 'zoom_cartas';
    const terr = isDatosSordos || isZoomCartas ? null : salida.territorio;
    const personasVisitar = isDatosSordos ? (salida.personas_visitar || []) : [];
    const meetingUrl = buildMeetingMapsUrl(salida);
    const deafCount = terr?.personas_dentro?.length || 0;
    const mzTotal = terr?.manzanas?.length || 0;
    const mzDone = (terr?.manzanas || []).filter((m) => m.completada).length;

    const visitListSection = isDatosSordos
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', {
            className: 'form-section-title',
            text: personasVisitar.length
              ? `Personas sordas a visitar (${personasVisitar.length})`
              : 'Lista de sordos a visitar',
          }),
          personasVisitar.length
            ? el(
                'ul',
                { className: 'activity-list' },
                personasVisitar.map((p) => {
                  const pMapsUrl = buildGoogleMapsUrl(p);
                  const commChips = buildCommChips(p, state.categorias, { compact: true, hideEmpty: true });
                  return el(
                    'li',
                    { className: 'activity-item' },
                    el(
                      'div',
                      { style: { minWidth: 0 } },
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'activity-title',
                          style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' },
                          onClick: () => openPersonDetailModal(p.id, refreshAndRender),
                        },
                        fullName(p)
                      ),
                      el('div', {
                        className: 'activity-meta',
                        text: [p.direccion, p.sector, p.localidad_nombre].filter(Boolean).join(' · ') || 'Sin dirección registrada',
                      }),
                      commChips.length ? el('div', { className: 'person-comm-chips', style: { marginTop: '4px' } }, commChips) : null
                    ),
                    el(
                      'div',
                      { className: 'row-actions' },
                      pMapsUrl
                        ? el(
                            'a',
                            {
                              href: pMapsUrl,
                              target: '_blank',
                              rel: 'noopener noreferrer',
                              className: 'icon-action-btn',
                              title: `Cómo llegar a ${fullName(p)}`,
                              ariaLabel: `Cómo llegar a ${fullName(p)}`,
                            },
                            icon('navigation', { size: 14 })
                          )
                        : null,
                      el('button', {
                        type: 'button',
                        className: 'btn btn-outline btn-xs',
                        text: 'Ver ficha',
                        onClick: () => openPersonDetailModal(p.id, refreshAndRender),
                      })
                    )
                  );
                })
              )
            : el('p', {
                className: 'field-hint',
                style: { margin: 0 },
                text: isAdmin
                  ? 'Aún no se han seleccionado personas sordas para esta salida. Usa "Editar" para armar la lista.'
                  : 'La lista de personas sordas a visitar todavía está por definir.',
              })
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
          el('div', { className: 'detail-name', text: formatOutingHeading(salida.fecha) }),
          el(
            'div',
            { className: 'detail-subline' },
            el('span', { text: `${formatOutingDateLong(salida.fecha)} · ${salida.hora}` }),
            createOutingStatusChip(salida.estado)
          )
        ),
        meetingUrl
          ? el(
              'a',
              {
                href: meetingUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'btn btn-secondary btn-xs',
              },
              icon(isZoomCartas ? 'video' : 'navigation', { size: 13 }),
              el('span', { text: isZoomCartas ? 'Abrir Zoom' : 'Cómo llegar' })
            )
          : null
      ),
      el(
        'div',
        { className: 'detail-kv-grid' },
        el('div', {}, el('span', { className: 'detail-label', text: 'Modalidad' }), el('span', { className: 'detail-val', text: isZoomCartas ? 'Cartas / llamadas por Zoom' : isDatosSordos ? 'Datos sordos (lista de visitas)' : 'Censo en auto (territorio)' })),
        el('div', {}, el('span', { className: 'detail-label', text: isZoomCartas ? 'Conexión' : 'Punto de salida' }), el('span', { className: 'detail-val', text: salida.punto_encuentro || (isZoomCartas ? 'Zoom' : 'Por definir') })),
        isZoomCartas
          ? el('div', {}, el('span', { className: 'detail-label', text: 'Actividad' }), el('span', { className: 'detail-val', text: 'Cartas y llamadas por Zoom' }))
          : !isDatosSordos
            ? el('div', {}, el('span', { className: 'detail-label', text: 'Territorio asignado' }), el('span', { className: 'detail-val', text: formatOutingTerritoryLabel(salida) }))
            : el('div', {}, el('span', { className: 'detail-label', text: 'Personas a visitar' }), el('span', { className: 'detail-val', text: personasVisitar.length ? `${personasVisitar.length} seleccionada(s)` : 'Por definir' })),
        terr?.sector ? el('div', {}, el('span', { className: 'detail-label', text: 'Sector' }), el('span', { className: 'detail-val', text: terr.sector })) : null,
        terr
          ? el('div', {}, el('span', { className: 'detail-label', text: 'Personas sordas en el sector' }), el('span', { className: 'detail-val', text: deafCount ? `${deafCount} registrada(s)` : 'Sin registros en este territorio' }))
          : null,
        mzTotal > 0 ? el('div', {}, el('span', { className: 'detail-label', text: 'Manzanas' }), el('span', { className: 'detail-val', text: `${mzDone} de ${mzTotal} revisadas` })) : null,
        terr
          ? el(
              'div',
              {},
              el('span', { className: 'detail-label', text: 'Estado del territorio' }),
              el('span', {
                className: 'detail-val',
                text:
                  terr.estado === 'completado'
                    ? `Completado${terr.fecha_ultimo_trabajo ? ` (${formatDate(terr.fecha_ultimo_trabajo)})` : ''}`
                    : terr.estado === 'en_progreso'
                      ? `En progreso (${mzDone}/${mzTotal} mz)`
                      : 'Pendiente',
              })
            )
          : null,
        salida.encargado || salida.encargado_usuario_id
          ? el(
              'div',
              {},
              el('span', { className: 'detail-label', text: 'Encargado' }),
              el(
                'span',
                { className: 'detail-val' },
                renderUserChip({ usuarioId: salida.encargado_usuario_id, name: salida.encargado, size: 'md' })
              )
            )
          : null
      ),
      visitListSection,
      salida.foto_grupo_data || canEditOutingGroupPhoto(salida)
        ? el(
            'div',
            { className: 'form-section' },
            el(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: salida.foto_grupo_data ? '8px' : '4px' } },
              el(
                'h3',
                { className: 'form-section-title', style: { margin: 0, display: 'flex', alignItems: 'center', gap: '7px' } },
                icon('camera', { size: 15 }),
                el('span', { text: 'Foto del grupo' })
              ),
              canEditOutingGroupPhoto(salida)
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-outline btn-xs',
                      onClick: () => {
                        closeModal();
                        openOutingPhotoModal(salida);
                      },
                    },
                    icon('camera', { size: 13 }),
                    el('span', { text: salida.foto_grupo_data ? 'Cambiar foto' : 'Subir foto' })
                  )
                : null
            ),
            salida.foto_grupo_data
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'outing-group-photo-btn',
                    title: 'Tocar para ampliar foto',
                    onClick: () => openOutingPhotoLightbox(salida),
                  },
                  el('img', {
                    src: salida.foto_grupo_data,
                    alt: `Foto del grupo — ${formatOutingDateLong(salida.fecha)}`,
                    className: 'outing-group-photo-full',
                    draggable: 'false',
                  })
                )
              : el('p', {
                  className: 'field-hint',
                  style: { margin: 0 },
                  text: 'Aún no se ha subido foto recuerdo de esta salida. Puedes subirla en cualquier momento.',
                })
          )
        : null,
      salida.notas
        ? el(
            'div',
            { className: 'detail-note-callout' },
            el('span', { className: 'detail-label', text: 'Notas' }),
            el('span', { text: salida.notas })
          )
        : null
    );

    const footer = [];
    if (canManagePredicacion) {
      footer.push(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          style: { marginRight: 'auto' },
          text: predicacionRequiresApproval ? 'Proponer eliminar' : 'Eliminar',
          onClick: () => confirmAndDeleteSalida(salida),
        })
      );
      if (salida.estado === 'programada') {
        footer.push(
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            text: 'Cancelar salida',
            onClick: async () => {
              const { openConfirmModal } = await loadAdminModals();
              openConfirmModal({
                title: predicacionRequiresApproval ? 'Proponer cancelar salida' : 'Cancelar salida programada',
                message: predicacionRequiresApproval
                  ? `¿Enviar propuesta al administrador para marcar la salida del ${formatOutingDayShort(salida.fecha)} como cancelada?`
                  : `¿Marcar la salida del ${formatOutingDayShort(salida.fecha)} como cancelada?`,
                confirmLabel: predicacionRequiresApproval ? 'Enviar propuesta' : 'Marcar cancelada',
                danger: true,
                onConfirm: async () => {
                  if (predicacionRequiresApproval) {
                    await submitProposal({
                      tipo: 'salida_editar',
                      payload: { salida_id: salida.id, salida: { ...salida, estado: 'cancelada' } },
                    });
                    await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
                      state.meta = {
                        ...(state.meta || {}),
                        pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
                      };
                    });
                    showToast('Propuesta de cancelación enviada para confirmación.', 'success');
                  } else {
                    updateSalida(salida.id, { estado: 'cancelada' });
                    await refreshReferenceData(false);
                    showToast('Salida marcada como cancelada.', 'info');
                  }
                  await refreshAndRender();
                },
              });
            },
          }),
          isAdmin
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  onClick: async () => {
                    if (terr && terr.estado !== 'completado') {
                      openModal({
                        title: 'Finalizar salida de predicación',
                        size: 'sm',
                        body: el(
                          'div',
                          { style: { display: 'grid', gap: '10px' } },
                          el('p', {
                            style: { margin: 0 },
                            text: `¿También se completó ${terr.nombre} (${salida.congregacion_nombre}) en esta salida?`,
                          }),
                          el('p', {
                            className: 'field-hint',
                            style: { margin: 0 },
                            text: 'Si quedaron manzanas pendientes, marca solo la salida y podrás ajustar las manzanas después en Control de territorios.',
                          })
                        ),
                        footer: [
                          el('button', {
                            type: 'button',
                            className: 'btn btn-outline btn-sm',
                            text: 'Solo la salida',
                            onClick: async () => {
                              updateSalida(salida.id, { estado: 'realizada' });
                              await refreshReferenceData(false);
                              closeModal();
                              showToast('Salida marcada como realizada.', 'success');
                              await refreshAndRender();
                            },
                          }),
                          el(
                            'button',
                            {
                              type: 'button',
                              className: 'btn btn-primary btn-sm',
                              onClick: async () => {
                                updateSalida(salida.id, { estado: 'realizada' });
                                markTerritorioCompletado(salida.congregacion_id, terr.id, {
                                  fecha: salida.fecha || todayIsoDate(),
                                  encargado: salida.encargado || undefined,
                                  encargado_usuario_id: salida.encargado_usuario_id || null,
                                });
                                await refreshReferenceData(false);
                                closeModal();
                                showToast(`Salida realizada y ${terr.nombre} marcado como completado.`, 'success');
                                await refreshAndRender();
                              },
                            },
                            icon('checkCircle', { size: 14 }),
                            el('span', { text: 'Salida y territorio completado' })
                          ),
                        ],
                      });
                      return;
                    }
                    updateSalida(salida.id, { estado: 'realizada' });
                    await refreshReferenceData(false);
                    closeModal();
                    showToast('Salida marcada como realizada.', 'success');
                    await refreshAndRender();
                  },
                },
                icon('checkCircle', { size: 14 }),
                el('span', { text: 'Realizada' })
              )
            : null
        );
      }
      if (isAdmin && terr && terr.estado !== 'completado') {
        footer.push(
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: async () => {
                markTerritorioCompletado(salida.congregacion_id, terr.id, {
                  fecha: salida.fecha || todayIsoDate(),
                  encargado: salida.encargado || undefined,
                  encargado_usuario_id: salida.encargado_usuario_id || null,
                });
                await refreshReferenceData(false);
                closeModal();
                showToast(`${terr.nombre} marcado como completado en el registro.`, 'success');
                await refreshAndRender();
              },
            },
            icon('check', { size: 14 }),
            el('span', { text: 'Completar territorio' })
          )
        );
      }
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => openSalidaFormModal(salida),
          },
          icon('edit', { size: 14 }),
          el('span', { text: 'Editar' })
        )
      );
    }

    if (canEditOutingGroupPhoto(salida) && !salida.foto_grupo_data) {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => {
              closeModal();
              openOutingPhotoModal(salida);
            },
          },
          icon('camera', { size: 14 }),
          el('span', { text: 'Agregar foto' })
        )
      );
    }

    const isCaptainReporter = canReportOutingTerritory(salida);
    if (isCaptainReporter) {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => {
              closeModal();
              openCaptainTerritoryReportModal(salida);
            },
          },
          icon('checkCircle', { size: 14 }),
          el('span', { text: 'Reportar territorio' })
        )
      );
    } else if (canProposeMarkOutingDone(salida)) {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => {
              closeModal();
              openCaptainMarkOutingDoneModal(salida);
            },
          },
          icon('checkCircle', { size: 14 }),
          el('span', { text: 'Marcar realizada' })
        )
      );
    }

    if (salida.estado !== 'cancelada') {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            title: 'Añadir esta salida a tu calendario',
            onClick: () => openAddToCalendarModal(buildSalidaCalendarEvent(salida)),
          },
          icon('calendarPlus', { size: 14 }),
          el('span', { text: 'Calendario' })
        )
      );
    }

    if (terr) {
      footer.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: () => {
              closeModal();
              openTerritoryFocus(salida.id);
            },
          },
          icon('map', { size: 14 }),
          el('span', { text: 'Ver territorio' })
        )
      );
    } else {
      footer.push(
        el('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Cerrar', onClick: closeModal })
      );
    }

    openModal({
      title: 'Detalle de salida',
      body,
      footer,
    });
  }

  function openCaptainMarkOutingDoneModal(salida) {
    if (!salida) return;
    const isZoom = salida.tipo === 'zoom_cartas';
    const isDatos = salida.tipo === 'datos_sordos';
    const modeText = isZoom ? 'Cartas / llamadas por Zoom' : isDatos ? 'Datos sordos' : 'Censo en auto';

    const notesInput = el('textarea', {
      className: 'input',
      rows: 3,
      maxlength: 500,
      placeholder: isZoom
        ? 'Opcional: resumen breve (ej. se escribieron cartas y se hicieron llamadas)…'
        : 'Opcional: personas visitadas u observaciones de la salida…',
    });
    const photoField = createOutingPhotoField(salida.foto_grupo_data || '');
    const errBox = el('div', { className: 'alert alert-error hidden' });

    const body = el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      el('div', {
        className: 'alert alert-info',
        text: 'Tu aviso quedará pendiente hasta que el administrador lo confirme.',
      }),
      el(
        'div',
        { className: 'detail-kv-grid' },
        el(
          'div',
          { className: 'detail-kv' },
          el('span', { className: 'detail-label', text: 'Salida' }),
          el('strong', { text: `${formatOutingDayTitle(salida.fecha)} · ${salida.hora}` })
        ),
        el(
          'div',
          { className: 'detail-kv' },
          el('span', { className: 'detail-label', text: 'Modalidad' }),
          el('strong', { text: modeText })
        )
      ),
      errBox,
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label', text: 'Foto del grupo (opcional)' }),
        photoField.node
      ),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label', text: 'Observación de cierre (opcional)' }),
        notesInput
      )
    );

    const btnSubmit = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          errBox.classList.add('hidden');
          btnSubmit.disabled = true;
          try {
            const payload = {
              salida_id: salida.id,
              salida: {
                estado: 'realizada',
                ...(photoField.hasChanged() ? { foto_grupo_data: photoField.getValue() } : {}),
              },
              notas_reporte: notesInput.value.trim(),
            };
            await submitProposal({
              tipo: 'salida_editar',
              payload,
            });
            await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
              state.meta = {
                ...(state.meta || {}),
                pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
              };
            });
            closeModal();
            showToast('Reporte enviado. Se marcará como realizada cuando el administrador lo confirme.', 'success');
            await refreshAndRender();
          } catch (err) {
            errBox.textContent = err?.message || 'No se pudo enviar el reporte.';
            errBox.classList.remove('hidden');
          } finally {
            btnSubmit.disabled = false;
          }
        },
      },
      icon('checkCircle', { size: 15 }),
      el('span', { text: 'Enviar como realizada' })
    );

    openModal({
      title: 'Marcar salida como realizada',
      size: 'sm',
      body,
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnSubmit,
      ],
    });
  }

  function openCaptainTerritoryReportModal(salida) {
    const terr = salida?.territorio;
    if (!terr) return;
    const manzanas = Array.isArray(terr.manzanas) ? terr.manzanas : [];
    const allNums = manzanas.map((m) => String(m.numero));
    const initialDone = manzanas.filter((m) => m.completada).map((m) => String(m.numero));
    const hasPartialInit = allNums.length > 0 && initialDone.length > 0 && initialDone.length < allNums.length;

    let reportMode = hasPartialInit ? 'en_progreso' : 'completado';
    const doneSet = new Set(hasPartialInit ? initialDone : allNums);
    const capPhotoField = createOutingPhotoField(salida.foto_grupo_data || '');

    const btnModeDone = el(
      'button',
      { type: 'button', className: 'segment-btn' },
      icon('checkCircle', { size: 14 }),
      el('span', { text: 'Territorio finalizado' })
    );
    const btnModePartial = el(
      'button',
      { type: 'button', className: 'segment-btn' },
      icon('clock', { size: 14 }),
      el('span', { text: 'Faltaron manzanas' })
    );

    const mzChipsHost = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
    const mzSummaryEl = el('div', { className: 'field-hint', style: { margin: 0 } });
    const mzHelperHint = el('p', {
      className: 'field-hint',
      style: { margin: 0 },
      text: 'Toca las manzanas realizadas (verde) o desmarca las que faltaron por recorrer.',
    });

    const inFecha = el('input', {
      id: 'cap-rep-fecha',
      type: 'date',
      className: 'input',
      value: salida.fecha || todayIsoDate(),
    });
    const cbSalida = el('input', {
      type: 'checkbox',
      checked: salida.estado === 'programada',
    });
    const inNotas = el('textarea', {
      id: 'cap-rep-notas',
      className: 'textarea',
      rows: 3,
      placeholder: allNums.length
        ? 'Opcional: detalles útiles sobre las manzanas que faltaron o alguna observación.'
        : 'Si faltaron manzanas o calles, detállalas aquí para el registro.',
    });
    const errBox = el('div', { className: 'alert alert-error hidden' });

    function syncReportUi() {
      btnModeDone.classList.toggle('is-active', reportMode === 'completado');
      btnModePartial.classList.toggle('is-active', reportMode === 'en_progreso');

      if (allNums.length) {
        clearNode(mzChipsHost);
        for (const num of allNums) {
          const isDone = doneSet.has(num);
          mzChipsHost.appendChild(
            el(
              'button',
              {
                type: 'button',
                className: `btn btn-xs ${isDone ? 'btn-secondary' : 'btn-outline'}`,
                style: isDone
                  ? { borderColor: 'var(--color-accent-green, #4e8d70)', fontWeight: 600 }
                  : { opacity: 0.78 },
                onClick: () => {
                  if (doneSet.has(num)) {
                    doneSet.delete(num);
                  } else {
                    doneSet.add(num);
                  }
                  reportMode = doneSet.size === allNums.length ? 'completado' : 'en_progreso';
                  syncReportUi();
                },
              },
              icon(isDone ? 'check' : 'clock', { size: 12 }),
              el('span', { text: `Mz ${num}` })
            )
          );
        }
        const pending = allNums.filter((n) => !doneSet.has(n));
        if (!pending.length && reportMode === 'completado') {
          mzSummaryEl.textContent = `Todas las manzanas completadas (${allNums.length}/${allNums.length}).`;
        } else if (!pending.length && reportMode === 'en_progreso') {
          mzSummaryEl.textContent = 'Todas están marcadas como hechas. Toca las manzanas que faltaron para desmarcarlas.';
        } else {
          mzSummaryEl.textContent = `Hechas: ${doneSet.size}/${allNums.length} · Faltaron (${pending.length}): ${pending.map((n) => `Mz ${n}`).join(', ')}`;
        }
      }
    }

    btnModeDone.addEventListener('click', () => {
      reportMode = 'completado';
      allNums.forEach((n) => doneSet.add(n));
      syncReportUi();
    });
    btnModePartial.addEventListener('click', () => {
      reportMode = 'en_progreso';
      syncReportUi();
    });
    syncReportUi();

    const body = el(
      'div',
      { style: { display: 'grid', gap: '14px' } },
      el(
        'div',
        { className: 'detail-note-callout', style: { margin: 0 } },
        el('strong', { text: `${terr.nombre} — ${salida.congregacion_nombre}` }),
        el('span', {
          className: 'field-hint',
          style: { margin: 0 },
          text: `Salida del ${formatOutingDayShort(salida.fecha)} · ${salida.hora || ''}`.trim(),
        })
      ),
      el(
        'div',
        { className: 'form-group' },
        el('label', { className: 'label', text: '¿Cómo quedó este territorio?' }),
        el('div', { className: 'segment-control', style: { width: '100%' } }, btnModeDone, btnModePartial)
      ),
      allNums.length
        ? el(
            'div',
            { className: 'form-group', style: { gap: '8px' } },
            el(
              'div',
              { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              el('label', { className: 'label', style: { margin: 0 }, text: `Manzanas (${allNums.length})` }),
              el(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Marcar todas',
                  onClick: () => {
                    allNums.forEach((n) => doneSet.add(n));
                    reportMode = 'completado';
                    syncReportUi();
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  text: 'Limpiar',
                  onClick: () => {
                    doneSet.clear();
                    reportMode = 'en_progreso';
                    syncReportUi();
                  },
                })
              )
            ),
            mzHelperHint,
            mzChipsHost,
            mzSummaryEl
          )
        : null,
      el(
        'div',
        { className: 'form-grid' },
        el('div', { className: 'form-group' }, el('label', { className: 'label', htmlFor: 'cap-rep-fecha', text: 'Fecha de trabajo' }), inFecha),
        el(
          'label',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', alignSelf: 'end', paddingBottom: '8px' } },
          cbSalida,
          el('span', { style: { fontSize: '0.86rem' }, text: 'Marcar esta salida como realizada' })
        )
      ),
      el('div', { className: 'form-group' }, el('label', { className: 'label', htmlFor: 'cap-rep-notas', text: 'Observaciones / manzanas faltantes' }), inNotas),
      el('div', { className: 'form-group' }, el('label', { className: 'label', text: 'Foto del grupo (opcional)' }), capPhotoField.node),
      el(
        'div',
        { className: 'alert alert-info', style: { margin: 0 } },
        'Este reporte se enviará al administrador para su confirmación antes de quedar reflejado en el registro oficial.'
      ),
      errBox
    );

    const btnSend = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        onClick: async () => {
          errBox.classList.add('hidden');
          const pendingNums = allNums.filter((n) => !doneSet.has(n));
          if (reportMode === 'en_progreso' && allNums.length > 0 && pendingNums.length === 0) {
            errBox.textContent = 'Desmarca al menos una manzana que haya faltado, o selecciona "Territorio finalizado".';
            errBox.classList.remove('hidden');
            return;
          }
          if (reportMode === 'en_progreso' && allNums.length === 0 && !inNotas.value.trim()) {
            errBox.textContent = 'Indica brevemente en observaciones qué manzanas o calles faltaron.';
            errBox.classList.remove('hidden');
            return;
          }
          btnSend.disabled = true;
          try {
            await submitProposal({
              tipo: 'reporte_territorio',
              payload: {
                salida_id: salida.id,
                congregacion_id: salida.congregacion_id,
                territorio_id: terr.id,
                estado_territorio: reportMode,
                marcar_salida_realizada: Boolean(cbSalida.checked),
                fecha: inFecha.value || salida.fecha || todayIsoDate(),
                manzanas_completadas: Array.from(doneSet),
                notas: inNotas.value.trim(),
                ...(capPhotoField.hasChanged() && capPhotoField.getValue()
                  ? { foto_grupo_data: capPhotoField.getValue() }
                  : {}),
              },
            });
            await syncRemoteDataFromCloud({ forceReload: true }).catch(() => {
              state.meta = {
                ...(state.meta || {}),
                pending_proposals: Number(state.meta?.pending_proposals || 0) + 1,
              };
            });
            closeModal();
            showToast('Reporte enviado. Se aplicará cuando el administrador lo confirme.', 'success');
            await refreshAndRender();
          } catch (err) {
            errBox.textContent = err.message || 'No se pudo enviar el reporte.';
            errBox.classList.remove('hidden');
            btnSend.disabled = false;
          }
        },
      },
      icon('checkCircle', { size: 15 }),
      el('span', { text: 'Enviar para confirmación' })
    );

    openModal({
      title: 'Reportar avance del territorio',
      size: 'md',
      body,
      footer: [
        el('button', { type: 'button', className: 'btn btn-outline btn-sm', text: 'Cancelar', onClick: closeModal }),
        btnSend,
      ],
    });
  }

  async function openSalidaFormModal(existing = null) {
    let congsList = [];
    let personasList = [];
    try {
      [congsList, personasList] = await Promise.all([
        ensureCongregacionesLoaded(false),
        ensurePersonasLoaded(false),
      ]);
    } catch (err) {
      showToast(err.message || 'No se pudieron cargar los datos de territorios y personas.', 'error');
      return;
    }

    const isEdit = Boolean(existing);
    const initialTipo =
      existing?.tipo === 'datos_sordos'
        ? 'datos_sordos'
        : existing?.tipo === 'zoom_cartas'
          ? 'zoom_cartas'
          : 'territorio';
    const selectedPersonaIds = new Set(
      (existing?.personas_ids || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
    );
    const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

    const inFecha = el('input', {
      id: 'sal-fecha',
      type: 'date',
      className: 'input',
      value: existing?.fecha || nextWeekdayIso(4),
      required: true,
    });

    const inHora = el('input', {
      id: 'sal-hora',
      type: 'time',
      className: 'input',
      value: existing?.hora || '16:00',
      required: true,
    });

    const inPunto = el('input', {
      id: 'sal-punto',
      type: 'text',
      className: 'input',
      value: existing?.punto_encuentro || 'Por definir',
      placeholder: 'Ej. Cementerio de Osorno o Por definir',
      required: true,
    });

    const selCong = el(
      'select',
      { id: 'sal-cong', className: 'select' },
      el('option', { value: '', text: 'Por definir (sin asignar aún)' }),
      congsList.map((c) => el('option', { value: c.id, text: `${c.nombre} (${c.territorios.length} terr.)` }))
    );
    selCong.value =
      existing?.congregacion_id && congsList.some((c) => c.id === existing.congregacion_id)
        ? existing.congregacion_id
        : '';

    const selTerr = el('select', { id: 'sal-terr', className: 'select' });
    const terrPreview = el('div', { className: 'outing-terr-preview' });

    function populateTerritories(preferredTerrId = '', { autoSelectFirst = false } = {}) {
      clearNode(selTerr);
      const cong = congsList.find((c) => c.id === selCong.value) || null;
      if (!cong) {
        selTerr.appendChild(el('option', { value: '', text: 'Por definir' }));
        selTerr.value = '';
        selTerr.disabled = true;
        updateTerrPreview();
        return;
      }
      selTerr.disabled = false;
      selTerr.appendChild(el('option', { value: '', text: 'Territorio por definir' }));
      const terrs = cong.territorios || [];
      for (const t of terrs) {
        const mzCount = (t.manzanas || []).length;
        const deafCount = (t.personas_dentro || []).length;
        const parts = [t.nombre];
        if (t.sector) parts.push(t.sector);
        if (mzCount) parts.push(`${mzCount} mz`);
        if (deafCount) parts.push(`${deafCount} sordo${deafCount > 1 ? 's' : ''}`);
        selTerr.appendChild(el('option', { value: t.id, text: parts.join(' · ') }));
      }
      if (preferredTerrId && terrs.some((t) => t.id === preferredTerrId)) {
        selTerr.value = preferredTerrId;
      } else if (autoSelectFirst && terrs.length) {
        selTerr.value = terrs[0].id;
      } else {
        selTerr.value = '';
      }
      updateTerrPreview();
    }

    function updateTerrPreview() {
      clearNode(terrPreview);
      const cong = congsList.find((c) => c.id === selCong.value);
      const terr = cong?.territorios?.find((t) => t.id === selTerr.value);
      if (!terr) {
        terrPreview.appendChild(
          el(
            'div',
            { className: 'outing-preview-chips' },
            el(
              'span',
              { className: 'comm-chip is-muted' },
              icon('clock', { size: 13 }),
              el('span', { text: 'Territorio por definir (puedes asignarlo más adelante)' })
            )
          )
        );
        return;
      }
      const mzTotal = (terr.manzanas || []).length;
      const mzDone = (terr.manzanas || []).filter((m) => m.completada).length;
      const deafCount = (terr.personas_dentro || []).length;
      const statusText =
        terr.estado === 'completado'
          ? `Completado${terr.fecha_ultimo_trabajo ? ` · ${formatDate(terr.fecha_ultimo_trabajo)}` : ''}`
          : terr.estado === 'en_progreso'
            ? `En progreso (${mzTotal - mzDone} mz pend.)`
            : terr.fecha_ultimo_trabajo
              ? `Pendiente · últ. ${formatDate(terr.fecha_ultimo_trabajo)}`
              : 'Pendiente · sin visitas';
      terrPreview.appendChild(
        el(
          'div',
          { className: 'outing-preview-chips' },
          el(
            'span',
            { className: `status-chip ${terr.estado === 'completado' ? 'badge-success' : terr.estado === 'en_progreso' ? 'badge-info' : 'badge-warning'}` },
            icon(terr.estado === 'completado' ? 'checkCircle' : 'clock', { size: 12 }),
            el('span', { text: statusText })
          ),
          el(
            'span',
            { className: `comm-chip ${deafCount ? 'is-lsch' : 'is-muted'}` },
            icon('lsch', { size: 13 }),
            el('span', { text: deafCount ? `${deafCount} persona(s) sorda(s) registradas` : 'Sin personas sordas registradas' })
          ),
          el(
            'span',
            { className: 'comm-chip' },
            icon('grid', { size: 13 }),
            el('span', { text: mzTotal ? `${mzTotal} manzana(s) cargadas` : resolveCardImageSrc(terr) ? 'Tarjeta oficial de manzanas' : 'Límite geográfico en mapa' })
          )
        )
      );
    }

    selCong.addEventListener('change', () => populateTerritories('', { autoSelectFirst: true }));
    selTerr.addEventListener('change', updateTerrPreview);
    populateTerritories(existing?.territorio_id || '');

    // Selector visual de personas sordas a visitar (para salidas de Datos sordos)
    const inPersonaFilter = el('input', {
      type: 'search',
      className: 'input input-sm',
      placeholder: 'Buscar persona sorda por nombre, sector o dirección…',
      ariaLabel: 'Filtrar personas sordas',
    });
    const personasCountHint = el('span', { className: 'field-hint', style: { margin: 0 } });
    const btnClearPersonas = el('button', {
      type: 'button',
      className: 'btn btn-ghost btn-xs hidden',
      text: 'Limpiar lista',
      onClick: () => {
        selectedPersonaIds.clear();
        renderPersonaPickerList();
      },
    });
    const personasPickerHost = el('div', { className: 'outing-deaf-picker-list' });

    function renderPersonaPickerList() {
      clearNode(personasPickerHost);
      const q = normalizeText(inPersonaFilter.value);
      const count = selectedPersonaIds.size;
      personasCountHint.textContent = count
        ? `${count} persona${count > 1 ? 's' : ''} seleccionada${count > 1 ? 's' : ''} para visitar`
        : 'Lista por definir (puedes guardar así o marcar personas ahora)';
      btnClearPersonas.classList.toggle('hidden', count === 0);

      const filtered = personasList
        .filter((p) => {
          if (!q) return true;
          const hay = normalizeText(`${fullName(p)} ${p.sector || ''} ${p.direccion || ''} ${p.localidad_nombre || ''} ${p.codigo_interno || ''}`);
          return hay.includes(q);
        })
        .sort((a, b) => {
          const sa = selectedPersonaIds.has(a.id) ? 0 : 1;
          const sb = selectedPersonaIds.has(b.id) ? 0 : 1;
          if (sa !== sb) return sa - sb;
          return fullName(a).localeCompare(fullName(b), 'es');
        });

      if (!filtered.length) {
        personasPickerHost.appendChild(
          el('p', { className: 'field-hint', style: { margin: '8px', textAlign: 'center' }, text: 'No se encontraron personas con ese filtro.' })
        );
        return;
      }

      const nodes = filtered.map((p) => {
        const checked = selectedPersonaIds.has(p.id);
        const cb = el('input', {
          type: 'checkbox',
          checked,
          onChange: () => {
            if (cb.checked) selectedPersonaIds.add(p.id);
            else selectedPersonaIds.delete(p.id);
            renderPersonaPickerList();
          },
        });
        return el(
          'label',
          { className: `outing-deaf-pick-row ${checked ? 'is-selected' : ''}` },
          cb,
          el(
            'div',
            { className: 'outing-deaf-pick-info' },
            el('strong', { text: fullName(p) }),
            el('span', {
              className: 'outing-deaf-pick-sub',
              text: [p.sector || p.localidad_nombre, p.direccion].filter(Boolean).join(' · ') || 'Sin dirección',
            })
          )
        );
      });
      appendBatch(personasPickerHost, nodes);
    }

    inPersonaFilter.addEventListener('input', renderPersonaPickerList);
    renderPersonaPickerList();

    const territorioSection = el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('map', { size: 15 }), el('span', { text: 'Territorio asignado' })),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-cong', text: 'Congregación (opcional)' }), selCong),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-terr', text: 'Territorio (opcional)' }), selTerr)
      ),
      terrPreview
    );

    const datosSordosSection = el(
      'div',
      { className: 'form-section' },
      el(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
        el('h3', { className: 'form-section-title', style: { margin: 0, display: 'flex', alignItems: 'center', gap: '7px' } }, icon('users', { size: 15 }), el('span', { text: 'Lista de sordos a visitar (opcional)' })),
        btnClearPersonas
      ),
      el('div', { style: { display: 'grid', gap: '8px' } }, inPersonaFilter, personasCountHint, personasPickerHost)
    );

    const inPuntoUrl = el('input', {
      id: 'sal-punto-url',
      type: 'url',
      className: 'input',
      value: existing?.punto_mapa_url || '',
      placeholder: 'Link opcional de Google Maps del punto de encuentro',
    });
    const encargadoPicker = createUserPicker({
      id: 'sal-encargado',
      initialUsuarioId: existing?.encargado_usuario_id || null,
      initialName: existing?.encargado || '',
      emptyLabel: 'Sin asignar / Por definir',
      placeholder: 'Nombre del hermano encargado…',
      genderFilter: 'M',
    });
    const inNotas = el('textarea', {
      id: 'sal-notas',
      className: 'textarea',
      rows: 2,
      value: existing?.notas || (isEdit ? '' : 'Censo en auto'),
      placeholder: 'Ej. Censo en auto, Datos sordos, indicaciones breves…',
    });
    const formPhotoField = createOutingPhotoField(existing?.foto_grupo_data || '');

    function syncTipoSections(nextTipo) {
      const isDatos = nextTipo === 'datos_sordos';
      const isZoom = nextTipo === 'zoom_cartas';
      territorioSection.classList.toggle('hidden', isDatos || isZoom);
      datosSordosSection.classList.toggle('hidden', !isDatos);
      const curNote = inNotas.value.trim();
      if (!curNote || curNote === 'Censo en auto' || curNote === 'Datos sordos' || curNote === 'Cartas y llamadas por Zoom') {
        inNotas.value = isZoom ? 'Cartas y llamadas por Zoom' : isDatos ? 'Datos sordos' : 'Censo en auto';
      }
      const curPunto = inPunto.value.trim();
      if (isZoom && (!curPunto || isPendingText(curPunto))) {
        inPunto.value = 'Zoom';
      } else if (!isZoom && curPunto === 'Zoom') {
        inPunto.value = 'Por definir';
      }
      inPuntoUrl.placeholder = isZoom
        ? 'Enlace opcional de la sala de Zoom'
        : 'Link opcional de Google Maps del punto de encuentro';
    }

    const tipoChips = createChoiceChips(
      [
        { value: 'territorio', label: 'Censo en auto (territorio)', iconName: 'map' },
        { value: 'datos_sordos', label: 'Datos sordos (lista)', iconName: 'users' },
        { value: 'zoom_cartas', label: 'Cartas / llamadas (Zoom)', iconName: 'video' },
      ],
      initialTipo,
      (val) => syncTipoSections(val)
    );
    syncTipoSections(initialTipo);

    const quickPresetsRow = !isEdit
      ? el(
          'div',
          { className: 'outing-quick-presets' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(4);
                inHora.value = '16:00';
                tipoChips.setValue('territorio', true);
                if (!inPunto.value.trim()) inPunto.value = 'Por definir';
                inNotas.value = 'Censo en auto';
              },
            },
            icon('calendar', { size: 12 }),
            el('span', { text: 'Jueves 16:00 · Censo en auto' })
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-outline btn-xs',
              onClick: () => {
                inFecha.value = nextWeekdayIso(0);
                inHora.value = '11:00';
                tipoChips.setValue('datos_sordos', true);
                if (!inPunto.value.trim()) inPunto.value = 'Por definir';
                inNotas.value = 'Datos sordos';
              },
            },
            icon('users', { size: 12 }),
            el('span', { text: 'Domingo 11:00 · Datos sordos' })
          )
        )
      : null;

    const estadoChips = createChoiceChips(
      [
        { value: 'programada', label: 'Programada', iconName: 'calendar' },
        { value: 'realizada', label: 'Realizada', iconName: 'checkCircle' },
        { value: 'cancelada', label: 'Cancelada', iconName: 'clock' },
      ],
      existing?.estado || 'programada'
    );

    const notifyToggle = createNotifyAssignedToggle({
      id: 'sal-notify-assigned',
      checked: true,
      label: 'Informar ahora a los involucrados',
    });

    const btnSave = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: predicacionRequiresApproval
        ? isEdit
          ? 'Enviar cambios para confirmación'
          : 'Enviar salida para confirmación'
        : isEdit
          ? 'Guardar cambios'
          : 'Programar salida',
      onClick: async () => {
        errorBox.classList.add('hidden');
        try {
          if (!inFecha.value) throw new Error('Selecciona la fecha de la salida.');
          const tipo = tipoChips.getValue();
          const chosenEncargado = encargadoPicker.getValue();
          const shouldNotifyNow = notifyToggle.isChecked();
          const payload = {
            fecha: inFecha.value,
            hora: inHora.value,
            tipo,
            punto_encuentro: inPunto.value.trim(),
            punto_mapa_url: inPuntoUrl.value.trim(),
            congregacion_id: tipo === 'territorio' ? selCong.value : '',
            territorio_id: tipo === 'territorio' ? selTerr.value : '',
            personas_ids: tipo === 'datos_sordos' ? Array.from(selectedPersonaIds) : [],
            estado: estadoChips.getValue(),
            encargado: chosenEncargado.nombre,
            encargado_usuario_id: chosenEncargado.usuario_id,
            ...(formPhotoField.hasChanged() || existing?.foto_grupo_data
              ? { foto_grupo_data: formPhotoField.getValue() }
              : {}),
            notas: inNotas.value.trim(),
          };
          if (predicacionRequiresApproval) {
            btnSave.disabled = true;
            await submitProposal({
              tipo: isEdit ? 'salida_editar' : 'salida_crear',
              payload: isEdit
                ? { salida_id: existing.id, salida: payload, notificar_asignados: shouldNotifyNow }
                : { salida: payload, notificar_asignados: shouldNotifyNow },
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
              const updated = updateSalida(existing.id, payload);
              setItemImmediateNotify('salidas', updated?.id || existing.id, shouldNotifyNow);
              showToast(
                shouldNotifyNow
                  ? 'Salida actualizada.'
                  : 'Salida actualizada (sin aviso inmediato; se mantienen los 3 recordatorios).',
                'success'
              );
            } else {
              const created = createSalida(payload);
              setItemImmediateNotify('salidas', created?.id, shouldNotifyNow);
              showToast(
                shouldNotifyNow
                  ? 'Salida programada.'
                  : 'Salida programada (sin aviso inmediato; se mantienen los 3 recordatorios).',
                'success'
              );
            }
            await refreshReferenceData(false);
          }
          closeModal();
          await refreshAndRender();
        } catch (err) {
          btnSave.disabled = false;
          errorBox.textContent = err.message || 'Revisa los datos de la salida.';
          errorBox.classList.remove('hidden');
        }
      },
    });

    const hasOptional = Boolean(
      existing?.punto_mapa_url || existing?.encargado || existing?.encargado_usuario_id || existing?.notas || existing?.foto_grupo_data
    );

    openModal({
      title: isEdit ? 'Editar salida de predicación' : 'Programar salida de predicación',
      body: el(
        'div',
        { className: 'admin-form-stack' },
        predicacionRequiresApproval
          ? el('div', {
              className: 'alert alert-info',
              style: { margin: 0 },
              text: 'Tu propuesta quedará pendiente hasta que el administrador la confirme.',
            })
          : null,
        errorBox,
        quickPresetsRow,
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('compass', { size: 15 }), el('span', { text: 'Modalidad de predicación' })),
          tipoChips.node
        ),
        el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('calendar', { size: 15 }), el('span', { text: 'Cuándo y dónde' })),
          el(
            'div',
            { className: 'form-grid-2' },
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-fecha', text: 'Fecha *' }), inFecha),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-hora', text: 'Hora *' }), inHora)
          ),
          el('div', { className: 'field', style: { marginTop: '10px' } }, el('label', { className: 'field-label', for: 'sal-punto', text: 'Punto de encuentro *' }), inPunto)
        ),
        territorioSection,
        datosSordosSection,
        isEdit
          ? el(
              'div',
              { className: 'form-section' },
              el('span', { className: 'field-label', text: 'Estado de la salida' }),
              estadoChips.node
            )
          : null,
        el(
          'details',
          { className: 'clean-disclosure', open: isEdit || hasOptional },
          el(
            'summary',
            {},
            el('span', { text: 'Detalles opcionales (foto del grupo, enlace Maps, encargado, notas)' }),
            icon('chevronDown', { size: 15 })
          ),
          el(
            'div',
            { style: { display: 'grid', gap: '12px' } },
            el(
              'div',
              { className: 'field' },
              el(
                'label',
                { className: 'field-label', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                icon('camera', { size: 14 }),
                el('span', { text: 'Foto del grupo (opcional — puedes subirla o cambiarla en cualquier momento)' })
              ),
              formPhotoField.node
            ),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-punto-url', text: 'Google Maps del punto de encuentro' }), inPuntoUrl),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-encargado', text: 'Encargado / Capitán (hermanos)' }), encargadoPicker.node),
            el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'sal-notas', text: 'Notas' }), inNotas)
          )
        ),
        notifyToggle.node
      ),
      footer: [
        isEdit && canManagePredicacion
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                style: { marginRight: 'auto' },
                onClick: () => confirmAndDeleteSalida(existing),
              },
              icon('trash', { size: 14 }),
              el('span', { text: predicacionRequiresApproval ? 'Proponer eliminar' : 'Eliminar salida' })
            )
          : null,
        el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
        btnSave,
      ].filter(Boolean),
    });
  }

  // ==========================================================================
  // Pantalla B — Vista Enfocada del Territorio y Manzanas de una Salida
  // ==========================================================================

  function openTerritoryFocus(salidaId) {
    activeTerritorySalidaId = salidaId;
    activeManzanaNum = null;
    showDeafList = false;
    renderCurrentScreen();
  }

  function renderTerritoryFocusScreen(salida) {
    destroyTerritoryMap();
    clearNode(container);

    const terr = salida.territorio;
    if (!terr) {
      container.appendChild(
        el(
          'section',
          { className: 'card' },
          renderEmptyState(
            'Territorio no encontrado',
            'El territorio asociado a esta salida ya no existe en los datos actuales.',
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              text: 'Volver a salidas',
              onClick: () => {
                activeTerritorySalidaId = null;
                renderCurrentScreen();
              },
            })
          )
        )
      );
      return;
    }

    const manzanas = terr.manzanas || [];
    const vecManzanas = hasVectorManzanas(terr);
    const deafInside = terr.personas_dentro || [];
    const imgSrc = resolveCardImageSrc(terr);
    const mapsUrl = buildTerritoryMapsUrl(terr);
    const wazeUrl = buildTerritoryWazeUrl(terr);
    const meetingUrl = buildMeetingMapsUrl(salida);

    // Agrupar personas sordas por manzana (cuando hay polígonos vectoriales)
    const peopleByMz = new Map();
    for (const p of deafInside) {
      const key = String(p.manzana_numero || '');
      if (!peopleByMz.has(key)) peopleByMz.set(key, []);
      peopleByMz.get(key).push(p);
    }

    // 1. Cabecera limpia de contexto de salida + territorio
    const headerBar = el(
      'div',
      { className: 'outing-focus-header' },
      el(
        'div',
        { className: 'outing-focus-top' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: () => {
              destroyTerritoryMap();
              activeTerritorySalidaId = null;
              renderCurrentScreen();
            },
          },
          el('span', { text: '← Salidas' })
        ),
        el(
          'div',
          { className: 'row-actions' },
          mapsUrl
            ? el(
                'a',
                { href: mapsUrl, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-secondary btn-xs' },
                icon('navigation', { size: 13 }),
                el('span', { text: 'Maps' })
              )
            : null,
          wazeUrl
            ? el(
                'a',
                { href: wazeUrl, target: '_blank', rel: 'noopener noreferrer', className: 'btn btn-outline btn-xs' },
                icon('compass', { size: 13 }),
                el('span', { text: 'Waze' })
              )
            : null,
          canReportOutingTerritory(salida)
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-xs',
                  onClick: () => openCaptainTerritoryReportModal(salida),
                },
                icon('checkCircle', { size: 13 }),
                el('span', { text: 'Reportar avance' })
              )
            : null,
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Detalles',
            onClick: () => openSalidaDetailModal(salida),
          })
        )
      ),
      el(
        'div',
        { className: 'outing-focus-title-row' },
        el(
          'div',
          {},
          el('h2', { className: 'outing-focus-title', text: `${terr.nombre} — ${salida.congregacion_nombre}` }),
          el(
            'div',
            { className: 'outing-focus-meta' },
            el('span', { className: 'outing-meta-item' }, icon('calendar', { size: 13 }), el('span', { text: `${formatOutingDayShort(salida.fecha)} · ${salida.hora}` })),
            el(
              meetingUrl ? 'a' : 'span',
              meetingUrl
                ? { href: meetingUrl, target: '_blank', rel: 'noopener noreferrer', className: 'outing-meta-item outing-meta-link' }
                : { className: 'outing-meta-item' },
              icon('pin', { size: 13 }),
              el('span', { text: salida.punto_encuentro })
            )
          )
        ),
        createOutingStatusChip(salida.estado)
      )
    );

    // 2. Mapa interactivo protagonista del territorio y sus manzanas
    const mapHost = el('div', { id: 'predicacion-map-host', className: 'map-canvas-box' });
    const gpsNotice = el('div', { className: 'alert alert-info hidden', style: { margin: '10px 14px' } });

    const btnMyGpsLabel = el('span', { text: 'Mi GPS' });
    const btnMyGps = el(
      'button',
      { type: 'button', className: 'btn btn-outline btn-sm', title: 'Ver tu ubicación GPS dentro del territorio' },
      icon('compass', { size: 15 }),
      btnMyGpsLabel
    );

    const btnExpandLabel = el('span', { text: 'Ampliar' });
    const btnExpand = el(
      'button',
      { type: 'button', className: 'btn btn-outline btn-sm', title: 'Ampliar mapa' },
      icon('expand', { size: 15 }),
      btnExpandLabel
    );
    territoryExpandLabelRef = btnExpandLabel;
    territoryExpandBtnRef = btnExpand;

    const btnShowCard = imgSrc
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            onClick: () => openFullscreenCard(salida),
          },
          icon('grid', { size: 15 }),
          el('span', { text: 'Tarjeta' })
        )
      : null;

    const mapCard = el(
      'section',
      { className: 'map-protagonist-card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          el('h3', { className: 'card-title', text: vecManzanas ? `Mapa de manzanas (${manzanas.length})` : 'Mapa del territorio' }),
          el('p', {
            className: 'card-subtitle',
            text: vecManzanas
              ? 'Toca cualquier manzana para ver su ficha y personas sordas registradas'
              : terr.sector || 'Activa tu GPS para ubicarte en terreno',
          })
        ),
        el('div', { className: 'map-header-actions' }, btnMyGps, btnShowCard, btnExpand)
      ),
      el(
        'div',
        { className: 'card-body', style: { padding: 0 } },
        gpsNotice,
        mapHost,
        el(
          'div',
          { className: 'map-footer-bar' },
          el(
            'div',
            { className: 'map-legend', style: { marginTop: 0 } },
            el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#245a8d' } }), 'Límite territorio'),
            vecManzanas
              ? el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#3392d2' } }), 'Manzana con sordos')
              : null,
            vecManzanas
              ? el('span', { className: 'map-legend-item' }, el('span', { className: 'map-legend-dot', style: { background: '#4e8d70' } }), 'Manzana revisada')
              : null
          ),
          el('span', {
            className: 'field-hint',
            style: { margin: 0 },
            text: deafInside.length ? `${deafInside.length} persona(s) sorda(s) en este territorio` : 'Sin registros sordos en este territorio',
          })
        )
      )
    );
    territoryMapCardRef = mapCard;

    // 3. Ficha visual de Manzana seleccionada (o resumen interactivo del territorio)
    const manzanaSheetHost = el('div', {});
    const manzanaGridHost = el('div', { className: 'pred-manzana-grid' });
    const manzanasTitleEl = el('h3', {
      className: 'card-title',
      text: manzanas.length ? `Manzanas (${manzanas.filter((m) => m.completada).length}/${manzanas.length})` : 'Manzanas del territorio',
    });

    function selectManzana(mzNum, focusOnMap = false) {
      activeManzanaNum = mzNum;
      renderManzanaChips();
      renderManzanaSheet();
      drawTerritoryOverlays(focusOnMap);
    }

    function renderManzanaChips() {
      clearNode(manzanaGridHost);
      const pills = manzanas.map((m) => {
        const mzPeople = peopleByMz.get(String(m.numero)) || [];
        const isSelected = String(activeManzanaNum) === String(m.numero);
        return el(
          'button',
          {
            type: 'button',
            className: `pred-mz-pill ${isSelected ? 'is-selected' : ''} ${m.completada ? 'is-done' : ''} ${mzPeople.length ? 'has-deaf' : ''}`.trim(),
            onClick: () => selectManzana(m.numero, true),
          },
          el('span', { className: 'pred-mz-num', text: `Mz ${m.numero}` }),
          mzPeople.length
            ? el('span', { className: 'pred-mz-deaf-badge', title: `${mzPeople.length} persona(s) sorda(s)` }, icon('lsch', { size: 11 }), el('span', { text: String(mzPeople.length) }))
            : null,
          m.completada ? icon('check', { size: 13 }) : null
        );
      });
      appendBatch(manzanaGridHost, pills);
    }

    function renderPersonAccessRow(p) {
      const commChips = buildCommChips(p, state.categorias, { compact: true, hideEmpty: true });
      return el(
        'li',
        { className: 'activity-item' },
        el(
          'div',
          { style: { minWidth: 0 } },
          el(
            'button',
            {
              type: 'button',
              className: 'activity-title',
              style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' },
              onClick: () => openPersonDetailModal(p.id, refreshAndRender),
            },
            fullName(p)
          ),
          el('div', {
            className: 'activity-meta',
            text: [p.direccion, p.fecha_ultima_visita ? `Visita ${formatDate(p.fecha_ultima_visita)}` : ''].filter(Boolean).join(' · ') || 'Ver ficha para más datos',
          }),
          commChips.length ? el('div', { className: 'person-comm-chips', style: { marginTop: '4px' } }, commChips) : null
        ),
        el(
          'div',
          { className: 'row-actions' },
          createStatusChip(p.estado, state.categorias, { compact: true }),
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            text: 'Ver ficha',
            onClick: () => openPersonDetailModal(p.id, refreshAndRender),
          })
        )
      );
    }

    function renderManzanaSheet() {
      clearNode(manzanaSheetHost);

      if (activeManzanaNum !== null) {
        const mz = manzanas.find((m) => String(m.numero) === String(activeManzanaNum));
        if (mz) {
          const mzPeople = vecManzanas ? (peopleByMz.get(String(mz.numero)) || []) : [];
          const updatedDate = latestUpdateIso(mzPeople) || mz.fecha || '';
          manzanaSheetHost.appendChild(
            el(
              'section',
              { className: 'manzana-detail-sheet' },
              el(
                'div',
                { className: 'manzana-sheet-head' },
                el(
                  'div',
                  {},
                  el('h3', { className: 'manzana-sheet-title', text: `Manzana ${mz.numero}` }),
                  el('p', { className: 'activity-meta', text: `${terr.nombre} — ${salida.congregacion_nombre}` })
                ),
                el(
                  'div',
                  { className: 'row-actions' },
                  isAdmin
                    ? el(
                        'button',
                        {
                          type: 'button',
                          className: `btn btn-xs ${mz.completada ? 'btn-outline' : 'btn-secondary'}`,
                          onClick: async () => {
                            const updatedTerr = toggleTerritorioManzana(salida.congregacion_id, terr.id, mz.numero);
                            await refreshReferenceData(false);
                            // Actualización incremental sin destruir el mapa ni recargar tiles
                            const updatedMz = (updatedTerr?.manzanas || []).find((x) => String(x.numero) === String(mz.numero));
                            if (updatedMz) {
                              mz.completada = updatedMz.completada;
                              mz.fecha = updatedMz.fecha;
                            } else {
                              mz.completada = !mz.completada;
                            }
                            manzanasTitleEl.textContent = `Manzanas (${manzanas.filter((m) => m.completada).length}/${manzanas.length})`;
                            renderManzanaChips();
                            renderManzanaSheet();
                            drawTerritoryOverlays(false);
                            congregaciones = null;
                            await loadSalidasOnly();
                            showToast(`Manzana ${mz.numero} ${mz.completada ? 'marcada como revisada' : 'desmarcada'}.`, 'success');
                          },
                        },
                        icon('check', { size: 13 }),
                        el('span', { text: mz.completada ? 'Revisada' : 'Marcar revisada' })
                      )
                    : null,
                  el('button', {
                    type: 'button',
                    className: 'btn btn-ghost btn-xs',
                    text: '✕',
                    ariaLabel: 'Cerrar ficha de manzana',
                    onClick: () => {
                      activeManzanaNum = null;
                      renderManzanaChips();
                      renderManzanaSheet();
                      drawTerritoryOverlays(false);
                    },
                  })
                )
              ),
              el(
                'div',
                { className: 'manzana-sheet-pills' },
                el(
                  'span',
                  { className: `comm-chip ${mzPeople.length ? 'is-lsch' : 'is-muted'}` },
                  icon('lsch', { size: 14 }),
                  el('span', {
                    text: vecManzanas
                      ? `Personas sordas registradas: ${mzPeople.length}`
                      : deafInside.length
                        ? `${deafInside.length} en el territorio (ver abajo)`
                        : 'Sin personas sordas registradas',
                  })
                ),
                el(
                  'span',
                  { className: `status-chip ${mz.completada ? 'badge-success' : 'badge-warning'}` },
                  icon(mz.completada ? 'checkCircle' : 'clock', { size: 12 }),
                  el('span', { text: mz.completada ? `Revisada ${mz.fecha ? formatDate(mz.fecha) : ''}`.trim() : 'Pendiente' })
                ),
                updatedDate
                  ? el('span', { className: 'comm-chip is-muted' }, icon('calendar', { size: 13 }), el('span', { text: `Act. ${formatDate(updatedDate)}` }))
                  : null
              ),
              mzPeople.length
                ? el('ul', { className: 'activity-list', style: { marginTop: '12px' } }, mzPeople.map(renderPersonAccessRow))
                : null
            )
          );
          return;
        }
      }

      // Si no hay manzana individual seleccionada, mostrar resumen sobrio de presencia sorda del territorio
      const updatedAll = latestUpdateIso(deafInside);
      const deafWrap = el(
        'section',
        { className: 'manzana-detail-sheet' },
        el(
          'div',
          { className: 'manzana-sheet-head' },
          el(
            'div',
            { className: 'manzana-sheet-pills' },
            el(
              'span',
              { className: `comm-chip ${deafInside.length ? 'is-lsch' : 'is-muted'}` },
              icon('lsch', { size: 14 }),
              el('span', { text: `Personas sordas registradas en este territorio: ${deafInside.length}` })
            ),
            updatedAll
              ? el('span', { className: 'comm-chip is-muted' }, icon('calendar', { size: 13 }), el('span', { text: `Act. ${formatDate(updatedAll)}` }))
              : null
          ),
          deafInside.length
            ? el('button', {
                type: 'button',
                className: 'btn btn-secondary btn-xs',
                text: showDeafList ? 'Ocultar registros' : `Consultar (${deafInside.length})`,
                onClick: () => {
                  showDeafList = !showDeafList;
                  renderManzanaSheet();
                },
              })
            : null
        ),
        showDeafList && deafInside.length
          ? el('ul', { className: 'activity-list', style: { marginTop: '12px' } }, deafInside.map(renderPersonAccessRow))
          : null
      );
      manzanaSheetHost.appendChild(deafWrap);
    }

    renderManzanaChips();
    renderManzanaSheet();

    // Panel de manzanas + tarjeta oficial (si aplica)
    const inMzSpec = el('input', {
      type: 'text',
      className: 'input input-sm',
      value: manzanas.length ? manzanas.map((m) => m.numero).join(', ') : '',
      placeholder: 'Cantidad (ej. 6) o números (1, 2, 3…)',
      ariaLabel: 'Definir manzanas del territorio',
    });

    const manzanasPanel = el(
      'section',
      { className: 'card' },
      el(
        'div',
        { className: 'card-header' },
        el(
          'div',
          {},
          manzanasTitleEl,
          el('p', {
            className: 'card-subtitle',
            text: manzanas.length
              ? 'Toca una manzana para consultar su información'
              : imgSrc
                ? 'Consulta la tarjeta oficial de manzanas abajo'
                : 'Aún no hay manzanas numeradas definidas para este territorio',
          })
        ),
        el(
          'div',
          { className: 'row-actions' },
          isAdmin && terr.estado !== 'completado'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-xs',
                  onClick: async () => {
                    markTerritorioCompletado(salida.congregacion_id, terr.id, {
                      fecha: salida.fecha || todayIsoDate(),
                      encargado: salida.encargado || undefined,
                    });
                    await refreshReferenceData(false);
                    showToast(`${terr.nombre} marcado como completado.`, 'success');
                    await refreshAndRender();
                  },
                },
                icon('checkCircle', { size: 13 }),
                el('span', { text: 'Completar territorio' })
              )
            : null,
          isAdmin && terr.estado === 'completado'
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-outline btn-xs',
                  title: 'Iniciar una nueva vuelta conservando la fecha de última visita',
                  onClick: async () => {
                    reopenTerritorio(salida.congregacion_id, terr.id, { resetManzanas: true, conservarFecha: true });
                    await refreshReferenceData(false);
                    showToast(`${terr.nombre} reabierto para una nueva vuelta.`, 'info');
                    await refreshAndRender();
                  },
                },
                icon('checkCircle', { size: 13 }),
                el('span', { text: 'Completado · Reabrir' })
              )
            : null,
          canReportOutingTerritory(salida)
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-primary btn-xs',
                  onClick: () => openCaptainTerritoryReportModal(salida),
                },
                icon('checkCircle', { size: 13 }),
                el('span', { text: 'Reportar territorio' })
              )
            : null,
          imgSrc
            ? el('button', {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                text: 'Ampliar tarjeta',
                onClick: () => openFullscreenCard(salida),
              })
            : null
        )
      ),
      el(
        'div',
        { className: 'card-body', style: { display: 'grid', gap: '14px' } },
        manzanas.length ? manzanaGridHost : null,
        manzanaSheetHost,
        imgSrc
          ? el(
              'div',
              { className: 'territory-card-viewer' },
              el('img', {
                src: imgSrc,
                alt: `Tarjeta de manzanas ${terr.nombre}`,
                className: 'territory-card-img',
                loading: 'lazy',
                decoding: 'async',
                draggable: 'false',
                onClick: () => openFullscreenCard(salida),
              })
            )
          : null,
        isAdmin && !vecManzanas
          ? el(
              'details',
              { className: 'clean-disclosure' },
              el('summary', {}, el('span', { text: 'Definir manzanas numeradas (Editor)' }), icon('chevronDown', { size: 15 })),
              el(
                'div',
                { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                inMzSpec,
                el('button', {
                  type: 'button',
                  className: 'btn btn-secondary btn-xs',
                  text: 'Guardar manzanas',
                  onClick: async () => {
                    setTerritorioManzanas(salida.congregacion_id, terr.id, inMzSpec.value);
                    await refreshReferenceData(false);
                    showToast('Manzanas guardadas en el borrador.', 'success');
                    await refreshAndRender();
                  },
                })
              )
            )
          : null
      )
    );

    container.appendChild(el('div', { className: 'predicacion-stack' }, headerBar, mapCard, manzanasPanel));

    // Inicializar mapa interactivo Leaflet del territorio asignado
    function drawTerritoryOverlays(focusSelectedMz = false) {
      if (!territoryMap || !territoryPolyLayer || !territoryMzLayer || !window.L) return;
      const L = window.L;
      territoryPolyLayer.clearLayers();
      territoryMzLayer.clearLayers();

      let outerBounds = null;
      if (Array.isArray(terr.coordenadas) && terr.coordenadas.length >= 3) {
        const outer = L.polygon(terr.coordenadas, {
          color: '#245a8d',
          fillColor: '#245a8d',
          fillOpacity: vecManzanas ? 0.06 : 0.14,
          weight: 3,
        }).addTo(territoryPolyLayer);
        outerBounds = outer.getBounds();
      }

      let selectedBounds = null;
      for (const m of manzanas) {
        if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
        const mzPeople = peopleByMz.get(String(m.numero)) || [];
        const isSel = String(activeManzanaNum) === String(m.numero);
        const hasDeaf = mzPeople.length > 0;

        const strokeColor = isSel ? '#123a69' : hasDeaf ? '#245a8d' : m.completada ? '#1f593f' : '#4e8d70';
        const fillColor = isSel ? '#245a8d' : m.completada ? '#4e8d70' : hasDeaf ? '#5ba4d6' : '#b6d8c8';
        const fillOpacity = isSel ? 0.36 : m.completada ? 0.36 : hasDeaf ? 0.3 : 0.18;

        const mzPoly = L.polygon(m.coordenadas, {
          color: strokeColor,
          fillColor,
          fillOpacity,
          weight: isSel ? 3.2 : hasDeaf ? 2.4 : 1.6,
        }).addTo(territoryMzLayer);

        const tipText = `Manzana ${m.numero}${hasDeaf ? ` · ${mzPeople.length} sordo${mzPeople.length > 1 ? 's' : ''}` : ''}${m.completada ? ' · Revisada ✓' : ''}`;
        mzPoly.bindTooltip(tipText, { sticky: true });
        mzPoly.on('click', () => selectManzana(m.numero, false));

        if (isSel) selectedBounds = mzPoly.getBounds();

        if (Array.isArray(m.centro) && m.centro.length >= 2) {
          const badgeIcon = L.divIcon({
            className: `mz-map-label ${m.completada ? 'is-done' : ''} ${hasDeaf ? 'has-deaf' : ''} ${isSel ? 'is-selected' : ''}`.trim(),
            html: el('span', { text: hasDeaf ? `M${m.numero}·${mzPeople.length}` : `M${m.numero}` }),
            iconSize: [hasDeaf ? 42 : 28, 20],
            iconAnchor: [hasDeaf ? 21 : 14, 10],
          });
          L.marker(m.centro, { icon: badgeIcon, interactive: true })
            .on('click', () => selectManzana(m.numero, false))
            .addTo(territoryMzLayer);
        }
      }

      if (focusSelectedMz && selectedBounds?.isValid()) {
        territoryMap.fitBounds(selectedBounds, { padding: [36, 36], maxZoom: 18 });
      } else if (!focusSelectedMz && outerBounds?.isValid() && !territoryMap._initialFitted) {
        territoryMap._initialFitted = true;
        territoryMap.fitBounds(outerBounds, { padding: [26, 26], maxZoom: 17 });
      }
    }

    function renderGpsOnTerritoryMap() {
      if (!territoryGpsLayer || !window.L || !userLocation) return;
      const L = window.L;
      territoryGpsLayer.clearLayers();
      L.circleMarker([userLocation.lat, userLocation.lng], {
        radius: 9,
        color: '#ffffff',
        fillColor: '#2563eb',
        fillOpacity: 1,
        weight: 3,
      })
        .bindPopup('Tu ubicación actual')
        .addTo(territoryGpsLayer);

      // Detectar si el hermano está en una manzana específica del territorio
      let hitMz = manzanas.find(
        (m) => Array.isArray(m.coordenadas) && m.coordenadas.length >= 3 && pointInPolygon(userLocation.lat, userLocation.lng, m.coordenadas)
      );
      if (!hitMz && vecManzanas) {
        let bestD = 12;
        for (const m of manzanas) {
          if (!Array.isArray(m.coordenadas) || m.coordenadas.length < 3) continue;
          const d = distancePointToPolygonMeters(userLocation.lat, userLocation.lng, m.coordenadas, bestD);
          if (d <= bestD) {
            bestD = d;
            hitMz = m;
          }
        }
      }
      const inTerr =
        Array.isArray(terr.coordenadas) &&
        terr.coordenadas.length >= 3 &&
        (pointInPolygon(userLocation.lat, userLocation.lng, terr.coordenadas) ||
          distancePointToPolygonMeters(userLocation.lat, userLocation.lng, terr.coordenadas, 15) <= 15);

      clearNode(gpsNotice);
      gpsNotice.classList.remove('hidden');
      if (hitMz) {
        gpsNotice.appendChild(el('strong', { text: `Estás en Manzana ${hitMz.numero} (${terr.nombre}) ` }));
        gpsNotice.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            style: { marginLeft: '8px' },
            text: 'Ver ficha de manzana',
            onClick: () => selectManzana(hitMz.numero, true),
          })
        );
      } else if (inTerr) {
        gpsNotice.appendChild(el('span', { text: `Ubicación activa dentro de ${terr.nombre}.` }));
      } else {
        gpsNotice.appendChild(el('span', { text: `GPS activo (actualmente fuera de los límites de ${terr.nombre}).` }));
      }
    }

    btnExpand.addEventListener('click', () => setTerritoryMapExpanded(!territoryExpanded));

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
        renderGpsOnTerritoryMap();
        territoryMap?.setView([userLocation.lat, userLocation.lng], 17);

        stopTerritoryGpsWatch();
        territoryGpsWatch = watchLivePosition((livePoint) => {
          userLocation = livePoint;
          renderGpsOnTerritoryMap();
        });
      } catch (err) {
        btnMyGps.disabled = false;
        btnMyGpsLabel.textContent = userLocation ? 'GPS activo' : 'Mi GPS';
        showToast(err?.userMessage || 'No se pudo obtener tu ubicación GPS.', 'error');
      }
    });

    const isRealBrowser =
      typeof HTMLElement === 'function' && mapHost instanceof HTMLElement && typeof window.XMLHttpRequest === 'function';
    if (isRealBrowser && Array.isArray(terr.coordenadas) && terr.coordenadas.length >= 3) {
      loadLeafletAssets()
        .then((L) => {
          if (!mapHost.isConnected) return;
          clearNode(mapHost);
          const center = Array.isArray(terr.centro) ? terr.centro : [-40.5739, -73.1335];
          territoryMap = L.map(mapHost, { preferCanvas: true }).setView(center, 16);
          const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap',
            maxZoom: 19,
          });
          const sat = L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            { attribution: '&copy; Esri', maxZoom: 19 }
          );
          osm.addTo(territoryMap);
          L.control.layers({ Calles: osm, Satélite: sat }, null, { position: 'topright' }).addTo(territoryMap);

          territoryPolyLayer = L.layerGroup().addTo(territoryMap);
          territoryMzLayer = L.layerGroup().addTo(territoryMap);
          territoryGpsLayer = L.layerGroup().addTo(territoryMap);

          drawTerritoryOverlays(false);
          if (userLocation) renderGpsOnTerritoryMap();
          setTimeout(() => territoryMap?.invalidateSize({ pan: false }), 120);
        })
        .catch(() => {
          mapHost.classList.add('hidden');
        });
    } else {
      mapHost.classList.add('hidden');
    }
  }

  // ==========================================================================
  // Pantalla A — Listado Visual de Salidas (Próxima destacada + Tarjetas)
  // ==========================================================================

  function renderOutingCard(salida, { featured = false } = {}) {
    const isDatosSordos = salida.tipo === 'datos_sordos';
    const isZoomCartas = salida.tipo === 'zoom_cartas';
    const terr = isDatosSordos || isZoomCartas ? null : salida.territorio;
    const personasVisitar = isDatosSordos ? (salida.personas_visitar || []) : [];
    const deafCount = terr?.personas_dentro?.length || 0;
    const mzCount = (terr?.manzanas || []).length;
    const meetingUrl = buildMeetingMapsUrl(salida);
    const shortNote = salida.notas
      ? salida.notas.length > 48
        ? `${salida.notas.slice(0, 47).trim()}…`
        : salida.notas
      : '';

    const pills = [];
    if (isZoomCartas) {
      pills.push(
        el(
          'span',
          { className: 'comm-chip is-lsch' },
          icon('video', { size: 13 }),
          el('span', { text: shortNote || 'Cartas / llamadas por Zoom' })
        )
      );
    } else if (shortNote) {
      pills.push(
        el(
          'span',
          { className: `comm-chip ${isDatosSordos ? 'is-lsch' : ''}`.trim() },
          icon(isDatosSordos ? 'lsch' : 'tag', { size: 13 }),
          el('span', { text: shortNote })
        )
      );
    } else if (isDatosSordos) {
      pills.push(el('span', { className: 'comm-chip is-lsch' }, icon('lsch', { size: 13 }), el('span', { text: 'Datos sordos' })));
    }
    if (isDatosSordos && personasVisitar.length) {
      for (const p of personasVisitar.slice(0, 3)) {
        pills.push(el('span', { className: 'comm-chip' }, icon('user', { size: 12 }), el('span', { text: fullName(p) })));
      }
      if (personasVisitar.length > 3) {
        pills.push(el('span', { className: 'comm-chip is-muted', text: `+${personasVisitar.length - 3} más` }));
      }
    }
    if (terr) {
      if (terr.estado === 'completado') {
        pills.push(
          el(
            'span',
            { className: 'status-chip badge-success' },
            icon('checkCircle', { size: 12 }),
            el('span', { text: 'Territorio completado' })
          )
        );
      }
      pills.push(
        el(
          'span',
          { className: `comm-chip ${deafCount ? 'is-lsch' : 'is-muted'}` },
          icon('lsch', { size: 13 }),
          el('span', { text: deafCount ? `${deafCount} sordo${deafCount > 1 ? 's' : ''} en el sector` : 'Sin registros sordos' })
        )
      );
      if (mzCount > 0) {
        const mzPending = (terr.manzanas || []).filter((m) => !m.completada).length;
        pills.push(
          el(
            'span',
            { className: 'comm-chip' },
            icon('grid', { size: 13 }),
            el('span', {
              text:
                mzPending > 0 && mzPending < mzCount
                  ? `${mzCount - mzPending}/${mzCount} mz (${mzPending} pend.)`
                  : `${mzCount} manzanas`,
            })
          )
        );
      }
    }

    const uiMode = getUiMode();
    const isVisualMode = uiMode !== 'standard';
    const pureVisual = uiMode === 'visual';
    const outingScene = isZoomCartas ? 'outing_zoom' : isDatosSordos ? 'outing_deaf' : 'outing_car';
    const shortTypeTitle = isZoomCartas
      ? pureVisual
        ? 'Zoom'
        : 'Cartas · Zoom'
      : isDatosSordos
        ? pureVisual
          ? 'Visitas'
          : 'Visitar sordos'
        : pureVisual
          ? terr?.nombre || 'Auto'
          : terr
            ? `Auto · ${terr.nombre}`
            : 'Auto · Territorio';

    const visualOutingHeader = isVisualMode
      ? el(
          'div',
          { className: 'visual-card-header' },
          el(
            'div',
            { className: 'visual-banner-top', style: pureVisual ? { justifyContent: 'space-between' } : undefined },
            el(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '12px', flex: '1', minWidth: 0 } },
              renderVisualSceneSvg(outingScene, { size: 58 }),
              pureVisual
                ? el(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    salida.encargado || salida.encargado_usuario_id
                      ? renderUserChip({
                          usuarioId: salida.encargado_usuario_id,
                          name: salida.encargado,
                          size: 'md',
                        })
                      : null,
                    terr?.numero
                      ? el('span', { className: 'visual-symbol-pill' }, icon('map', { size: 16 }), el('strong', { text: String(terr.numero) }))
                      : null
                  )
                : el(
                    'div',
                    { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                    featured ? el('span', { className: 'outing-featured-kicker', text: 'Próxima salida' }) : null,
                    el('h3', { className: 'outing-card-title', text: shortTypeTitle }),
                    el('div', {
                      className: 'outing-card-date',
                      text: [formatOutingDateLong(salida.fecha), formatEasyTimeLabel(salida.hora), formatOutingPointLabel(salida)]
                        .filter(Boolean)
                        .join(' · '),
                    })
                  )
            ),
            pureVisual ? renderVisualStatusIcon(salida.estado) : createOutingStatusChip(salida.estado)
          ),
          renderVisualScheduleStrip(salida.fecha, salida.hora, { pureVisual }),
          !pureVisual && (salida.encargado || salida.encargado_usuario_id)
            ? el(
                'div',
                { className: 'outing-fact', style: { marginTop: '2px' } },
                renderUserChip({
                  usuarioId: salida.encargado_usuario_id,
                  name: salida.encargado,
                  size: 'sm',
                })
              )
            : null
        )
      : null;

    return el(
      'article',
      { className: `${featured ? 'outing-hero-card' : 'outing-card'} ${isVisualMode ? 'is-visual-mode' : ''}`.trim() },
      visualOutingHeader ||
        el(
          'div',
          { className: 'outing-card-top' },
          el(
            'div',
            {},
            featured ? el('span', { className: 'outing-featured-kicker', text: 'Próxima salida' }) : null,
            el('h3', { className: 'outing-card-title', text: formatOutingHeading(salida.fecha) }),
            el('div', { className: 'outing-card-date', text: formatOutingDateLong(salida.fecha) })
          ),
          createOutingStatusChip(salida.estado)
        ),
      !isVisualMode
        ? el(
            'div',
            { className: 'outing-facts' },
            el('div', { className: 'outing-fact' }, icon('clock', { size: 15 }), el('strong', { text: salida.hora || '—' })),
            el('div', { className: 'outing-fact' }, icon(isZoomCartas ? 'video' : 'pin', { size: 15 }), el('span', { text: formatOutingPointLabel(salida) })),
            el('div', { className: 'outing-fact' }, icon(isZoomCartas ? 'phone' : isDatosSordos ? 'users' : 'map', { size: 15 }), el('span', { text: formatOutingTargetLabel(salida) })),
            salida.encargado || salida.encargado_usuario_id
              ? el(
                  'div',
                  { className: 'outing-fact' },
                  renderUserChip({ usuarioId: salida.encargado_usuario_id, name: salida.encargado, size: 'sm' })
                )
              : null
          )
        : null,
      !pureVisual && pills.length ? el('div', { className: 'outing-pills' }, ...pills) : null,
      salida.foto_grupo_data
        ? el(
            'button',
            {
              type: 'button',
              className: 'outing-group-photo-card-wrap',
              title: 'Ver foto del grupo en grande',
              onClick: () => openOutingPhotoLightbox(salida),
            },
            el('img', {
              src: salida.foto_grupo_data,
              alt: `Foto del grupo — ${formatOutingDateLong(salida.fecha)}`,
              className: 'outing-group-photo-thumb',
              draggable: 'false',
            }),
            el(
              'span',
              { className: 'outing-group-photo-badge' },
              icon('camera', { size: pureVisual ? 16 : 12 }),
              !pureVisual ? el('span', { text: 'Foto del grupo' }) : null
            )
          )
        : null,
      el(
        'div',
        { className: 'outing-card-actions' },
        terr
          ? el(
              'button',
              {
                type: 'button',
                className: `btn ${featured ? 'btn-primary' : 'btn-secondary'} btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Ver territorio',
                ariaLabel: 'Ver territorio',
                onClick: () => openTerritoryFocus(salida.id),
              },
              icon('map', { size: pureVisual ? 22 : 15 }),
              !pureVisual ? el('span', { text: 'Ver territorio' }) : null
            )
          : null,
        isDatosSordos && personasVisitar.length
          ? el(
              'button',
              {
                type: 'button',
                className: `btn ${featured ? 'btn-primary' : 'btn-secondary'} btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: `Ver lista (${personasVisitar.length})`,
                ariaLabel: `Ver lista (${personasVisitar.length})`,
                onClick: () => openSalidaDetailModal(salida),
              },
              icon('users', { size: pureVisual ? 22 : 15 }),
              pureVisual ? el('strong', { text: String(personasVisitar.length) }) : el('span', { text: `Ver lista (${personasVisitar.length})` })
            )
          : null,
        isDatosSordos && !personasVisitar.length && canManagePredicacion && !pureVisual
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: () => openSalidaFormModal(salida),
              },
              icon('users', { size: 14 }),
              el('span', { text: 'Elegir sordos' })
            )
          : null,
        !isDatosSordos || !personasVisitar.length
          ? el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Ver detalles',
                ariaLabel: 'Ver detalles',
                onClick: () => openSalidaDetailModal(salida),
              },
              pureVisual ? icon('eye', { size: 20 }) : el('span', { text: 'Ver detalles' })
            )
          : null,
        meetingUrl
          ? el(
              'a',
              {
                href: meetingUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: isZoomCartas
                  ? `btn ${featured ? 'btn-primary' : 'btn-secondary'} btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim()
                  : `icon-action-btn ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: isZoomCartas ? 'Abrir sala de Zoom' : 'Cómo llegar al punto de encuentro',
                ariaLabel: isZoomCartas ? 'Abrir sala de Zoom' : `Abrir ${salida.punto_encuentro} en Maps`,
              },
              icon(isZoomCartas ? 'video' : 'navigation', { size: pureVisual ? 22 : 15 }),
              isZoomCartas && !pureVisual ? el('span', { text: 'Zoom' }) : null
            )
          : null,
        canReportOutingTerritory(salida)
          ? el(
              'button',
              {
                type: 'button',
                className: `btn btn-secondary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Marcar territorio finalizado o indicar manzanas faltantes (requiere confirmación)',
                ariaLabel: 'Reportar territorio',
                onClick: () => openCaptainTerritoryReportModal(salida),
              },
              icon('checkCircle', { size: pureVisual ? 20 : 14 }),
              !pureVisual ? el('span', { text: 'Reportar territorio' }) : null
            )
          : canProposeMarkOutingDone(salida)
            ? el(
                'button',
                {
                  type: 'button',
                  className: `btn btn-secondary btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                  title: 'Reportar esta salida como realizada (requiere confirmación del administrador)',
                  ariaLabel: 'Marcar realizada',
                  onClick: () => openCaptainMarkOutingDoneModal(salida),
                },
                icon('checkCircle', { size: pureVisual ? 20 : 14 }),
                !pureVisual ? el('span', { text: 'Marcar realizada' }) : null
              )
            : null,
        salida.estado !== 'cancelada'
          ? el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: 'Añadir esta salida a tu calendario',
                ariaLabel: 'Añadir esta salida a tu calendario',
                onClick: () => openAddToCalendarModal(buildSalidaCalendarEvent(salida)),
              },
              icon('calendarPlus', { size: pureVisual ? 20 : 14 }),
              !pureVisual ? el('span', { text: 'Calendario' }) : null
            )
          : null,
        canEditOutingGroupPhoto(salida)
          ? el(
              'button',
              {
                type: 'button',
                className: `btn btn-outline btn-sm ${pureVisual ? 'visual-icon-btn' : ''}`.trim(),
                title: salida.foto_grupo_data ? 'Cambiar foto del grupo' : 'Subir foto del grupo',
                ariaLabel: salida.foto_grupo_data ? 'Cambiar foto del grupo' : 'Subir foto del grupo',
                onClick: () => openOutingPhotoModal(salida),
              },
              icon('camera', { size: pureVisual ? 20 : 14 }),
              !pureVisual ? el('span', { text: salida.foto_grupo_data ? 'Cambiar foto' : 'Foto' }) : null
            )
          : null,
        isAdmin && terr && terr.estado !== 'completado' && !pureVisual
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                title: 'Marcar territorio como completado en el registro',
                onClick: async () => {
                  markTerritorioCompletado(salida.congregacion_id, terr.id, {
                    fecha: salida.fecha || todayIsoDate(),
                    encargado: salida.encargado || undefined,
                    encargado_usuario_id: salida.encargado_usuario_id || null,
                  });
                  await refreshReferenceData(false);
                  showToast(`${terr.nombre} marcado como completado.`, 'success');
                  await refreshAndRender();
                },
              },
              icon('checkCircle', { size: 14 }),
              el('span', { text: 'Completar' })
            )
          : null,
        canManagePredicacion
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn',
                title: predicacionRequiresApproval ? 'Proponer edición de salida' : 'Editar salida',
                ariaLabel: predicacionRequiresApproval ? 'Proponer edición de salida' : 'Editar salida',
                onClick: () => openSalidaFormModal(salida),
              },
              icon('edit', { size: pureVisual ? 19 : 15 })
            )
          : null,
        canManagePredicacion
          ? el(
              'button',
              {
                type: 'button',
                className: 'icon-action-btn is-danger',
                title: predicacionRequiresApproval ? 'Proponer eliminar salida' : 'Eliminar salida',
                ariaLabel: predicacionRequiresApproval ? 'Proponer eliminar salida' : 'Eliminar salida',
                onClick: () => confirmAndDeleteSalida(salida),
              },
              icon('trash', { size: pureVisual ? 19 : 15 })
            )
          : null
      )
    );
  }

  function renderOutingsListScreen() {
    destroyTerritoryMap();
    clearNode(container);

    const programadas = salidasData.programadas || [];
    const historial = salidasData.historial || [];
    const proxima = salidasData.proxima || null;
    const reuProgCount = (reunionesData.programadas || []).length;
    const evtProgCount = (eventosData.programados || []).length;

    const pureVisualList = getUiMode() === 'visual';
    const sectionSwitcher = el(
      'div',
      { className: 'programas-switcher', role: 'tablist', ariaLabel: 'Sección de Programas' },
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          ariaSelected: String(activeSection === 'predicacion'),
          ariaLabel: `Predicación (${programadas.length})`,
          title: 'Predicación',
          className: `programas-tab ${activeSection === 'predicacion' ? 'is-active' : ''}`.trim(),
          onClick: () => {
            if (activeSection === 'predicacion') return;
            activeSection = 'predicacion';
            renderOutingsListScreen();
          },
        },
        icon('compass', { size: pureVisualList ? 22 : 16 }),
        !pureVisualList ? el('span', { text: 'Predicación' }) : null,
        el('span', { className: 'programas-tab-count', text: String(programadas.length) })
      ),
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          ariaSelected: String(activeSection === 'reuniones'),
          ariaLabel: `Reuniones (${reuProgCount})`,
          title: 'Reuniones',
          className: `programas-tab ${activeSection === 'reuniones' ? 'is-active' : ''}`.trim(),
          onClick: () => {
            if (activeSection === 'reuniones') return;
            activeSection = 'reuniones';
            renderOutingsListScreen();
          },
        },
        icon('calendar', { size: pureVisualList ? 22 : 16 }),
        !pureVisualList ? el('span', { text: 'Reuniones' }) : null,
        el('span', { className: 'programas-tab-count', text: String(reuProgCount) })
      ),
      el(
        'button',
        {
          type: 'button',
          role: 'tab',
          ariaSelected: String(activeSection === 'eventos'),
          ariaLabel: `Eventos especiales (${evtProgCount})`,
          title: 'Eventos especiales (asambleas, Broadcasting, etc.)',
          className: `programas-tab ${activeSection === 'eventos' ? 'is-active' : ''}`.trim(),
          onClick: () => {
            if (activeSection === 'eventos') return;
            activeSection = 'eventos';
            renderOutingsListScreen();
          },
        },
        icon('sparkles', { size: pureVisualList ? 22 : 16 }),
        !pureVisualList ? el('span', { text: 'Eventos' }) : null,
        el('span', { className: 'programas-tab-count', text: String(evtProgCount) })
      )
    );

    const pendingBanner = renderPendingProposalsBanner({
      onResolved: async () => {
        await refreshAndRender();
      },
    });

    if (activeSection === 'reuniones') {
      const reuHost = el('div', { className: 'predicacion-stack' });
      renderReunionesSection(reuHost, {
        reunionesData,
        isAdmin,
        activeSubTab: activeReunionesTab,
        onSubTabChange: (nextSub) => {
          activeReunionesTab = nextSub;
          renderOutingsListScreen();
        },
        onMutated: async () => {
          await refreshAndRender();
        },
      });
      container.appendChild(el('div', { className: 'predicacion-stack' }, sectionSwitcher, pendingBanner, reuHost));
      return;
    }

    if (activeSection === 'eventos') {
      const evtHost = el('div', { className: 'predicacion-stack' });
      renderEventosSection(evtHost, {
        eventosData,
        isAdmin,
        activeSubTab: activeEventosTab,
        onSubTabChange: (nextSub) => {
          activeEventosTab = nextSub;
          renderOutingsListScreen();
        },
        onMutated: async () => {
          await refreshAndRender();
        },
      });
      container.appendChild(el('div', { className: 'predicacion-stack' }, sectionSwitcher, pendingBanner, evtHost));
      return;
    }

    const btnTabProx = el(
      'button',
      {
        type: 'button',
        className: `segment-btn ${activeTab === 'proximas' ? 'is-active' : ''}`.trim(),
        title: `Próximas (${programadas.length})`,
        ariaLabel: `Próximas (${programadas.length})`,
        onClick: () => {
          activeTab = 'proximas';
          renderOutingsListScreen();
        },
      },
      pureVisualList ? icon('clock', { size: 18 }) : null,
      el('span', { text: pureVisualList ? String(programadas.length) : `Próximas (${programadas.length})` })
    );
    const btnTabHist = el(
      'button',
      {
        type: 'button',
        className: `segment-btn ${activeTab === 'historial' ? 'is-active' : ''}`.trim(),
        title: `Historial (${historial.length})`,
        ariaLabel: `Historial (${historial.length})`,
        onClick: () => {
          activeTab = 'historial';
          renderOutingsListScreen();
        },
      },
      pureVisualList ? icon('checkCircle', { size: 18 }) : null,
      el('span', { text: pureVisualList ? String(historial.length) : `Historial (${historial.length})` })
    );

    const topBar = el(
      'div',
      { className: 'predicacion-topbar' },
      el('div', { className: 'segment-control', role: 'tablist', ariaLabel: 'Filtro de salidas' }, btnTabProx, btnTabHist),
      canManagePredicacion
        ? el(
            'button',
            {
              type: 'button',
              className: `btn btn-primary btn-sm ${pureVisualList ? 'visual-icon-btn' : ''}`.trim(),
              title: predicacionRequiresApproval ? 'Proponer salida' : 'Nueva salida',
              ariaLabel: predicacionRequiresApproval ? 'Proponer salida' : 'Nueva salida',
              onClick: () => openSalidaFormModal(null),
            },
            icon('plus', { size: pureVisualList ? 20 : 15 }),
            !pureVisualList ? el('span', { text: predicacionRequiresApproval ? 'Proponer salida' : 'Nueva salida' }) : null
          )
        : null
    );

    const stack = el('div', { className: 'predicacion-stack' }, sectionSwitcher, pendingBanner, topBar);

    if (activeTab === 'proximas') {
      if (!programadas.length) {
        stack.appendChild(
          el(
            'section',
            { className: 'card' },
            renderEmptyState(
              'No hay salidas programadas todavía',
              canManagePredicacion
                ? 'Programa la próxima salida indicando fecha, hora, punto de encuentro y territorio.'
                : 'Cuando se programe la próxima salida aparecerá aquí con su punto de encuentro y territorio.',
              canManagePredicacion
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-primary btn-sm',
                      onClick: () => openSalidaFormModal(null),
                    },
                    icon('plus', { size: 15 }),
                    el('span', { text: predicacionRequiresApproval ? 'Proponer salida' : 'Programar salida' })
                  )
                : navigateTo
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-secondary btn-sm',
                        onClick: () => navigateTo('congregaciones'),
                      },
                      icon('grid', { size: 15 }),
                      el('span', { text: 'Ver territorios y manzanas' })
                    )
                  : null
            )
          )
        );
      } else {
        if (proxima) {
          stack.appendChild(renderOutingCard(proxima, { featured: true }));
        }
        const rest = programadas.filter((s) => s.id !== proxima?.id);
        if (rest.length) {
          stack.appendChild(
            el('div', { className: 'outings-section-label', text: 'Otras salidas programadas' })
          );
          stack.appendChild(el('div', { className: 'outings-grid' }, rest.map((s) => renderOutingCard(s))));
        }
      }
    } else {
      if (!historial.length) {
        stack.appendChild(
          el(
            'section',
            { className: 'card' },
            renderEmptyState(
              'Sin historial de salidas aún',
              'Las salidas realizadas o canceladas se guardarán aquí.'
            )
          )
        );
      } else {
        stack.appendChild(el('div', { className: 'outings-grid' }, historial.map((s) => renderOutingCard(s))));
      }
    }

    container.appendChild(stack);
  }

  function renderCurrentScreen() {
    if (activeTerritorySalidaId) {
      const target = (salidasData.items || []).find((s) => s.id === activeTerritorySalidaId);
      if (target) {
        renderTerritoryFocusScreen(target);
        return;
      }
      activeTerritorySalidaId = null;
    }
    renderOutingsListScreen();
  }

  renderCurrentScreen();

  return () => {
    destroyTerritoryMap();
  };
}
