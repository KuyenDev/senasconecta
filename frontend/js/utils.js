/**
 * Utilidades seguras de DOM (anti-XSS), formato en español, geolocalización y helpers generales.
 */

function appendElChild(node, child) {
  if (child === undefined || child === null || child === false) return;
  if (Array.isArray(child)) {
    for (let i = 0; i < child.length; i += 1) {
      appendElChild(node, child[i]);
    }
  } else if (child instanceof Node) {
    node.appendChild(child);
  } else {
    node.appendChild(document.createTextNode(String(child)));
  }
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  if (props && typeof props === 'object') {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;

      if (key === 'className') {
        node.className = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          if (dVal !== undefined && dVal !== null) {
            node.dataset[dKey] = String(dVal);
          }
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (key in node && key !== 'list' && key !== 'type' && key !== 'for') {
        node[key] = value;
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  appendElChild(node, children);
  return node;
}

export function appendBatch(parent, nodes) {
  if (!parent || !Array.isArray(nodes) || !nodes.length) return;
  if (typeof document.createDocumentFragment === 'function') {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < nodes.length; i += 1) {
      if (nodes[i] instanceof Node) frag.appendChild(nodes[i]);
    }
    parent.appendChild(frag);
    return;
  }
  for (let i = 0; i < nodes.length; i += 1) {
    if (nodes[i] instanceof Node) parent.appendChild(nodes[i]);
  }
}

export function debounce(fn, waitMs = 180) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  wrapped.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return wrapped;
}

export function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDate(isoOrDate) {
  if (!isoOrDate) return '—';
  const str = String(isoOrDate).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return str;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return String(isoString);
  return new Intl.DateTimeFormat('es-CL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(dt);
}

export function daysSinceDate(isoOrDate) {
  if (!isoOrDate) return null;
  const str = String(isoOrDate).slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) return null;
  const target = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor((today.getTime() - target.getTime()) / 86400000);
}

export function triBoolLabel(value, emptyText = 'Sin especificar') {
  if (value === 1 || value === true) return 'Sí';
  if (value === 0 || value === false) return 'No';
  return emptyText;
}

export function fullName(persona) {
  if (!persona) return '—';
  return [persona.nombre, persona.apellido].filter(Boolean).join(' ').trim() || 'Sin nombre';
}

export function getCategoryLabel(categorias, grupo, clave, fallback = 'Sin especificar') {
  if (!clave) return fallback;
  const list = categorias?.[grupo] || [];
  const found = list.find((c) => c.clave === clave);
  return found ? found.etiqueta : clave;
}

export function getStatusBadgeClass(estado) {
  switch (estado) {
    case 'confirmado':
    case 'completado':
      return 'badge-success';
    case 'pendiente_actualizacion':
    case 'pendiente':
    case 'por_confirmar':
      return 'badge-warning';
    case 'requiere_visita':
    case 'en_curso':
      return 'badge-info';
    case 'inactivo':
    case 'cancelado':
      return 'badge-neutral';
    default:
      return 'badge-neutral';
  }
}

export function createBadge(text, className = 'badge-neutral') {
  return el('span', { className: `badge ${className}`, text });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename, className: 'sr-only' });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeHttpUrl(rawUrl) {
  const s = String(rawUrl ?? '').trim();
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  return '';
}

export function hasCoords(item) {
  return (
    item !== null &&
    item !== undefined &&
    typeof item.latitud === 'number' &&
    Number.isFinite(item.latitud) &&
    typeof item.longitud === 'number' &&
    Number.isFinite(item.longitud)
  );
}

export function validLatLng(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return null;
  if (nLat === 0 && nLng === 0) return null;
  return {
    latitud: Math.round(nLat * 1e6) / 1e6,
    longitud: Math.round(nLng * 1e6) / 1e6,
  };
}

/**
 * Extrae latitud/longitud desde un enlace de Google Maps o un texto "-40.5739, -73.1335".
 */
export function parseCoordsFromInput(rawText) {
  const raw = String(rawText ?? '').trim();
  if (!raw) return null;

  const patterns = [
    /[?&](?:q|query|ll|destination|daddr)=(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/i,
    /@(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})/,
  ];

  for (const re of patterns) {
    const match = re.exec(raw);
    if (match) {
      const parsed = validLatLng(match[1], match[2]);
      if (parsed) return parsed;
    }
  }
  return null;
}

