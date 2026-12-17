/**
 * Service Worker PWA optimizado para Señas Osorno:
 * - Estrategias diferenciadas por tipo de recurso para carga instantánea en móviles y 3G:
 *   · Cache-First: fuentes .woff2, iconos de la app y Leaflet CDN versionado (con SRI).
 *   · Stale-While-Revalidate: shell JS/CSS/SVG (apertura instantánea + actualización en segundo plano).
 *   · Network-First con timeout corto (3.5 s): data/*.json y navegación HTML (evita cuelgues en redes lentas).
 *   · Cache-First con tope LRU (80 entradas): tarjetas de territorios (assets/tarjetas/*) bajo demanda.
 * - Precarga por lotes (concurrencia controlada) para no saturar teléfonos modestos al instalar.
 */

const CACHE_VERSION = 'v34';
const APP_CACHE = `senasconecta-shell-${CACHE_VERSION}`;
const DATA_CACHE = `senasconecta-data-${CACHE_VERSION}`;
const MEDIA_CACHE = `senasconecta-media-${CACHE_VERSION}`;
const RUNTIME_CACHE = `senasconecta-runtime-${CACHE_VERSION}`;
const ACTIVE_CACHES = new Set([APP_CACHE, DATA_CACHE, MEDIA_CACHE, RUNTIME_CACHE]);

const MAX_MEDIA_ENTRIES = 80;
const NETWORK_TIMEOUT_DATA_MS = 3500;
const NETWORK_TIMEOUT_NAV_MS = 3000;
const PRECACHE_CONCURRENCY = 6;

const PRECACHE_SHELL_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './assets/favicon.svg',
  './assets/logo.svg',
  './assets/logo-oficial.png',
  './assets/fonts/source-sans-3-latin.woff2',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './js/app.js',
  './js/api.js',
  './js/adminModals.js',
  './js/charts.js',
  './js/cloudApi.js',
  './js/components.js',
  './js/dataStore.js',
  './js/fileImportClient.js',
  './js/githubSync.js',
  './js/icons.js',
  './js/leafletLoader.js',
  './js/proposalsPanel.js',
  './js/reunionesExcel.js',
  './js/state.js',
  './js/userDirectory.js',
  './js/utils.js',
  './js/xlsxExport.js',
  './js/views/congregaciones.js',
  './js/views/dashboard.js',
  './js/views/personas.js',
  './js/views/predicacion.js',
  './js/views/reunionesPanel.js',
  './js/views/registroTerritorios.js',
  './js/views/territorio.js',
  './js/views/mapa.js',
  './js/views/estadisticas.js',
  './js/views/respaldos.js',
];

const PRECACHE_DATA_URLS = [
  './data/categorias.json',
  './data/localidades.json',
  './data/personas.json',
  './data/territorios.json',
  './data/congregaciones_territorios.json',
  './data/salidas.json',
  './data/reuniones.json',
  './data/anuncios.json',
  './data/meta.json',
];

function isCacheableResponse(response) {
  return Boolean(response && response.ok && (response.type === 'basic' || response.type === 'cors'));
}

async function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController !== 'function' || !timeoutMs) {
    return await fetch(request);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function precacheListBatched(cacheName, urls, batchSize = PRECACHE_CONCURRENCY) {
  const cache = await caches.open(cacheName);
  for (let i = 0; i < urls.length; i += batchSize) {
    const batch = urls.slice(i, i + batchSize);
    await Promise.allSettled(
      batch.map(async (relPath) => {
        const response = await fetch(relPath, { cache: 'reload' });
        if (isCacheableResponse(response)) {
          await cache.put(relPath, response);
        }
      })
    );
  }
}

async function precacheAssets() {
  await precacheListBatched(APP_CACHE, PRECACHE_SHELL_URLS);
  await Promise.allSettled([precacheListBatched(DATA_CACHE, PRECACHE_DATA_URLS)]);
}

async function trimCacheEntries(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const excess = keys.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch {
    // Ignorar límites de almacenamiento
  }
}

async function cacheFirst(request, cacheName, maxEntries = 0) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const networkResponse = await fetch(request);
    if (isCacheableResponse(networkResponse)) {
      await cache.put(request, networkResponse.clone());
      if (maxEntries > 0) {
        trimCacheEntries(cacheName, maxEntries);
      }
    }
    return networkResponse;
  } catch {
    return new Response('Recurso no disponible sin conexión.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    });
  }
}

