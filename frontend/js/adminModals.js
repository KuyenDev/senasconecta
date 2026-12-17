/**
 * Modales administrativos y flujos de edición de SeñasConecta (@KuyenDev):
 * - Login exclusivo con GitHub (Fine-Grained PAT)
 * - Revisión y publicación atómica en GitHub
 * - Formulario completo de Persona (con mapa selector + GPS + Google Maps)
 * - Registro rápido de visita
 * - Gestión de Localidades, Sectores y Zonas Territoriales
 * - Edición masiva en lote y hoja imprimible de territorio
 */

import {
  refreshReferenceData,
  syncDraftToCloudNow,
  syncRemoteDataFromCloud,
  syncRemoteDataFromGitHub,
} from './api.js';
import {
  isCloudBackendEnabled,
  loginAdminWithGitHubCloud,
} from './cloudApi.js';
import { closeModal, openModal, showToast } from './components.js';
import {
  addPersonaVisit,
  buildGitHubPublishFiles,
  bulkUpdatePersonas,
  createLocalidad,
  createPersona,
  createTerritorio,
  deleteLocalidad,
  deletePersona,
  deleteTerritorio,
  getPendingChangesSummary,
  markWorkingSnapshotPublished,
  renameSectorInLocalidad,
  restoreSavedLocalDraftIfAny,
  suggestTerritoryForPoint,
  updateLocalidad,
  updatePersona,
  updateTerritorio,
} from './dataStore.js';
import {
  GITHUB_CONFIG,
  publishFilesToGitHub,
  saveAuthSession,
  verifyGitHubAdminToken,
} from './githubSync.js';
import { icon } from './icons.js';
import { loadLeafletAssets } from './leafletLoader.js';
import { state } from './state.js';
import {
  clearNode,
  createBadge,
  el,
  formatDate,
  fullName,
  getCategoryLabel,
  getStatusBadgeClass,
  hasCoords,
  parseCoordsFromInput,
  parseTagsInput,
  todayIsoDate,
  triBoolLabel,
} from './utils.js';

const SUGGESTED_TAGS = [
  'Estudio bíblico',
  'Prioritario',
  'Adulto mayor',
  'Familia oyente',
  'Videollamada',
  'Joven',
  'Visitar acompañado',
];

const TERRITORY_COLORS = [
  '#123a69',
  '#245a8d',
  '#4e8d70',
  '#2e7d9b',
  '#1f593f',
  '#3574a8',
  '#3e7c63',
  '#527799',
];

const VISIT_TYPES = [
  { value: 'visita_presencial', label: 'Visita presencial' },
  { value: 'videollamada_lsch', label: 'Videollamada en LSCh' },
  { value: 'mensaje_whatsapp', label: 'Mensaje / WhatsApp' },
  { value: 'no_encontrado', label: 'No se encontraba en casa' },
  { value: 'revisita_estudio', label: 'Revisita / Estudio' },
  { value: 'otro', label: 'Otro contacto' },
];

function createChoiceChips(options, initialValue, onChange) {
  let current = initialValue;
  const wrap = el('div', { className: 'choice-chips', role: 'radiogroup' });
  const buttons = [];

  for (const opt of options) {
    const btn = el(
      'button',
      {
        type: 'button',
        className: `choice-chip ${opt.value === current ? 'is-active' : ''}`.trim(),
        role: 'radio',
        ariaChecked: String(opt.value === current),
        onClick: () => {
          current = opt.value;
          for (const b of buttons) {
            const active = b.val === current;
            b.node.classList.toggle('is-active', active);
            b.node.setAttribute('aria-checked', String(active));
          }
          if (onChange) onChange(current);
        },
      },
      opt.iconName ? icon(opt.iconName, { size: 14 }) : null,
      el('span', { text: opt.label })
    );
    buttons.push({ val: opt.value, node: btn });
    wrap.appendChild(btn);
  }

  return {
    node: wrap,
    getValue: () => current,
  };
}

export function openConfirmModal({
  title = 'Confirmar acción',
  message = '¿Deseas continuar?',
  confirmLabel = 'Confirmar',
  danger = false,
  onConfirm,
}) {
  const body = el('p', { style: { margin: 0, color: 'var(--text-secondary)' }, text: message });
  const btnCancel = el('button', {
    type: 'button',
    className: 'btn btn-outline',
    text: 'Cancelar',
    onClick: closeModal,
  });
  const btnOk = el('button', {
    type: 'button',
    className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
    text: confirmLabel,
    onClick: async () => {
      closeModal();
      if (onConfirm) await onConfirm();
    },
  });
  openModal({
    title,
    size: 'sm',
    body,
    footer: [btnCancel, btnOk],
  });
}

// ============================================================================
// 1. Login exclusivo con GitHub (@KuyenDev)
// ============================================================================

