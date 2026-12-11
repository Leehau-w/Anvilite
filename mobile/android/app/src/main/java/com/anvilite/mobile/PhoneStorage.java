package com.anvilite.mobile;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.*;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

@CapacitorPlugin(name = "PhoneStorage")
public class PhoneStorage extends Plugin {
    private SQLiteDatabase db;
    private AtomicFile exportFile;
    private ActivityResultLauncher<Intent> exportPicker;
    private PluginCall exportCall;

    @Override public void load() {
        exportFile = new AtomicFile(new File(getContext().getFilesDir(), "pending-export.json"));
        // A stable key routes the result to the new Activity after rotation or process death.
        exportPicker = getActivity().getActivityResultRegistry().register("anvilite.export.v1",
            getActivity(), new ActivityResultContracts.StartActivityForResult(), this::documentChosen);
        bridge.getWebView().addJavascriptInterface(new WorkingStorage(getContext()), "AnviliteWorkingStorage");
        db = getContext().openOrCreateDatabase("anvilite.sqlite", 0, null);
        db.execSQL("CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, saved INTEGER NOT NULL, hash TEXT NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS chunks (id TEXT NOT NULL, n INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(id,n))");
    }

    private static String hash(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder text = new StringBuilder(64);
        for (byte b : digest) text.append(String.format(java.util.Locale.ROOT,"%02x", b & 255));
        return text.toString();
    }

    private static JSObject meta(Cursor cursor) {
        JSObject point = new JSObject();
        point.put("id",cursor.getString(0)); point.put("reason",cursor.getString(1));
        point.put("at",cursor.getLong(2));
        return point;
    }

    @PluginMethod public void save(PluginCall call) {
        String id = call.getString("id"), kind = call.getString("kind"), content = call.getString("content");
        if (id == null || kind == null || content == null) { call.reject("invalid_record"); return; }
        try {
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            String digest = hash(bytes);
            JSObject result;
            db.beginTransaction();
            try {
                try (Cursor prior = db.rawQuery("SELECT id,kind,saved FROM records WHERE id=?",new String[]{id})) {
                    if (prior.moveToFirst() && call.getBoolean("keep",false)) {
                        result = meta(prior);
                    } else {
                        long at = System.currentTimeMillis();
                        db.execSQL("INSERT OR REPLACE INTO records(id,kind,saved,hash) VALUES(?,?,?,?)",new Object[]{id,kind,at,digest});
                        db.delete("chunks","id=?",new String[]{id});
                        // Keep reads below Android's CursorWindow per-row limit.
                        for (int offset=0; offset<bytes.length; offset+=262144) {
                            ContentValues chunk = new ContentValues();
                            chunk.put("id",id); chunk.put("n",offset);
                            chunk.put("body",Arrays.copyOfRange(bytes,offset,Math.min(bytes.length,offset+262144)));
                            db.insertOrThrow("chunks",null,chunk);
                        }
                        result = new JSObject(); result.put("id",id); result.put("reason",kind); result.put("at",at);
                    }
                }
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            call.resolve(result);
        } catch (Exception e) { call.reject("local_recovery_failed"); }
    }

    @PluginMethod public void read(PluginCall call) {
        String[] id = {call.getString("id","")};
        try (Cursor header=db.rawQuery("SELECT hash FROM records WHERE id=?",id);
             Cursor chunks=db.rawQuery("SELECT body FROM chunks WHERE id=? ORDER BY n",id)) {
            JSObject result = new JSObject();
            if (header.moveToFirst()) {
                ByteArrayOutputStream stream = new ByteArrayOutputStream();
                while (chunks.moveToNext()) stream.write(chunks.getBlob(0));
                byte[] bytes = stream.toByteArray();
                if (!hash(bytes).equals(header.getString(0))) throw new IllegalStateException();
                result.put("content",new String(bytes,StandardCharsets.UTF_8));
            }
            call.resolve(result);
        } catch (Exception e) { call.reject("local_recovery_failed"); }
    }

    @PluginMethod public void list(PluginCall call) {
        try (Cursor rows=db.rawQuery("SELECT id,kind,saved FROM records ORDER BY saved DESC,id",null)) {
            JSArray entries = new JSArray();
            while (rows.moveToNext()) entries.put(meta(rows));
            JSObject result = new JSObject(); result.put("entries",entries); call.resolve(result);
        } catch (Exception e) { call.reject("local_recovery_failed"); }
    }

    @PluginMethod public void exportDocument(PluginCall call) {
        String content = call.getString("content");
        if (content == null || content.isEmpty()) { call.reject("invalid_record"); return; }
        if (exportCall != null) { call.reject("export_busy"); return; }
        FileOutputStream pending = null;
        try {
            pending = exportFile.startWrite();
            pending.write(content.getBytes(StandardCharsets.UTF_8));
            exportFile.finishWrite(pending);
        } catch (Exception e) {
            if (pending != null) exportFile.failWrite(pending);
            call.reject("write_failed");
            return;
        }
        exportCall = call;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json").putExtra(Intent.EXTRA_TITLE,"Anvilite-backup.json");
        getActivity().runOnUiThread(() -> {
            try { exportPicker.launch(intent); }
            catch (RuntimeException error) { exportCall=null; exportFile.delete(); call.reject("write_failed"); }
        });
    }

    private void documentChosen(ActivityResult result) {
        PluginCall call = exportCall;
        exportCall = null;
        if (result.getResultCode()!=Activity.RESULT_OK || result.getData()==null || result.getData().getData()==null) {
            exportFile.delete();
            if (call!=null) call.reject("canceled");
            return;
        }
        android.net.Uri target = result.getData().getData();
        // The WebView and its JS promise can disappear in the picker. The captured
        // snapshot still belongs to this export and must be written without either.
        execute(() -> {
            try (FileInputStream in=exportFile.openRead();
                 OutputStream out=getContext().getContentResolver().openOutputStream(target,"wt")) {
                if (out==null) throw new IllegalStateException();
                byte[] buffer=new byte[65536];
                int count;
                while ((count=in.read(buffer))!=-1) out.write(buffer,0,count);
                out.flush();
            } catch (Exception e) {
                if (call!=null) call.reject("write_failed");
                return;
            }
            exportFile.delete();
            if (call!=null) call.resolve();
        });
    }
}
