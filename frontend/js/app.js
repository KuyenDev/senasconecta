/**
 * Controlador principal de Señas Osorno:
 * - Acceso como Invitado mediante clave del grupo (modo consulta).
 * - Acceso con cuenta personal (Nombre, Apellido y contraseña) con perfil, foto,
 *   gestión de contraseña y guardado automático instantáneo en Cloudflare D1.
 */

import {
  DEFAULT_UI_PREFS,
  getUiPrefs,
  initUiPrefs,
  openAccessibilitySettingsModal,
  subscribeUiPrefs,
} from './accessibility.js';
import {
  refreshReferenceData,
  restorePublishedJsonData,
  scheduleCloudAutoSync,
  subscribeCloudSyncState,
  syncDraftToCloudNow,
} from './api.js';
import {
  getDownloadForCurrentPlatform,
  getInstalledAppVersion,
  isAppUpdateAvailable,
  isRunningInsideInstalledApp,
  openAppDownloadsModal,
  triggerAppDownload,
} from './appDownloads.js';
import {
  clearCloudSession,
  isCloudBackendEnabled,
  loadCloudSession,
  signInWithAccount,
  unlockWithGroupCode,
  updateStoredCloudSession,
  verifyCloudSession,
} from './cloudApi.js';
import { closeModal, renderLoading, showToast } from './components.js';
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
  openNotificationsModal,
  refreshNotificationsInbox,
  startNotificationsPolling,
  stopNotificationsPolling,
  subscribeNotificationsState,
  unsubscribePushOnLogout,
} from './notifications.js';
import { state } from './state.js';
import {
  canCurrentUserManageTerritorios,
  getCurrentAccountUser,
  getUserPrivilegeLabels,
} from './userDirectory.js';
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
const gateTabGuest = document.getElementById('gate-tab-guest');
const gateTabAccount = document.getElementById('gate-tab-account');
const accessGateForm = document.getElementById('access-gate-form');
const accessCodeInput = document.getElementById('access-code-input');
const btnToggleCodeVisibility = document.getElementById('btn-toggle-code-visibility');
const btnAccessUnlock = document.getElementById('btn-access-unlock');
const accountGateForm = document.getElementById('account-gate-form');
const gateNombreInput = document.getElementById('gate-nombre-input');
const gateApellidoInput = document.getElementById('gate-apellido-input');
const gatePasswordInput = document.getElementById('gate-password-input');
const btnToggleGatePwd = document.getElementById('btn-toggle-gate-pwd');
const gateRememberChk = document.getElementById('gate-remember-chk');
const btnAccountSignin = document.getElementById('btn-account-signin');
const accessGateError = document.getElementById('access-gate-error');
const appShell = document.getElementById('app-shell');
const sidebar = document.getElementById('app-sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const btnOpenSidebar = document.getElementById('btn-open-sidebar');
const btnCloseSidebar = document.getElementById('btn-close-sidebar');
const btnRefreshView = document.getElementById('btn-refresh-view');
const btnAccessibilitySettings = document.getElementById('btn-accessibility-settings');
const btnSidebarSettings = document.getElementById('btn-sidebar-settings');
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
const sidebarAvatarInitials = document.getElementById('sidebar-avatar-initials');
const sidebarAdminHandle = document.getElementById('sidebar-admin-handle');
const sidebarAdminRole = document.getElementById('sidebar-admin-role');
const btnSidebarAccount = document.getElementById('btn-sidebar-account');
const btnSidebarLogin = document.getElementById('btn-sidebar-login');
const btnSidebarLogout = document.getElementById('btn-sidebar-logout');
const btnSidebarLock = document.getElementById('btn-sidebar-lock');
const sidebarAdminDivider = document.getElementById('sidebar-admin-divider');
const sidebarAdminGroupLabel = document.getElementById('sidebar-admin-group-label');
const navRegistroTerritorios = document.getElementById('nav-registro-territorios');

const dataUpdatedHint = document.getElementById('data-updated-hint');
const datasetPill = document.getElementById('dataset-pill');
const offlinePill = document.getElementById('offline-pill');
const btnNotifications = document.getElementById('btn-notifications');
const notificationsBadge = document.getElementById('notifications-badge');
const adminUserPill = document.getElementById('admin-user-pill');
const topbarAdminAvatar = document.getElementById('topbar-admin-avatar');
const topbarAvatarInitials = document.getElementById('topbar-avatar-initials');
const topbarAdminHandle = document.getElementById('topbar-admin-handle');
const btnAccountLogin = document.getElementById('btn-account-login');
const btnAccountLogout = document.getElementById('btn-account-logout');

const btnInstallApp = document.getElementById('btn-install-app');
const btnInstallTopbar = document.getElementById('btn-install-topbar');
const accessGateInstallWrap = document.getElementById('access-gate-install-wrap');
const btnInstallGate = document.getElementById('btn-install-gate');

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

function applyAvatarDisplay(imgEl, initialsEl, user) {
  const hasPhoto = Boolean(user?.avatar_data);
  if (imgEl) {
    if (hasPhoto) {
      imgEl.src = user.avatar_data;
      imgEl.classList.remove('hidden');
    } else {
      imgEl.classList.add('hidden');
    }
  }
  if (initialsEl) {
    initialsEl.textContent = user?.initials || 'SO';
    initialsEl.classList.toggle('hidden', hasPhoto);
  }
}

export function updateAuthAndDraftUi() {
  const isCloud = isCloudBackendEnabled();
  const isAdmin = Boolean(state.auth?.isAdmin);
  const user = state.auth?.user || null;
  const hasAccount = Boolean(user && !state.auth?.isGuest);
  const draft = getDraftStatus();
  const syncStatus = state.cloudSync?.status || 'idle';
  state.draft = draft;

  document.body?.classList?.toggle('is-admin-mode', isAdmin);

  btnNotifications?.classList?.toggle('hidden', !(hasAccount && isCloud));
  adminUserPill?.classList?.toggle('hidden', !hasAccount);
  btnAccountLogin?.classList?.toggle('hidden', hasAccount);
  btnAccountLogout?.classList?.toggle('hidden', !hasAccount);

  sidebarAdminIdentity?.classList?.toggle('hidden', !hasAccount);
  btnSidebarAccount?.classList?.toggle('hidden', !hasAccount);
  btnSidebarLogin?.classList?.toggle('hidden', hasAccount);
  btnSidebarLogout?.classList?.toggle('hidden', !hasAccount);
  btnSidebarLock?.classList?.toggle('hidden', !isCloud || hasAccount);
  const canSeeTerrControl = isAdmin || (isCloud && canCurrentUserManageTerritorios());
  sidebarAdminDivider?.classList?.toggle('hidden', !canSeeTerrControl);
  sidebarAdminGroupLabel?.classList?.toggle('hidden', !canSeeTerrControl);
  navRegistroTerritorios?.classList?.toggle('hidden', !canSeeTerrControl);

  if (hasAccount && user) {
    const displayName = user.fullName || `${user.nombre || ''} ${user.apellido || ''}`.trim() || 'Mi cuenta';
    if (topbarAdminHandle) topbarAdminHandle.textContent = displayName;
    if (sidebarAdminHandle) sidebarAdminHandle.textContent = displayName;
    if (sidebarAdminRole) {
      if (isAdmin) {
        sidebarAdminRole.textContent = 'Administrador · Cloudflare D1';
      } else {
        const privs = getUserPrivilegeLabels(getCurrentAccountUser(), { short: true });
        sidebarAdminRole.textContent = privs.length ? privs.join(' · ') : 'Cuenta personal';
      }
    }
    applyAvatarDisplay(topbarAdminAvatar, topbarAvatarInitials, user);
    applyAvatarDisplay(sidebarAdminAvatar, sidebarAvatarInitials, user);

    if (sidebarPanelTitle) sidebarPanelTitle.textContent = isAdmin ? 'Modo Editor' : 'Mi cuenta';
    if (sidebarPanelHint) {
      sidebarPanelHint.textContent = isAdmin
        ? 'Guardado automático en la nube'
        : 'Grupo Señas Osorno';
    }
  } else {
    if (sidebarPanelTitle) sidebarPanelTitle.textContent = isCloud ? 'Invitado' : 'Modo consulta';
    if (sidebarPanelHint) sidebarPanelHint.textContent = 'Grupo Señas Osorno';
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const showDraftBar = isAdmin && draft.hasChanges && !state.previewMode && (!isCloud || syncStatus === 'error' || isOffline);
  draftPublishBanner?.classList?.toggle('hidden', !showDraftBar);
  if (showDraftBar) {
    if (draftBannerText) {
      draftBannerText.textContent =
        draft.changeCount === 1
          ? '1 cambio pendiente por guardar en la nube'
          : `${draft.changeCount} cambios pendientes por guardar en la nube`;
    }
    if (draftBannerHint) {
      draftBannerHint.textContent =
        state.cloudSync?.error || 'Sin conexión · se sincronizará automáticamente al volver internet';
    }
    if (btnDraftPublish) {
      btnDraftPublish.textContent = 'Guardar ahora';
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
  const full = window.location.hash.replace(/^#\/?/, '').trim();
  const [rawPath, queryStr = ''] = full.split('?');
  const key = rawPath.trim().toLowerCase();
  if (key === 'predicacion' && queryStr) {
    try {
      const params = new URLSearchParams(queryStr);
      const sec = params.get('section');
      if (sec === 'reuniones' || sec === 'predicacion' || sec === 'eventos') {
        state.predicacionPreset = { ...(state.predicacionPreset || {}), section: sec };
      }
    } catch {
      // Ignorar parámetros malformados
    }
  }
  return ROUTES[key] ? key : 'dashboard';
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
  if (ROUTES[key]?.adminOnly && !state.auth?.isAdmin && !(key === 'registro-territorios' && canCurrentUserManageTerritorios())) {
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
    await refreshReferenceData(forceReload);
    dataLoaded = true;
    updateDatasetMetaUi();
    await navigateTo(routeName, pushHash);
    return true;
  } catch (err) {
    dataLoaded = false;
    if (isCloudBackendEnabled() && (err?.status === 401 || err?.code === 'UNAUTHORIZED')) {
      lockToAccessGate(err.message || 'Tu sesión venció o la clave cambió. Vuelve a ingresar.');
      return false;
    }
    updateDatasetMetaUi();
    renderDataLoadError(routeName, err);
    return false;
  }
}

function setAccessGateTab(mode = 'account') {
  const isAccount = mode !== 'guest';
  gateTabGuest?.classList?.toggle('is-active', !isAccount);
  gateTabGuest?.setAttribute?.('aria-selected', String(!isAccount));
  gateTabAccount?.classList?.toggle('is-active', isAccount);
  gateTabAccount?.setAttribute?.('aria-selected', String(isAccount));
  accessGateForm?.classList?.toggle('hidden', isAccount);
  accountGateForm?.classList?.toggle('hidden', !isAccount);
  if (accessGateError) {
    accessGateError.textContent = '';
    accessGateError.classList.add('hidden');
  }
  setTimeout(() => {
    if (isAccount) gateNombreInput?.focus?.();
    else accessCodeInput?.focus?.();
  }, 40);
}

function showAppShell() {
  bootScreen?.classList?.add('hidden');
  accessGate?.classList?.add('hidden');
  appShell?.classList?.remove('hidden');
}

function showAccessGate(errorMessage = '', tab = 'account') {
  runActiveViewCleanup();
  closeModal();
  bootScreen?.classList?.add('hidden');
  appShell?.classList?.add('hidden');
  accessGate?.classList?.remove('hidden');
  setAccessGateTab(tab);
  if (accessGateError) {
    if (errorMessage) {
      accessGateError.textContent = errorMessage;
      accessGateError.classList.remove('hidden');
    } else {
      accessGateError.textContent = '';
      accessGateError.classList.add('hidden');
    }
  }
  if (accessCodeInput) accessCodeInput.value = '';
  if (gatePasswordInput) gatePasswordInput.value = '';
}

function lockToAccessGate(reasonMessage = '', tab = 'account') {
  const prevToken = state.auth?.token || '';
  stopNotificationsPolling();
  unsubscribePushOnLogout(prevToken).catch(() => {});
  clearCloudSession({ keepCachedDataset: false });
  clearLoadedDataset();
  dataLoaded = false;
  state.auth = {
    role: null,
    isGuest: false,
    isAdmin: false,
    token: null,
    user: null,
    remember: false,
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
  showAccessGate(reasonMessage, tab);
}

function performLogout() {
  const isCloud = isCloudBackendEnabled();
  const doLogout = async () => {
    if (isCloud) {
      lockToAccessGate('', 'account');
      showToast('Sesión cerrada correctamente.', 'info');
      return;
    }
    clearCloudSession({ keepCachedDataset: false });
    state.auth = {
      role: null,
      isGuest: false,
      isAdmin: false,
      token: null,
      user: null,
      remember: false,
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
          message: 'Tienes cambios pendientes que todavía no se sincronizaron con Cloudflare D1. Si cierras sesión ahora se descartarán.',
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

function setInstallButtonsVisible(visible) {
  const show = Boolean(visible);
  btnInstallApp?.classList?.toggle('hidden', !show);
  btnInstallTopbar?.classList?.toggle('hidden', !show);
  accessGateInstallWrap?.classList?.toggle('hidden', !show);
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
        showToast('Sin conexión.', 'info');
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

function cleanupLegacyPwaServiceWorker() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (nav && 'serviceWorker' in nav && window.location?.protocol !== 'file:') {
    nav.serviceWorker
      .getRegistrations()
      .then((registrations) =>
        Promise.all(
          registrations
            .filter((reg) => {
              const url = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
              return !/\/push-sw\.js(?:\?.*)?$/i.test(url);
            })
            .map((reg) => reg.unregister())
        )
      )
      .catch(() => {});
  }
  if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('senasconecta-') || k.startsWith('senasosorno-'))
            .map((k) => caches.delete(k))
        )
      )
      .catch(() => {});
  }
}

function setupAppDownloadFeatures() {
  cleanupLegacyPwaServiceWorker();

  // Evitar el banner genérico PWA de Chrome/Android para priorizar los instaladores nativos (.apk, .exe, .flatpak)
  // manteniendo el manifiesto únicamente para modo pantalla completa y Web Push en iPhone/iPad.
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault?.();
  });

  const installed = isRunningInsideInstalledApp();
  const downloadSpec = getDownloadForCurrentPlatform();
  // Captura ?app_ver= al iniciar (aunque luego el botón quede oculto por estar al día)
  getInstalledAppVersion();

  // Dentro de la app instalada: mostrar y resaltar "Actualizar" SOLO si hay una versión más reciente
  if (installed) {
    if (!isAppUpdateAvailable() || !downloadSpec || downloadSpec.installMode !== 'download') {
      setInstallButtonsVisible(false);
      return;
    }
  }

  const isUpdateMode = Boolean(installed && isAppUpdateAvailable() && downloadSpec?.installMode === 'download');
  if (btnInstallTopbar) {
    btnInstallTopbar.classList.toggle('btn-primary', !isUpdateMode);
    btnInstallTopbar.classList.toggle('btn-update-highlight', isUpdateMode);
    btnInstallTopbar.classList.remove('btn-outline');
  }
  if (btnInstallApp) {
    btnInstallApp.classList.toggle('btn-primary', !isUpdateMode);
    btnInstallApp.classList.toggle('btn-update-highlight', isUpdateMode);
    btnInstallApp.classList.remove('btn-outline');
  }
  if (btnInstallGate) {
    btnInstallGate.classList.toggle('btn-outline', !isUpdateMode);
    btnInstallGate.classList.toggle('btn-update-highlight', isUpdateMode);
  }

  if (downloadSpec) {
    const fullLabel = isUpdateMode ? downloadSpec.updateButtonLabel || `Actualizar app (${downloadSpec.ext})` : downloadSpec.buttonLabel;
    const topLabel = isUpdateMode ? downloadSpec.updateTopbarLabel || 'Actualizar' : downloadSpec.topbarLabel;
    const hintText = isUpdateMode ? downloadSpec.updateHint || downloadSpec.hint : downloadSpec.hint;

    if (btnInstallApp) {
      btnInstallApp.textContent = fullLabel;
      btnInstallApp.title = hintText;
    }
    if (btnInstallTopbar) {
      btnInstallTopbar.textContent = topLabel;
      btnInstallTopbar.title = hintText;
      btnInstallTopbar.setAttribute('aria-label', fullLabel);
    }
    if (btnInstallGate) {
      btnInstallGate.textContent = fullLabel;
      btnInstallGate.title = hintText;
      btnInstallGate.setAttribute('aria-label', fullLabel);
    }
  } else {
    if (btnInstallApp) {
      btnInstallApp.textContent = 'Descargar app';
      btnInstallApp.title = 'Ver instalación para Android, iPhone, Windows y Linux';
    }
    if (btnInstallTopbar) {
      btnInstallTopbar.textContent = 'Descargar app';
      btnInstallTopbar.title = 'Ver instalación para Android, iPhone, Windows y Linux';
      btnInstallTopbar.setAttribute('aria-label', 'Descargar aplicación');
    }
    if (btnInstallGate) {
      btnInstallGate.textContent = 'Instalar o descargar app';
      btnInstallGate.title = 'Ver instalación para Android, iPhone, Windows y Linux';
      btnInstallGate.setAttribute('aria-label', 'Instalar o descargar aplicación');
    }
  }

  setInstallButtonsVisible(true);

  const handleDownloadClick = () => {
    const target = getDownloadForCurrentPlatform();
    if (target) {
      triggerAppDownload(target, { isUpdate: isUpdateMode });
      return;
    }
    openAppDownloadsModal();
  };

  btnInstallApp?.addEventListener('click', handleDownloadClick);
  btnInstallTopbar?.addEventListener('click', handleDownloadClick);
  btnInstallGate?.addEventListener('click', handleDownloadClick);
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
      const { openAccountLoginModal } = await loadAdminModals();
      openAccountLoginModal({
        onSuccess: async () => {
          updateDatasetMetaUi();
          startNotificationsPolling({ navigateTo });
          await navigateTo(state.currentRoute, false);
        },
      });
    } catch {
      showToast('No se pudo cargar el acceso de cuenta. Revisa tu conexión.', 'error');
    }
  };

  btnNotifications?.addEventListener('click', () => {
    openNotificationsModal({ navigateTo }).catch(() => {});
  });

  subscribeNotificationsState((snap) => {
    if (!notificationsBadge || !btnNotifications) return;
    const count = Number(snap?.unreadCount || 0);
    notificationsBadge.textContent = count > 99 ? '99+' : String(count);
    notificationsBadge.classList.toggle('hidden', count <= 0);
    btnNotifications.classList.toggle('has-unread', count > 0);
    btnNotifications.setAttribute(
      'aria-label',
      count > 0 ? `Notificaciones (${count} sin leer)` : 'Notificaciones de asignaciones'
    );
  });

  const openVisualSettingsFlow = () => {
    setSidebarOpen(false);
    openAccessibilitySettingsModal({
      getTheme: () => (document.documentElement?.dataset?.theme === 'dark' ? 'dark' : 'light'),
      setTheme: (nextTheme) => applyTheme(nextTheme, true),
    });
  };

  btnAccessibilitySettings?.addEventListener('click', openVisualSettingsFlow);
  btnSidebarSettings?.addEventListener('click', openVisualSettingsFlow);

  const openAccountOptionsFlow = async () => {
    setSidebarOpen(false);
    try {
      const { openAccountSettingsModal } = await loadAdminModals();
      openAccountSettingsModal({
        onUpdated: async () => {
          updateDatasetMetaUi();
          if (dataLoaded) {
            await navigateTo(state.currentRoute, false);
          }
        },
        onOpenSecurity: () => {
          navigateTo('respaldos', true);
        },
        onOpenVisualSettings: openVisualSettingsFlow,
      });
    } catch {
      showToast('No se pudo abrir Mi cuenta y opciones.', 'error');
    }
  };

  btnAccountLogin?.addEventListener('click', openLoginFlow);
  btnSidebarLogin?.addEventListener('click', openLoginFlow);
  btnAccountLogout?.addEventListener('click', performLogout);
  btnSidebarLogout?.addEventListener('click', performLogout);
  adminUserPill?.addEventListener('click', openAccountOptionsFlow);
  btnSidebarAccount?.addEventListener('click', openAccountOptionsFlow);

  btnSidebarLock?.addEventListener('click', () => {
    lockToAccessGate('', 'account');
    showToast('Saliste del modo invitado.', 'info');
  });

  gateTabGuest?.addEventListener('click', () => setAccessGateTab('guest'));
  gateTabAccount?.addEventListener('click', () => setAccessGateTab('account'));

  btnToggleCodeVisibility?.addEventListener('click', () => {
    if (!accessCodeInput) return;
    const showing = accessCodeInput.type === 'text';
    accessCodeInput.type = showing ? 'password' : 'text';
    btnToggleCodeVisibility.textContent = showing ? 'Ver' : 'Ocultar';
    accessCodeInput.focus();
  });

  btnToggleGatePwd?.addEventListener('click', () => {
    if (!gatePasswordInput) return;
    const showing = gatePasswordInput.type === 'text';
    gatePasswordInput.type = showing ? 'password' : 'text';
    btnToggleGatePwd.textContent = showing ? 'Ver' : 'Ocultar';
    gatePasswordInput.focus();
  });

  accessGateForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!accessCodeInput || !btnAccessUnlock) return;
    const code = accessCodeInput.value.trim();
    if (!code) {
      if (accessGateError) {
        accessGateError.textContent = 'Ingresa la clave de invitado del grupo.';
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
        role: 'guest',
        isGuest: true,
        isAdmin: false,
        token: session.token,
        user: null,
        remember: false,
      };
      accessCodeInput.value = '';
      showAppShell();
      const ok = await syncDataAndRender(getRouteFromHash(), false, true);
      if (ok) {
        showToast('Ingresaste como invitado a Señas Osorno.', 'success');
      }
    } catch (err) {
      if (accessGateError) {
        accessGateError.textContent = err?.message || 'Clave de invitado incorrecta.';
        accessGateError.classList.remove('hidden');
      }
      accessCodeInput.select?.();
    } finally {
      btnAccessUnlock.disabled = false;
      btnAccessUnlock.textContent = 'Entrar como invitado';
    }
  });

  accountGateForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!gateNombreInput || !gateApellidoInput || !gatePasswordInput || !btnAccountSignin) return;
    const nombre = gateNombreInput.value.trim();
    const apellido = gateApellidoInput.value.trim();
    const password = gatePasswordInput.value;
    if (!nombre || !apellido || !password) {
      if (accessGateError) {
        accessGateError.textContent = 'Completa tu nombre, apellido y contraseña.';
        accessGateError.classList.remove('hidden');
      }
      return;
    }

    accessGateError?.classList?.add('hidden');
    btnAccountSignin.disabled = true;
    btnAccountSignin.textContent = 'Iniciando sesión…';

    try {
      const remember = Boolean(gateRememberChk ? gateRememberChk.checked : true);
      const session = await signInWithAccount({ nombre, apellido, password, remember });
      state.auth = {
        role: session.role,
        isGuest: false,
        isAdmin: session.role === 'admin',
        token: session.token,
        user: session.user,
        remember,
      };
      gatePasswordInput.value = '';
      showAppShell();
      const ok = await syncDataAndRender(getRouteFromHash(), false, true);
      if (ok) {
        if (state.auth.isAdmin) {
          const restored = restoreSavedLocalDraftIfAny();
          if (restored) {
            await refreshReferenceData(false);
            updateDatasetMetaUi();
            scheduleCloudAutoSync(400);
          }
        }
        startNotificationsPolling({ navigateTo });
        showToast(`Bienvenido ${session.user.fullName}.`, 'success');
      }
    } catch (err) {
      if (accessGateError) {
        accessGateError.textContent = err?.message || 'Nombre, apellido o contraseña incorrectos.';
        accessGateError.classList.remove('hidden');
      }
      gatePasswordInput.select?.();
    } finally {
      btnAccountSignin.disabled = false;
      btnAccountSignin.textContent = 'Iniciar sesión';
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
      refreshNotificationsInbox({ silent: true }).catch(() => {});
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

function updateAccessibilityButtonState() {
  const prefs = getUiPrefs();
  const isCustom =
    prefs.mode !== DEFAULT_UI_PREFS.mode ||
    prefs.textScale !== DEFAULT_UI_PREFS.textScale ||
    prefs.visualScale !== DEFAULT_UI_PREFS.visualScale;
  btnAccessibilitySettings?.classList?.toggle('is-customized', isCustom);
  if (btnAccessibilitySettings) {
    const modeLabel =
      prefs.mode === 'visual' ? '100% Visual' : prefs.mode === 'easy' ? 'Visual · Lectura simple' : 'Estándar';
    btnAccessibilitySettings.setAttribute(
      'title',
      `Configuración visual (${modeLabel})`
    );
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
  initUiPrefs();
  updateAccessibilityButtonState();
  subscribeUiPrefs(({ modeChanged }) => {
    updateAccessibilityButtonState();
    if (modeChanged && dataLoaded) {
      navigateTo(state.currentRoute, false);
    }
  });
  setupThemeToggle();
  bindEvents();
  setupInteractionProtection();
  setupConnectivityListeners();
  setupAppDownloadFeatures();

  if (isCloudBackendEnabled()) {
    // Limpiar cualquier token heredado de sesiones anteriores en localStorage
    try {
      window.localStorage?.removeItem('senasconecta_gh_session_v1');
      window.sessionStorage?.removeItem('senasconecta_gh_session_v1');
    } catch {
      // Ignorar
    }

    const session = loadCloudSession();
    if (!session?.token || session.isGuest) {
      showAccessGate('', 'account');
      return;
    }

    state.auth = {
      role: session.role,
      isGuest: Boolean(session.isGuest),
      isAdmin: session.role === 'admin',
      token: session.token,
      user: session.user || null,
      remember: session.remember,
    };
    showAppShell();
    const loaded = await syncDataAndRender(getRouteFromHash(), false, false);
    if (!loaded) return;

    startNotificationsPolling({ navigateTo });

    if (state.auth.isAdmin) {
      const restored = restoreSavedLocalDraftIfAny();
      if (restored) {
        await refreshReferenceData(false);
        updateDatasetMetaUi();
        await navigateTo(state.currentRoute, false);
        scheduleCloudAutoSync(500);
      }
    }

    // Validación silenciosa en segundo plano para actualizar perfil/foto y respetar revocaciones
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      verifyCloudSession(session.token)
        .then((info) => {
          if (info?.authenticated) {
            state.auth.role = info.role;
            state.auth.isGuest = Boolean(info.isGuest);
            state.auth.isAdmin = info.role === 'admin';
            if (info.user) {
              state.auth.user = info.user;
              updateStoredCloudSession({ user: info.user });
            }
            updateAuthAndDraftUi();
          }
        })
        .catch((err) => {
          if (err?.status === 401 || err?.code === 'UNAUTHORIZED') {
            lockToAccessGate(
              'Tu sesión fue cerrada o la clave fue actualizada. Ingresa nuevamente.',
              session.isGuest ? 'guest' : 'account'
            );
          }
        });
    }
    return;
  }

  showAppShell();
  await syncDataAndRender(getRouteFromHash(), false, false);
}

bootstrap().catch((err) => {
  dataLoaded = false;
  showAppShell();
  renderDataLoadError(getRouteFromHash(), err);
});
