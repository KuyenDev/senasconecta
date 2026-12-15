/**
 * Cargador diferido compartido de Leaflet (gratuito vía CDN con verificación SRI,
 * timeout para redes móviles lentas y respaldo automático entre CDNs).
 */

const LEAFLET_CDNS = [
  {
    css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
    js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  },
  {
    css: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
    js: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  },
];

const LEAFLET_CSS_SRI = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
const LEAFLET_JS_SRI = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
const LOAD_TIMEOUT_MS = 12000;

let leafletLoadPromise = null;

function ensureLeafletCss(href) {
  const cssId = 'senasconecta-leaflet-css';
  let link = document.getElementById(cssId);
  if (link) {
    if (link.href !== href) link.href = href;
    return;
  }
  link = document.createElement('link');
  link.id = cssId;
  link.rel = 'stylesheet';
  link.href = href;
  link.integrity = LEAFLET_CSS_SRI;
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
}

function loadScriptWithTimeout(src, integrity, timeoutMs) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;

    const cleanup = (timer) => {
      if (timer !== null) clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup(null);
      script.remove();
      reject(new Error('Tiempo de espera agotado al descargar Leaflet.'));
    }, timeoutMs);

    script.src = src;
    script.integrity = integrity;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.onload = () => {
      if (settled) return;
      settled = true;
      cleanup(timer);
      if (window.L) resolve(window.L);
      else reject(new Error('No se pudo inicializar Leaflet.'));
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup(timer);
      script.remove();
      reject(new Error('Error al cargar el script de Leaflet.'));
    };
    document.body.appendChild(script);
  });
}

export function loadLeafletAssets() {
  if (typeof window !== 'undefined' && window.L) {
    return Promise.resolve(window.L);
  }
  if (leafletLoadPromise) return leafletLoadPromise;

  leafletLoadPromise = (async () => {
    for (let i = 0; i < LEAFLET_CDNS.length; i += 1) {
      const cdn = LEAFLET_CDNS[i];
      ensureLeafletCss(cdn.css);
      try {
        return await loadScriptWithTimeout(cdn.js, LEAFLET_JS_SRI, LOAD_TIMEOUT_MS);
      } catch {
        if (window.L) return window.L;
      }
    }
    leafletLoadPromise = null;
    throw new Error(
      'No fue posible cargar el mapa gratuito (sin conexión o red lenta). Puedes seguir usando las coordenadas y enlaces de Google Maps.'
    );
  })();

  return leafletLoadPromise;
}
