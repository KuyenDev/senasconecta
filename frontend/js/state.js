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
  // Sesión de acceso (código del grupo o administrador @KuyenDev en Cloudflare D1)
  auth: {
    role: null,
    isAdmin: false,
    token: null,
    user: null,
    repo: null,
    headSha: null,
    remember: false,
    lastPublish: null,
  },
  // Estado de sincronización automática con Cloudflare D1
  cloudSync: {
    status: 'idle', // 'idle' | 'saving' | 'saved' | 'error'
    lastSavedAt: null,
    error: null,
    revision: 0,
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
