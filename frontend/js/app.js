/**
 * Controlador principal de SeñasConecta:
 * - Consulta abierta en modo lectura (GitHub Pages + PWA offline).
 * - Modo Administrador exclusivo para @KuyenDev vía GitHub PAT con borrador,
 *   deshacer/rehacer y publicación atómica directa a main.
 */

import {
  refreshReferenceData,
  restorePublishedJsonData,
  scheduleCloudAutoSync,
  subscribeCloudSyncState,
  syncDraftToCloudNow,
  syncRemoteDataFromGitHub,
} from './api.js';
import {
  clearCloudSession,
  isCloudBackendEnabled,
  loadCloudSession,
  unlockWithGroupCode,
  verifyCloudSession,
} from './cloudApi.js';
import { closeModal, openModal, renderLoading, showToast } from './components.js';
import {
  clearLoadedDataset,
  discardDraftChanges,
  getDraftStatus,
  redoDraftChange,
  restoreSavedLocalDraftIfAny,
  subscribeDraftChanges,
  undoDraftChange,
} from './dataStore.js';
import {
  clearStoredAuthSession,
  loadStoredAuthSession,
  verifyGitHubAdminToken,
} from './githubSync.js';
import { state } from './state.js';
import { clearNode, el, formatDate } from './utils.js';

let adminModalsModulePromise = null;
function loadAdminModals() {
  if (!adminModalsModulePromise) {
    adminModalsModulePromise = import('./adminModals.js').catch((err) => {
      adminModalsModulePromise = null;
      throw err;
    });
  }
  return adminModalsModulePromise;
}

const viewModuleCache = new Map();

function createLazyRoute(loader, exportName) {
  return async (container, ctx) => {
    let modPromise = viewModuleCache.get(exportName);
    if (!modPromise) {
      modPromise = loader().catch((err) => {
        viewModuleCache.delete(exportName);
        throw err;
      });
      viewModuleCache.set(exportName, modPromise);
    }
    const mod = await modPromise;
    return await mod[exportName](container, ctx);
  };
}

const ROUTES = {
  dashboard: {
    title: 'Inicio',
    subtitle: 'Territorio · Comunicación · Predicación',
    render: createLazyRoute(() => import('./views/dashboard.js'), 'renderDashboardView'),
  },
  predicacion: {
    title: 'Programas',
    subtitle: 'Predicación, reuniones y asignaciones',
    render: createLazyRoute(() => import('./views/predicacion.js'), 'renderPredicacionView'),
  },
  personas: {
    title: 'Personas',
    subtitle: 'Fichas y comunicación LSCh',
    render: createLazyRoute(() => import('./views/personas.js'), 'renderPersonasView'),
  },
  territorio: {
    title: 'Territorio',
    subtitle: 'Localidades, sectores y límites',
    render: createLazyRoute(() => import('./views/territorio.js'), 'renderTerritorioView'),
  },
  mapa: {
    title: 'Mapa',
    subtitle: 'Personas y rutas GPS',
    render: createLazyRoute(() => import('./views/mapa.js'), 'renderMapaView'),
  },
  congregaciones: {
    title: 'Manzanas',
    subtitle: 'Territorios por congregación',
    render: createLazyRoute(() => import('./views/congregaciones.js'), 'renderCongregacionesView'),
  },
  estadisticas: {
    title: 'Estadísticas',
    subtitle: 'Cobertura y comunicación',
    render: createLazyRoute(() => import('./views/estadisticas.js'), 'renderEstadisticasView'),
  },
  respaldos: {
    title: 'Datos',
    subtitle: 'Exportar, importar y respaldos',
    render: createLazyRoute(() => import('./views/respaldos.js'), 'renderRespaldosView'),
  },
  'registro-territorios': {
    title: 'Control de territorios',
    subtitle: 'Registro privado · Visitas y manzanas',
    adminOnly: true,
    render: createLazyRoute(() => import('./views/registroTerritorios.js'), 'renderRegistroTerritoriosView'),
  },
};

