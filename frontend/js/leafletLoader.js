/**
 * Cargador diferido compartido de Leaflet (gratuito vía CDN con verificación SRI).
 */

let leafletLoadPromise = null;

export function loadLeafletAssets() {
  if (typeof window !== 'undefined' && window.L) {
    return Promise.resolve(window.L);
  }
  if (leafletLoadPromise) return leafletLoadPromise;

  leafletLoadPromise = new Promise((resolve, reject) => {
    const cssId = 'senasconecta-leaflet-css';
    if (!document.getElementById(cssId)) {
      const link = document.createElement('link');
      link.id = cssId;
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      link.integrity = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    }

    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.integrity = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (window.L) resolve(window.L);
      else reject(new Error('No se pudo inicializar Leaflet.'));
    };
    script.onerror = () => {
      leafletLoadPromise = null;
      reject(
        new Error(
          'No fue posible cargar el mapa gratuito (sin conexión o bloqueado). Puedes seguir usando las coordenadas manuales y enlaces de Google Maps.'
        )
      );
    };
    document.body.appendChild(script);
  });

  return leafletLoadPromise;
}