export function openGitHubLoginModal({ onSuccess } = {}) {
  const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
  const tokenInput = el('input', {
    id: 'gh-pat-input',
    type: 'password',
    className: 'input',
    placeholder: 'github_pat_... o ghp_...',
    autocomplete: 'off',
    spellcheck: 'false',
  });

  const btnToggleShow = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-sm',
    text: 'Mostrar',
    onClick: () => {
      const showing = tokenInput.type === 'text';
      tokenInput.type = showing ? 'password' : 'text';
      btnToggleShow.textContent = showing ? 'Mostrar' : 'Ocultar';
    },
  });

  const isCloud = isCloudBackendEnabled();
  const chkRemember = el('input', {
    id: 'gh-remember-device',
    type: 'checkbox',
    checked: isCloud,
  });

  const btnSubmit = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Verificar y entrar como @KuyenDev',
  });

  async function doLogin() {
    errorBox.classList.add('hidden');
    const rawToken = tokenInput.value.trim();
    if (!rawToken) {
      errorBox.textContent = 'Pega tu token personal de GitHub para continuar.';
      errorBox.classList.remove('hidden');
      tokenInput.focus();
      return;
    }

    btnSubmit.disabled = true;
    btnSubmit.textContent = 'Verificando con GitHub…';

    try {
      const remember = Boolean(chkRemember.checked);

      if (isCloud) {
        const cloudSession = await loginAdminWithGitHubCloud(rawToken, remember);
        state.auth = {
          role: 'admin',
          isAdmin: true,
          token: cloudSession.token,
          user: cloudSession.user,
          repo: `${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo}`,
          headSha: null,
          remember,
          lastPublish: state.auth.lastPublish || null,
        };
        try {
          await syncRemoteDataFromCloud({ forceReload: true });
        } catch {
          await refreshReferenceData(false);
        }
        const restoredDraft = restoreSavedLocalDraftIfAny();
        await refreshReferenceData(false);
        if (restoredDraft) {
          syncDraftToCloudNow().catch(() => {});
        }
        closeModal();
        showToast(
          restoredDraft
            ? `Bienvenido @${cloudSession.user.login}. Sincronizando cambios pendientes en Cloudflare D1…`
            : `Sesión iniciada como @${cloudSession.user.login}. Tus cambios se guardan automáticamente en la nube.`,
          'success'
        );
        if (onSuccess) await onSuccess(cloudSession);
        return;
      }

      const session = await verifyGitHubAdminToken(rawToken);
      state.auth = {
        role: 'admin',
        isAdmin: true,
        token: session.token,
        user: session.user,
        repo: session.repo,
        headSha: session.headSha,
        remember,
        lastPublish: state.auth.lastPublish || null,
      };
      saveAuthSession({ token: session.token, user: session.user, remember });

      // Sincronizar con el contenido exacto más reciente de GitHub (evita caché de Pages)
      try {
        await syncRemoteDataFromGitHub(session.token);
      } catch {
        await refreshReferenceData(false);
      }
      const restoredDraft = restoreSavedLocalDraftIfAny();
      await refreshReferenceData(false);

      closeModal();
      showToast(
        restoredDraft
          ? `Bienvenido @${session.user.login}. Se recuperó tu borrador local sin publicar.`
          : `Sesión iniciada como @${session.user.login}. Modo edición activado.`,
        'success'
      );
      if (onSuccess) await onSuccess(session);
    } catch (err) {
      errorBox.textContent = err.message || 'No se pudo validar tu cuenta GitHub.';
      errorBox.classList.remove('hidden');
    } finally {
      btnSubmit.disabled = false;
      btnSubmit.textContent = 'Verificar y entrar como @KuyenDev';
    }
  }

  btnSubmit.addEventListener('click', doLogin);
  tokenInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doLogin();
    }
  });

  const body = el(
    'div',
    { style: { display: 'grid', gap: '14px' } },
    el(
      'div',
      { className: 'alert alert-info', style: { marginBottom: 0 } },
      isCloud
        ? `Acceso exclusivo para @${GITHUB_CONFIG.owner}. Tu token se valida una sola vez contra GitHub (no se guarda en el navegador) y cada cambio se guarda automáticamente al instante en Cloudflare D1.`
        : `Acceso exclusivo para el encargado del grupo (@${GITHUB_CONFIG.owner}). Tus cambios se guardan directamente en el repositorio ${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo} sin servidores intermedios.`
    ),
    errorBox,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label', for: 'gh-pat-input', text: 'Token personal de GitHub (Fine-Grained PAT)' }),
      el('div', { style: { display: 'flex', gap: '8px' } }, tokenInput, btnToggleShow)
    ),
    el(
      'label',
      { className: 'checkbox-row', for: 'gh-remember-device' },
      chkRemember,
      el('span', {
        text: 'Recordar sesión en este dispositivo (úsalo solo en tu teléfono o computador personal)',
      })
    ),
    el(
      'details',
      { className: 'helper-details' },
      el('summary', { text: '¿Cómo crear tu token en 30 segundos? (solo la primera vez)' }),
      el(
        'ol',
        { className: 'helper-steps' },
        el(
          'li',
          {},
          'Abre ',
          el('a', {
            href: GITHUB_CONFIG.createTokenUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: 'GitHub → Fine-grained personal access tokens',
          }),
          ' con tu cuenta @KuyenDev.'
        ),
        el(
          'li',
          {},
          isCloud
            ? 'No necesitas permisos de escritura en repositorios: basta con generar un token con tu cuenta @KuyenDev (si ya tienes uno creado para Señas Osorno, también sirve).'
            : 'En "Repository access" selecciona "Only select repositories" → ',
          isCloud ? null : el('strong', { text: 'senasconecta' }),
          isCloud ? null : '.'
        ),
        isCloud
          ? null
          : el(
              'li',
              {},
              'En "Repository permissions" activa ',
              el('strong', { text: 'Contents: Read and write' }),
              ' (y opcionalmente Actions: Read-only), presiona Generate token y pégalo arriba.'
            )
      )
    )
  );

  openModal({
    title: 'Iniciar sesión con GitHub',
    size: 'sm',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnSubmit,
    ],
  });
}

// ============================================================================
// 2. Revisión y Publicación Atómica en GitHub
// ============================================================================

function buildDefaultCommitMessage(summary) {
  const parts = [];
  if (summary.personas.added.length) parts.push(`+${summary.personas.added.length} persona(s)`);
  if (summary.personas.updated.length) parts.push(`${summary.personas.updated.length} ficha(s) editadas`);
  if (summary.personas.deleted.length) parts.push(`-${summary.personas.deleted.length} eliminada(s)`);
  if (summary.localidades.added.length || summary.localidades.updated.length || summary.localidades.deleted.length) {
    parts.push('actualización de localidades');
  }
  if (summary.territorios.added.length || summary.territorios.updated.length || summary.territorios.deleted.length) {
    parts.push('actualización de límites territoriales');
  }
  if (summary.congregaciones?.added?.length || summary.congregaciones?.updated?.length || summary.congregaciones?.deleted?.length) {
    parts.push('territorios y manzanas de congregaciones');
  }
  if (summary.salidas?.added?.length || summary.salidas?.updated?.length || summary.salidas?.deleted?.length) {
    parts.push('salidas de predicación');
  }
  if (summary.reuniones?.added?.length || summary.reuniones?.updated?.length || summary.reuniones?.deleted?.length) {
    parts.push('programa de reuniones');
  }
  if (summary.categoriasChanged) parts.push('categorías');
  if (summary.metaChanged) parts.push('configuración');
  return parts.length
    ? `Actualizar Señas Osorno: ${parts.join(', ')}`
    : `Actualizar datos territoriales (${todayIsoDate()})`;
}

export function openPublishReviewModal({ onPublished } = {}) {
  const summary = getPendingChangesSummary();
  if (!summary.hasChanges) {
    showToast('No hay cambios pendientes por publicar.', 'info');
    return;
  }

  const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });
  const conflictActions = el('div', { className: 'hidden', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });

  const msgInput = el('input', {
    id: 'gh-commit-msg',
    type: 'text',
    className: 'input',
    value: buildDefaultCommitMessage(summary),
    placeholder: 'Describe brevemente los cambios realizados…',
  });

  function renderDiffSection(label, group) {
    const total = group.added.length + group.updated.length + group.deleted.length;
    if (!total) return null;
    const rows = [
      ...group.added.map((x) => ({ tag: 'Nuevo', cls: 'badge-success', text: x.codigo ? `${x.codigo} · ${x.nombre}` : x.nombre })),
      ...group.updated.map((x) => ({ tag: 'Editado', cls: 'badge-warning', text: x.codigo ? `${x.codigo} · ${x.nombre}` : x.nombre })),
      ...group.deleted.map((x) => ({ tag: 'Eliminado', cls: 'badge-danger', text: x.codigo ? `${x.codigo} · ${x.nombre}` : x.nombre })),
    ];
    return el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', text: `${label} (${total})` }),
      el(
        'ul',
        { className: 'activity-list' },
        rows.slice(0, 20).map((r) =>
          el(
            'li',
            { className: 'activity-item' },
            el('span', { text: r.text }),
            createBadge(r.tag, r.cls)
          )
        ),
        rows.length > 20
          ? el('li', { className: 'activity-item field-hint', text: `… y ${rows.length - 20} cambio(s) más.` })
          : null
      )
    );
  }

  const isCloud = isCloudBackendEnabled();
  const btnPublish = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isCloud
      ? `Guardar ${summary.totalCount} cambio(s) en la nube`
      : `Publicar ${summary.totalCount} cambio(s) en GitHub`,
  });

  async function executePublish(force = false) {
    errorBox.classList.add('hidden');
    conflictActions.classList.add('hidden');
    clearNode(conflictActions);

    btnPublish.disabled = true;
    btnPublish.textContent = isCloud ? 'Guardando en Cloudflare D1…' : 'Publicando commit atómico…';

    try {
      if (isCloud) {
        const result = await syncDraftToCloudNow({ message: msgInput.value.trim() });
        closeModal();
        showToast(
          `Cambios guardados en Cloudflare D1 (rev. ${result?.revision || state.cloudSync.revision || ''}).`,
          'success'
        );
        if (onPublished) await onPublished(result);
        return;
      }

      const { metaOut, files } = buildGitHubPublishFiles();
      const result = await publishFilesToGitHub({
        token: state.auth.token,
        files,
        message: msgInput.value.trim(),
        expectedHeadSha: state.auth.headSha,
        force,
      });

      markWorkingSnapshotPublished(metaOut);
      state.auth.headSha = result.commitSha;
      state.auth.lastPublish = result;
      await refreshReferenceData(false);

      closeModal();
      showToast(
        `Publicado en GitHub (${result.shortSha}). GitHub Pages actualizará el sitio en ~1 minuto.`,
        'success'
      );
      if (onPublished) await onPublished(result);
    } catch (err) {
      errorBox.textContent = err.message || (isCloud ? 'No se pudieron guardar los cambios en la nube.' : 'No se pudieron publicar los cambios en GitHub.');
      errorBox.classList.remove('hidden');

      if (!isCloud && err.code === 'REMOTE_CONFLICT') {
        conflictActions.classList.remove('hidden');
        conflictActions.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: 'Publicar igualmente (sobrescribir cambios remotos)',
            onClick: () => executePublish(true),
          })
        );
      }
    } finally {
      btnPublish.disabled = false;
      btnPublish.textContent = isCloud
        ? `Guardar ${summary.totalCount} cambio(s) en la nube`
        : `Publicar ${summary.totalCount} cambio(s) en GitHub`;
    }
  }

  btnPublish.addEventListener('click', () => executePublish(false));

  const body = el(
    'div',
    { style: { display: 'grid', gap: '12px' } },
    el(
      'div',
      { className: 'alert alert-info', style: { marginBottom: 0 } },
      isCloud
        ? 'Estos cambios pendientes se guardarán inmediatamente en la base de datos segura Cloudflare D1 (api.senasosorno.cl).'
        : `Todos tus cambios se subirán juntos en 1 solo commit atómico a ${GITHUB_CONFIG.owner}/${GITHUB_CONFIG.repo} (${GITHUB_CONFIG.branch}), activando una única publicación en GitHub Pages.`
    ),
    errorBox,
    conflictActions,
    renderDiffSection('Personas', summary.personas),
    renderDiffSection('Localidades', summary.localidades),
    renderDiffSection('Zonas territoriales', summary.territorios),
    summary.congregaciones ? renderDiffSection('Congregaciones (territorios y manzanas)', summary.congregaciones) : null,
    summary.salidas ? renderDiffSection('Salidas de predicación', summary.salidas) : null,
    summary.reuniones ? renderDiffSection('Reuniones y asignaciones', summary.reuniones) : null,
    summary.categoriasChanged || summary.metaChanged
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: 'Configuración y categorías' }),
          el('p', {
            className: 'field-hint',
            text: [
              summary.categoriasChanged ? 'Categorías personalizadas actualizadas.' : '',
              summary.metaChanged ? 'Metadatos del grupo actualizados.' : '',
            ]
              .filter(Boolean)
              .join(' '),
          })
        )
      : null,
    el(
      'div',
      { className: 'field' },
      el('label', { className: 'field-label', for: 'gh-commit-msg', text: isCloud ? 'Nota para la bitácora (opcional)' : 'Mensaje del commit en GitHub' }),
      msgInput
    )
  );

  openModal({
    title: isCloud ? 'Sincronizar cambios pendientes en la nube' : 'Revisar y publicar cambios en GitHub',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Seguir editando', onClick: closeModal }),
      btnPublish,
    ],
  });
}

