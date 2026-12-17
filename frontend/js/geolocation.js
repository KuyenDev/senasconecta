/**
 * Utilidad robusta de geolocalización GPS para teléfonos y computadores:
 * - Intenta primero alta precisión (GPS satelital) con caché corto.
 * - Si en interiores o en arranque en frío falla por timeout o señal (códigos 2 o 3),
 *   reintenta automáticamente en modo equilibrado (Wi-Fi / red móvil) y con watchPosition breve.
 * - Entrega mensajes claros en español diferenciando permiso denegado, GPS apagado o demora.
 */

function toLocationPoint(pos, mode = 'high') {
  const coords = pos?.coords || {};
  return {
    lat: Number(coords.latitude),
    lng: Number(coords.longitude),
    accuracy: Number.isFinite(Number(coords.accuracy)) ? Math.round(Number(coords.accuracy)) : null,
    heading: Number.isFinite(Number(coords.heading)) ? Number(coords.heading) : null,
    timestamp: pos?.timestamp || Date.now(),
    mode,
  };
}

export function formatGeolocationError(err) {
  const code = Number(err?.code || 0);
  if (code === 1) {
    return 'Permiso de ubicación denegado. Activa el permiso de Ubicación para Señas Osorno en los ajustes del celular.';
  }
  if (code === 2) {
    return 'No se detectó señal GPS. Verifica que la Ubicación del celular esté encendida.';
  }
  if (code === 3) {
    return 'El GPS tardó demasiado en responder. En interiores puede demorar más; inténtalo nuevamente.';
  }
  if (err?.message && /https|segur/i.test(err.message)) {
    return err.message;
  }
  return 'No se pudo obtener tu ubicación GPS. Revisa que la Ubicación esté activada.';
}

function requestOnce(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function waitFirstWatchFix(options, maxWaitMs = 8000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let watchId = null;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (watchId !== null) {
        try {
          navigator.geolocation.clearWatch(watchId);
        } catch {
          // Ignorar
        }
      }
      fn(val);
    };

    const timer = setTimeout(() => {
      finish(reject, { code: 3, message: 'Timeout esperando ubicación' });
    }, maxWaitMs);

    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => finish(resolve, pos),
        (err) => {
          if (Number(err?.code) === 1) {
            finish(reject, err);
          }
        },
        options
      );
    } catch (err) {
      finish(reject, err);
    }
  });
}

export async function getCurrentPositionResilient({
  highAccuracyTimeoutMs = 9000,
  fallbackTimeoutMs = 14000,
} = {}) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    const err = new Error('Tu dispositivo o navegador no admite geolocalización GPS.');
    err.code = 0;
    err.userMessage = err.message;
    throw err;
  }

  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    const err = new Error('El GPS requiere conexión segura HTTPS (abre https://senasosorno.cl).');
    err.code = 0;
    err.userMessage = err.message;
    throw err;
  }

  // 1) Alta precisión (satélite + sensores) con caché breve de 15 s
  try {
    const pos = await requestOnce({
      enableHighAccuracy: true,
      timeout: highAccuracyTimeoutMs,
      maximumAge: 15000,
    });
    return toLocationPoint(pos, 'high');
  } catch (err1) {
    if (Number(err1?.code) === 1) {
      err1.userMessage = formatGeolocationError(err1);
      throw err1;
    }

    // 2) Respaldo equilibrado (Wi-Fi / antenas móviles — responde rápido en interiores)
    try {
      const pos2 = await requestOnce({
        enableHighAccuracy: false,
        timeout: fallbackTimeoutMs,
        maximumAge: 60000,
      });
      return toLocationPoint(pos2, 'balanced');
    } catch (err2) {
      if (Number(err2?.code) === 1) {
        err2.userMessage = formatGeolocationError(err2);
        throw err2;
      }

      // 3) Último intento mediante watchPosition breve (algunos teléfonos Android demoran al despertar el proveedor)
      try {
        const pos3 = await waitFirstWatchFix(
          { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 },
          8000
        );
        return toLocationPoint(pos3, 'balanced');
      } catch (err3) {
        const finalErr = err3 || err2 || err1;
        finalErr.userMessage = formatGeolocationError(finalErr);
        throw finalErr;
      }
    }
  }
}

export function watchLivePosition(onUpdate, onError) {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return { stop() {} };
  }

  let stopped = false;
  let watchId = null;
  let usingFallback = false;

  function clearCurrent() {
    if (watchId !== null) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        // Ignorar
      }
      watchId = null;
    }
  }

  function start(highAccuracy) {
    clearCurrent();
    if (stopped) return;
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (stopped) return;
          onUpdate?.(toLocationPoint(pos, highAccuracy ? 'high' : 'balanced'));
        },
        (err) => {
          if (stopped) return;
          const code = Number(err?.code || 0);
          if (highAccuracy && !usingFallback && (code === 2 || code === 3)) {
            usingFallback = true;
            start(false);
            return;
          }
          if (code === 1) {
            clearCurrent();
            onError?.(err, formatGeolocationError(err));
          }
        },
        {
          enableHighAccuracy: highAccuracy,
          maximumAge: highAccuracy ? 10000 : 30000,
          timeout: 25000,
        }
      );
    } catch (err) {
      onError?.(err, formatGeolocationError(err));
    }
  }

  start(true);

  return {
    stop() {
      stopped = true;
      clearCurrent();
    },
  };
}