const bootScreen = document.getElementById('boot-screen');
const accessGate = document.getElementById('access-gate');
const accessGateForm = document.getElementById('access-gate-form');
const accessCodeInput = document.getElementById('access-code-input');
const btnToggleCodeVisibility = document.getElementById('btn-toggle-code-visibility');
const btnAccessUnlock = document.getElementById('btn-access-unlock');
const btnGateAdminLogin = document.getElementById('btn-gate-admin-login');
const accessGateError = document.getElementById('access-gate-error');
const appShell = document.getElementById('app-shell');
const sidebar = document.getElementById('app-sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const btnOpenSidebar = document.getElementById('btn-open-sidebar');
const btnCloseSidebar = document.getElementById('btn-close-sidebar');
const btnRefreshView = document.getElementById('btn-refresh-view');
const btnThemeToggle = document.getElementById('btn-theme-toggle');
const iconThemeMoon = document.getElementById('icon-theme-moon');
const iconThemeSun = document.getElementById('icon-theme-sun');
const themeToggleLabel = document.getElementById('theme-toggle-label');
const THEME_STORAGE_KEY = 'senas_osorno_theme';

const sidebarGroupName = document.getElementById('sidebar-group-name');
const sidebarPanelTitle = document.getElementById('sidebar-panel-title');
const sidebarPanelHint = document.getElementById('sidebar-panel-hint');
const sidebarAdminIdentity = document.getElementById('sidebar-admin-identity');
const sidebarAdminAvatar = document.getElementById('sidebar-admin-avatar');
const sidebarAdminHandle = document.getElementById('sidebar-admin-handle');
const btnSidebarLogin = document.getElementById('btn-sidebar-login');
const btnSidebarLogout = document.getElementById('btn-sidebar-logout');
const btnSidebarLock = document.getElementById('btn-sidebar-lock');
const sidebarAdminDivider = document.getElementById('sidebar-admin-divider');
const sidebarAdminGroupLabel = document.getElementById('sidebar-admin-group-label');
const navRegistroTerritorios = document.getElementById('nav-registro-territorios');

const dataUpdatedHint = document.getElementById('data-updated-hint');
const datasetPill = document.getElementById('dataset-pill');
const offlinePill = document.getElementById('offline-pill');
const adminUserPill = document.getElementById('admin-user-pill');
const topbarAdminAvatar = document.getElementById('topbar-admin-avatar');
const topbarAdminHandle = document.getElementById('topbar-admin-handle');
const btnGithubLogin = document.getElementById('btn-github-login');
const btnGithubLogout = document.getElementById('btn-github-logout');

const btnInstallApp = document.getElementById('btn-install-app');
const btnInstallTopbar = document.getElementById('btn-install-topbar');
const btnUpdateApp = document.getElementById('btn-update-app');

const draftPublishBanner = document.getElementById('draft-publish-banner');
const draftBannerText = document.getElementById('draft-banner-text');
const draftBannerHint = document.getElementById('draft-banner-hint');
const btnDraftUndo = document.getElementById('btn-draft-undo');
const btnDraftRedo = document.getElementById('btn-draft-redo');
const btnDraftDiscard = document.getElementById('btn-draft-discard');
const btnDraftPublish = document.getElementById('btn-draft-publish');

const previewStatusBanner = document.getElementById('preview-status-banner');
const previewBannerText = document.getElementById('preview-banner-text');
const btnExitPreview = document.getElementById('btn-exit-preview');

const pageTitle = document.getElementById('page-title');
const pageSubtitle = document.getElementById('page-subtitle');
const mainContent = document.getElementById('main-content');
const navRouteButtons = Array.from(document.querySelectorAll('.nav-item[data-route], .mobile-nav-item'));

let dataLoaded = false;
let activeViewCleanup = null;
let navigationSeq = 0;
let savedBadgeResetTimer = null;

function runActiveViewCleanup() {
  if (typeof activeViewCleanup === 'function') {
    try {
      activeViewCleanup();
    } catch {
      // Ignorar errores de limpieza de vista anterior
    }
    activeViewCleanup = null;
  }
  document.body?.classList?.remove('map-expanded-open');
}

export function updateAuthAndDraftUi() {
  const isCloud = isCloudBackendEnabled();
  const isAdmin = Boolean(state.auth?.isAdmin);
  const user = state.auth?.user || null;
  const draft = getDraftStatus();
  const syncStatus = state.cloudSync?.status || 'idle';
  state.draft = draft;

  document.body?.classList?.toggle('is-admin-mode', isAdmin);

  adminUserPill?.classList?.toggle('hidden', !isAdmin);
  btnGithubLogin?.classList?.toggle('hidden', isAdmin);
  btnGithubLogout?.classList?.toggle('hidden', !isAdmin);

  sidebarAdminIdentity?.classList?.toggle('hidden', !isAdmin);
  btnSidebarLogin?.classList?.toggle('hidden', isAdmin);
  btnSidebarLogout?.classList?.toggle('hidden', !isAdmin);
  btnSidebarLock?.classList?.toggle('hidden', !isCloud || isAdmin);
  sidebarAdminDivider?.classList?.toggle('hidden', !isAdmin);
  sidebarAdminGroupLabel?.classList?.toggle('hidden', !isAdmin);
  navRegistroTerritorios?.classList?.toggle('hidden', !isAdmin);

  if (isAdmin && user) {
    const handle = `@${user.login}`;
    if (topbarAdminHandle) topbarAdminHandle.textContent = handle;
    if (sidebarAdminHandle) sidebarAdminHandle.textContent = handle;
    if (user.avatar_url) {
      if (topbarAdminAvatar) topbarAdminAvatar.src = user.avatar_url;
      if (sidebarAdminAvatar) sidebarAdminAvatar.src = user.avatar_url;
    }
    if (sidebarPanelTitle) sidebarPanelTitle.textContent = 'Modo Editor';
    if (sidebarPanelHint) {
      sidebarPanelHint.textContent = isCloud
        ? 'Guardado automático · Cloudflare D1'
        : 'Cambios en borrador · GitHub';
    }
  } else {
    if (sidebarPanelTitle) sidebarPanelTitle.textContent = isCloud ? 'Acceso del grupo' : 'Modo consulta';
    if (sidebarPanelHint) sidebarPanelHint.textContent = 'Grupo Señas Osorno';
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const showDraftBar = isAdmin && draft.hasChanges && !state.previewMode && (!isCloud || syncStatus === 'error' || isOffline);
  draftPublishBanner?.classList?.toggle('hidden', !showDraftBar);
  if (showDraftBar) {
    if (draftBannerText) {
      if (isCloud) {
        draftBannerText.textContent =
          draft.changeCount === 1
            ? '1 cambio pendiente por guardar en la nube'
            : `${draft.changeCount} cambios pendientes por guardar en la nube`;
      } else {
        draftBannerText.textContent =
          draft.changeCount === 1
            ? '1 cambio pendiente en borrador'
            : `${draft.changeCount} cambios pendientes en borrador`;
      }
    }
    if (draftBannerHint) {
      draftBannerHint.textContent = isCloud
        ? (state.cloudSync?.error || 'Sin conexión · se sincronizará automáticamente al volver internet')
        : 'Guardado localmente · Falta publicar en GitHub';
    }
    if (btnDraftPublish) {
      btnDraftPublish.textContent = isCloud ? 'Guardar ahora' : 'Publicar en GitHub';
    }
    if (btnDraftUndo) btnDraftUndo.disabled = !draft.canUndo;
    if (btnDraftRedo) btnDraftRedo.disabled = !draft.canRedo;
  }
}

export function updateDatasetMetaUi() {
  const isCloud = isCloudBackendEnabled();
  const groupName = state.meta?.grupo || 'Grupo Señas Osorno';
  if (sidebarGroupName) sidebarGroupName.textContent = groupName;

  if (dataUpdatedHint) {
    if (state.meta?.ultima_actualizacion) {
      const total = state.meta.totales?.personas ?? 0;
      dataUpdatedHint.textContent = `${total} fichas · ${formatDate(state.meta.ultima_actualizacion)}`;
    } else {
      dataUpdatedHint.textContent = 'Base lista';
    }
  }

  if (datasetPill) {
    datasetPill.classList.remove('is-saving', 'is-saved', 'is-error');
    const syncStatus = state.cloudSync?.status || 'idle';
    if (state.previewMode) {
      datasetPill.textContent = 'Vista previa';
      datasetPill.classList.remove('hidden');
    } else if (isCloud && state.auth?.isAdmin && syncStatus === 'saving') {
      datasetPill.textContent = 'Guardando…';
      datasetPill.classList.add('is-saving');
      datasetPill.classList.remove('hidden');
    } else if (isCloud && state.auth?.isAdmin && syncStatus === 'error' && state.draft?.hasChanges) {
      datasetPill.textContent = 'Sin sincronizar';
      datasetPill.classList.add('is-error');
      datasetPill.classList.remove('hidden');
    } else if (isCloud && state.auth?.isAdmin && syncStatus === 'saved') {
      datasetPill.textContent = 'Guardado ✓';
      datasetPill.classList.add('is-saved');
      datasetPill.classList.remove('hidden');
    } else if (state.auth?.isAdmin && state.draft?.hasChanges && !isCloud) {
      datasetPill.textContent = 'Borrador';
      datasetPill.classList.remove('hidden');
    } else if (state.auth?.isAdmin) {
      datasetPill.textContent = 'Editor';
      datasetPill.classList.remove('hidden');
    } else {
      datasetPill.textContent = 'Consulta';
      datasetPill.classList.add('hidden');
    }
  }

  if (previewStatusBanner && previewBannerText) {
    if (state.previewMode) {
      previewStatusBanner.classList.remove('hidden');
      previewBannerText.textContent = `Mostrando vista previa local en memoria (${state.previewLabel || 'archivo JSON'}). Esta vista previa no modifica los archivos publicados.`;
    } else {
      previewStatusBanner.classList.add('hidden');
      previewBannerText.textContent = '';
    }
  }

  updateAuthAndDraftUi();
}

function setSidebarOpen(isOpen) {
  sidebar.classList.toggle('open', isOpen);
  sidebarBackdrop.classList.toggle('hidden', !isOpen);
  btnOpenSidebar.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function getRouteFromHash() {
  const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  return ROUTES[raw] ? raw : 'dashboard';
}

function applyRouteShellState(routeName, pushHash = true) {
  const key = ROUTES[routeName] ? routeName : 'dashboard';
  state.currentRoute = key;
  if (pushHash && window.location.hash !== `#${key}`) {
    window.location.hash = `#${key}`;
  }

  const route = ROUTES[key];
  const groupName = state.meta?.grupo || 'Grupo Señas Osorno';
  pageTitle.textContent = route.title;
  pageSubtitle.textContent = `${groupName} · ${route.subtitle}`;

  for (const btn of navRouteButtons) {
    const isActive = btn.dataset.route === key;
    btn.classList.toggle('active', isActive);
    if (isActive) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  }

  setSidebarOpen(false);
  return route;
}

function renderDataLoadError(routeName, err) {
  runActiveViewCleanup();
  closeModal();
  applyRouteShellState(routeName, false);
  clearNode(mainContent);

  const isFileProtocol = typeof window !== 'undefined' && window.location?.protocol === 'file:';
  const retryBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    text: 'Reintentar carga',
    onClick: async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = 'Cargando…';
      try {
        await syncDataAndRender(state.currentRoute, false, true);
        if (dataLoaded) {
          showToast('Datos JSON cargados correctamente.', 'success');
        }
      } finally {
        retryBtn.disabled = false;
        retryBtn.textContent = 'Reintentar carga';
      }
    },
  });

  mainContent.appendChild(
    el(
      'section',
      { id: 'data-load-error-card', className: 'card', role: 'status' },
      el('div', { className: 'card-header' }, el('h2', { className: 'card-title', text: 'No se pudieron cargar los datos JSON' })),
      el(
        'div',
        { className: 'card-body', style: { display: 'grid', gap: '12px' } },
        el('p', {
          className: 'text-muted',
          text: err?.message || 'Ocurrió un error al leer los archivos en frontend/data/.',
        }),
        isFileProtocol
          ? el(
              'pre',
              {
                style: {
                  margin: 0,
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: '#eef5fa',
                  border: '1px solid #c8dceb',
                  overflowX: 'auto',
                  fontSize: '0.92rem',
                },
              },
              el('code', { text: 'python3 -m http.server 8000 --directory frontend' })
            )
          : null,
        el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, retryBtn)
      )
    )
  );
}