// ============================================================================
// 3. Formulario completo de Persona (Crear / Editar) con Mapa Picker + GPS
// ============================================================================

function collectExistingSectors(localidadId = '') {
  // Recolectar sectores conocidos desde el estado o localidades
  const sectors = new Set();
  for (const t of state.territorios || []) {
    if (t.sector && (!localidadId || String(t.localidad_id ?? '') === String(localidadId))) {
      sectors.add(t.sector);
    }
  }
  return Array.from(sectors).sort((a, b) => a.localeCompare(b, 'es'));
}

export function openPersonFormModal({
  person = null,
  presetCoords = null,
  presetLocalidadId = null,
  presetSector = '',
  allPersonas = [],
  onSaved,
} = {}) {
  const isEdit = Boolean(person);
  const errorBox = el('div', { className: 'alert alert-error hidden', role: 'alert' });

  const initialLat = person?.latitud ?? presetCoords?.latitud ?? '';
  const initialLng = person?.longitud ?? presetCoords?.longitud ?? '';
  const initialLocId =
    person?.localidad_id !== undefined && person?.localidad_id !== null
      ? String(person.localidad_id)
      : presetLocalidadId !== null && presetLocalidadId !== undefined
        ? String(presetLocalidadId)
        : '';

  // Campos de identidad y territorio
  const inCodigo = el('input', {
    id: 'pf-codigo',
    type: 'text',
    className: 'input',
    value: person?.codigo_interno || '',
    placeholder: 'Automático (ej. SC-0073)',
  });
  const inNombre = el('input', {
    id: 'pf-nombre',
    type: 'text',
    className: 'input',
    required: true,
    value: person?.nombre || '',
    placeholder: 'Nombre o referencia principal',
  });
  const inApellido = el('input', {
    id: 'pf-apellido',
    type: 'text',
    className: 'input',
    value: person?.apellido || '',
    placeholder: 'Apellido (opcional)',
  });

  const selLoc = el(
    'select',
    { id: 'pf-localidad', className: 'select' },
    el('option', { value: '', text: 'Sin localidad asignada' }),
    (state.localidades || []).map((l) => el('option', { value: String(l.id), text: l.nombre }))
  );
  selLoc.value = initialLocId;

  const sectorListId = 'pf-sector-datalist';
  const sectorDatalist = el('datalist', { id: sectorListId });
  function refreshSectorSuggestions() {
    clearNode(sectorDatalist);
    const chosenLoc = selLoc.value;
    const set = new Set(collectExistingSectors(chosenLoc));
    for (const p of allPersonas || []) {
      if (p.sector && (!chosenLoc || String(p.localidad_id ?? '') === chosenLoc)) {
        set.add(p.sector);
      }
    }
    for (const s of Array.from(set).sort((a, b) => a.localeCompare(b, 'es'))) {
      sectorDatalist.appendChild(el('option', { value: s }));
    }
  }
  refreshSectorSuggestions();
  selLoc.addEventListener('change', refreshSectorSuggestions);

  const inSector = el('input', {
    id: 'pf-sector',
    type: 'text',
    className: 'input',
    list: sectorListId,
    value: person?.sector ?? presetSector ?? '',
    placeholder: 'Ej. Rahue Bajo, Francke, Los Notros…',
  });
  const inDireccion = el('input', {
    id: 'pf-direccion',
    type: 'text',
    className: 'input',
    value: person?.direccion || '',
    placeholder: 'Calle, pasaje y numeración',
  });
  const inReferencia = el('input', {
    id: 'pf-referencia',
    type: 'text',
    className: 'input',
    value: person?.referencia_acceso || '',
    placeholder: 'Ej. Casa esquina portón madera, tocar timbre o escribir por WhatsApp',
  });
  const inTelefono = el('input', {
    id: 'pf-telefono',
    type: 'tel',
    className: 'input',
    value: person?.telefono || '',
    placeholder: 'Ej. +56 9 1234 5678 (para WhatsApp / videollamada)',
  });
  const inDisponibilidad = el('input', {
    id: 'pf-disponibilidad',
    type: 'text',
    className: 'input',
    value: person?.disponibilidad || '',
    placeholder: 'Ej. Tardes después de las 17:00 o sábados',
  });

  // Campos de ubicación / mapa
  const inMapPaste = el('input', {
    id: 'pf-map-url',
    type: 'text',
    className: 'input',
    value: person?.mapa_url || '',
    placeholder: 'Pega un link de Google Maps o "-40.5739, -73.1335"',
  });
  const inLat = el('input', {
    id: 'pf-lat',
    type: 'number',
    step: '0.000001',
    className: 'input',
    value: initialLat === '' ? '' : String(initialLat),
    placeholder: '-40.573900',
  });
  const inLng = el('input', {
    id: 'pf-lng',
    type: 'number',
    step: '0.000001',
    className: 'input',
    value: initialLng === '' ? '' : String(initialLng),
    placeholder: '-73.133500',
  });

  const geoHint = el('p', { className: 'field-hint', style: { margin: 0 } });
  const pickerMapWrap = el('div', { className: 'mini-map-picker hidden' });
  let pickerMap = null;
  let pickerMarker = null;

  function applyCoordsToInputs(lat, lng, autoSuggest = true) {
    const rLat = Math.round(Number(lat) * 1e6) / 1e6;
    const rLng = Math.round(Number(lng) * 1e6) / 1e6;
    inLat.value = String(rLat);
    inLng.value = String(rLng);
    inMapPaste.value = `https://www.google.com/maps/search/?api=1&query=${rLat},${rLng}`;
    if (autoSuggest) {
      const suggestion = suggestTerritoryForPoint(rLat, rLng);
      if (suggestion) {
        if (!selLoc.value && suggestion.localidad_id) {
          selLoc.value = String(suggestion.localidad_id);
          refreshSectorSuggestions();
        }
        if (!inSector.value.trim() && suggestion.sector) {
          inSector.value = suggestion.sector;
        }
        geoHint.textContent = `Zona detectada automáticamente: ${suggestion.territorio.nombre}`;
      } else {
        geoHint.textContent = `Coordenadas fijadas: ${rLat}, ${rLng}`;
      }
    }
  }

  const btnExtractCoords = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-xs',
    text: 'Extraer coordenadas',
    onClick: () => {
      const extracted = parseCoordsFromInput(inMapPaste.value);
      if (!extracted) {
        showToast('No se detectaron coordenadas en ese texto. Prueba copiando el enlace completo de Google Maps.', 'info');
        return;
      }
      applyCoordsToInputs(extracted.latitud, extracted.longitud, true);
      if (pickerMap && pickerMarker) {
        pickerMarker.setLatLng([extracted.latitud, extracted.longitud]);
        pickerMap.setView([extracted.latitud, extracted.longitud], 16);
      }
      showToast('Coordenadas extraídas automáticamente.', 'success');
    },
  });

  const btnUseGps = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-xs',
    text: 'Usar mi GPS actual',
    onClick: () => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        showToast('Tu navegador no admite geolocalización GPS.', 'error');
        return;
      }
      btnUseGps.disabled = true;
      btnUseGps.textContent = 'Obteniendo GPS…';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          btnUseGps.disabled = false;
          btnUseGps.textContent = 'Usar mi GPS actual';
          applyCoordsToInputs(pos.coords.latitude, pos.coords.longitude, true);
          if (pickerMap && window.L) {
            const pt = [pos.coords.latitude, pos.coords.longitude];
            if (pickerMarker) pickerMarker.setLatLng(pt);
            else pickerMarker = window.L.marker(pt, { draggable: true }).addTo(pickerMap);
            pickerMap.setView(pt, 16);
          }
          showToast('Ubicación GPS capturada.', 'success');
        },
        () => {
          btnUseGps.disabled = false;
          btnUseGps.textContent = 'Usar mi GPS actual';
          showToast('No se pudo obtener tu ubicación GPS (verifica permisos).', 'error');
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    },
  });

  const btnOpenPicker = el('button', {
    type: 'button',
    className: 'btn btn-outline btn-xs',
    text: 'Elegir punto en el mapa',
    onClick: async () => {
      const isHidden = pickerMapWrap.classList.contains('hidden');
      if (!isHidden) {
        pickerMapWrap.classList.add('hidden');
        btnOpenPicker.textContent = 'Elegir punto en el mapa';
        return;
      }
      pickerMapWrap.classList.remove('hidden');
      btnOpenPicker.textContent = 'Ocultar mini-mapa';
      if (pickerMap) {
        setTimeout(() => pickerMap.invalidateSize(), 60);
        return;
      }
      try {
        const L = await loadLeafletAssets();
        clearNode(pickerMapWrap);
        const startLat = Number(inLat.value) || -40.5739;
        const startLng = Number(inLng.value) || -73.1335;
        pickerMap = L.map(pickerMapWrap).setView([startLat, startLng], inLat.value ? 16 : 13);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap',
          maxZoom: 19,
        }).addTo(pickerMap);

        const placePin = (lat, lng) => {
          if (!pickerMarker) {
            pickerMarker = L.marker([lat, lng], { draggable: true }).addTo(pickerMap);
            pickerMarker.on('dragend', () => {
              const p = pickerMarker.getLatLng();
              applyCoordsToInputs(p.lat, p.lng, true);
            });
          } else {
            pickerMarker.setLatLng([lat, lng]);
          }
          applyCoordsToInputs(lat, lng, true);
        };

        if (inLat.value && inLng.value) {
          placePin(startLat, startLng);
        }
        pickerMap.on('click', (ev) => {
          placePin(ev.latlng.lat, ev.latlng.lng);
        });
        setTimeout(() => pickerMap?.invalidateSize(), 120);
      } catch (err) {
        geoHint.textContent = err.message;
      }
    },
  });

  // Campos de comunicación (selectores visuales + nivel condicional)
  const selMedio = el(
    'select',
    { id: 'pf-medio', className: 'select' },
    el('option', { value: '', text: 'Sin especificar' }),
    (state.categorias.medio_comunicacion || [])
      .filter((c) => c.activa !== 0)
      .map((c) => el('option', { value: c.clave, text: c.etiqueta }))
  );
  selMedio.value = person?.medio_comunicacion || '';

  const selNivel = el(
    'select',
    { id: 'pf-nivel', className: 'select' },
    el('option', { value: '', text: 'Sin especificar' }),
    (state.categorias.nivel_lsch || [])
      .filter((c) => c.activa !== 0)
      .map((c) => el('option', { value: c.clave, text: c.etiqueta }))
  );
  selNivel.value = person?.nivel_lsch || '';

  const initialLschVal = person?.usa_lsch === 1 ? '1' : person?.usa_lsch === 0 ? '0' : '';
  const nivelFieldWrap = el(
    'div',
    { className: `field ${initialLschVal === '1' || person?.nivel_lsch ? '' : 'hidden'}`.trim() },
    el('label', { className: 'field-label', for: 'pf-nivel', text: 'Nivel de LSCh' }),
    selNivel
  );

  const lschChips = createChoiceChips(
    [
      { value: '1', label: 'Sí', iconName: 'lsch' },
      { value: '0', label: 'No' },
      { value: '', label: 'Por confirmar' },
    ],
    initialLschVal,
    (val) => {
      const showNivel = val === '1' || Boolean(selNivel.value);
      nivelFieldWrap.classList.toggle('hidden', !showNivel);
      if (val === '0') {
        selNivel.value = '';
        nivelFieldWrap.classList.add('hidden');
      }
    }
  );

  const escritaChips = createChoiceChips(
    [
      { value: '1', label: 'Sí', iconName: 'writtenText' },
      { value: '0', label: 'No' },
      { value: '', label: 'Por confirmar' },
    ],
    person?.prefiere_escrita === 1 ? '1' : person?.prefiere_escrita === 0 ? '0' : ''
  );

  const interpChips = createChoiceChips(
    [
      { value: '1', label: 'Sí', iconName: 'interpreter' },
      { value: '0', label: 'No' },
      { value: '', label: 'Por confirmar' },
    ],
    person?.necesita_interpretacion === 1 ? '1' : person?.necesita_interpretacion === 0 ? '0' : ''
  );

  const inObsComm = el('textarea', {
    id: 'pf-obs-comm',
    className: 'textarea',
    rows: 2,
    value: person?.observaciones_comunicacion || '',
    placeholder: 'Ej. Señas naturales, apoyo visual o familia oyente…',
  });

  // Estado visual por chips + fechas, etiquetas y notas
  const estadoOptions = (state.categorias.estado_registro || [])
    .filter((c) => c.activa !== 0)
    .map((c) => ({ value: c.clave, label: c.etiqueta }));
  const estadoChips = createChoiceChips(estadoOptions, person?.estado || 'por_confirmar');

  const inFechaInc = el('input', {
    id: 'pf-fecha-inc',
    type: 'date',
    className: 'input',
    value: person?.fecha_incorporacion || (isEdit ? '' : todayIsoDate()),
  });
  const inFechaVisita = el('input', {
    id: 'pf-fecha-visita',
    type: 'date',
    className: 'input',
    value: person?.fecha_ultima_visita || '',
  });
  const inProxAccion = el('input', {
    id: 'pf-prox-accion',
    type: 'text',
    className: 'input',
    value: person?.proxima_accion || '',
    placeholder: 'Ej. Volver el sábado con video en LSCh',
  });
  const inEtiquetas = el('input', {
    id: 'pf-etiquetas',
    type: 'text',
    className: 'input',
    value: (person?.etiquetas || []).join(', '),
    placeholder: 'Separadas por coma (ej. Estudio bíblico, Prioritario)',
  });

  const tagChipsWrap = el(
    'div',
    { className: 'chip-group', style: { marginTop: '6px' } },
    SUGGESTED_TAGS.map((tag) =>
      el('button', {
        type: 'button',
        className: 'chip-btn',
        text: `+ ${tag}`,
        onClick: () => {
          const current = parseTagsInput(inEtiquetas.value);
          if (!current.some((t) => t.toLowerCase() === tag.toLowerCase())) {
            current.push(tag);
            inEtiquetas.value = current.join(', ');
          }
        },
      })
    )
  );

  const inObs = el('textarea', {
    id: 'pf-obs',
    className: 'textarea',
    rows: 3,
    value: person?.observaciones || '',
    placeholder: 'Notas generales, situación familiar, referencias importantes…',
  });

  const chkConsent = el('input', {
    id: 'pf-consent',
    type: 'checkbox',
    checked: person ? Boolean(person.consentimiento_registrado) : true,
  });

  const btnSave = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Guardar cambios en borrador' : 'Agregar persona al borrador',
  });

  btnSave.addEventListener('click', async () => {
    errorBox.classList.add('hidden');
    try {
      const payload = {
        codigo_interno: inCodigo.value.trim(),
        nombre: inNombre.value.trim(),
        apellido: inApellido.value.trim(),
        localidad_id: selLoc.value,
        sector: inSector.value.trim(),
        direccion: inDireccion.value.trim(),
        referencia_acceso: inReferencia.value.trim(),
        telefono: inTelefono.value.trim(),
        disponibilidad: inDisponibilidad.value.trim(),
        latitud: inLat.value === '' ? null : Number(inLat.value),
        longitud: inLng.value === '' ? null : Number(inLng.value),
        mapa_url: inMapPaste.value.trim(),
        medio_comunicacion: selMedio.value,
        usa_lsch: lschChips.getValue() === '' ? null : Number(lschChips.getValue()),
        nivel_lsch: selNivel.value,
        prefiere_escrita: escritaChips.getValue() === '' ? null : Number(escritaChips.getValue()),
        necesita_interpretacion: interpChips.getValue() === '' ? null : Number(interpChips.getValue()),
        observaciones_comunicacion: inObsComm.value.trim(),
        estado: estadoChips.getValue(),
        fecha_incorporacion: inFechaInc.value,
        fecha_ultima_visita: inFechaVisita.value,
        proxima_accion: inProxAccion.value.trim(),
        etiquetas: parseTagsInput(inEtiquetas.value),
        observaciones: inObs.value.trim(),
        consentimiento_registrado: chkConsent.checked ? 1 : 0,
      };

      const saved = isEdit ? updatePersona(person.id, payload) : createPersona(payload);
      await refreshReferenceData(false);
      closeModal();
      showToast(
        isEdit
          ? `Ficha de ${fullName(saved)} actualizada (pendiente de publicar en GitHub).`
          : `${fullName(saved)} (${saved.codigo_interno}) agregada al borrador.`,
        'success'
      );
      if (onSaved) await onSaved(saved);
    } catch (err) {
      errorBox.textContent = err.message || 'Revisa los datos ingresados.';
      errorBox.classList.remove('hidden');
    }
  });

  const hasExtraInfo = Boolean(
    person &&
      (person.telefono ||
        person.disponibilidad ||
        person.referencia_acceso ||
        person.observaciones_comunicacion ||
        person.fecha_ultima_visita)
  );

  const extraDetailsDisclosure = el(
    'details',
    { className: 'clean-disclosure', open: hasExtraInfo },
    el(
      'summary',
      {},
      el('span', { text: 'Más campos (teléfono, horario, referencia, fechas, código)' }),
      icon('chevronDown', { size: 15 })
    ),
    el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-telefono', text: 'Teléfono / WhatsApp' }), inTelefono),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-disponibilidad', text: 'Disponibilidad' }), inDisponibilidad)
      ),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-referencia', text: 'Referencia de acceso' }), inReferencia),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-obs-comm', text: 'Notas de comunicación' }), inObsComm),
      el(
        'div',
        { className: 'form-grid-3' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-codigo', text: 'Código interno' }), inCodigo),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-fecha-visita', text: 'Última visita' }), inFechaVisita),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-fecha-inc', text: 'Incorporación' }), inFechaInc)
      ),
      el('label', { className: 'checkbox-row', for: 'pf-consent' }, chkConsent, el('span', { text: 'Consentimiento de contacto registrado' }))
    )
  );

  const body = el(
    'div',
    { className: 'admin-form-stack' },
    errorBox,
    sectorDatalist,
    el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('user', { size: 15 }), el('span', { text: 'Persona y estado' })),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-nombre', text: 'Nombre *' }), inNombre),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-apellido', text: 'Apellido' }), inApellido)
      ),
      el(
        'div',
        { className: 'form-grid-2', style: { marginTop: '10px' } },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-localidad', text: 'Localidad' }), selLoc),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-sector', text: 'Sector' }), inSector)
      ),
      el('div', { className: 'field', style: { marginTop: '10px' } }, el('label', { className: 'field-label', for: 'pf-direccion', text: 'Dirección' }), inDireccion),
      el(
        'div',
        { className: 'field', style: { marginTop: '10px' } },
        el('span', { className: 'field-label', text: 'Estado' }),
        estadoChips.node
      )
    ),
    el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('pin', { size: 15 }), el('span', { text: 'Ubicación en mapa' })),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'field-label', for: 'pf-map-url', text: 'Enlace Google Maps o coordenadas' }),
        inMapPaste
      ),
      el('div', { className: 'row-actions', style: { margin: '8px 0' } }, btnExtractCoords, btnUseGps, btnOpenPicker),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-lat', text: 'Latitud' }), inLat),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-lng', text: 'Longitud' }), inLng)
      ),
      geoHint,
      pickerMapWrap
    ),
    el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('lsch', { size: 15 }), el('span', { text: 'Comunicación' })),
      el(
        'div',
        { style: { display: 'grid', gap: '12px' } },
        el('div', { className: 'field' }, el('span', { className: 'field-label', text: '¿Utiliza LSCh?' }), lschChips.node),
        el(
          'div',
          { className: 'form-grid-2' },
          nivelFieldWrap,
          el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-medio', text: 'Medio preferido' }), selMedio)
        ),
        el(
          'div',
          { className: 'form-grid-2' },
          el('div', { className: 'field' }, el('span', { className: 'field-label', text: '¿Prefiere escrita?' }), escritaChips.node),
          el('div', { className: 'field' }, el('span', { className: 'field-label', text: '¿Necesita interpretación?' }), interpChips.node)
        )
      )
    ),
    el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', style: { display: 'flex', alignItems: 'center', gap: '7px' } }, icon('chat', { size: 15 }), el('span', { text: 'Notas y etiquetas' })),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'pf-obs', text: 'Observaciones' }), inObs),
      el('div', { className: 'field', style: { marginTop: '10px' } }, el('label', { className: 'field-label', for: 'pf-prox-accion', text: 'Próxima acción' }), inProxAccion),
      el(
        'div',
        { className: 'field', style: { marginTop: '10px' } },
        el('label', { className: 'field-label', for: 'pf-etiquetas', text: 'Etiquetas' }),
        inEtiquetas,
        tagChipsWrap
      )
    ),
    extraDetailsDisclosure
  );

  openModal({
    title: isEdit ? `Editar ficha — ${fullName(person)}` : 'Nueva ficha de persona sorda',
    size: 'lg',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnSave,
    ],
    onClose: () => {
      if (pickerMap) {
        try {
          pickerMap.remove();
        } catch {
          // Ignorar
        }
        pickerMap = null;
        pickerMarker = null;
      }
    },
  });
}

