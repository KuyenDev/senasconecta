package io.github.kuyendev.senasosorno;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.RemoteException;
import android.util.Log;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.browser.trusted.TrustedWebActivityCallbackRemote;
import androidx.core.content.ContextCompat;

import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.location.FusedLocationProviderClient;
import com.google.android.gms.location.LocationCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationResult;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.Priority;
import com.google.androidbrowserhelper.locationdelegation.PermissionRequestActivity;
import com.google.androidbrowserhelper.trusted.ExtraCommandHandler;

import java.util.ArrayList;
import java.util.List;

/**
 * Manejador robusto de delegación de GPS para TWA en Android 12-16:
 * 1. Si el permiso ya está concedido, responde de inmediato a Chrome sin lanzar
 *    PermissionRequestActivity desde segundo plano (evita el bloqueo BAL de Android 14/15/16).
 * 2. Usa Google Play Services FusedLocationProviderClient sin cancelar por avisos
 *    transitorios de onLocationAvailability(false) en interiores.
 * 3. Respaldo multi-proveedor con LocationManager (fused, gps y network) cuando no hay GMS.
 */
public class SafeLocationDelegationHandler implements ExtraCommandHandler {
    private static final String TAG = "SenasLocationTWA";

    private static final String CMD_CHECK_PERMISSION = "checkAndroidLocationPermission";
    private static final String CMD_START_LOCATION = "startLocation";
    private static final String CMD_STOP_LOCATION = "stopLocation";

    private static final String KEY_PERMISSION_RESULT = "locationPermissionResult";
    private static final String CB_NEW_LOCATION = "onNewLocationAvailable";
    private static final String CB_NEW_ERROR = "onNewErrorAvailable";

    private static final long MAX_LAST_KNOWN_AGE_MS = 2 * 60 * 1000L;

    private final Handler mMainHandler = new Handler(Looper.getMainLooper());

    @Nullable
    private TrustedWebActivityCallbackRemote mActiveCallback;

    @Nullable
    private FusedLocationProviderClient mFusedClient;
    private boolean mFusedRunning = false;

    @Nullable
    private LocationManager mLocationManager;
    private boolean mAndroidRunning = false;

    private final LocationCallback mFusedCallback = new LocationCallback() {
        @Override
        public void onLocationResult(@NonNull LocationResult result) {
            Location loc = result.getLastLocation();
            if (loc != null) {
                dispatchLocation(loc);
            }
        }
    };

    private final LocationListener mAndroidListener = new LocationListener() {
        @Override
        public void onLocationChanged(@NonNull Location location) {
            if (mAndroidRunning) {
                dispatchLocation(location);
            }
        }

        @Override
        public void onStatusChanged(String provider, int status, Bundle extras) {
        }

        @Override
        public void onProviderEnabled(@NonNull String provider) {
        }

        @Override
        public void onProviderDisabled(@NonNull String provider) {
        }
    };