async function networkFirst(request, cacheName, { fallbackUrl = null, timeoutMs = NETWORK_TIMEOUT_DATA_MS } = {}) {
  const cache = await caches.open(cacheName);
  const fetchTarget =
    request.mode === 'navigate' || request.cache === 'no-store'
      ? request
      : new Request(request.url, { cache: 'no-cache' });

  try {
    const networkResponse = await fetchWithTimeout(fetchTarget, timeoutMs);
    if (isCacheableResponse(networkResponse)) {
      await cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (fallbackUrl) {
      const fallback = await cache.match(fallbackUrl);
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const networkPromise = fetch(request)
    .then(async (networkResponse) => {
      if (isCacheableResponse(networkResponse)) {
        await cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }
  const networkResponse = await networkPromise;
  if (networkResponse) return networkResponse;
  return new Response('Recurso no disponible sin conexión.', {
    status: 503,
    statusText: 'Offline',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
  });
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', (event) => {
    event.waitUntil(precacheAssets().then(() => self.skipWaiting()));
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith('senasconecta-') && !ACTIVE_CACHES.has(key))
              .map((key) => caches.delete(key))
          )
        )
        .then(() => self.clients.claim())
    );
  });

  self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
      self.skipWaiting();
    }
  });

  self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

    // Biblioteca Leaflet versionada (inmutable con SRI): Cache-First
    if (
      (url.origin === 'https://unpkg.com' && url.pathname.startsWith('/leaflet@1.9.4/')) ||
      (url.origin === 'https://cdn.jsdelivr.net' && url.pathname.startsWith('/npm/leaflet@1.9.4/'))
    ) {
      event.respondWith(cacheFirst(request, RUNTIME_CACHE));
      return;
    }

    // No cachear GitHub API, tiles externos ni APIs de terceros
    if (url.origin !== self.location.origin) return;

    const scopeUrl = new URL(self.registration?.scope || './', self.location.origin);
    if (!url.pathname.startsWith(scopeUrl.pathname)) return;

    const relativePath = url.pathname.slice(scopeUrl.pathname.length);

    // Datos JSON: Network-First con timeout corto para evitar bloqueos en redes móviles lentas
    if (relativePath.startsWith('data/') && relativePath.endsWith('.json')) {
      event.respondWith(networkFirst(request, DATA_CACHE, { timeoutMs: NETWORK_TIMEOUT_DATA_MS }));
      return;
    }

    // Navegación HTML: Network-First con timeout corto y fallback a index.html cacheado
    if (request.mode === 'navigate') {
      const indexFallback = new URL('./index.html', scopeUrl).toString();
      event.respondWith(
        networkFirst(request, APP_CACHE, { fallbackUrl: indexFallback, timeoutMs: NETWORK_TIMEOUT_NAV_MS })
      );
      return;
    }

    // Tarjetas de territorio bajo demanda: Cache-First con límite LRU para proteger memoria del teléfono
    if (relativePath.startsWith('assets/tarjetas/')) {
      event.respondWith(cacheFirst(request, MEDIA_CACHE, MAX_MEDIA_ENTRIES));
      return;
    }

    // Fuentes locales e iconos inmutables: Cache-First para cero latencia de renderizado
    if (
      relativePath.endsWith('.woff2') ||
      relativePath.startsWith('assets/icon-') ||
      relativePath === 'assets/apple-touch-icon.png'
    ) {
      event.respondWith(cacheFirst(request, APP_CACHE));
      return;
    }

    // Shell de la app (JS, CSS, SVG, manifest): Stale-While-Revalidate para apertura instantánea
    if (
      relativePath === '' ||
      relativePath.endsWith('.html') ||
      relativePath.endsWith('.css') ||
      relativePath.endsWith('.js') ||
      relativePath.endsWith('.webmanifest') ||
      relativePath.endsWith('.svg')
    ) {
      event.respondWith(staleWhileRevalidate(request, APP_CACHE));
      return;
    }

    event.respondWith(staleWhileRevalidate(request, APP_CACHE));
  });
}
