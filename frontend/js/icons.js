/**
 * Sistema unificado de iconografía SVG para SeñasConecta.
 * Construido íntegramente con nodos DOM SVG (sin cadenas HTML) para máxima seguridad y nitidez.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

// Cada icono se define como lista de primitivas [tag, attrs] en un viewBox 0 0 24 24.
const ICON_DEFS = {
  home: [
    ['rect', { x: 3, y: 3, width: 7, height: 9, rx: 1.5 }],
    ['rect', { x: 14, y: 3, width: 7, height: 5, rx: 1.5 }],
    ['rect', { x: 14, y: 12, width: 7, height: 9, rx: 1.5 }],
    ['rect', { x: 3, y: 16, width: 7, height: 5, rx: 1.5 }],
  ],
  users: [
    ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: 9, cy: 7, r: 4 }],
    ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }],
    ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }],
  ],
  user: [
    ['path', { d: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: 12, cy: 7, r: 4 }],
  ],
  pin: [
    ['path', { d: 'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z' }],
    ['circle', { cx: 12, cy: 10, r: 3 }],
  ],
  map: [
    ['polygon', { points: '3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21' }],
    ['line', { x1: 9, y1: 3, x2: 9, y2: 18 }],
    ['line', { x1: 15, y1: 6, x2: 15, y2: 21 }],
  ],
  grid: [
    ['rect', { x: 3, y: 3, width: 8, height: 8, rx: 1.5 }],
    ['rect', { x: 13, y: 3, width: 8, height: 8, rx: 1.5 }],
    ['rect', { x: 3, y: 13, width: 8, height: 8, rx: 1.5 }],
    ['rect', { x: 13, y: 13, width: 8, height: 8, rx: 1.5 }],
  ],
  list: [
    ['line', { x1: 8, y1: 6, x2: 21, y2: 6 }],
    ['line', { x1: 8, y1: 12, x2: 21, y2: 12 }],
    ['line', { x1: 8, y1: 18, x2: 21, y2: 18 }],
    ['circle', { cx: 4, cy: 6, r: 1 }],
    ['circle', { cx: 4, cy: 12, r: 1 }],
    ['circle', { cx: 4, cy: 18, r: 1 }],
  ],
  building: [
    ['path', { d: 'M3 21h18' }],
    ['path', { d: 'M5 21V7l7-4 7 4v14' }],
    ['path', { d: 'M9 21v-6h6v6' }],
  ],
  chart: [
    ['line', { x1: 18, y1: 20, x2: 18, y2: 10 }],
    ['line', { x1: 12, y1: 20, x2: 12, y2: 4 }],
    ['line', { x1: 6, y1: 20, x2: 6, y2: 14 }],
  ],
  hands: [
    ['path', { d: 'M18 11V6a2 2 0 0 0-4 0' }],
    ['path', { d: 'M14 10V4a2 2 0 0 0-4 0v6' }],
    ['path', { d: 'M10 10.5V6a2 2 0 0 0-4 0v8' }],
    ['path', { d: 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15' }],
  ],
  // Pictogramas neutrales y respetuosos para preferencias reales de comunicación
  lsch: [
    ['path', { d: 'M4.5 13.5C6.2 8.2 10.2 5.5 15 6c2.6.3 4.6 1.5 5.8 3.2' }],
    ['path', { d: 'M19.5 10.5C17.8 15.8 13.8 18.5 9 18c-2.6-.3-4.6-1.5-5.8-3.2' }],
    ['circle', { cx: 12, cy: 12, r: 2.3 }],
  ],
  naturalSigns: [
    ['path', { d: 'M17 11V7a1.8 1.8 0 0 0-3.6 0' }],
    ['path', { d: 'M13.4 10V5.2a1.8 1.8 0 0 0-3.6 0V11' }],
    ['path', { d: 'M9.8 11V7.5a1.8 1.8 0 0 0-3.6 0v6.2' }],
    ['path', { d: 'M17 9.2a1.8 1.8 0 1 1 3.6 0v4.8a7 7 0 0 1-7 7h-1.8c-2.3 0-3.8-.7-5-2l-2.6-2.8a1.7 1.7 0 0 1 2.4-2.4l1.6 1.6' }],
    ['path', { d: 'M4 5.5c.8-1 1.8-1.5 3-1.5' }],
  ],
  writtenText: [
    ['rect', { x: 4, y: 3, width: 16, height: 18, rx: 2.5 }],
    ['line', { x1: 8, y1: 8.5, x2: 16, y2: 8.5 }],
    ['line', { x1: 8, y1: 12.5, x2: 16, y2: 12.5 }],
    ['line', { x1: 8, y1: 16.5, x2: 13, y2: 16.5 }],
  ],
  lipReading: [
    ['path', { d: 'M2.5 12s3.8-6 9.5-6 9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6Z' }],
    ['circle', { cx: 12, cy: 12, r: 2.5 }],
  ],
  bimodal: [
    ['circle', { cx: 8.5, cy: 9.5, r: 4.5 }],
    ['rect', { x: 11, y: 11, width: 9, height: 9, rx: 2.2 }],
  ],
  pendingCircle: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M9.5 9.5a2.6 2.6 0 0 1 5 1c0 1.8-2.5 2-2.5 3.5' }],
    ['circle', { cx: 12, cy: 17.2, r: 0.6 }],
  ],
  chat: [
    ['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }],
  ],
  phone: [
    ['path', { d: 'M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z' }],
  ],
  video: [
    ['polygon', { points: '23 7 16 12 23 17 23 7' }],
    ['rect', { x: 1, y: 5, width: 15, height: 14, rx: 2 }],
  ],
  camera: [
    ['path', { d: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z' }],
    ['circle', { cx: 12, cy: 13, r: 4 }],
  ],
  settings: [
    ['circle', { cx: 12, cy: 12, r: 3 }],
    ['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }],
  ],
  interpreter: [
    ['circle', { cx: 8, cy: 7, r: 3 }],
    ['path', { d: 'M3 20v-1a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v1' }],
    ['path', { d: 'M16 8h5' }],
    ['path', { d: 'M18.5 5.5 21 8l-2.5 2.5' }],
    ['path', { d: 'M21 15h-5' }],
    ['path', { d: 'M18.5 12.5 16 15l2.5 2.5' }],
  ],
  search: [
    ['circle', { cx: 11, cy: 11, r: 8 }],
    ['line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }],
  ],
  sliders: [
    ['line', { x1: 4, y1: 6, x2: 20, y2: 6 }],
    ['line', { x1: 4, y1: 12, x2: 20, y2: 12 }],
    ['line', { x1: 4, y1: 18, x2: 20, y2: 18 }],
    ['circle', { cx: 9, cy: 6, r: 2 }],
    ['circle', { cx: 15, cy: 12, r: 2 }],
    ['circle', { cx: 10, cy: 18, r: 2 }],
  ],
  plus: [
    ['line', { x1: 12, y1: 5, x2: 12, y2: 19 }],
    ['line', { x1: 5, y1: 12, x2: 19, y2: 12 }],
  ],
  edit: [
    ['path', { d: 'M12 20h9' }],
    ['path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z' }],
  ],
  calendar: [
    ['rect', { x: 3, y: 4, width: 18, height: 18, rx: 2 }],
    ['line', { x1: 16, y1: 2, x2: 16, y2: 6 }],
    ['line', { x1: 8, y1: 2, x2: 8, y2: 6 }],
    ['line', { x1: 3, y1: 10, x2: 21, y2: 10 }],
  ],
  calendarPlus: [
    ['path', { d: 'M8 2v4' }],
    ['path', { d: 'M16 2v4' }],
    ['path', { d: 'M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8' }],
    ['path', { d: 'M3 10h18' }],
    ['path', { d: 'M16 19h6' }],
    ['path', { d: 'M19 16v6' }],
  ],
  clock: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['polyline', { points: '12 7 12 12 15 14' }],
  ],
  check: [
    ['polyline', { points: '20 6 9 17 4 12' }],
  ],
  checkCircle: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['polyline', { points: '9 12 11 14 15 10' }],
  ],
  flag: [
    ['path', { d: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z' }],
    ['line', { x1: 4, y1: 22, x2: 4, y2: 15 }],
  ],
  megaphone: [
    ['path', { d: 'm3 11 18-5v12L3 14v-3z' }],
    ['path', { d: 'M11.6 16.8a3 3 0 1 1-5.8-1.6' }],
  ],
  bell: [
    ['path', { d: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9' }],
    ['path', { d: 'M13.73 21a2 2 0 0 1-3.46 0' }],
  ],
  bellOff: [
    ['path', { d: 'M13.73 21a2 2 0 0 1-3.46 0' }],
    ['path', { d: 'M18.63 13A17.89 17.89 0 0 1 18 8' }],
    ['path', { d: 'M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14' }],
    ['path', { d: 'M18 8a6 6 0 0 0-9.33-5' }],
    ['line', { x1: 2, y1: 2, x2: 22, y2: 22 }],
  ],
  bookmark: [
    ['path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' }],
  ],
  compass: [
    ['circle', { cx: 12, cy: 12, r: 10 }],
    ['polygon', { points: '16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76' }],
  ],
  navigation: [
    ['polygon', { points: '3 11 22 2 13 21 11 13 3 11' }],
  ],
  layers: [
    ['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }],
    ['polyline', { points: '2 17 12 22 22 17' }],
    ['polyline', { points: '2 12 12 17 22 12' }],
  ],
  expand: [
    ['polyline', { points: '15 3 21 3 21 9' }],
    ['polyline', { points: '9 21 3 21 3 15' }],
    ['line', { x1: 21, y1: 3, x2: 14, y2: 10 }],
    ['line', { x1: 3, y1: 21, x2: 10, y2: 14 }],
  ],
  minimize: [
    ['polyline', { points: '4 14 10 14 10 20' }],
    ['polyline', { points: '20 10 14 10 14 4' }],
    ['line', { x1: 14, y1: 10, x2: 21, y2: 3 }],
    ['line', { x1: 3, y1: 21, x2: 10, y2: 14 }],
  ],
  download: [
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '7 10 12 15 17 10' }],
    ['line', { x1: 12, y1: 15, x2: 12, y2: 3 }],
  ],
  upload: [
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '17 8 12 3 7 8' }],
    ['line', { x1: 12, y1: 3, x2: 12, y2: 15 }],
  ],
  trash: [
    ['polyline', { points: '3 6 5 6 21 6' }],
    ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
  ],
  printer: [
    ['polyline', { points: '6 9 6 2 18 2 18 9' }],
    ['path', { d: 'M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2' }],
    ['rect', { x: 6, y: 14, width: 12, height: 8 }],
  ],
  copy: [
    ['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }],
    ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
  ],
  arrowRight: [
    ['line', { x1: 5, y1: 12, x2: 19, y2: 12 }],
    ['polyline', { points: '12 5 19 12 12 19' }],
  ],
  chevronDown: [
    ['polyline', { points: '6 9 12 15 18 9' }],
  ],
  eye: [
    ['path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z' }],
    ['circle', { cx: 12, cy: 12, r: 3 }],
  ],
  tag: [
    ['path', { d: 'M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z' }],
    ['circle', { cx: 7, cy: 7, r: 1.5 }],
  ],
  shareIos: [
    ['path', { d: 'M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7' }],
    ['polyline', { points: '16 6 12 2 8 6' }],
    ['line', { x1: 12, y1: 2, x2: 12, y2: 15 }],
  ],
  plusSquare: [
    ['rect', { x: 3, y: 3, width: 18, height: 18, rx: 3 }],
    ['line', { x1: 12, y1: 8, x2: 12, y2: 16 }],
    ['line', { x1: 8, y1: 12, x2: 16, y2: 12 }],
  ],
  smartphone: [
    ['rect', { x: 5, y: 2, width: 14, height: 20, rx: 2.5 }],
    ['line', { x1: 12, y1: 18, x2: 12.01, y2: 18 }],
  ],
  sparkles: [
    ['path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }],
    ['path', { d: 'M19 3v3' }],
    ['path', { d: 'M20.5 4.5h-3' }],
    ['path', { d: 'M5 17v3' }],
    ['path', { d: 'M6.5 18.5h-3' }],
  ],
  tv: [
    ['rect', { x: 2, y: 6, width: 20, height: 14, rx: 2 }],
    ['polyline', { points: '17 2 12 6 7 2' }],
  ],
  house: [
    ['path', { d: 'M3 10.5L12 3l9 7.5' }],
    ['path', { d: 'M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5' }],
    ['path', { d: 'M9 21v-6h6v6' }],
  ],
};

/**
 * Crea un nodo <svg> limpio y accesible con el icono indicado.
 */
export function icon(name, { size = 16, className = '', strokeWidth = 2 } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className ? `ui-icon ${className}` : 'ui-icon');

  const primitives = ICON_DEFS[name] || ICON_DEFS.pin;
  for (const [tag, attrs] of primitives) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    svg.appendChild(node);
  }
  return svg;
}

/**
 * Iniciales limpias de una persona para su avatar visual (ej. "María Pérez" -> "MP").
 */
export function getInitials(nombre = '', apellido = '') {
  const parts = `${nombre} ${apellido}`
    .trim()
    .split(/\s+/)
    .filter((w) => w && !/^\d+$/.test(w));
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}
