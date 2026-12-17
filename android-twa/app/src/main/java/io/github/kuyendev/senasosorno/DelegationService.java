package io.github.kuyendev.senasosorno;

public class DelegationService extends com.google.androidbrowserhelper.trusted.DelegationService {
    @Override
    public void onCreate() {
        super.onCreate();
        registerExtraCommandHandler(new SafeLocationDelegationHandler());
    }
}