export function buildGoogleMapsUrl(persona) {
  if (!persona || typeof persona !== 'object') return '';
  if (hasCoords(persona)) {
    return `https://www.google.com/maps/search/?api=1&query=${persona.latitud},${persona.longitud}`;
  }
  const explicit = safeHttpUrl(persona.mapa_url);
  if (explicit) return explicit;
  const queryParts = [persona.direccion, persona.sector, persona.localidad_nombre].filter(Boolean);
  if (persona.direccion && queryParts.length) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${queryParts.join(', ')}, Chile`)}`;
  }
  return '';
}

export function buildWazeUrl(persona) {
  if (!persona || typeof persona !== 'object') return '';
  if (hasCoords(persona)) {
    return `https://waze.com/ul?ll=${persona.latitud},${persona.longitud}&navigate=yes`;
  }
  const queryParts = [persona.direccion, persona.sector, persona.localidad_nombre].filter(Boolean);
  if (persona.direccion && queryParts.length) {
    return `https://waze.com/ul?q=${encodeURIComponent(`${queryParts.join(', ')}, Chile`)}&navigate=yes`;
  }
  return '';
}

export function buildWhatsAppUrl(rawPhone, prefillText = '') {
  const digits = String(rawPhone ?? '').replace(/[^\d]/g, '');
  if (!digits || digits.length < 8) return '';
  let normalized = digits;
  if (normalized.length === 9 && normalized.startsWith('9')) {
    normalized = `56${normalized}`;
  } else if (normalized.length === 8) {
    normalized = `569${normalized}`;
  }
  const suffix = prefillText ? `?text=${encodeURIComponent(prefillText)}` : '';
  return `https://wa.me/${normalized}${suffix}`;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistanceKm(km) {
  if (typeof km !== 'number' || !Number.isFinite(km)) return '';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1).replace('.', ',')} km`;
}

const BBOX_CACHE = typeof WeakMap === 'function' ? new WeakMap() : null;

export function getPolygonBBox(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return null;
  if (BBOX_CACHE) {
    const cached = BBOX_CACHE.get(ring);
    if (cached) return cached;
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const lat = Number(ring[i][0]);
    const lng = Number(ring[i][1]);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  const bbox = { minLat, maxLat, minLng, maxLng };
  if (BBOX_CACHE) BBOX_CACHE.set(ring, bbox);
  return bbox;
}

export function pointInPolygon(lat, lng, ring, bbox = null) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  const box = bbox || getPolygonBBox(ring);
  if (box && (lat < box.minLat || lat > box.maxLat || lng < box.minLng || lng > box.maxLng)) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const yi = Number(ring[i][0]);
    const xi = Number(ring[i][1]);
    const yj = Number(ring[j][0]);
    const xj = Number(ring[j][1]);
    const intersect =
      (yi > lat) !== (yj > lat) &&
      lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Distancia mínima aproximada en metros desde un punto (lat, lng) al borde de un polígono.
 * Devuelve 0 si el punto está dentro del polígono (útil para tolerancia de vereda/calle).
 * Acepta maxMeters opcional para descartar polígonos lejanos en O(1) vía bounding box.
 */
export function distancePointToPolygonMeters(lat, lng, ring, maxMeters = Infinity, bbox = null) {
  if (!Array.isArray(ring) || ring.length < 3) return Infinity;
  const box = bbox || getPolygonBBox(ring);
  if (box && Number.isFinite(maxMeters)) {
    const padLat = (maxMeters + 5) / 111320;
    const cosLat = Math.max(0.2, Math.cos((Math.abs(Number(lat)) * Math.PI) / 180));
    const padLng = padLat / cosLat;
    if (
      lat < box.minLat - padLat ||
      lat > box.maxLat + padLat ||
      lng < box.minLng - padLng ||
      lng > box.maxLng + padLng
    ) {
      return Infinity;
    }
  }
  if (pointInPolygon(lat, lng, ring, box)) return 0;
  const latScale = 111320;
  const lngScale = 111320 * Math.cos((Number(lat) * Math.PI) / 180);
  const px = Number(lng) * lngScale;
  const py = Number(lat) * latScale;
  let minSq = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const ax = Number(ring[j][1]) * lngScale;
    const ay = Number(ring[j][0]) * latScale;
    const bx = Number(ring[i][1]) * lngScale;
    const by = Number(ring[i][0]) * latScale;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    const dSq = (px - qx) ** 2 + (py - qy) ** 2;
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

export async function copyToClipboard(text) {
  const str = String(text ?? '');
  if (!str) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {
    // Fallback abajo
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

export function parseTagsInput(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,;|]+/);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item ?? '').trim();
    if (!clean) continue;
    const key = clean
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function slugifyKey(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}
