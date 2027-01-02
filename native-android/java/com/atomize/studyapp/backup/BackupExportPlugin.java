package com.atomize.studyapp.backup;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * Saves Atomize JSON backup files directly to the device Downloads folder
 * using MediaStore on Android 10+ (zero runtime storage permissions needed)
 * and public Downloads fallback on older Android versions.
 */
@CapacitorPlugin(name = "BackupExport")
public class BackupExportPlugin extends Plugin {
    private static final Pattern SAFE_FILENAME_RE = Pattern.compile("^[a-zA-Z0-9._-]{1,80}\\.json$");

    @PluginMethod
    public void saveJsonBackup(PluginCall call) {
        String rawName = call.getString("filename", "");
        String content = call.getString("content", "");

        if (rawName == null || !SAFE_FILENAME_RE.matcher(rawName).matches()) {
            call.reject("Invalid backup filename.");
            return;
        }
        if (content == null || content.isEmpty()) {
            call.reject("Backup content is empty.");
            return;
        }

        Context ctx = getContext();
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = ctx.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, rawName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Atomize");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    throw new IllegalStateException("Could not create backup file in Downloads.");
                }

                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) {
                        throw new IllegalStateException("Could not open backup output stream.");
                    }
                    out.write(bytes);
                    out.flush();
                } catch (Exception writeErr) {
                    resolver.delete(uri, null, null);
                    throw writeErr;
                }

                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, done, null, null);

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("filename", rawName);
                ret.put("location", "Downloads/Atomize/" + rawName);
                call.resolve(ret);
                return;
            }

            File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            File atomizeDir = new File(downloads, "Atomize");
            if (!atomizeDir.exists() && !atomizeDir.mkdirs()) {
                atomizeDir = downloads;
            }
            File outFile = new File(atomizeDir, rawName);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
                fos.flush();
            }
            MediaScannerConnection.scanFile(
                    ctx,
                    new String[]{outFile.getAbsolutePath()},
                    new String[]{"application/json"},
                    null
            );

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("filename", rawName);
            ret.put("location", "Downloads/" + (atomizeDir.equals(downloads) ? "" : "Atomize/") + rawName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Could not save backup file.");
        }
    }
}