async function navigateTo(routeName, pushHash = true) {
  let key = ROUTES[routeName] ? routeName : 'dashboard';
  if (ROUTES[key]?.adminOnly && !state.auth?.isAdmin) {
    key = 'dashboard';
  }
  if (!dataLoaded) {
    await syncDataAndRender(key, pushHash, false);
    return;
  }
  const seq = ++navigationSeq;
  closeModal();
  runActiveViewCleanup();
  const route = applyRouteShellState(key, pushHash);
  updateDatasetMetaUi();
  clearNode(mainContent);
  mainContent.appendChild(renderLoading(`Cargando ${route.title.toLowerCase()}…`));
  let cleanup = null;
  try {
    cleanup = await route.render(mainContent, { navigateTo, refreshMetaUi: updateDatasetMetaUi });
  } catch (err) {
    if (seq !== navigationSeq) return;
    clearNode(mainContent);
    mainContent.appendChild(
      el(
        'section',
        { className: 'card', role: 'alert' },
        el('div', { className: 'card-header' }, el('h2', { className: 'card-title', text: `No se pudo abrir ${route.title}` })),
        el(
          'div',
          { className: 'card-body', style: { display: 'grid', gap: '10px' } },
          el('p', {
            className: 'text-muted',
            text: err?.message || 'Revisa tu conexión e intenta cargar esta sección nuevamente.',
          }),
          el(
            'div',
            { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-primary btn-sm',
              text: 'Reintentar',
              onClick: () => navigateTo(key, false),
            }),
            key !== 'dashboard'
              ? el('button', {
                  type: 'button',
                  className: 'btn btn-outline btn-sm',
                  text: 'Ir a Inicio',
                  onClick: () => navigateTo('dashboard', true),
                })
              : null
          )
        )
      )
    );
    return;
  }
  if (seq !== navigationSeq) {
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {
        // Ignorar limpieza de render obsoleto
      }
    }
    return;
  }
  activeViewCleanup = typeof cleanup === 'function' ? cleanup : null;
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

