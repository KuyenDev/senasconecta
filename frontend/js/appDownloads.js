/**
 * Descargas directas de aplicaciones nativas de Señas Osorno:
 * - Android (.apk — TWA)
 * - Windows (.exe — instalador WebView2)
 * - Linux (.flatpak — paquete Flatpak nativo)
 */

import { closeModal, openModal, showToast } from './components.js';
import { icon } from './icons.js';
import { el } from './utils.js';

export const APP_DOWNLOADS = {
  android: {
    id: 'android',
    osLabel: 'Android',
    ext: '.apk',
    filename: 'SenasOsorno.apk',
    buttonLabel: 'Descargar app (.apk)',
    topbarLabel: 'Instalar (.apk)',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/android-latest/SenasOsorno.apk',
    hint: 'App Android en pantalla completa para teléfonos y tablets.',
  },
  windows: {
    id: 'windows',
    osLabel: 'Windows',
    ext: '.exe',
    filename: 'SenasOsorno-Setup.exe',
    buttonLabel: 'Descargar app (.exe)',
    topbarLabel: 'Instalar (.exe)',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/desktop-latest/SenasOsorno-Setup.exe',
    hint: 'Instalador liviano para Windows 10 y Windows 11 (64 bits).',
  },
  linux: {
    id: 'linux',
    osLabel: 'Linux',
    ext: '.flatpak',
    filename: 'SenasOsorno.flatpak',
    buttonLabel: 'Descargar app (.flatpak)',
    topbarLabel: 'Instalar (.flatpak)',
    url: 'https://github.com/KuyenDev/senasconecta/releases/download/desktop-latest/SenasOsorno.flatpak',
    hint: 'Paquete Flatpak nativo (x86_64) para instalar con Discover, Software o flatpak install.',
  },
};

export const APP_DOWNLOAD_LIST = [
  APP_DOWNLOADS.android,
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

export function getDownloadForCurrentPlatform() {
  const platform = detectClientPlatform();
  return APP_DOWNLOADS[platform] || null;
}

export function triggerAppDownload(downloadSpec) {
  if (!downloadSpec?.url || typeof document === 'undefined') return;
  const link = document.createElement('a');
  link.href = downloadSpec.url;
  link.download = downloadSpec.filename || '';
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast(`Descargando ${downloadSpec.filename} (${downloadSpec.osLabel})…`, 'info');
}

export function openAppDownloadsModal() {
  const platform = detectClientPlatform();
  const body = el('div', { style: { display: 'grid', gap: '12px' } });

  if (platform === 'ios' || platform === 'macos') {
    body.appendChild(
      el('p', {
        className: 'text-muted',
        text:
          platform === 'ios'
            ? 'En iPhone y iPad usa Señas Osorno directamente desde el navegador. También puedes descargar los instaladores para otros dispositivos:'
            : 'Las aplicaciones descargables están disponibles para Android (.apk), Windows (.exe) y Linux (.flatpak):',
      })
    );
  } else {
    body.appendChild(
      el('p', {
        className: 'text-muted',
        text: 'Elige el instalador correspondiente a tu dispositivo:',
      })
    );
  }

  for (const item of APP_DOWNLOAD_LIST) {
    const isCurrent = item.id === platform;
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
          el('p', { className: 'text-muted', style: { margin: '2px 0 0', fontSize: '0.85rem' }, text: item.hint })
        ),
        el(
          'button',
          {
            type: 'button',
            className: isCurrent ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm',
            onClick: () => triggerAppDownload(item),
          },
          icon('download', { size: 15 }),
          el('span', { text: `Descargar ${item.ext}` })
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
    title: 'Descargar aplicación',
    size: 'sm',
    body,
    footer,
  });
}