// ============================================================================
// 4. Registro rápido de Visita / Contacto (2 toques en terreno)
// ============================================================================

export function openQuickVisitModal(person, { onSaved } = {}) {
  const inFecha = el('input', {
    id: 'qv-fecha',
    type: 'date',
    className: 'input',
    value: todayIsoDate(),
  });

  const tipoChips = createChoiceChips(
    [
      { value: 'visita_presencial', label: 'Presencial', iconName: 'pin' },
      { value: 'videollamada_lsch', label: 'Videollamada', iconName: 'video' },
      { value: 'mensaje_whatsapp', label: 'WhatsApp', iconName: 'chat' },
      { value: 'no_encontrado', label: 'No salió', iconName: 'clock' },
      { value: 'revisita_estudio', label: 'Estudio / Revisita', iconName: 'lsch' },
      { value: 'otro', label: 'Otro' },
    ],
    'visita_presencial'
  );

  const estadoChips = createChoiceChips(
    (state.categorias.estado_registro || [])
      .filter((c) => c.activa !== 0)
      .map((c) => ({ value: c.clave, label: c.etiqueta })),
    person.estado || 'confirmado'
  );

  const inNotas = el('textarea', {
    id: 'qv-notas',
    className: 'textarea',
    rows: 3,
    placeholder: 'Resumen breve de la visita…',
  });

  const inProx = el('input', {
    id: 'qv-prox',
    type: 'text',
    className: 'input',
    value: person.proxima_accion || '',
    placeholder: 'Ej. Volver el sábado con video en LSCh',
  });

  const btnSave = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Registrar visita',
    onClick: async () => {
      try {
        const updated = addPersonaVisit(person.id, {
          fecha: inFecha.value || todayIsoDate(),
          tipo: tipoChips.getValue(),
          estado: estadoChips.getValue(),
          notas: inNotas.value.trim(),
          proxima_accion: inProx.value.trim(),
        });
        await refreshReferenceData(false);
        closeModal();
        showToast(`Visita registrada para ${fullName(updated)}.`, 'success');
        if (onSaved) await onSaved(updated);
      } catch (err) {
        showToast(err.message || 'No se pudo registrar la visita.', 'error');
      }
    },
  });

  const body = el(
    'div',
    { style: { display: 'grid', gap: '12px' } },
    el(
      'div',
      { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
      el('strong', { text: `${fullName(person)} (${person.codigo_interno})` }),
      el('span', { className: 'activity-meta', text: `${person.localidad_nombre}${person.sector ? ` · ${person.sector}` : ''}` })
    ),
    el('div', { className: 'field' }, el('span', { className: 'field-label', text: 'Tipo de contacto' }), tipoChips.node),
    el('div', { className: 'field' }, el('span', { className: 'field-label', text: 'Estado de la ficha' }), estadoChips.node),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'qv-fecha', text: 'Fecha' }), inFecha),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'qv-notas', text: 'Notas de la visita' }), inNotas),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'qv-prox', text: 'Próxima acción' }), inProx)
  );

  openModal({
    title: 'Registrar visita rápida',
    size: 'sm',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnSave,
    ],
  });
}

