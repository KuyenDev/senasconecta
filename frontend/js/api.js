import { state } from './state.js';
import {
  activatePreviewSnapshot,
  clearPreviewSnapshot,
  getActiveDataset,
  getDraftStatus,
  isPreviewActive,
  queryDataEndpoint,
  replacePublishedSnapshotFromRemote,
} from './dataStore.js';
import { fetchRawJsonFromGitHub } from './githubSync.js';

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
}

export async function refreshReferenceData(forceReload = false) {
  const dataset = await getActiveDataset(forceReload);
  syncStateFromDataset(dataset);
  return dataset;
}

export async function syncRemoteDataFromGitHub(token) {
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
