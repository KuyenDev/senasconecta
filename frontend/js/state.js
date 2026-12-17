export const state = {
  currentRoute: 'dashboard',
  categorias: {},
  localidades: [],
  territorios: [],
  congregaciones: [],
  salidas: [],
  reuniones: [],
  meta: null,
  personasFilterPreset: null,
  mapActionPreset: null,
  congregacionesPreset: null,
  predicacionPreset: null,
  previewMode: false,
  previewLabel: null,
  // Sesión de administrador GitHub (@KuyenDev)
  auth: {
    isAdmin: false,
    token: null,
    user: null,
    repo: null,
    headSha: null,
    remember: false,
    lastPublish: null,
  },
  // Estado de borrador pendiente y deshacer/rehacer
  draft: {
    hasChanges: false,
    changeCount: 0,
    canUndo: false,
    canRedo: false,
    summary: null,
  },
};
