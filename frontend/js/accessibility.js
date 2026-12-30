/**
 * Accesibilidad, Modo Sordo (Visual / Lectura simple / 100% Visual)
 * y configuración personal de tamaño de letra e ilustraciones.
 *
 * - Cualquier persona (con cuenta o invitado) puede elegir libremente su interfaz
 *   en Configuración, o pedir ayuda a un hermano para ajustarla a su medida.
 * - Por defecto todo queda en Estándar + tamaño Normal.
 * - Persiste en localStorage por dispositivo para aplicarse al instante.
 */

import { closeModal, openModal } from './components.js';
import { icon } from './icons.js';
import { clearNode, el } from './utils.js';

const UI_PREFS_STORAGE_KEY = 'senas_osorno_ui_prefs_v1';

export const DEFAULT_UI_PREFS = Object.freeze({
  mode: 'standard', // 'standard' | 'easy' | 'visual'
  textScale: 'normal', // 'normal' | 'large' | 'xlarge'
  visualScale: 'normal', // 'normal' | 'large' | 'xlarge'
});

const VALID_MODES = new Set(['standard', 'easy', 'visual']);
const VALID_SCALES = new Set(['normal', 'large', 'xlarge']);

const listeners = new Set();
let currentPrefs = loadStoredUiPrefs();

function sanitizeUiPrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    mode: VALID_MODES.has(obj.mode) ? obj.mode : DEFAULT_UI_PREFS.mode,
    textScale: VALID_SCALES.has(obj.textScale) ? obj.textScale : DEFAULT_UI_PREFS.textScale,
    visualScale: VALID_SCALES.has(obj.visualScale) ? obj.visualScale : DEFAULT_UI_PREFS.visualScale,
  };
}

function loadStoredUiPrefs() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(UI_PREFS_STORAGE_KEY) : null;
    if (!raw) return { ...DEFAULT_UI_PREFS };
    return sanitizeUiPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

export function getUiPrefs() {
  return { ...currentPrefs };
}

export function getUiMode() {
  return currentPrefs.mode;
}

export function isDeafVisualMode() {
  return currentPrefs.mode === 'easy' || currentPrefs.mode === 'visual';
}

export function isPureVisualMode() {
  return currentPrefs.mode === 'visual';
}

export function isEasyReadMode() {
  return currentPrefs.mode === 'easy';
}

export function applyUiPrefsToDocument(prefs = currentPrefs) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  root.dataset.uiMode = prefs.mode;
  root.dataset.textScale = prefs.textScale;
  root.dataset.visualScale = prefs.visualScale;
}

export function setUiPrefs(patch = {}, { persist = true, notify = true } = {}) {
  const prev = currentPrefs;
  const next = sanitizeUiPrefs({ ...currentPrefs, ...(patch || {}) });
  currentPrefs = next;
  applyUiPrefsToDocument(next);
  if (persist) {
    try {
      localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignorar si el navegador bloquea storage
    }
  }
  const modeChanged = prev.mode !== next.mode;
  const changed = modeChanged || prev.textScale !== next.textScale || prev.visualScale !== next.visualScale;
  if (notify && changed) {
    for (const fn of Array.from(listeners)) {
      try {
        fn({ prefs: { ...next }, modeChanged });
      } catch {
        // Ignorar errores de suscriptores
      }
    }
  }
  return { ...next };
}

export function resetUiPrefs() {
  return setUiPrefs({ ...DEFAULT_UI_PREFS });
}

export function subscribeUiPrefs(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initUiPrefs() {
  currentPrefs = loadStoredUiPrefs();
  applyUiPrefsToDocument(currentPrefs);
  return { ...currentPrefs };
}

// ============================================================================
// Utilidades de formato visual (reloj analógico SVG, sol/tarde/noche, días)
// ============================================================================

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function parseTimeHM(timeStr) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, min };
}

export function getDayPeriodInfo(timeStr) {
  const parsed = parseTimeHM(timeStr);
  if (!parsed) return { key: 'day', label: '', short12: '' };
  const { h, min } = parsed;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const minTxt = String(min).padStart(2, '0');
  if (h < 12) {
    return { key: 'morning', label: 'Mañana', short12: `${h12}:${minTxt}` };
  }
  if (h < 19 || (h === 19 && min < 15)) {
    return { key: 'afternoon', label: 'Tarde', short12: `${h12}:${minTxt}` };
  }
  return { key: 'night', label: 'Noche', short12: `${h12}:${minTxt}` };
}

export function formatEasyTimeLabel(timeStr) {
  const info = getDayPeriodInfo(timeStr);
  if (!info.short12) return String(timeStr || '—');
  return `${info.short12} ${info.label.toLowerCase()}`;
}