// ============================================================================
// 5. Localidades, Sectores y Zonas Territoriales
// ============================================================================

export function openLocalidadFormModal({ localidad = null, onSaved } = {}) {
  const isEdit = Boolean(localidad);
  const errorBox = el('div', { className: 'alert alert-error hidden' });

  const inNombre = el('input', {
    id: 'lf-nombre',
    type: 'text',
    className: 'input',
    value: localidad?.nombre || '',
    placeholder: 'Ej. Entre Lagos, Puerto Octay…',
  });
  const inRegion = el('input', {
    id: 'lf-region',
    type: 'text',
    className: 'input',
    value: localidad?.region || 'Región de Los Lagos',
  });
  const inDesc = el('textarea', {
    id: 'lf-desc',
    className: 'textarea',
    rows: 2,
    value: localidad?.descripcion || '',
    placeholder: 'Descripción territorial o referencias generales…',
  });
  const inLat = el('input', {
    id: 'lf-lat',
    type: 'number',
    step: '0.000001',
    className: 'input',
    value: localidad?.latitud ?? '',
    placeholder: 'Opcional (ej. -40.5739)',
  });
  const inLng = el('input', {
    id: 'lf-lng',
    type: 'number',
    step: '0.000001',
    className: 'input',
    value: localidad?.longitud ?? '',
    placeholder: 'Opcional (ej. -73.1335)',
  });
  const chkActiva = el('input', {
    id: 'lf-activa',
    type: 'checkbox',
    checked: localidad ? Boolean(localidad.activa) : true,
  });

  const btnSave = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Guardar localidad' : 'Crear localidad',
    onClick: async () => {
      errorBox.classList.add('hidden');
      try {
        const payload = {
          nombre: inNombre.value.trim(),
          region: inRegion.value.trim(),
          descripcion: inDesc.value.trim(),
          latitud: inLat.value === '' ? null : Number(inLat.value),
          longitud: inLng.value === '' ? null : Number(inLng.value),
          activa: chkActiva.checked ? 1 : 0,
        };
        const saved = isEdit ? updateLocalidad(localidad.id, payload) : createLocalidad(payload);
        await refreshReferenceData(false);
        closeModal();
        showToast(isEdit ? `Localidad "${saved.nombre}" actualizada.` : `Localidad "${saved.nombre}" creada.`, 'success');
        if (onSaved) await onSaved(saved);
      } catch (err) {
        errorBox.textContent = err.message;
        errorBox.classList.remove('hidden');
      }
    },
  });

  const body = el(
    'div',
    { style: { display: 'grid', gap: '12px' } },
    errorBox,
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'lf-nombre', text: 'Nombre de la localidad *' }), inNombre),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'lf-region', text: 'Región / Zona' }), inRegion),
    el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'lf-desc', text: 'Descripción' }), inDesc),
    el(
      'div',
      { className: 'form-grid-2' },
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'lf-lat', text: 'Latitud centro (opcional)' }), inLat),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'lf-lng', text: 'Longitud centro (opcional)' }), inLng)
    ),
    el('label', { className: 'checkbox-row', for: 'lf-activa' }, chkActiva, el('span', { text: 'Localidad activa en el territorio' }))
  );

  openModal({
    title: isEdit ? `Editar localidad — ${localidad.nombre}` : 'Nueva localidad',
    size: 'sm',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnSave,
    ],
  });
}

