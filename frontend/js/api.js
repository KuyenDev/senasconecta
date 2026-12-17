import {
  fetchCloudDataset,
  isCloudBackendEnabled,
  saveCloudDataset,
} from './cloudApi.js';
import {
  activatePreviewSnapshot,
  buildCloudSyncPayload,
  clearPreviewSnapshot,
  getActiveDataset,
  getDraftStatus,
  getWorkingRevision,
  isPreviewActive,
  markWorkingSnapshotPublished,
  queryDataEndpoint,
  replacePublishedSnapshotFromRemote,
} from './dataStore.js';
import { fetchRawJsonFromGitHub } from './githubSync.js';
import { state } from './state.js';

let autoSyncTimer = null;
let syncInFlightPromise = null;
let syncStateListeners = new Set();

export function subscribeCloudSyncState(listener) {
  if (typeof listener === 'function') {
    syncStateListeners.add(listener);
  }
  return () => syncStateListeners.delete(listener);
}

function emitCloudSyncState() {
  for (const listener of syncStateListeners) {
    try {
      listener(state.cloudSync);
    } catch {
      // Ignorar errores en listeners de UI
    }
  }
}

export async function apiFetch(path, options = {}) {
  return await queryDataEndpoint(path, options);
}

export function syncStateFromDataset(dataset) {
  state.categorias = dataset.categorias || {};
  state.localidades = dataset.localidades || [];
  state.territorios = dataset.territorios || [];
  state.congregaciones = dataset.congregaciones || [];
  state.salidas = dataset.salidas || [];
  state.reuniones = dataset.reuniones || [];
  state.meta = dataset.meta || null;
  state.previewMode = isPreviewActive();
  state.previewLabel = state.previewMode ? (dataset.meta?.fuentes_excel?.[0] || 'Archivo local') : null;
  state.draft = getDraftStatus();
  if (dataset.meta?.revision) {
    state.cloudSync.revision = Number(dataset.meta.revision) || state.cloudSync.revision;
  }
}

export async function refreshReferenceData(forceReload = false) {
  const dataset = await getActiveDataset(forceReload);
  syncStateFromDataset(dataset);
  return dataset;
}

export async function syncRemoteDataFromCloud({ forceReload = true } = {}) {
  const { dataset } = await fetchCloudDataset({ token: state.auth?.token, forceReload });
  const snapshot = replacePublishedSnapshotFromRemote(dataset);
  const active = await getActiveDataset(false);
  syncStateFromDataset(active);
  return snapshot;
}

function summarizeChangedCollections(summary) {
  const parts = [];
  if (summary.personas.added.length) parts.push(`+${summary.personas.added.length} persona(s)`);
  if (summary.personas.updated.length) parts.push(`${summary.personas.updated.length} ficha(s)`);
  if (summary.personas.deleted.length) parts.push(`-${summary.personas.deleted.length} persona(s)`);
  if (summary.localidades.added.length || summary.localidades.updated.length || summary.localidades.deleted.length) {
    parts.push('localidades');
  }
  if (summary.territorios.added.length || summary.territorios.updated.length || summary.territorios.deleted.length) {
    parts.push('límites');
  }
  if (summary.congregaciones?.added?.length || summary.congregaciones?.updated?.length || summary.congregaciones?.deleted?.length) {
    parts.push('manzanas/territorios');
  }
  if (summary.salidas?.added?.length || summary.salidas?.updated?.length || summary.salidas?.deleted?.length) {
    parts.push('salidas');
  }
  if (summary.reuniones?.added?.length || summary.reuniones?.updated?.length || summary.reuniones?.deleted?.length) {
    parts.push('reuniones');
  }
  if (summary.categoriasChanged) parts.push('categorías');
  if (summary.metaChanged) parts.push('configuración');
  return parts.length ? `Actualizó: ${parts.join(', ')}` : 'Actualización automática';
}