export function renderAnalogClockSvg(timeStr, { size = 46 } = {}) {
  const parsed = parseTimeHM(timeStr);
  const h = parsed ? parsed.h % 12 : 12;
  const min = parsed ? parsed.min : 0;
  const hourAngle = ((h + min / 60) * 30 - 90) * (Math.PI / 180);
  const minAngle = (min * 6 - 90) * (Math.PI / 180);

  const hx = (24 + Math.cos(hourAngle) * 10.5).toFixed(2);
  const hy = (24 + Math.sin(hourAngle) * 10.5).toFixed(2);
  const mx = (24 + Math.cos(minAngle) * 15.5).toFixed(2);
  const my = (24 + Math.sin(minAngle) * 15.5).toFixed(2);

  return svgEl(
    'svg',
    {
      viewBox: '0 0 48 48',
      width: size,
      height: size,
      class: 'visual-clock-svg',
      'aria-hidden': 'true',
      focusable: 'false',
    },
    [
      svgEl('circle', { cx: 24, cy: 24, r: 21, fill: 'var(--bg-paper)', stroke: 'var(--brand-navy)', 'stroke-width': 2.6 }),
      // Marcas principales 12, 3, 6, 9
      svgEl('line', { x1: 24, y1: 6, x2: 24, y2: 10, stroke: 'var(--brand-navy)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
      svgEl('line', { x1: 42, y1: 24, x2: 38, y2: 24, stroke: 'var(--brand-navy)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
      svgEl('line', { x1: 24, y1: 42, x2: 24, y2: 38, stroke: 'var(--brand-navy)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
      svgEl('line', { x1: 6, y1: 24, x2: 10, y2: 24, stroke: 'var(--brand-navy)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
      // Puntos intermedios
      svgEl('circle', { cx: 33, cy: 8.5, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 39.5, cy: 15, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 39.5, cy: 33, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 33, cy: 39.5, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 15, cy: 39.5, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 8.5, cy: 33, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 8.5, cy: 15, r: 1.2, fill: 'var(--text-muted)' }),
      svgEl('circle', { cx: 15, cy: 8.5, r: 1.2, fill: 'var(--text-muted)' }),
      // Manecilla de minutos
      svgEl('line', { x1: 24, y1: 24, x2: mx, y2: my, stroke: 'var(--brand-blue)', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
      // Manecilla de hora
      svgEl('line', { x1: 24, y1: 24, x2: hx, y2: hy, stroke: 'var(--brand-navy)', 'stroke-width': 3.4, 'stroke-linecap': 'round' }),
      svgEl('circle', { cx: 24, cy: 24, r: 2.8, fill: 'var(--brand-green)' }),
    ]
  );
}

export function renderDayPeriodSvg(periodKey, { size = 28 } = {}) {
  if (periodKey === 'morning') {
    return svgEl(
      'svg',
      { viewBox: '0 0 36 36', width: size, height: size, class: 'visual-period-svg is-morning', 'aria-hidden': 'true' },
      [
        svgEl('circle', { cx: 18, cy: 18, r: 7.5, fill: '#f5b82e', stroke: '#c78300', 'stroke-width': 1.8 }),
        svgEl('line', { x1: 18, y1: 4, x2: 18, y2: 7.5, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 18, y1: 28.5, x2: 18, y2: 32, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 4, y1: 18, x2: 7.5, y2: 18, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 28.5, y1: 18, x2: 32, y2: 18, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 8.1, y1: 8.1, x2: 10.6, y2: 10.6, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 25.4, y1: 25.4, x2: 27.9, y2: 27.9, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 27.9, y1: 8.1, x2: 25.4, y2: 10.6, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 10.6, y1: 25.4, x2: 8.1, y2: 27.9, stroke: '#d99100', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
      ]
    );
  }
  if (periodKey === 'afternoon') {
    return svgEl(
      'svg',
      { viewBox: '0 0 36 36', width: size, height: size, class: 'visual-period-svg is-afternoon', 'aria-hidden': 'true' },
      [
        svgEl('path', { d: 'M7 24a11 11 0 0 1 22 0', fill: '#f2994a', stroke: '#c46418', 'stroke-width': 1.8 }),
        svgEl('line', { x1: 4, y1: 25, x2: 32, y2: 25, stroke: '#245a8d', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 8, y1: 29, x2: 28, y2: 29, stroke: '#4e8d70', 'stroke-width': 2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 18, y1: 6, x2: 18, y2: 9.5, stroke: '#d97706', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 8.5, y1: 11, x2: 11, y2: 13.5, stroke: '#d97706', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        svgEl('line', { x1: 27.5, y1: 11, x2: 25, y2: 13.5, stroke: '#d97706', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
      ]
    );
  }
  return svgEl(
    'svg',
    { viewBox: '0 0 36 36', width: size, height: size, class: 'visual-period-svg is-night', 'aria-hidden': 'true' },
    [
      svgEl('path', {
        d: 'M24.8 21.8A10.5 10.5 0 0 1 14.2 11.2a10.6 10.6 0 0 1 .9-4.2A11 11 0 1 0 29 20.9a10.6 10.6 0 0 1-4.2.9z',
        fill: '#245a8d',
        stroke: '#123a69',
        'stroke-width': 1.8,
        'stroke-linejoin': 'round',
      }),
      svgEl('circle', { cx: 26, cy: 9, r: 1.6, fill: '#f5b82e' }),
      svgEl('circle', { cx: 30, cy: 13.5, r: 1.2, fill: '#f5b82e' }),
    ]
  );
}

const WEEKDAY_STRIP_ITEMS = [
  { jsDay: 1, letter: 'L', full: 'Lunes' },
  { jsDay: 2, letter: 'M', full: 'Martes' },
  { jsDay: 3, letter: 'X', full: 'Miércoles' },
  { jsDay: 4, letter: 'J', full: 'Jueves' },
  { jsDay: 5, letter: 'V', full: 'Viernes' },
  { jsDay: 6, letter: 'S', full: 'Sábado' },
  { jsDay: 0, letter: 'D', full: 'Domingo' },
];

const MONTHS_SHORT_ES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];

export function renderVisualScheduleStrip(isoDate, timeStr, { pureVisual = false } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').slice(0, 10));
  const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  const activeDay = dt && !Number.isNaN(dt.getTime()) ? dt.getDay() : -1;
  const dayNum = dt ? String(dt.getDate()) : '—';
  const monthNum = dt ? String(dt.getMonth() + 1).padStart(2, '0') : '';
  const monthShort = dt ? MONTHS_SHORT_ES[dt.getMonth()] || '' : '';
  const dayFull = WEEKDAY_STRIP_ITEMS.find((d) => d.jsDay === activeDay)?.full || '';
  const period = getDayPeriodInfo(timeStr);

  const dayBox = el(
    'div',
    { className: 'visual-cal-tile', title: `${dayFull} ${dayNum} ${monthShort}`.trim() },
    el('span', { className: 'visual-cal-month', text: pureVisual ? (monthNum ? `/ ${monthNum}` : '') : monthShort }),
    el('strong', { className: 'visual-cal-num', text: dayNum })
  );

  const strip = el(
    'div',
    { className: 'weekday-strip', ariaLabel: dayFull ? `Día ${dayFull}` : 'Semana' },
    WEEKDAY_STRIP_ITEMS.map((d) =>
      el('span', {
        className: `weekday-pill ${d.jsDay === activeDay ? 'is-active' : ''}`.trim(),
        title: d.full,
        text: d.letter,
      })
    )
  );

  const clockBlock = el(
    'div',
    { className: 'visual-time-block' },
    renderAnalogClockSvg(timeStr, { size: 46 }),
    el(
      'div',
      { className: 'visual-time-meta' },
      renderDayPeriodSvg(period.key, { size: 24 }),
      el('strong', { className: 'visual-time-digits', text: period.short12 || timeStr || '—' }),
      !pureVisual && period.label
        ? el('span', { className: 'visual-time-period-label', text: period.label })
        : null
    )
  );

  return el(
    'div',
    { className: 'visual-schedule-row' },
    el('div', { className: 'visual-date-cluster' }, dayBox, strip),
    clockBlock
  );
}

// ============================================================================
// Ilustraciones institucionales limpias (adultas, vectoriales, escalables)
// ============================================================================

export function renderVisualSceneSvg(sceneKey, { size = 56 } = {}) {
  const common = {
    viewBox: '0 0 64 64',
    width: size,
    height: size,
    class: `visual-scene-svg scene-${sceneKey}`,
    'aria-hidden': 'true',
    focusable: 'false',
  };

  if (sceneKey === 'meeting_zoom' || sceneKey === 'outing_zoom') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-sky)' }),
      svgEl('rect', { x: 12, y: 18, width: 28, height: 22, rx: 5, fill: 'var(--brand-blue)' }),
      svgEl('polygon', { points: '42,24 53,18 53,40 42,34', fill: 'var(--brand-navy)' }),
      svgEl('circle', { cx: 26, cy: 27, r: 4.5, fill: '#ffffff' }),
      svgEl('path', { d: 'M18 37c1.6-4 14.4-4 16 0', fill: '#ffffff' }),
      svgEl('circle', { cx: 48, cy: 48, r: 9, fill: 'var(--brand-green)' }),
      svgEl('path', { d: 'M44.5 48.5l2.5 2.5 4.8-5.2', fill: 'none', stroke: '#ffffff', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    ]);
  }

  if (sceneKey === 'meeting_senas') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-green-soft)' }),
      // Libro abierto
      svgEl('path', { d: 'M14 44c5-2.5 13-2.5 18 1 5-3.5 13-3.5 18-1V29c-5-2.5-13-2.5-18 1-5-3.5-13-3.5-18-1z', fill: '#ffffff', stroke: 'var(--brand-navy)', 'stroke-width': 2.2, 'stroke-linejoin': 'round' }),
      svgEl('line', { x1: 32, y1: 30, x2: 32, y2: 45, stroke: 'var(--brand-navy)', 'stroke-width': 2 }),
      // Manos de señas estilizadas
      svgEl('path', { d: 'M20 26v-9a2 2 0 1 1 4 0v5m0-6a2 2 0 1 1 4 0v6m0-5a2 2 0 1 1 4 0v9c0 3-2 5-6 5h-2c-2.5 0-4-2-4-5z', fill: 'var(--brand-green)', stroke: 'var(--brand-navy)', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }),
      svgEl('circle', { cx: 44, cy: 20, r: 6.5, fill: 'var(--brand-blue)' }),
      svgEl('path', { d: 'M41.5 20l2 2 3.5-4', fill: 'none', stroke: '#ffffff', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    ]);
  }

  if (sceneKey === 'meeting_hall') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-sky)' }),
      // Salón del Reino
      svgEl('polygon', { points: '32,12 12,26 52,26', fill: 'var(--brand-navy)' }),
      svgEl('rect', { x: 16, y: 26, width: 32, height: 22, rx: 2, fill: '#ffffff', stroke: 'var(--brand-navy)', 'stroke-width': 2.2 }),
      svgEl('rect', { x: 27, y: 34, width: 10, height: 14, rx: 1.5, fill: 'var(--brand-blue)' }),
      svgEl('rect', { x: 19, y: 31, width: 5, height: 6, rx: 1, fill: 'var(--brand-sky)' }),
      svgEl('rect', { x: 40, y: 31, width: 5, height: 6, rx: 1, fill: 'var(--brand-sky)' }),
      svgEl('circle', { cx: 49, cy: 47, r: 9, fill: 'var(--brand-green)' }),
      svgEl('path', { d: 'M46 47v-4m3 4v-5m3 5v-3.5M46 47c0 2.5 1.5 3.5 3.5 3.5S52 49.5 52 47', fill: 'none', stroke: '#ffffff', 'stroke-width': 1.8, 'stroke-linecap': 'round' }),
    ]);
  }

  if (sceneKey === 'outing_car') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-green-soft)' }),
      // Auto limpio
      svgEl('path', { d: 'M15 34l4-10c1-2 2.5-3 5-3h16c2.5 0 4 1 5 3l4 10z', fill: 'var(--brand-blue)' }),
      svgEl('rect', { x: 11, y: 33, width: 42, height: 11, rx: 4, fill: 'var(--brand-navy)' }),
      svgEl('rect', { x: 20, y: 24, width: 24, height: 7, rx: 2, fill: '#dcecf5' }),
      svgEl('circle', { cx: 21, cy: 45, r: 4.8, fill: '#ffffff', stroke: 'var(--brand-navy)', 'stroke-width': 2.6 }),
      svgEl('circle', { cx: 43, cy: 45, r: 4.8, fill: '#ffffff', stroke: 'var(--brand-navy)', 'stroke-width': 2.6 }),
      // Pin de mapa arriba
      svgEl('path', { d: 'M48 11a5.5 5.5 0 0 0-5.5 5.5c0 4 5.5 9.5 5.5 9.5s5.5-5.5 5.5-9.5A5.5 5.5 0 0 0 48 11z', fill: 'var(--brand-green)' }),
      svgEl('circle', { cx: 48, cy: 16.5, r: 2, fill: '#ffffff' }),
    ]);
  }

  if (sceneKey === 'outing_deaf') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-sky)' }),
      // Dos personas encontrándose + casa
      svgEl('circle', { cx: 23, cy: 24, r: 6, fill: 'var(--brand-navy)' }),
      svgEl('path', { d: 'M13 44c0-6 4.5-10 10-10s10 4 10 10', fill: 'var(--brand-navy)' }),
      svgEl('circle', { cx: 42, cy: 26, r: 5.5, fill: 'var(--brand-green)' }),
      svgEl('path', { d: 'M33 44c0-5.5 4-9 9-9s9 3.5 9 9', fill: 'var(--brand-green)' }),
      svgEl('path', { d: 'M29 18l3-3 3 3', fill: 'none', stroke: 'var(--brand-blue)', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    ]);
  }

  if (sceneKey === 'announcement') {
    return svgEl('svg', common, [
      svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: '#fef3c7' }),
      svgEl('path', { d: 'M16 28l24-10v28L16 36z', fill: 'var(--brand-navy)' }),
      svgEl('rect', { x: 12, y: 27, width: 7, height: 10, rx: 2, fill: 'var(--brand-blue)' }),
      svgEl('path', { d: 'M45 24c3 3 3 13 0 16', fill: 'none', stroke: '#c27803', 'stroke-width': 2.6, 'stroke-linecap': 'round' }),
      svgEl('path', { d: 'M50 20c4.5 5 4.5 19 0 24', fill: 'none', stroke: '#c27803', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
    ]);
  }

  // Fallback genérico (mapa / territorio)
  return svgEl('svg', common, [
    svgEl('rect', { x: 4, y: 4, width: 56, height: 56, rx: 16, fill: 'var(--brand-sky)' }),
    svgEl('path', { d: 'M32 14a11 11 0 0 0-11 11c0 8.5 11 21 11 21s11-12.5 11-21a11 11 0 0 0-11-11z', fill: 'var(--brand-blue)' }),
    svgEl('circle', { cx: 32, cy: 25, r: 4.5, fill: '#ffffff' }),
  ]);
}

export function getMeetingPartSymbolCode(parte, kind = 'asignacion') {
  if (kind === 'video_zoom') return 'Z';
  if (kind === 'acomodador') return 'S';
  const p = String(parte || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  const numMatch = /^(\d{1,2})\./.exec(p);
  if (numMatch) return numMatch[1];
  if (p.includes('presiden')) return 'P';
  if (p.includes('atalaya')) return 'A';
  if (p.includes('discurs') || p.includes('orador')) return 'D';
  if (p.includes('tesoros')) return '1';
  if (p.includes('perlas')) return '2';
  if (p.includes('lectura') && !p.includes('atalaya')) return '3';
  if (p.includes('empecemos conversaciones') || p.includes('conversacion')) return '4';
  if (p.includes('revisita')) return '5';
  if (p.includes('discipul')) return '6';
  if (/\b(dis|nec)\b/.test(p) || p.includes('vida cristiana')) return '7';
  if (/\bebc\b/.test(p) || p.includes('estudio biblico')) return '8';
  if (p.includes('oracion')) return 'O';
  if (p.includes('comentar')) return 'C';
  if (kind === 'interprete' || p.includes('interpret')) return 'LSCh';
  if (p.includes('video') || p.includes('zoom')) return 'Z';
  return '•';
}

export function renderMeetingPartPictogramSvg(parte, kind = 'asignacion', { size = 34 } = {}) {
  const code = getMeetingPartSymbolCode(parte, kind);
  const p = String(parte || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  let bg = 'var(--brand-sky)';
  let fg = 'var(--brand-navy)';
  let shapes = [];

  if (kind === 'video_zoom' || code === 'Z') {
    bg = 'var(--brand-sky)';
    fg = 'var(--brand-blue)';
    shapes = [
      svgEl('rect', { x: 7, y: 12, width: 16, height: 12, rx: 3, fill: fg }),
      svgEl('polygon', { points: '24,15 30,12 30,24 24,21', fill: 'var(--brand-navy)' }),
    ];
  } else if (code === 'P') {
    bg = 'var(--brand-sky)';
    fg = 'var(--brand-navy)';
    shapes = [
      svgEl('circle', { cx: 18, cy: 11, r: 4, fill: fg }),
      svgEl('path', { d: 'M11 26v-5a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v5', fill: 'var(--brand-blue)' }),
      svgEl('rect', { x: 9, y: 23, width: 18, height: 5, rx: 1.5, fill: fg }),
    ];
  } else if (code === 'A' || kind === 'interprete') {
    bg = 'var(--brand-green-soft)';
    fg = 'var(--brand-green-deep)';
    shapes = [
      svgEl('path', { d: 'M8 26c3-1.5 7-1.5 10 .8 3-2.3 7-2.3 10-.8V16c-3-1.5-7-1.5-10 .8-3-2.3-7-2.3-10-.8z', fill: '#ffffff', stroke: fg, 'stroke-width': 1.8, 'stroke-linejoin': 'round' }),
      svgEl('line', { x1: 18, y1: 17, x2: 18, y2: 26.5, stroke: fg, 'stroke-width': 1.6 }),
      svgEl('circle', { cx: 18, cy: 10.5, r: 3.6, fill: 'var(--brand-green)' }),
    ];
  } else if (code === '1' || code === '2' || code === '3') {
    bg = '#dcecf5';
    fg = '#1d5d82';
    shapes = [
      svgEl('polygon', { points: '18,7 27,15 18,28 9,15', fill: fg }),
      svgEl('polyline', { points: '9,15 18,17 27,15', fill: 'none', stroke: '#ffffff', 'stroke-width': 1.6 }),
    ];
  } else if (code === '4' || code === '5' || code === '6') {
    bg = '#fef3c7';
    fg = '#b45309';
    shapes = [
      svgEl('circle', { cx: 13, cy: 13, r: 3.6, fill: fg }),
      svgEl('path', { d: 'M7 26c0-4 2.7-6.5 6-6.5s6 2.5 6 6.5', fill: fg }),
      svgEl('circle', { cx: 24, cy: 14, r: 3.2, fill: '#d97706' }),
      svgEl('path', { d: 'M19 26c0-3.5 2.2-5.5 5-5.5s5 2 5 5.5', fill: '#d97706' }),
    ];
  } else if (code === '7' || code === '8' || p.includes('vida') || p.includes('ebc')) {
    bg = '#fde8e8';
    fg = '#9b1c1c';
    shapes = [
      svgEl('rect', { x: 9, y: 9, width: 18, height: 18, rx: 3, fill: '#ffffff', stroke: fg, 'stroke-width': 2 }),
      svgEl('line', { x1: 14, y1: 14, x2: 22, y2: 14, stroke: fg, 'stroke-width': 2, 'stroke-linecap': 'round' }),
      svgEl('line', { x1: 14, y1: 19, x2: 22, y2: 19, stroke: fg, 'stroke-width': 2, 'stroke-linecap': 'round' }),
      svgEl('line', { x1: 14, y1: 23, x2: 19, y2: 23, stroke: fg, 'stroke-width': 2, 'stroke-linecap': 'round' }),
    ];
  } else {
    shapes = [
      svgEl('circle', { cx: 18, cy: 13, r: 4, fill: fg }),
      svgEl('path', { d: 'M10 26c0-4.2 3.5-7 8-7s8 2.8 8 7', fill: 'var(--brand-blue)' }),
    ];
  }

  return el(
    'span',
    { className: 'visual-part-badge', title: String(parte || '') },
    svgEl(
      'svg',
      { viewBox: '0 0 36 36', width: size, height: size, class: 'visual-part-svg', 'aria-hidden': 'true' },
      [svgEl('rect', { x: 1, y: 1, width: 34, height: 34, rx: 10, fill: bg }), ...shapes]
    ),
    code && code !== '•' ? el('span', { className: 'visual-part-code', text: code }) : null
  );
}

export function renderVisualStatusIcon(estado) {
  const e = String(estado || 'programada').toLowerCase();
  const cfg =
    e === 'realizada'
      ? { cls: 'badge-success', iconName: 'checkCircle', label: 'Realizada' }
      : e === 'cancelada'
        ? { cls: 'badge-neutral', iconName: 'clock', label: 'Cancelada' }
        : { cls: 'badge-info', iconName: 'calendar', label: 'Programada' };
  return el(
    'span',
    { className: `status-chip is-icon-only ${cfg.cls}`, title: cfg.label, ariaLabel: cfg.label },
    icon(cfg.iconName, { size: 16 })
  );
}

export function getVisualIconForMeetingPart(parte, kind = 'asignacion') {
  if (kind === 'video_zoom') return 'video';
  if (kind === 'acomodador') return 'users';
  if (kind === 'interprete') return 'lsch';
  const p = String(parte || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (p.includes('presiden')) return 'user';
  if (p.includes('discurs') || p.includes('orador')) return 'video';
  if (p.includes('atalaya')) return 'lsch';
  if (p.includes('conversacion') || p.includes('revisita') || p.includes('discipul') || p.includes('maestros')) return 'users';
  if (p.includes('tesoros') || p.includes('perlas') || p.includes('estudio') || p.includes('ebc')) return 'bookmark';
  if (p.includes('video') || p.includes('zoom')) return 'video';
  return 'list';
}

export function simplifyMeetingRoleLabel(label, { pureVisual = false } = {}) {
  const raw = String(label || '').trim();
  const p = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (p.includes('presiden')) return pureVisual ? 'Presidente' : 'Presidente';
  if (p.includes('atalaya')) return pureVisual ? 'Atalaya' : 'Atalaya · Señas';
  if (p.includes('video') || p.includes('zoom')) return 'Video / Zoom';
  if (p.includes('empecemos conversaciones')) return pureVisual ? '4 · Hablar' : '4 · Conversación';
  if (p.includes('hagamos revisitas') || p.includes('revisita')) return pureVisual ? '5 · Volver' : '5 · Revisita';
  if (p.includes('hagamos discipulos') || p.includes('discipul')) return pureVisual ? '6 · Enseñar' : '6 · Curso bíblico';
  if (p.includes('tesoros') || /^1\./.test(p)) return pureVisual ? '1 · Biblia' : '1 · Tesoros';
  if (p.includes('ebc') || p.includes('estudio biblico')) return pureVisual ? '8 · Estudio' : '8 · Estudio bíblico';
  if (/^7\./.test(p) || /\b(dis|nec)\b/.test(p)) return pureVisual ? '7 · Vida' : '7 · Vida cristiana';
  if (p.includes('comentar')) return 'Comentarios';
  if (p.includes('oracion')) return 'Oración';
  if (p.includes('apoyo') || p.includes('acomodador')) return 'Salón';
  return raw.length > 26 ? `${raw.slice(0, 25).trim()}…` : raw;
}

// ============================================================================
// Modal interactivo de Configuración visual y accesibilidad (con vista previa)
// ============================================================================

const MODE_OPTIONS = [
  {
    value: 'standard',
    title: 'Estándar',
    subtitle: 'Interfaz normal completa',
    iconName: 'grid',
    badge: 'Por defecto',
  },
  {
    value: 'easy',
    title: 'Visual · Lectura simple',
    subtitle: 'Dibujos, textos cortos y doble toque en fotos para ampliar caras',
    iconName: 'lsch',
    badge: 'Modo Sordo',
  },
  {
    value: 'visual',
    title: '100% Visual (Sin lectura)',
    subtitle: 'Dibujos grandes, reloj, días y doble toque en fotos para ver caras',
    iconName: 'eye',
    badge: 'No lector',
  },
];

const SCALE_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Grande' },
  { value: 'xlarge', label: 'Muy grande' },
];

export function openAccessibilitySettingsModal({ getTheme, setTheme } = {}) {
  const initial = getUiPrefs();

  const previewHost = el('div', { className: 'settings-live-preview' });
  const modeCards = new Map();
  const textBtns = new Map();
  const visualBtns = new Map();
  const themeBtns = new Map();

  function renderPreview(prefs) {
    clearNode(previewHost);
    const pure = prefs.mode === 'visual';
    const easy = prefs.mode === 'easy';
    const previewCard = el(
      'div',
      { className: 'settings-preview-card' },
      el('div', { className: 'settings-preview-kicker', text: 'Vista previa en vivo' }),
      prefs.mode === 'standard'
        ? el(
            'div',
            { className: 'settings-preview-std' },
            el('strong', { text: 'Reunión — Sábado · 19 de diciembre' }),
            el('div', { className: 'outing-facts' },
              el('span', { className: 'outing-fact' }, icon('clock', { size: 15 }), el('strong', { text: '16:00' })),
              el('span', { className: 'outing-fact' }, icon('pin', { size: 15 }), el('span', { text: 'Salón del Reino Francke' }))
            ),
            el('div', { className: 'comm-chip is-lsch', style: { width: 'fit-content' } }, icon('lsch', { size: 13 }), el('span', { text: 'Interpretada (Los Notros)' }))
          )
        : pure
          ? el(
              'div',
              { className: 'settings-preview-visual' },
              el(
                'div',
                { className: 'visual-banner-top', style: { justifyContent: 'space-between' } },
                el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
                  renderVisualSceneSvg('meeting_hall', { size: 54 }),
                  el('span', { className: 'visual-symbol-pill' }, icon('lsch', { size: 18 }), el('strong', { text: 'LSCh' }))
                ),
                renderVisualStatusIcon('programada')
              ),
              renderVisualScheduleStrip('2026-12-19', '16:00', { pureVisual: true }),
              el(
                'div',
                { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' } },
                renderMeetingPartPictogramSvg('Presidente', 'asignacion', { size: 32 }),
                renderMeetingPartPictogramSvg('La Atalaya', 'interprete', { size: 32 }),
                renderMeetingPartPictogramSvg('Video / Zoom', 'video_zoom', { size: 32 }),
                el('span', { className: 'btn btn-primary btn-sm visual-icon-btn', style: { pointerEvents: 'none', marginLeft: 'auto' } }, icon('video', { size: 18 }))
              )
            )
          : el(
              'div',
              { className: 'settings-preview-visual' },
              el(
                'div',
                { className: 'visual-banner-top' },
                renderVisualSceneSvg('meeting_hall', { size: 54 }),
                el(
                  'div',
                  { style: { display: 'grid', gap: '4px', flex: '1', minWidth: 0 } },
                  el('strong', { className: 'visual-banner-title', text: 'Reunión · Sábado' }),
                  el('span', { className: 'visual-banner-sub', text: easy ? 'Salón Francke · Con señas' : '' })
                )
              ),
              renderVisualScheduleStrip('2026-12-19', '16:00', { pureVisual: false }),
              el(
                'div',
                { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                el(
                  'span',
                  { className: 'btn btn-primary btn-sm', style: { pointerEvents: 'none' } },
                  icon('video', { size: 16 }),
                  el('span', { text: 'Entrar Zoom' })
                ),
                el(
                  'span',
                  { className: 'btn btn-outline btn-sm', style: { pointerEvents: 'none' } },
                  icon('lsch', { size: 16 }),
                  el('span', { text: 'Señas' })
                )
              )
            )
    );
    previewHost.appendChild(previewCard);
  }

  function syncControls() {
    const prefs = getUiPrefs();
    for (const [val, card] of modeCards.entries()) {
      const active = val === prefs.mode;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', String(active));
    }
    for (const [val, btn] of textBtns.entries()) {
      const active = val === prefs.textScale;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const [val, btn] of visualBtns.entries()) {
      const active = val === prefs.visualScale;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    if (getTheme) {
      const curTheme = getTheme();
      for (const [val, btn] of themeBtns.entries()) {
        const active = val === curTheme;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    renderPreview(prefs);
  }

  const modeGrid = el(
    'div',
    { className: 'settings-mode-grid', role: 'group', ariaLabel: 'Modo de interfaz' },
    MODE_OPTIONS.map((opt) => {
      const card = el(
        'button',
        {
          type: 'button',
          className: 'settings-mode-card',
          onClick: () => {
            setUiPrefs({ mode: opt.value });
            syncControls();
          },
        },
        el(
          'div',
          { className: 'settings-mode-card-head' },
          el('span', { className: 'settings-mode-icon' }, icon(opt.iconName, { size: 20 })),
          el('span', { className: 'settings-mode-badge', text: opt.badge })
        ),
        el('strong', { className: 'settings-mode-title', text: opt.title }),
        el('span', { className: 'settings-mode-sub', text: opt.subtitle })
      );
      modeCards.set(opt.value, card);
      return card;
    })
  );

  const textScaleRow = el(
    'div',
    { className: 'choice-chips', role: 'group', ariaLabel: 'Tamaño de letra' },
    SCALE_OPTIONS.map((opt, idx) => {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'choice-chip',
          onClick: () => {
            setUiPrefs({ textScale: opt.value });
            syncControls();
          },
        },
        el('strong', { style: { fontSize: idx === 0 ? '0.88rem' : idx === 1 ? '1.02rem' : '1.18rem' }, text: 'A' }),
        el('span', { text: opt.label })
      );
      textBtns.set(opt.value, btn);
      return btn;
    })
  );

  const visualScaleRow = el(
    'div',
    { className: 'choice-chips', role: 'group', ariaLabel: 'Tamaño de dibujos e íconos' },
    SCALE_OPTIONS.map((opt, idx) => {
      const btn = el(
        'button',
        {
          type: 'button',
          className: 'choice-chip',
          onClick: () => {
            setUiPrefs({ visualScale: opt.value });
            syncControls();
          },
        },
        icon('eye', { size: idx === 0 ? 14 : idx === 1 ? 17 : 20 }),
        el('span', { text: opt.label })
      );
      visualBtns.set(opt.value, btn);
      return btn;
    })
  );

  const themeSection =
    getTheme && setTheme
      ? el(
          'div',
          { className: 'form-section' },
          el('h3', { className: 'form-section-title', text: 'Colores de pantalla' }),
          el(
            'div',
            { className: 'choice-chips', role: 'group', ariaLabel: 'Tema de pantalla' },
            [
              { value: 'light', label: 'Claro' },
              { value: 'dark', label: 'Oscuro' },
            ].map((opt) => {
              const btn = el('button', {
                type: 'button',
                className: 'choice-chip',
                text: opt.label,
                onClick: () => {
                  setTheme(opt.value);
                  syncControls();
                },
              });
              themeBtns.set(opt.value, btn);
              return btn;
            })
          )
        )
      : null;

  syncControls();

  const body = el(
    'div',
    { className: 'admin-form-stack' },
    el('p', {
      className: 'field-hint',
      style: { margin: 0 },
      text: 'Cada persona puede elegir cómo prefiere ver la app en su dispositivo. Los cambios se aplican al instante.',
    }),
    el(
      'div',
      { className: 'form-section' },
      el('h3', { className: 'form-section-title', text: 'Modo de pantalla (Estándar o Modo Sordo)' }),
      modeGrid
    ),
    el(
      'div',
      { className: 'form-grid-2' },
      el(
        'div',
        { className: 'form-section', style: { margin: 0 } },
        el('h3', { className: 'form-section-title', text: 'Tamaño de letra' }),
        textScaleRow
      ),
      el(
        'div',
        { className: 'form-section', style: { margin: 0 } },
        el('h3', { className: 'form-section-title', text: 'Tamaño de dibujos e íconos' }),
        visualScaleRow
      )
    ),
    themeSection,
    previewHost
  );

  openModal({
    title: 'Configuración visual y accesibilidad',
    size: 'md',
    body,
    footer: [
      el('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        style: { marginRight: 'auto' },
        text: 'Volver a normal',
        onClick: () => {
          resetUiPrefs();
          syncControls();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Listo',
        onClick: closeModal,
      }),
    ],
  });

  return initial;
}
