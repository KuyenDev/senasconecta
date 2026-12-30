/**
 * Descargas e instalación de aplicaciones de Señas Osorno:
 * - Android (.apk — TWA)
 * - iPhone / iPad (iOS — pantalla completa + notificaciones vía Safari)
 * - Windows (.exe — instalador WebView2)
 * - Linux (.flatpak — paquete Flatpak nativo)
 */

import { getUiMode } from './accessibility.js';
import { closeModal, openModal, showToast } from './components.js';
import { icon } from './icons.js';
import { copyToClipboard, el } from './utils.js';

const APP_PUBLIC_URL = 'https://senasosorno.cl/';

export const APP_DOWNLOADS = {
  android: {
    id: 'android',
    osLabel: 'Android',
    ext: '.apk',
    filename: 'SenasOsorno.apk',
    installMode: 'download',
    buttonLabel: 'Descargar app (.apk)',
    topbarLabel: 'Instalar (.apk)',
    updateButtonLabel: 'Actualizar app (.apk)',
    updateTopbarLabel: 'Actualizar',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/android-latest/SenasOsorno.apk',
    hint: 'App Android en pantalla completa para teléfonos y tablets.',
    updateHint: 'Descarga la versión más reciente del .apk para actualizar la app Android.',
  },
  ios: {
    id: 'ios',
    osLabel: 'iPhone / iPad',
    ext: 'iOS',
    filename: '',
    installMode: 'ios-guide',
    buttonLabel: 'Instalar en iPhone',
    topbarLabel: 'Instalar (iPhone)',
    updateButtonLabel: '',
    updateTopbarLabel: '',
    url: APP_PUBLIC_URL,
    hint: 'Agrega el ícono oficial en pantalla completa (sin App Store) y habilita notificaciones.',
    updateHint: '',
  },
  windows: {
    id: 'windows',
    osLabel: 'Windows',
    ext: '.exe',
    filename: 'SenasOsorno-Setup.exe',
    installMode: 'download',
    buttonLabel: 'Descargar app (.exe)',
    topbarLabel: 'Instalar (.exe)',
    updateButtonLabel: 'Actualizar app (.exe)',
    updateTopbarLabel: 'Actualizar',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/desktop-latest/SenasOsorno-Setup.exe',
    hint: 'Instalador liviano para Windows 10 y Windows 11 (64 bits).',
    updateHint: 'Descarga la versión más reciente del instalador .exe para actualizar la app.',
  },
  linux: {
    id: 'linux',
    osLabel: 'Linux',
    ext: '.flatpak',
    filename: 'SenasOsorno.flatpak',
    installMode: 'download',
    buttonLabel: 'Descargar app (.flatpak)',
    topbarLabel: 'Instalar (.flatpak)',
    updateButtonLabel: 'Actualizar app (.flatpak)',
    updateTopbarLabel: 'Actualizar',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/desktop-latest/SenasOsorno.flatpak',
    hint: 'Paquete Flatpak nativo (x86_64) para instalar con Discover, Software o flatpak install.',
    updateHint: 'Descarga el paquete .flatpak más reciente para actualizar la app.',
  },
};

export const APP_DOWNLOAD_LIST = [
  APP_DOWNLOADS.android,
  APP_DOWNLOADS.ios,
  APP_DOWNLOADS.windows,
  APP_DOWNLOADS.linux,
];

export function isRunningInsideInstalledApp() {
  if (typeof window === 'undefined') return false;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(nav?.userAgent || '');
  const ref = typeof document !== 'undefined' ? String(document.referrer || '') : '';
  const displayStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;

  return Boolean(
    displayStandalone ||
      nav?.standalone === true ||
      ref.startsWith('android-app://') ||
      /SenasOsornoDesktop/i.test(ua)
  );
}

export function isIpadDevice() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(nav?.userAgent || '');
  const uaPlatform = String(nav?.userAgentData?.platform || nav?.platform || '');
  const maxTouchPoints = Number(nav?.maxTouchPoints || 0);
  return /iPad/i.test(ua) || (uaPlatform === 'MacIntel' && maxTouchPoints > 1);
}