export function openDeleteLocalidadModal(localidad, { onDeleted } = {}) {
  const otherLocs = (state.localidades || []).filter((l) => l.id !== localidad.id);
  const selTarget = el(
    'select',
    { id: 'dl-reassign', className: 'select' },
    el('option', { value: '', text: 'Dejar sin localidad asignada' }),
    otherLocs.map((l) => el('option', { value: String(l.id), text: `Reasignar a ${l.nombre}` }))
  );

  const btnDelete = el('button', {
    type: 'button',
    className: 'btn btn-danger',
    text: 'Eliminar localidad',
    onClick: async () => {
      try {
        deleteLocalidad(localidad.id, selTarget.value || null);
        await refreshReferenceData(false);
        closeModal();
        showToast(`Localidad "${localidad.nombre}" eliminada del borrador.`, 'success');
        if (onDeleted) await onDeleted();
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
  });

  const body = el(
    'div',
    { style: { display: 'grid', gap: '12px' } },
    el('p', {
      style: { margin: 0 },
      text: `¿Seguro que deseas eliminar "${localidad.nombre}"? Tiene ${localidad.personas_count || 0} persona(s) asociada(s).`,
    }),
    localidad.personas_count > 0
      ? el(
          'div',
          { className: 'field' },
          el('label', { className: 'field-label', for: 'dl-reassign', text: '¿Qué hacer con las personas de esta localidad?' }),
          selTarget
        )
      : null
  );

  openModal({
    title: 'Eliminar localidad',
    size: 'sm',
    body,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnDelete,
    ],
  });
}

export function openRenameSectorModal({ localidadId, localidadNombre, oldSector, existingSectors = [], onSaved }) {
  const datalistId = 'rs-sector-targets';
  const datalist = el(
    'datalist',
    { id: datalistId },
    existingSectors.filter((s) => s !== oldSector).map((s) => el('option', { value: s }))
  );
  const inNew = el('input', {
    id: 'rs-new-name',
    type: 'text',
    className: 'input',
    list: datalistId,
    value: oldSector,
    placeholder: 'Nuevo nombre o sector existente para fusionar',
  });

  const btnSave = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Aplicar a todas las fichas',
    onClick: async () => {
      try {
        const count = renameSectorInLocalidad(localidadId, oldSector, inNew.value.trim());
        await refreshReferenceData(false);
        closeModal();
        showToast(`Sector actualizado en ${count} ficha(s) de ${localidadNombre}.`, 'success');
        if (onSaved) await onSaved(count);
      } catch (err) {
        showToast(err.message, 'error');
      }
    },
  });

  openModal({
    title: `Renombrar o fusionar sector`,
    size: 'sm',
    body: el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      datalist,
      el('p', {
        className: 'field-hint',
        style: { margin: 0 },
        text: `Localidad: ${localidadNombre}. Si escribes el nombre de otro sector existente, ambos quedarán fusionados automáticamente.`,
      }),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'rs-new-name', text: `Nuevo nombre para "${oldSector}"` }), inNew)
    ),
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnSave,
    ],
  });
}

