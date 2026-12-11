package com.anvilite.mobile;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PhoneStorage.class);
        registerPlugin(DriveAuthorization.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                WebView view = getBridge().getWebView();
                view.evaluateJavascript("window.dispatchEvent(new Event('anvilite-back', {cancelable:true}))", result -> {
                    if ("false".equals(result) || isFinishing() || isDestroyed()) return;
                    setEnabled(false);
                    try { getOnBackPressedDispatcher().onBackPressed(); }
                    finally { setEnabled(true); }
                });
            }
        });
    }
}