export function detectClientPlatform() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(nav?.userAgent || '');
  const uaPlatform = String(nav?.userAgentData?.platform || nav?.platform || '');
  const maxTouchPoints = Number(nav?.maxTouchPoints || 0);

  if (/Android/i.test(ua) || /Android/i.test(uaPlatform)) {
    return 'android';
  }
  if (/iPad|iPhone|iPod/i.test(ua) || (uaPlatform === 'MacIntel' && maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Windows|Win32|Win64|WOW64/i.test(uaPlatform) || /Windows|Win32|Win64|WOW64/i.test(ua)) {
    return 'windows';
  }
  if (/CrOS/i.test(ua)) {
    return 'other';
  }
  if (/Linux/i.test(uaPlatform) || /Linux|X11/i.test(ua)) {
    return 'linux';
  }
  if (/Mac/i.test(uaPlatform) || /Macintosh|Mac OS X/i.test(ua)) {
    return 'macos';
  }
  return 'other';
}

export function detectIosBrowser() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(nav?.userAgent || '');
  if (/WhatsApp|Instagram|FBAN|FBAV|FBIOS|Line\/|Twitter|TikTok|Telegram/i.test(ua)) {
    return 'inapp';
  }
  if (/CriOS/i.test(ua)) return 'chrome';
  if (/EdgiOS/i.test(ua)) return 'edge';
  if (/FxiOS/i.test(ua)) return 'firefox';
  if (/Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'safari';
  return 'other';
}

export function getDownloadForCurrentPlatform() {
  const platform = detectClientPlatform();
  if (platform === 'ios') {
    const ipad = isIpadDevice();
    return {
      ...APP_DOWNLOADS.ios,
      buttonLabel: ipad ? 'Instalar en iPad' : 'Instalar en iPhone',
      topbarLabel: ipad ? 'Instalar (iPad)' : 'Instalar (iPhone)',
    };
  }
  return APP_DOWNLOADS[platform] || null;
}