export function openTerritorioFormModal({ territorio = null, presetCoords = null, onSaved } = {}) {
  const isEdit = Boolean(territorio);
  const errorBox = el('div', { className: 'alert alert-error hidden' });
  const coords = territorio?.coordenadas || presetCoords || [];

  const inNombre = el('input', {
    id: 'tf-nombre',
    type: 'text',
    className: 'input',
    value: territorio?.nombre || '',
    placeholder: 'Ej. Rahue Alto - Osorno',
  });
  const selLoc = el(
    'select',
    { id: 'tf-loc', className: 'select' },
    el('option', { value: '', text: 'Sin localidad vinculada' }),
    (state.localidades || []).map((l) => el('option', { value: String(l.id), text: l.nombre }))
  );
  selLoc.value = territorio?.localidad_id ? String(territorio.localidad_id) : '';

  const inSector = el('input', {
    id: 'tf-sector',
    type: 'text',
    className: 'input',
    value: territorio?.sector || '',
    placeholder: 'Ej. Rahue Alto',
  });

  let selectedColor = territorio?.color || TERRITORY_COLORS[0];
  const inColor = el('input', {
    id: 'tf-color',
    type: 'color',
    value: selectedColor,
    style: { width: '48px', height: '36px', padding: '2px', border: '1px solid var(--border-strong)', borderRadius: '6px' },
  });
  inColor.addEventListener('input', () => {
    selectedColor = inColor.value;
  });

  const swatchRow = el(
    'div',
    { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
    TERRITORY_COLORS.map((c) =>
      el('button', {
        type: 'button',
        className: 'color-swatch-btn',
        style: { background: c },
        ariaLabel: `Color ${c}`,
        onClick: () => {
          selectedColor = c;
          inColor.value = c;
        },
      })
    ),
    inColor
  );

  const inDesc = el('textarea', {
    id: 'tf-desc',
    className: 'textarea',
    rows: 4,
    value: territorio?.descripcion || '',
    placeholder: 'Descripción de límites (Norte, Este, Sur, Oeste) o notas territoriales…',
  });

  const chkActivo = el('input', {
    id: 'tf-activo',
    type: 'checkbox',
    checked: territorio ? Boolean(territorio.activo) : true,
  });

  const btnSave = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: isEdit ? 'Guardar zona territorial' : 'Crear zona territorial',
    onClick: async () => {
      errorBox.classList.add('hidden');
      try {
        const payload = {
          nombre: inNombre.value.trim(),
          localidad_id: selLoc.value || null,
          sector: inSector.value.trim(),
          color: selectedColor,
          descripcion: inDesc.value.trim(),
          activo: chkActivo.checked ? 1 : 0,
          coordenadas: coords,
        };
        const saved = isEdit ? updateTerritorio(territorio.id, payload) : createTerritorio(payload);
        await refreshReferenceData(false);
        closeModal();
        showToast(isEdit ? `Zona "${saved.nombre}" actualizada.` : `Zona "${saved.nombre}" creada en el mapa.`, 'success');
        if (onSaved) await onSaved(saved);
      } catch (err) {
        errorBox.textContent = err.message;
        errorBox.classList.remove('hidden');
      }
    },
  });

  const footerButtons = [
    el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
    btnSave,
  ];
  if (isEdit) {
    footerButtons.unshift(
      el('button', {
        type: 'button',
        className: 'btn btn-danger',
        style: { marginRight: 'auto' },
        text: 'Eliminar zona',
        onClick: () => {
          openConfirmModal({
            title: 'Eliminar zona territorial',
            message: `¿Deseas eliminar el polígono "${territorio.nombre}" del mapa? Las fichas de personas no se borran.`,
            confirmLabel: 'Eliminar zona',
            danger: true,
            onConfirm: async () => {
              deleteTerritorio(territorio.id);
              await refreshReferenceData(false);
              showToast(`Zona "${territorio.nombre}" eliminada.`, 'info');
              if (onSaved) await onSaved(null);
            },
          });
        },
      })
    );
  }

  openModal({
    title: isEdit ? `Editar zona — ${territorio.nombre}` : 'Nueva zona territorial en mapa',
    body: el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      errorBox,
      el('p', { className: 'field-hint', style: { margin: 0 }, text: `Polígono definido con ${coords.length} vértice(s).` }),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'tf-nombre', text: 'Nombre de la zona *' }), inNombre),
      el(
        'div',
        { className: 'form-grid-2' },
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'tf-loc', text: 'Localidad asociada' }), selLoc),
        el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'tf-sector', text: 'Sector sugerido' }), inSector)
      ),
      el('div', { className: 'field' }, el('label', { className: 'field-label', text: 'Color en el mapa' }), swatchRow),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'tf-desc', text: 'Descripción / Límites' }), inDesc),
      el('label', { className: 'checkbox-row', for: 'tf-activo' }, chkActivo, el('span', { text: 'Visible en la capa de límites territoriales' }))
    ),
    footer: footerButtons,
  });
}

// ============================================================================
// 6. Edición masiva en lote (Personas seleccionadas)
// ============================================================================