async function syncDataAndRender(routeName = getRouteFromHash(), pushHash = false, forceReload = false) {
  try {
    if (isCloudBackendEnabled() && !state.previewMode) {
      await refreshReferenceData(forceReload);
    } else if (forceReload && state.auth?.isAdmin && state.auth?.token && !state.previewMode) {
      try {
        await syncRemoteDataFromGitHub(state.auth.token);
      } catch {
        await refreshReferenceData(true);
      }
    } else {
      await refreshReferenceData(forceReload);
    }
    dataLoaded = true;
    updateDatasetMetaUi();
    await navigateTo(routeName, pushHash);
    return true;
  } catch (err) {
    dataLoaded = false;
    if (isCloudBackendEnabled() && (err?.status === 401 || err?.code === 'UNAUTHORIZED')) {
      lockToAccessGate(err.message || 'Tu sesión venció o el código del grupo cambió. Ingresa el código actual.');
      return false;
    }
    updateDatasetMetaUi();
    renderDataLoadError(routeName, err);
    return false;
  }
}

function showAppShell() {
  bootScreen?.classList?.add('hidden');
  accessGate?.classList?.add('hidden');
  appShell?.classList?.remove('hidden');
}

function showAccessGate(errorMessage = '') {
  runActiveViewCleanup();
  closeModal();
  bootScreen?.classList?.add('hidden');
  appShell?.classList?.add('hidden');
  accessGate?.classList?.remove('hidden');
  if (accessGateError) {
    if (errorMessage) {
      accessGateError.textContent = errorMessage;
      accessGateError.classList.remove('hidden');
    } else {
      accessGateError.textContent = '';
      accessGateError.classList.add('hidden');
    }
  }
  if (accessCodeInput) {
    accessCodeInput.value = '';
    setTimeout(() => accessCodeInput.focus(), 60);
  }
}

