package com.anvilite.mobile;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.webkit.JavascriptInterface;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

// Zustand's persistence API is synchronous. Commit edits before returning control to
// the page, including when Android kills the WebView immediately after the last tap.
public final class WorkingStorage {
    private final SQLiteDatabase db;
    private static final int CHUNK = 256 * 1024;

    WorkingStorage(Context context) {
        db = context.openOrCreateDatabase("anvilite-working.sqlite", Context.MODE_PRIVATE, null);
        db.execSQL("CREATE TABLE IF NOT EXISTS items (name TEXT NOT NULL, part INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(name,part))");
    }

    private JSONObject readAll() throws Exception {
        JSONObject values = new JSONObject();
        try (Cursor rows = db.rawQuery("SELECT name,body FROM items ORDER BY name,part", null)) {
            String name = null;
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            while (rows.moveToNext()) {
                String next = rows.getString(0);
                if (!next.equals(name)) {
                    if (name != null) values.put(name, bytes.toString("UTF-8"));
                    name = next;
                    bytes.reset();
                }
                bytes.write(rows.getBlob(1));
            }
            if (name != null) values.put(name, bytes.toString("UTF-8"));
        }
        return values;
    }

    private void write(String name, String value) {
        db.delete("items", "name=?", new String[]{name});
        if (value == null) return;
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        for (int offset = 0; offset < bytes.length || offset == 0; offset += CHUNK) {
            db.execSQL("INSERT INTO items(name,part,body) VALUES(?,?,?)",
                new Object[]{name,offset,Arrays.copyOfRange(bytes,offset,Math.min(offset+CHUNK,bytes.length))});
        }
    }

    @JavascriptInterface public synchronized String transact(String payload) {
        try {
            JSONArray request = new JSONArray(payload);
            String op = request.getString(0);
            if ("read".equals(op)) {
                return readAll().toString();
            }
            db.beginTransaction();
            try {
                if ("set".equals(op)) write(request.getString(1), request.getString(2));
                else if ("remove".equals(op)) write(request.getString(1), null);
                else if ("clear".equals(op)) db.delete("items", null, null);
                else if ("migrate".equals(op)) {
                    // Android builds predating this store persisted in WebView localStorage.
                    JSONObject previous = request.getJSONObject(1);
                    try (Cursor exists=db.rawQuery("SELECT 1 FROM items LIMIT 1",null)) {
                        if (!exists.moveToFirst()) {
                            java.util.Iterator<String> keys = previous.keys();
                            while (keys.hasNext()) {
                                String key=keys.next();
                                write(key,previous.getString(key));
                            }
                        }
                    }
                } else throw new IllegalArgumentException("unknown_operation");
                db.setTransactionSuccessful();
            } finally { db.endTransaction(); }
            return "ok";
        } catch (Exception e) { return null; }
    }
}