    private static boolean hasFinePermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private static boolean hasAnyLocationPermission(Context context) {
        return hasFinePermission(context)
                || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    @NonNull
    @Override
    public Bundle handleExtraCommand(
            Context context,
            String commandName,
            Bundle args,
            @Nullable TrustedWebActivityCallbackRemote callback) {
        Bundle result = new Bundle();
        result.putBoolean(EXTRA_COMMAND_SUCCESS, false);

        if (CMD_CHECK_PERMISSION.equals(commandName)) {
            if (callback == null) return result;
            handleCheckPermission(context.getApplicationContext(), callback);
            result.putBoolean(EXTRA_COMMAND_SUCCESS, true);
            return result;
        }

        if (CMD_START_LOCATION.equals(commandName)) {
            if (callback == null) return result;
            boolean highAccuracy = args != null && args.getBoolean("enableHighAccuracy", true);
            Context appCtx = context.getApplicationContext();
            mMainHandler.post(() -> startLocationUpdates(appCtx, callback, highAccuracy));
            result.putBoolean(EXTRA_COMMAND_SUCCESS, true);
            return result;
        }

        if (CMD_STOP_LOCATION.equals(commandName)) {
            mMainHandler.post(this::stopLocationUpdates);
            result.putBoolean(EXTRA_COMMAND_SUCCESS, true);
            return result;
        }

        return result;
    }

    private void handleCheckPermission(
            Context context,
            @NonNull TrustedWebActivityCallbackRemote callback) {
        // Si ya tenemos permiso concedido, responder directamente sin iniciar ninguna Activity en 2do plano.
        if (hasAnyLocationPermission(context)) {
            sendPermissionResult(callback, true);
            return;
        }

        // Si aún no está concedido, intentar el flujo estándar (funciona en Android <= 13).
        try {
            PermissionRequestActivity.requestLocationPermission(context, callback);
        } catch (Throwable t) {
            Log.w(TAG, "No se pudo lanzar PermissionRequestActivity desde segundo plano", t);
            sendPermissionResult(callback, false);
            return;
        }

        // En Android 14+ el sistema puede bloquear silenciosamente lanzamientos desde segundo plano (BAL).
        // Si tras 4 segundos el permiso sigue sin concederse, devolvemos false para no colgar la web.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            mMainHandler.postDelayed(() -> {
                if (!hasAnyLocationPermission(context)) {
                    sendPermissionResult(callback, false);
                }
            }, 4000L);
        }
    }

    private void sendPermissionResult(
            @NonNull TrustedWebActivityCallbackRemote callback,
            boolean granted) {
        Bundle b = new Bundle();
        b.putBoolean(KEY_PERMISSION_RESULT, granted);
        try {
            callback.runExtraCallback(CMD_CHECK_PERMISSION, b);
        } catch (RemoteException e) {
            Log.w(TAG, "Error enviando resultado de permiso a Chrome", e);
        }
    }

    private static boolean isGmsAvailable(Context context) {
        try {
            return GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)
                    == ConnectionResult.SUCCESS;
        } catch (Throwable t) {
            return false;
        }
    }

    @SuppressLint("MissingPermission")
    private void startLocationUpdates(
            Context context,
            @NonNull TrustedWebActivityCallbackRemote callback,
            boolean enableHighAccuracy) {
        stopLocationUpdates();
        mActiveCallback = callback;

        if (!hasAnyLocationPermission(context)) {
            dispatchError("Permiso de ubicación no concedido a la aplicación.");
            return;
        }

        boolean useFine = enableHighAccuracy && hasFinePermission(context);

        if (isGmsAvailable(context)) {
            try {
                mFusedClient = LocationServices.getFusedLocationProviderClient(context);
                int priority = useFine
                        ? Priority.PRIORITY_HIGH_ACCURACY
                        : Priority.PRIORITY_BALANCED_POWER_ACCURACY;
                long intervalMs = useFine ? 1000L : 2000L;

                LocationRequest request = new LocationRequest.Builder(priority, intervalMs)
                        .setMinUpdateIntervalMillis(500L)
                        .setWaitForAccurateLocation(false)
                        .build();

                // 1) Última ubicación conocida reciente (respuesta casi instantánea)
                mFusedClient.getLastLocation().addOnSuccessListener(location -> {
                    if (location != null && isRecentEnough(location)) {
                        mMainHandler.post(() -> dispatchLocation(location));
                    }
                });

                // 2) Solicitud inmediata de ubicación actual (activa sensores/Wi-Fi rápido)
                mFusedClient.getCurrentLocation(priority, null)
                        .addOnSuccessListener(location -> {
                            if (location != null) {
                                mMainHandler.post(() -> dispatchLocation(location));
                            }
                        });

                // 3) Actualizaciones continuas
                mFusedClient.requestLocationUpdates(request, mFusedCallback, Looper.getMainLooper())
                        .addOnSuccessListener(unused -> mFusedRunning = true)
                        .addOnFailureListener(err -> {
                            Log.w(TAG, "FusedLocationProvider falló, usando LocationManager", err);
                            startAndroidLocationFallback(context, useFine);
                        });
                return;
            } catch (Throwable t) {
                Log.w(TAG, "Excepción iniciando GMS FusedLocationProvider, usando respaldo", t);
            }
        }

        startAndroidLocationFallback(context, useFine);
    }

    @SuppressLint("MissingPermission")
    private void startAndroidLocationFallback(Context context, boolean useFine) {
        mLocationManager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        if (mLocationManager == null) {
            dispatchError("Servicio de ubicación no disponible en el dispositivo.");
            return;
        }

        List<String> providers = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && mLocationManager.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
            providers.add(LocationManager.FUSED_PROVIDER);
        }
        if (useFine && mLocationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            providers.add(LocationManager.GPS_PROVIDER);
        }
        if (mLocationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            providers.add(LocationManager.NETWORK_PROVIDER);
        }
        if (providers.isEmpty() && mLocationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            providers.add(LocationManager.GPS_PROVIDER);
        }

        if (providers.isEmpty()) {
            dispatchError("La ubicación del dispositivo está desactivada.");
            return;
        }

        Location bestLast = null;
        for (String provider : providers) {
            try {
                Location last = mLocationManager.getLastKnownLocation(provider);
                if (last != null && isRecentEnough(last)) {
                    if (bestLast == null || last.getTime() > bestLast.getTime()) {
                        bestLast = last;
                    }
                }
            } catch (SecurityException | IllegalArgumentException ignored) {
            }
        }
        if (bestLast != null) {
            dispatchLocation(bestLast);
        }

        mAndroidRunning = true;
        int registered = 0;
        for (String provider : providers) {
            try {
                mLocationManager.requestLocationUpdates(
                        provider,
                        1000L,
                        0f,
                        mAndroidListener,
                        Looper.getMainLooper());
                registered++;
            } catch (SecurityException | IllegalArgumentException e) {
                Log.w(TAG, "No se pudo registrar proveedor " + provider, e);
            }
        }

        if (registered == 0 && bestLast == null) {
            mAndroidRunning = false;
            dispatchError("No se pudo iniciar el proveedor de ubicación.");
        }
    }

    private void stopLocationUpdates() {
        if (mFusedRunning && mFusedClient != null) {
            try {
                mFusedClient.removeLocationUpdates(mFusedCallback);
            } catch (Throwable ignored) {
            }
            mFusedRunning = false;
        }
        if (mAndroidRunning && mLocationManager != null) {
            try {
                mLocationManager.removeUpdates(mAndroidListener);
            } catch (Throwable ignored) {
            }
            mAndroidRunning = false;
        }
        mActiveCallback = null;
    }

    private static boolean isRecentEnough(@NonNull Location location) {
        long ageMs = Math.abs(System.currentTimeMillis() - location.getTime());
        return ageMs <= MAX_LAST_KNOWN_AGE_MS;
    }

    private void dispatchLocation(@NonNull Location location) {
        TrustedWebActivityCallbackRemote cb = mActiveCallback;
        if (cb == null) return;

        Bundle b = new Bundle();
        b.putDouble("latitude", location.getLatitude());
        b.putDouble("longitude", location.getLongitude());
        b.putLong("timeStamp", location.getTime());
        if (location.hasAltitude()) {
            b.putDouble("altitude", location.getAltitude());
        }
        if (location.hasAccuracy()) {
            b.putDouble("accuracy", location.getAccuracy());
        }
        if (location.hasBearing()) {
            b.putDouble("bearing", location.getBearing());
        }
        if (location.hasSpeed()) {
            b.putDouble("speed", location.getSpeed());
        }

        try {
            cb.runExtraCallback(CB_NEW_LOCATION, b);
        } catch (RemoteException e) {
            stopLocationUpdates();
        }
    }

    private void dispatchError(@NonNull String message) {
        TrustedWebActivityCallbackRemote cb = mActiveCallback;
        if (cb == null) return;

        Bundle b = new Bundle();
        b.putString("message", message);
        try {
            cb.runExtraCallback(CB_NEW_ERROR, b);
        } catch (RemoteException e) {
            stopLocationUpdates();
        }
    }
}
