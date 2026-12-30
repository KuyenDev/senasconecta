package io.github.kuyendev.senasosorno;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import java.util.ArrayList;
import java.util.List;

public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    private static final int REQ_RUNTIME_PERMISSIONS = 4012;
    private static final String PREFS_NAME = "senas_twa_prefs";
    private static final String KEY_PERMISSIONS_PROMPTED = "permissions_prompted_v3";
    private static final String DEFAULT_NOTIF_CHANNEL_ID = "senas_osorno_avisos";

    private boolean mWaitingForPermissions = false;

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null && nm.getNotificationChannel(DEFAULT_NOTIF_CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        DEFAULT_NOTIF_CHANNEL_ID,
                        "Asignaciones y avisos",
                        NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Recordatorios de reuniones, predicación y eventos de Señas Osorno.");
                nm.createNotificationChannel(channel);
            }
        }
    }

    private List<String> getMissingStartupPermissions() {
        List<String> missing = new ArrayList<>();
        boolean hasLoc =
                ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED
                        || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED;
        if (!hasLoc) {
            missing.add(Manifest.permission.ACCESS_FINE_LOCATION);
            missing.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (Build.VERSION.SDK_INT >= 33) {
            boolean hasNotif =
                    ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                            == PackageManager.PERMISSION_GRANTED;
            if (!hasNotif) {
                missing.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
        return missing;
    }

    private boolean shouldRequestPermissionsOnStart() {
        if (getMissingStartupPermissions().isEmpty()) {
            return false;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        return !prefs.getBoolean(KEY_PERMISSIONS_PROMPTED, false);
    }

    @Override
    protected Uri getLaunchingUrl() {
        Uri base = super.getLaunchingUrl();
        if (base == null || base.getQueryParameter("app_ver") != null) {
            return base;
        }
        String ver = "";
        try {
            ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception ignored) {
        }
        if (ver == null || ver.isEmpty()) {
            return base;
        }
        return base.buildUpon().appendQueryParameter("app_ver", ver).build();
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        if (shouldRequestPermissionsOnStart()) {
            mWaitingForPermissions = true;
            return false;
        }
        return true;
    }

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // En Android 8.0+ una Activity translúcida no debe fijar orientación
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        ensureNotificationChannel();

        if (mWaitingForPermissions && !isFinishing()) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            prefs.edit().putBoolean(KEY_PERMISSIONS_PROMPTED, true).apply();
            List<String> missing = getMissingStartupPermissions();
            if (missing.isEmpty()) {
                mWaitingForPermissions = false;
                launchTwa();
            } else {
                ActivityCompat.requestPermissions(
                        this,
                        missing.toArray(new String[0]),
                        REQ_RUNTIME_PERMISSIONS
                );
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RUNTIME_PERMISSIONS && mWaitingForPermissions) {
            mWaitingForPermissions = false;
            if (!isFinishing()) {
                launchTwa();
            }
        }
    }
}