export function openIosInstallModal({ fromNotifications = false } = {}) {
  const deviceLabel = isIpadDevice() ? 'iPad' : 'iPhone';
  const browser = detectIosBrowser();
  const isVisual = getUiMode() === 'visual';
  const body = el('div', { className: 'ios-install-guide' });

  // Vista previa del ícono oficial tal como quedará en la pantalla de inicio
  body.appendChild(
    el(
      'div',
      { className: 'ios-app-preview' },
      el('img', {
        src: './assets/apple-touch-icon.png',
        alt: 'Ícono de Señas Osorno para iPhone',
        width: '56',
        height: '56',
        className: 'ios-app-preview-icon',
        draggable: 'false',
      }),
      el(
        'div',
        { className: 'ios-app-preview-copy' },
        el('strong', { text: 'Señas Osorno' }),
        !isVisual
          ? el('p', {
              className: 'text-muted',
              text: fromNotifications
                ? `Para recibir notificaciones en ${deviceLabel}, primero agrega la app a tu pantalla de inicio y ábrela desde ese ícono.`
                : `Quedará en tu ${deviceLabel} con su ícono oficial, en pantalla completa, con GPS y notificaciones de asignaciones.`,
            })
          : null,
        el(
          'div',
          { className: 'ios-feature-chips' },
          el('span', { className: 'status-chip badge-info' }, icon('smartphone', { size: 12 }), el('span', { text: isVisual ? 'iOS' : 'Pantalla completa' })),
          el('span', { className: 'status-chip badge-success' }, icon('bell', { size: 12 }), el('span', { text: isVisual ? '🔔' : 'Notificaciones' })),
          el('span', { className: 'status-chip badge-neutral' }, icon('pin', { size: 12 }), el('span', { text: isVisual ? 'GPS' : 'GPS' }))
        )
      )
    )
  );

  // Aviso especial si abrieron el enlace desde WhatsApp u otro navegador integrado
  const handleCopyUrl = async () => {
    const shareUrl =
      typeof window !== 'undefined' && /^https?:/i.test(window.location?.origin || '')
        ? `${window.location.origin}/`
        : APP_PUBLIC_URL;
    const ok = await copyToClipboard(shareUrl);
    showToast(
      ok ? `Enlace copiado (${shareUrl}). Ábrelo en Safari.` : `Abre ${shareUrl} en Safari.`,
      ok ? 'success' : 'info',
      4500
    );
  };

  if (browser === 'inapp') {
    body.appendChild(
      el(
        'div',
        { className: 'ios-browser-callout is-warning' },
        el('strong', { text: isVisual ? 'Safari' : 'Ábrelo primero en Safari' }),
        !isVisual
          ? el('p', {
              text: 'Estás viendo la página dentro de WhatsApp u otra app. Toca el ícono de brújula (Safari) abajo a la derecha o copia el enlace para abrirlo en Safari.',
            })
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            onClick: handleCopyUrl,
          },
          icon('copy', { size: 15 }),
          el('span', { text: isVisual ? 'senasosorno.cl' : 'Copiar enlace para Safari' })
        )
      )
    );
  } else if (browser === 'chrome' || browser === 'edge' || browser === 'firefox') {
    body.appendChild(
      el(
        'div',
        { className: 'ios-browser-callout' },
        !isVisual
          ? el('p', {
              text:
                browser === 'chrome'
                  ? 'En Chrome para iPhone también puedes tocar Compartir (↑ arriba a la derecha) → "Agregar a pantalla de inicio", o abrir senasosorno.cl en Safari.'
                  : 'Para instalarlo con notificaciones en iPhone, abre senasosorno.cl en Safari y sigue estos 3 pasos:',
            })
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            onClick: handleCopyUrl,
          },
          icon('copy', { size: 14 }),
          el('span', { text: isVisual ? 'senasosorno.cl' : 'Copiar enlace (senasosorno.cl)' })
        )
      )
    );
  }

  // Guía visual paso a paso (3 toques)
  const shareHintLocation =
    browser === 'chrome'
      ? 'arriba a la derecha'
      : isIpadDevice()
        ? 'en la barra superior de Safari'
        : 'en la barra inferior de Safari';

  const steps = el(
    'ol',
    { className: 'ios-install-steps' },
    el(
      'li',
      { className: 'ios-install-step' },
      el('span', { className: 'ios-step-num', text: '1' }),
      el(
        'div',
        { className: 'ios-step-body' },
        el(
          'div',
          { className: 'ios-step-headline' },
          el('strong', { text: isVisual ? '' : 'Toca el botón Compartir' }),
          el('span', { className: 'ios-step-badge', ariaLabel: 'Botón Compartir de iOS' }, icon('shareIos', { size: 16 }))
        ),
        !isVisual ? el('p', { text: `Está ${shareHintLocation}.` }) : null
      )
    ),
    el(
      'li',
      { className: 'ios-install-step' },
      el('span', { className: 'ios-step-num', text: '2' }),
      el(
        'div',
        { className: 'ios-step-body' },
        el(
          'div',
          { className: 'ios-step-headline' },
          el('strong', { text: isVisual ? '+ Inicio' : 'Elige "Agregar a pantalla de inicio"' }),
          el('span', { className: 'ios-step-badge', ariaLabel: 'Agregar a pantalla de inicio' }, icon('plusSquare', { size: 16 }))
        ),
        !isVisual ? el('p', { text: 'Desliza el menú hacia arriba si no aparece de inmediato.' }) : null
      )
    ),
    el(
      'li',
      { className: 'ios-install-step' },
      el('span', { className: 'ios-step-num', text: '3' }),
      el(
        'div',
        { className: 'ios-step-body' },
        el(
          'div',
          { className: 'ios-step-headline' },
          el('strong', { text: isVisual ? '✓' : 'Toca "Agregar" y ábrela desde el ícono' }),
          el('span', { className: 'ios-step-badge is-success', ariaHidden: 'true' }, icon('checkCircle', { size: 16 }))
        ),
        !isVisual
          ? el('p', {
              text: 'Al abrirla desde tu pantalla de inicio podrás iniciar sesión y activar la campana de notificaciones.',
            })
          : null
      )
    )
  );
  body.appendChild(steps);

  if (!isVisual) {
    body.appendChild(
      el(
        'div',
        { className: 'ios-install-extra-actions' },
        browser === 'safari' || browser === 'other'
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-outline btn-xs',
                onClick: handleCopyUrl,
              },
              icon('copy', { size: 14 }),
              el('span', { text: 'Copiar enlace' })
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outline btn-xs',
            onClick: () => openAppDownloadsModal(),
          },
          icon('download', { size: 14 }),
          el('span', { text: 'Otros dispositivos (.apk, .exe, .flatpak)' })
        )
      )
    );
  }

  const footer = el(
    'div',
    { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' } },
    el('button', {
      type: 'button',
      className: 'btn btn-primary',
      text: isVisual ? '✓' : 'Entendido',
      onClick: closeModal,
    })
  );

  openModal({
    title: isVisual ? `iOS` : `Instalar en ${deviceLabel}`,
    size: 'sm',
    body,
    footer,
  });
}