function lockToAccessGate(reasonMessage = '') {
  clearCloudSession({ keepCachedDataset: false });
  clearStoredAuthSession();
  clearLoadedDataset();
  dataLoaded = false;
  state.auth = {
    role: null,
    isAdmin: false,
    token: null,
    user: null,
    repo: null,
    headSha: null,
    remember: false,
    lastPublish: null,
  };
  state.cloudSync = { status: 'idle', lastSavedAt: null, error: null, revision: 0 };
  state.localidades = [];
  state.territorios = [];
  state.congregaciones = [];
  state.salidas = [];
  state.reuniones = [];
  state.meta = null;
  clearNode(mainContent);
  setSidebarOpen(false);
  showAccessGate(reasonMessage);
}

function performLogout() {
  const isCloud = isCloudBackendEnabled();
  const doLogout = async () => {
    if (isCloud) {
      lockToAccessGate('');
      showToast('Sesión cerrada y acceso bloqueado en este dispositivo.', 'info');
      return;
    }
    clearStoredAuthSession();
    state.auth = {
      role: null,
      isAdmin: false,
      token: null,
      user: null,
      repo: null,
      headSha: null,
      remember: false,
      lastPublish: null,
    };
    discardDraftChanges();
    await refreshReferenceData(false);
    updateDatasetMetaUi();
    const nextRoute = ROUTES[state.currentRoute]?.adminOnly ? 'dashboard' : state.currentRoute;
    await navigateTo(nextRoute, nextRoute !== state.currentRoute);
    showToast('Sesión cerrada. Volviste al modo consulta.', 'info');
  };

  if (getDraftStatus().hasChanges) {
    loadAdminModals()
      .then(({ openConfirmModal }) => {
        openConfirmModal({
          title: 'Cerrar sesión con cambios sin guardar',
          message: isCloud
            ? 'Tienes cambios pendientes que todavía no se sincronizaron con Cloudflare D1. Si cierras sesión ahora se descartarán.'
            : 'Tienes cambios en tu borrador que aún no se publicaron en GitHub. Si cierras sesión ahora se descartará el borrador local.',
          confirmLabel: 'Descartar y cerrar sesión',
          danger: true,
          onConfirm: doLogout,
        });
      })
      .catch(() => doLogout());
  } else {
    doLogout();
  }
}

async function tryRestoreStoredSession() {
  const stored = loadStoredAuthSession();
  if (!stored?.token) return;
  try {
    const verified = await verifyGitHubAdminToken(stored.token);
    state.auth = {
      isAdmin: true,
      token: verified.token,
      user: verified.user,
      repo: verified.repo,
      headSha: verified.headSha,
      remember: stored.remember,
      lastPublish: null,
    };
    try {
      await syncRemoteDataFromGitHub(verified.token);
    } catch {
      // Continuar con datos locales/cacheados si no hay red
    }
    restoreSavedLocalDraftIfAny();
    await refreshReferenceData(false);
    updateDatasetMetaUi();
    await navigateTo(state.currentRoute, false);
  } catch (err) {
    if (err.status === 401 || err.code === 'UNAUTHORIZED_USER') {
      clearStoredAuthSession();
    }
  }
}

function isStandaloneApp() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const displayStandalone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  return Boolean(displayStandalone || nav?.standalone === true);
}

function isIosSafariBrowser() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(nav?.userAgent || '');
  return /iPad|iPhone|iPod/i.test(ua) && typeof window !== 'undefined' && !window.MSStream && !isStandaloneApp();
}

function setInstallButtonsVisible(visible) {
  const show = Boolean(visible) && !isStandaloneApp();
  btnInstallApp?.classList?.toggle('hidden', !show);
  btnInstallTopbar?.classList?.toggle('hidden', !show);
}

function showIosInstallGuideModal() {
  const body = el(
    'div',
    { style: { display: 'grid', gap: '12px' } },
    el('p', {
      className: 'text-muted',
      text: 'En iPhone o iPad puedes instalar Señas Osorno como aplicación directa desde Safari para abrirla en pantalla completa y usarla sin conexión:',
    }),
    el(
      'ol',
      { style: { margin: 0, paddingLeft: '20px', display: 'grid', gap: '8px' } },
      el('li', { text: 'Toca el botón Compartir de Safari (cuadrado con flecha hacia arriba).' }),
      el('li', { text: 'Desliza hacia abajo y elige "Agregar a pantalla de inicio".' }),
      el('li', { text: 'Presiona "Agregar" para crear el acceso directo.' })
    )
  );
  const footer = el(
    'div',
    { style: { display: 'flex', justifyContent: 'flex-end' } },
    el('button', { type: 'button', className: 'btn btn-primary', text: 'Entendido', onClick: closeModal })
  );
  openModal({
    title: 'Instalar en iPhone / iPad',
    size: 'sm',
    body,
    footer,
  });
}

