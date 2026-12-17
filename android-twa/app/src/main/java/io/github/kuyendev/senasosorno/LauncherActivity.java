package io.github.kuyendev.senasosorno;

import android.Manifest;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    private static final int REQ_LOCATION_PERMISSION = 4011;
    private static final String PREFS_NAME = "senas_twa_prefs";
    private static final String KEY_LOCATION_PROMPTED = "location_prompted_v2";

    private boolean mWaitingForLocationPermission = false;

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean shouldRequestLocationOnStart() {
        if (hasLocationPermission()) {
            return false;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        return !prefs.getBoolean(KEY_LOCATION_PROMPTED, false);
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        if (shouldRequestLocationOnStart()) {
            mWaitingForLocationPermission = true;
            return false;
        }
        return true;
    }

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // En Android 8.0+ una Activity translúcida no debe fijar orientación
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);

        if (mWaitingForLocationPermission && !isFinishing()) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            prefs.edit().putBoolean(KEY_LOCATION_PROMPTED, true).apply();
            ActivityCompat.requestPermissions(
                    this,
                    new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                    },
                    REQ_LOCATION_PERMISSION
            );
        }
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_LOCATION_PERMISSION && mWaitingForLocationPermission) {
            mWaitingForLocationPermission = false;
            if (!isFinishing()) {
                launchTwa();
            }
        }
    }
}
