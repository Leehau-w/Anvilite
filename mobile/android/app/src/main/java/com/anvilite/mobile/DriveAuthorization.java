package com.anvilite.mobile;

import android.accounts.Account;
import android.app.Activity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.*;
import com.google.android.gms.common.api.Scope;
import java.util.Collections;

@CapacitorPlugin(name = "DriveAuthorization")
public class DriveAuthorization extends Plugin {
    private ActivityResultLauncher<IntentSenderRequest> consent;
    private PluginCall pending;

    @Override public void load() {
        consent = bridge.registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), result -> {
            PluginCall call = pending;
            pending = null;
            if (call == null) return;
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
                call.reject("authorization_canceled");
                return;
            }
            try {
                finish(call, Identity.getAuthorizationClient(getActivity()).getAuthorizationResultFromIntent(result.getData()));
            } catch (Exception e) { call.reject("authorize_again"); }
        });
    }

    private void finish(PluginCall call, AuthorizationResult result) {
        String token = result.getAccessToken();
        if (token == null || token.isEmpty()) { call.reject("authorize_again"); return; }
        JSObject reply = new JSObject();
        reply.put("token", token);
        call.resolve(reply);
    }

    @PluginMethod public void authorize(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (pending != null) { call.reject("drive_busy"); return; }
            pending = call;
            AuthorizationRequest.Builder request = AuthorizationRequest.builder().setRequestedScopes(
                Collections.singletonList(new Scope("https://www.googleapis.com/auth/drive.file")));
            String email = call.getString("email");
            if (email != null && !email.isEmpty()) request.setAccount(new Account(email, "com.google"));
            Identity.getAuthorizationClient(getActivity()).authorize(request.build())
                .addOnSuccessListener(result -> {
                    if (result.hasResolution() && result.getPendingIntent() != null && call.getBoolean("interactive", false)) {
                        try { consent.launch(new IntentSenderRequest.Builder(result.getPendingIntent()).build()); }
                        catch (RuntimeException e) { pending = null; call.reject("authorize_again"); }
                    } else {
                        pending = null;
                        if (result.hasResolution()) call.reject("authorize_again"); else finish(call,result);
                    }
                }).addOnFailureListener(error -> { pending = null; call.reject("android_authorization_failed"); });
        });
    }
}