function setupConnectivityListeners() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav || typeof nav.onLine !== 'boolean') return;

  let wasOffline = !nav.onLine;
  function syncConnectivityUi(notify) {
    const online = nav.onLine !== false;
    offlinePill?.classList?.toggle('hidden', online);
    document.body?.classList?.toggle('is-offline', !online);
    if (notify) {
      if (!online) {
        showToast('Sin conexión. Consultando datos guardados en el dispositivo.', 'info');
      } else if (wasOffline) {
        showToast('Conexión restablecida.', 'success');
      }
    }
    wasOffline = !online;
  }

  syncConnectivityUi(false);
  window.addEventListener('online', () => {
    syncConnectivityUi(true);
    if (isCloudBackendEnabled() && state.auth?.isAdmin && getDraftStatus().hasChanges && !state.previewMode) {
      syncDraftToCloudNow()
        .then((res) => {
          if (res && !res.skipped) {
            showToast('Cambios pendientes sincronizados en Cloudflare D1.', 'success');
            updateDatasetMetaUi();
          }
        })
        .catch(() => {});
    }
  });
  window.addEventListener('offline', () => syncConnectivityUi(true));
}

function setupPwaFeatures() {
  let deferredInstallPrompt = null;
  let waitingWorker = null;
  let shouldReloadOnControllerChange = false;

  if (isIosSafariBrowser()) {
    setInstallButtonsVisible(true);
  }

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault?.();
    deferredInstallPrompt = ev;
    setInstallButtonsVisible(true);
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    setInstallButtonsVisible(false);
    showToast('Señas Osorno instalada en tu dispositivo.', 'success');
  });

  async function handleInstallClick() {
    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        if (choice?.outcome === 'accepted') {
          setInstallButtonsVisible(false);
        }
      } catch {
        setInstallButtonsVisible(false);
      }
      return;
    }
    if (isIosSafariBrowser()) {
      showIosInstallGuideModal();
    }
  }

  btnInstallApp?.addEventListener('click', handleInstallClick);
  btnInstallTopbar?.addEventListener('click', handleInstallClick);

  btnUpdateApp?.addEventListener('click', () => {
    if (!waitingWorker) return;
    shouldReloadOnControllerChange = true;
    btnUpdateApp.disabled = true;
    btnUpdateApp.textContent = 'Actualizando…';
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });

  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav || !('serviceWorker' in nav) || window.location?.protocol === 'file:') {
    return;
  }

  const hadController = Boolean(nav.serviceWorker.controller);
  let reloadedForSwUpdate = false;

  nav.serviceWorker.addEventListener('controllerchange', () => {
    if ((hadController || shouldReloadOnControllerChange) && !reloadedForSwUpdate) {
      reloadedForSwUpdate = true;
      shouldReloadOnControllerChange = false;
      window.location.reload();
    }
  });

  function exposeUpdateButton(worker) {
    if (!worker) return;
    waitingWorker = worker;
    btnUpdateApp?.classList?.remove('hidden');
  }

  nav.serviceWorker
    .register('./sw.js', { scope: './', updateViaCache: 'none' })
    .then((registration) => {
      registration.update().catch(() => {});
      if (registration.waiting && nav.serviceWorker.controller) {
        exposeUpdateButton(registration.waiting);
      }
      registration.addEventListener('updatefound', () => {
        const incoming = registration.installing;
        if (!incoming) return;
        incoming.addEventListener('statechange', () => {
          if (incoming.state === 'installed' && nav.serviceWorker.controller) {
            exposeUpdateButton(incoming);
          }
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          registration.update().catch(() => {});
        }
      });
    })
    .catch(() => {});
}

function isEditableElement(target) {
  const node = target?.nodeType === 3 ? target.parentElement : target;
  if (!node) return false;
  const tag = String(node.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable === true;
}

function setupInteractionProtection() {
  const handleDragStart = (ev) => {
    const node = ev.target?.nodeType === 3 ? ev.target.parentElement : ev.target;
    const tag = String(node?.tagName || '').toUpperCase();
    if (tag === 'IMG' || (!state.auth?.isAdmin && !isEditableElement(node))) {
      ev.preventDefault?.();
    }
  };

  document.addEventListener('dragstart', handleDragStart, { capture: true });

  for (const eventName of ['selectstart', 'copy', 'cut', 'contextmenu']) {
    document.addEventListener(
      eventName,
      (ev) => {
        if (!state.auth?.isAdmin && !isEditableElement(ev.target)) {
          ev.preventDefault?.();
        }
      },
      { capture: true }
    );
  }

  document.addEventListener('selectionchange', () => {
    if (state.auth?.isAdmin || isEditableElement(document.activeElement)) return;
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && !sel.isCollapsed && !isEditableElement(sel.anchorNode)) {
      sel.removeAllRanges();
    }
  });

  document.addEventListener(
    'keydown',
    async (ev) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      const key = String(ev.key || '').toLowerCase();

      // Atajos de deshacer / rehacer en modo Administrador
      if (state.auth?.isAdmin && !isEditableElement(ev.target)) {
        if (key === 'z' && !ev.shiftKey) {
          if (undoDraftChange()) {
            ev.preventDefault?.();
            await refreshReferenceData(false);
            updateDatasetMetaUi();
            await navigateTo(state.currentRoute, false);
            showToast('Cambio deshecho.', 'info');
          }
          return;
        }
        if (key === 'y' || (key === 'z' && ev.shiftKey)) {
          if (redoDraftChange()) {
            ev.preventDefault?.();
            await refreshReferenceData(false);
            updateDatasetMetaUi();
            await navigateTo(state.currentRoute, false);
            showToast('Cambio rehecho.', 'info');
          }
          return;
        }
      }

      if (!state.auth?.isAdmin && (key === 'c' || key === 'x' || key === 'a') && !isEditableElement(ev.target)) {
        ev.preventDefault?.();
      }
    },
    { capture: true }
  );
}