export function openBulkEditModal(selectedIds, { onSaved } = {}) {
  const selEstado = el(
    'select',
    { id: 'be-estado', className: 'select' },
    el('option', { value: '', text: '— No cambiar estado —' }),
    (state.categorias.estado_registro || [])
      .filter((c) => c.activa !== 0)
      .map((c) => el('option', { value: c.clave, text: c.etiqueta }))
  );

  const selLoc = el(
    'select',
    { id: 'be-loc', className: 'select' },
    el('option', { value: '', text: '— No cambiar localidad —' }),
    el('option', { value: 'none', text: 'Quitar localidad asignada' }),
    (state.localidades || []).map((l) => el('option', { value: String(l.id), text: l.nombre }))
  );

  const chkSector = el('input', { id: 'be-apply-sector', type: 'checkbox' });
  const inSector = el('input', {
    id: 'be-sector',
    type: 'text',
    className: 'input',
    disabled: true,
    placeholder: 'Ej. Rahue Bajo',
  });
  chkSector.addEventListener('change', () => {
    inSector.disabled = !chkSector.checked;
  });

  const selLsch = el(
    'select',
    { id: 'be-lsch', className: 'select' },
    el('option', { value: '', text: '— No cambiar uso de LSCh —' }),
    el('option', { value: '1', text: 'Sí utiliza LSCh' }),
    el('option', { value: '0', text: 'No utiliza LSCh' }),
    el('option', { value: 'null', text: 'Por confirmar' })
  );

  const inTag = el('input', {
    id: 'be-tag',
    type: 'text',
    className: 'input',
    placeholder: 'Opcional: etiqueta a agregar a todas las fichas',
  });

  const btnApply = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: `Aplicar a ${selectedIds.length} ficha(s)`,
    onClick: async () => {
      const patch = {};
      if (selEstado.value) patch.estado = selEstado.value;
      if (selLoc.value) patch.localidad_id = selLoc.value;
      if (chkSector.checked) patch.sector = inSector.value.trim();
      if (selLsch.value) patch.usa_lsch = selLsch.value;
      if (inTag.value.trim()) patch.addTag = inTag.value.trim();

      if (!Object.keys(patch).length) {
        showToast('Elige al menos un campo a modificar.', 'info');
        return;
      }

      const count = bulkUpdatePersonas(selectedIds, patch);
      await refreshReferenceData(false);
      closeModal();
      showToast(`Se actualizaron ${count} ficha(s) en el borrador.`, 'success');
      if (onSaved) await onSaved(count);
    },
  });

  openModal({
    title: `Edición en lote (${selectedIds.length} seleccionadas)`,
    size: 'sm',
    body: el(
      'div',
      { style: { display: 'grid', gap: '12px' } },
      el('p', { className: 'field-hint', style: { margin: 0 }, text: 'Solo se modificarán los campos que completes abajo.' }),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'be-estado', text: 'Cambiar estado' }), selEstado),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'be-loc', text: 'Mover a localidad' }), selLoc),
      el(
        'div',
        { className: 'field' },
        el('label', { className: 'checkbox-row', for: 'be-apply-sector' }, chkSector, el('span', { text: 'Asignar / reemplazar sector' })),
        inSector
      ),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'be-lsch', text: 'Uso de LSCh' }), selLsch),
      el('div', { className: 'field' }, el('label', { className: 'field-label', for: 'be-tag', text: 'Agregar etiqueta' }), inTag)
    ),
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cancelar', onClick: closeModal }),
      btnApply,
    ],
  });
}

// ============================================================================
// 7. Hoja imprimible de territorio (para salir a terreno / PDF)
// ============================================================================

export function openPrintTerritorySheet({ title, subtitle = '', personas = [] }) {
  const sorted = [...personas].sort(
    (a, b) =>
      String(a.localidad_nombre || '').localeCompare(String(b.localidad_nombre || ''), 'es') ||
      String(a.sector || '').localeCompare(String(b.sector || ''), 'es') ||
      fullName(a).localeCompare(fullName(b), 'es')
  );

  const printSection = el(
    'div',
    { className: 'print-sheet-preview' },
    el(
      'div',
      { className: 'print-sheet-head' },
      el(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        el('img', { src: './assets/logo.svg', alt: '', width: 32, height: 32, style: { borderRadius: '8px' }, draggable: 'false' }),
        el('div', {}, el('h3', { style: { margin: 0 }, text: title }), subtitle ? el('p', { className: 'field-hint', style: { margin: '2px 0 0' }, text: subtitle }) : null)
      ),
      el('div', { className: 'field-hint', text: `Señas Osorno · ${formatDate(todayIsoDate())} · ${sorted.length} ficha(s)` })
    ),
    sorted.length
      ? el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table print-table' },
            el(
              'thead',
              {},
              el(
                'tr',
                {},
                el('th', { text: '✓' }),
                el('th', { text: 'Persona' }),
                el('th', { text: 'Sector / Dirección' }),
                el('th', { text: 'LSCh / Estado' }),
                el('th', { text: 'Notas / Últ. visita' })
              )
            ),
            el(
              'tbody',
              {},
              sorted.map((p) =>
                el(
                  'tr',
                  {},
                  el('td', { style: { width: '28px', textAlign: 'center' }, text: '☐' }),
                  el(
                    'td',
                    {},
                    el('strong', { text: fullName(p) }),
                    el('div', { className: 'activity-meta', text: `${p.codigo_interno}${p.telefono ? ` · ${p.telefono}` : ''}` })
                  ),
                  el(
                    'td',
                    {},
                    el('div', { text: [p.localidad_nombre, p.sector].filter(Boolean).join(' · ') }),
                    p.direccion ? el('div', { className: 'activity-meta', text: p.direccion }) : null,
                    p.referencia_acceso ? el('div', { className: 'activity-meta', text: `Ref: ${p.referencia_acceso}` }) : null
                  ),
                  el(
                    'td',
                    {},
                    el('div', { text: `LSCh: ${triBoolLabel(p.usa_lsch, '?')}` }),
                    createBadge(
                      getCategoryLabel(state.categorias, 'estado_registro', p.estado, p.estado),
                      getStatusBadgeClass(p.estado)
                    )
                  ),
                  el(
                    'td',
                    {},
                    p.fecha_ultima_visita ? el('div', { className: 'activity-meta', text: `Últ. visita: ${formatDate(p.fecha_ultima_visita)}` }) : null,
                    p.observaciones ? el('div', { className: 'activity-meta', text: p.observaciones }) : null,
                    hasCoords(p) ? el('div', { className: 'activity-meta', text: `GPS: ${p.latitud}, ${p.longitud}` }) : null
                  )
                )
              )
            )
          )
        )
      : el('p', { className: 'field-hint', text: 'No hay fichas en esta selección.' })
  );

  openModal({
    title: `Hoja de territorio — ${title}`,
    size: 'lg',
    body: printSection,
    footer: [
      el('button', { type: 'button', className: 'btn btn-outline', text: 'Cerrar', onClick: closeModal }),
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: 'Imprimir / Guardar PDF',
        onClick: () => {
          if (typeof window !== 'undefined' && typeof window.print === 'function') {
            window.print();
          }
        },
      }),
    ],
  });
}

export function openDeletePersonaConfirm(person, { onDeleted } = {}) {
  openConfirmModal({
    title: 'Eliminar ficha de persona',
    message: `¿Seguro que deseas eliminar a ${fullName(person)} (${person.codigo_interno})? El cambio quedará en tu borrador (puedes deshacerlo antes de publicar en GitHub).`,
    confirmLabel: 'Eliminar ficha',
    danger: true,
    onConfirm: async () => {
      deletePersona(person.id);
      await refreshReferenceData(false);
      showToast(`Ficha de ${fullName(person)} eliminada del borrador.`, 'info');
      if (onDeleted) await onDeleted(person);
    },
  });
}