export function triggerAppDownload(downloadSpec, { isUpdate = null } = {}) {
  if (!downloadSpec) return;
  if (downloadSpec.installMode === 'ios-guide' || downloadSpec.id === 'ios') {
    openIosInstallModal();
    return;
  }
  if (!downloadSpec.url || typeof document === 'undefined') return;
  const link = document.createElement('a');
  link.href = downloadSpec.url;
  link.download = downloadSpec.filename || '';
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  const updating =
    isUpdate !== null
      ? Boolean(isUpdate)
      : Boolean(isRunningInsideInstalledApp() && downloadSpec.id === detectClientPlatform());
  showToast(
    updating
      ? `Descargando actualización ${downloadSpec.filename} (${downloadSpec.osLabel})…`
      : `Descargando ${downloadSpec.filename} (${downloadSpec.osLabel})…`,
    'info'
  );
}

export function openAppDownloadsModal() {
  const platform = detectClientPlatform();
  const installed = isRunningInsideInstalledApp();
  const body = el('div', { style: { display: 'grid', gap: '12px' } });

  body.appendChild(
    el('p', {
      className: 'text-muted',
      text: installed
        ? 'Actualiza tu app actual o descarga Señas Osorno para otros dispositivos:'
        : 'Elige tu dispositivo para instalar o descargar Señas Osorno:',
    })
  );

  for (const item of APP_DOWNLOAD_LIST) {
    const isCurrent = item.id === platform;
    const isIosItem = item.installMode === 'ios-guide';
    const showUpdate = Boolean(installed && isCurrent && !isIosItem);
    body.appendChild(
      el(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '12px',
            borderRadius: '10px',
            border: '1px solid var(--border-color)',
            background: isCurrent ? 'var(--surface-tint, rgba(36, 90, 141, 0.06))' : 'transparent',
            flexWrap: 'wrap',
          },
        },
        el(
          'div',
          { style: { minWidth: '180px', flex: '1 1 200px' } },
          el('strong', { text: `${item.osLabel} (${item.ext})` }),
          el('p', {
            className: 'text-muted',
            style: { margin: '2px 0 0', fontSize: '0.85rem' },
            text: showUpdate && item.updateHint ? item.updateHint : item.hint,
          })
        ),
        el(
          'button',
          {
            type: 'button',
            className: isCurrent ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm',
            onClick: () => triggerAppDownload(item, { isUpdate: showUpdate }),
          },
          icon(isIosItem ? 'smartphone' : 'download', { size: 15 }),
          el('span', {
            text: isIosItem
              ? 'Instalar en iOS'
              : showUpdate
                ? `Actualizar ${item.ext}`
                : `Descargar ${item.ext}`,
          })
        )
      )
    );
  }

  const footer = el(
    'div',
    { style: { display: 'flex', justifyContent: 'flex-end' } },
    el('button', { type: 'button', className: 'btn btn-outline', text: 'Cerrar', onClick: closeModal })
  );

  openModal({
    title: installed ? 'Actualizar o descargar aplicación' : 'Instalar o descargar aplicación',
    size: 'sm',
    body,
    footer,
  });
}