function bindEvents() {
  for (const btn of navRouteButtons) {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.route);
    });
  }

  window.addEventListener('hashchange', () => {
    navigateTo(getRouteFromHash(), false);
  });

  btnOpenSidebar.addEventListener('click', () => setSidebarOpen(true));
  btnCloseSidebar.addEventListener('click', () => setSidebarOpen(false));
  sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));

  const openLoginFlow = async () => {
    setSidebarOpen(false);
    try {
      const { openGitHubLoginModal } = await loadAdminModals();
      openGitHubLoginModal({
        onSuccess: async () => {
          updateDatasetMetaUi();
          await navigateTo(state.currentRoute, false);
        },
      });
    } catch {
      showToast('No se pudo cargar el acceso de editor. Revisa tu conexión.', 'error');
    }
  };

  btnGithubLogin?.addEventListener('click', openLoginFlow);
  btnSidebarLogin?.addEventListener('click', openLoginFlow);
  btnGithubLogout?.addEventListener('click', performLogout);
  btnSidebarLogout?.addEventListener('click', performLogout);

  btnSidebarLock?.addEventListener('click', () => {
    lockToAccessGate('');
    showToast('Acceso bloqueado en este dispositivo.', 'info');
  });

  btnToggleCodeVisibility?.addEventListener('click', () => {
    if (!accessCodeInput) return;
    const showing = accessCodeInput.type === 'text';
    accessCodeInput.type = showing ? 'password' : 'text';
    btnToggleCodeVisibility.textContent = showing ? 'Ver' : 'Ocultar';
    accessCodeInput.focus();
  });

  accessGateForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!accessCodeInput || !btnAccessUnlock) return;
    const code = accessCodeInput.value.trim();
    if (!code) {
      if (accessGateError) {
        accessGateError.textContent = 'Ingresa el código de acceso del grupo.';
        accessGateError.classList.remove('hidden');
      }
      accessCodeInput.focus();
      return;
    }

    accessGateError?.classList?.add('hidden');
    btnAccessUnlock.disabled = true;
    btnAccessUnlock.textContent = 'Verificando…';

    try {
      const session = await unlockWithGroupCode(code);
      state.auth = {
        role: 'member',
        isAdmin: false,
        token: session.token,
        user: null,
        repo: null,
        headSha: null,
        remember: true,
        lastPublish: null,
      };
      accessCodeInput.value = '';
      showAppShell();
      const ok = await syncDataAndRender(getRouteFromHash(), false, true);
      if (ok) {
        showToast('Bienvenido a Señas Osorno.', 'success');
      }
    } catch (err) {
      if (accessGateError) {
        accessGateError.textContent = err?.message || 'Código incorrecto.';
        accessGateError.classList.remove('hidden');
      }
      accessCodeInput.select?.();
    } finally {
      btnAccessUnlock.disabled = false;
      btnAccessUnlock.textContent = 'Ingresar';
    }
  });

  btnGateAdminLogin?.addEventListener('click', async () => {
    try {
      const { openGitHubLoginModal } = await loadAdminModals();
      openGitHubLoginModal({
        onSuccess: async () => {
          showAppShell();
          dataLoaded = true;
          updateDatasetMetaUi();
          await navigateTo(getRouteFromHash(), false);
        },
      });
    } catch {
      showToast('No se pudo abrir el acceso de administrador.', 'error');
    }
  });

  btnDraftUndo?.addEventListener('click', async () => {
    if (undoDraftChange()) {
      await refreshReferenceData(false);
      updateDatasetMetaUi();
      await navigateTo(state.currentRoute, false);
      showToast('Último cambio deshecho.', 'info');
    }
  });

  btnDraftRedo?.addEventListener('click', async () => {
    if (redoDraftChange()) {
      await refreshReferenceData(false);
      updateDatasetMetaUi();
      await navigateTo(state.currentRoute, false);
      showToast('Cambio rehecho.', 'info');
    }
  });

  btnDraftDiscard?.addEventListener('click', async () => {
    try {
      const { openConfirmModal } = await loadAdminModals();
      openConfirmModal({
        title: 'Descartar borrador local',
        message: '¿Seguro que deseas descartar todos los cambios pendientes y volver al último estado publicado en GitHub?',
        confirmLabel: 'Descartar cambios',
        danger: true,
        onConfirm: async () => {
          discardDraftChanges();
          await refreshReferenceData(false);
          updateDatasetMetaUi();
          await navigateTo(state.currentRoute, false);
          showToast('Borrador descartado.', 'info');
        },
      });
    } catch {
      showToast('No se pudo abrir la confirmación.', 'error');
    }
  });

  btnDraftPublish?.addEventListener('click', async () => {
    if (isCloudBackendEnabled()) {
      btnDraftPublish.disabled = true;
      btnDraftPublish.textContent = 'Guardando…';
      try {
        const res = await syncDraftToCloudNow();
        if (res && !res.skipped) {
          showToast('Cambios guardados en Cloudflare D1.', 'success');
          updateDatasetMetaUi();
          await navigateTo(state.currentRoute, false);
        }
      } catch (err) {
        showToast(err?.message || 'No se pudo guardar en la nube.', 'error');
      } finally {
        btnDraftPublish.disabled = false;
        btnDraftPublish.textContent = 'Guardar ahora';
      }
      return;
    }
    try {
      const { openPublishReviewModal } = await loadAdminModals();
      openPublishReviewModal({
        onPublished: async () => {
          updateDatasetMetaUi();
          await navigateTo(state.currentRoute, false);
        },
      });
    } catch {
      showToast('No se pudo cargar el panel de publicación.', 'error');
    }
  });

  btnRefreshView.addEventListener('click', async () => {
    const ok = await syncDataAndRender(state.currentRoute, false, !state.previewMode);
    if (ok) {
      showToast('Información actualizada.', 'success');
    }
  });

  btnExitPreview?.addEventListener('click', async () => {
    await restorePublishedJsonData();
    dataLoaded = true;
    updateDatasetMetaUi();
    await navigateTo(state.currentRoute, false);
    showToast('Volviste a los datos publicados.', 'info');
  });

  subscribeDraftChanges((status) => {
    updateDatasetMetaUi();
    if (isCloudBackendEnabled() && state.auth?.isAdmin && status?.hasChanges && !state.previewMode) {
      scheduleCloudAutoSync(450);
    }
  });

  subscribeCloudSyncState((syncState) => {
    if (savedBadgeResetTimer !== null) {
      clearTimeout(savedBadgeResetTimer);
      savedBadgeResetTimer = null;
    }
    updateDatasetMetaUi();
    if (syncState.status === 'saved') {
      savedBadgeResetTimer = setTimeout(() => {
        if (state.cloudSync.status === 'saved') {
          state.cloudSync.status = 'idle';
          updateDatasetMetaUi();
        }
      }, 2600);
    }
  });

  window.addEventListener('beforeunload', (ev) => {
    if (state.auth?.isAdmin && getDraftStatus().hasChanges) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
}

function getPreferredTheme() {
  try {
    const saved = typeof window !== 'undefined' ? window.localStorage?.getItem(THEME_STORAGE_KEY) : null;
    if (saved === 'dark') return 'dark';
  } catch {
    // Ignorar acceso restringido a localStorage
  }
  return 'light';
}

function applyTheme(mode, persist = false) {
  const isDark = mode === 'dark';
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    const metaTheme = document.querySelector?.('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#0b1624' : '#123A69');
    }
  }
  iconThemeMoon?.classList?.toggle('hidden', isDark);
  iconThemeSun?.classList?.toggle('hidden', !isDark);
  if (themeToggleLabel) {
    themeToggleLabel.textContent = isDark ? 'Claro' : 'Oscuro';
  }
  if (btnThemeToggle) {
    const label = isDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
    btnThemeToggle.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btnThemeToggle.setAttribute('aria-label', label);
    btnThemeToggle.setAttribute('title', label);
  }
  if (persist) {
    try {
      window.localStorage?.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignorar cuota de localStorage
    }
  }
}

