package io.github.kuyendev.senasosorno;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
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

    private boolean mWaitingForPermissions = false;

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