export async function syncDraftToCloudNow({ message = '' } = {}) {
  if (!isCloudBackendEnabled()) return { skipped: true };
  if (!state.auth?.isAdmin || !state.auth?.token || state.previewMode) {
    return { skipped: true };
  }
  if (!getDraftStatus().hasChanges) {
    return { skipped: true };
  }
  if (syncInFlightPromise) {
    return await syncInFlightPromise;
  }

  const run = async () => {
    const sentWorkRev = getWorkingRevision();
    const payload = buildCloudSyncPayload();
    if (!payload.changedCollections.length) {
      return { skipped: true };
    }

    state.cloudSync.status = 'saving';
    state.cloudSync.error = null;
    emitCloudSyncState();

    try {
      const res = await saveCloudDataset({
        token: state.auth.token,
        data: payload.data,
        changedCollections: payload.changedCollections,
        congregacionesUpsert: payload.congregacionesUpsert,
        congregacionesDelete: payload.congregacionesDelete,
        message: message || summarizeChangedCollections(payload.summary),
      });

      if (getWorkingRevision() === sentWorkRev) {
        markWorkingSnapshotPublished(res.meta, { keepHistory: true });
        await refreshReferenceData(false);
        state.cloudSync.status = 'saved';
        state.cloudSync.lastSavedAt = res.meta?.ultima_actualizacion || new Date().toISOString();
        state.cloudSync.revision = Number(res.revision || res.meta?.revision || 0);
        state.cloudSync.error = null;
        emitCloudSyncState();
      } else {
        // Hubo otra edición mientras se guardaba: re-sincronizar enseguida
        scheduleCloudAutoSync(180);
      }
      return res;
    } catch (err) {
      state.cloudSync.status = 'error';
      state.cloudSync.error = err?.message || 'No se pudo guardar en Cloudflare D1.';
      emitCloudSyncState();
      throw err;
    }
  };

  syncInFlightPromise = run().finally(() => {
    syncInFlightPromise = null;
  });
  return await syncInFlightPromise;
}

export function scheduleCloudAutoSync(delayMs = 450) {
  if (!isCloudBackendEnabled()) return;
  if (!state.auth?.isAdmin || !state.auth?.token || state.previewMode) return;
  if (!getDraftStatus().hasChanges) return;
  if (autoSyncTimer !== null) {
    clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    syncDraftToCloudNow().catch(() => {
      // El estado de error ya se refleja en state.cloudSync y en el banner de reintento
    });
  }, delayMs);
}

export async function syncRemoteDataFromGitHub(token) {
  if (isCloudBackendEnabled()) {
    return await syncRemoteDataFromCloud({ forceReload: true });
  }
  const [categorias, localidades, personas, territorios, congregaciones, salidas, reuniones, meta] = await Promise.all([
    fetchRawJsonFromGitHub('frontend/data/categorias.json', token),
    fetchRawJsonFromGitHub('frontend/data/localidades.json', token),
    fetchRawJsonFromGitHub('frontend/data/personas.json', token),
    fetchRawJsonFromGitHub('frontend/data/territorios.json', token).catch(() => null),
    fetchRawJsonFromGitHub('frontend/data/congregaciones_territorios.json', token).catch(() => null),
    fetchRawJsonFromGitHub('frontend/data/salidas.json', token).catch(() => null),
    fetchRawJsonFromGitHub('frontend/data/reuniones.json', token).catch(() => null),
    fetchRawJsonFromGitHub('frontend/data/meta.json', token).catch(() => null),
  ]);
  const snapshot = replacePublishedSnapshotFromRemote({
    categorias: categorias || state.categorias,
    localidades: Array.isArray(localidades) ? localidades : state.localidades,
    personas: Array.isArray(personas) ? personas : [],
    territorios: Array.isArray(territorios) ? territorios : state.territorios,
    congregaciones: Array.isArray(congregaciones) ? congregaciones : state.congregaciones,
    salidas: Array.isArray(salidas) ? salidas : state.salidas,
    reuniones: Array.isArray(reuniones) ? reuniones : state.reuniones,
    meta,
  });
  const active = await getActiveDataset(false);
  syncStateFromDataset(active);
  return snapshot;
}

export async function previewLocalJsonBackup(rawBackup, fileName) {
  const snapshot = await activatePreviewSnapshot(rawBackup, fileName);
  syncStateFromDataset(snapshot);
  state.previewLabel = fileName || 'Archivo local';
  return snapshot;
}

export async function restorePublishedJsonData() {
  const snapshot = await clearPreviewSnapshot();
  syncStateFromDataset(snapshot);
  return snapshot;
}