function setupThemeToggle() {
  applyTheme(getPreferredTheme(), false);
  btnThemeToggle?.addEventListener('click', () => {
    const current = document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark', true);
  });
}

async function bootstrap() {
  setupThemeToggle();
  bindEvents();
  setupInteractionProtection();
  setupConnectivityListeners();
  setupPwaFeatures();

  if (isCloudBackendEnabled()) {
    // Limpiar cualquier token heredado de GitHub en localStorage para mayor seguridad
    clearStoredAuthSession();
    const session = loadCloudSession();
    if (!session?.token) {
      showAccessGate('');
      return;
    }

    state.auth = {
      role: session.role,
      isAdmin: session.role === 'admin',
      token: session.token,
      user: session.user || null,
      repo: null,
      headSha: null,
      remember: session.remember,
      lastPublish: null,
    };
    showAppShell();
    const loaded = await syncDataAndRender(getRouteFromHash(), false, false);
    if (!loaded) return;

    if (state.auth.isAdmin) {
      const restored = restoreSavedLocalDraftIfAny();
      if (restored) {
        await refreshReferenceData(false);
        updateDatasetMetaUi();
        await navigateTo(state.currentRoute, false);
        scheduleCloudAutoSync(500);
      }
    }

    // Validación silenciosa en segundo plano para respetar revocación remota del código
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      verifyCloudSession(session.token)
        .then((info) => {
          if (info?.authenticated && info.role === 'admin' && info.user) {
            state.auth.user = info.user;
            updateAuthAndDraftUi();
          }
        })
        .catch((err) => {
          if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
            lockToAccessGate('El código del grupo fue actualizado. Ingresa el código vigente para continuar.');
          }
        });
    }
    return;
  }

  showAppShell();
  await syncDataAndRender(getRouteFromHash(), false, false);
  await tryRestoreStoredSession();
}

bootstrap().catch((err) => {
  dataLoaded = false;
  showAppShell();
  renderDataLoadError(getRouteFromHash(), err);
});
