package com.atomize.studyapp.ota;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Self-hosted Over-The-Air (OTA) web bundle updater for Atomize.
 *
 * Security & reliability guarantees:
 * - Only downloads HTTPS URLs (or localhost/127.0.0.1 for local debug).
 * - Verifies SHA-256 digest before extracting or activating any bundle.
 * - Rejects zip-slip archive entries escaping the target bundle directory.
 * - Stores bundles privately under context.getFilesDir()/ota_bundles/.
 * - Enforces minNativeVersion compatibility against APK versionCode.
 * - Arms a safe-boot rollback counter: if a newly applied bundle fails to
 *   call confirmBundleReady() twice, MainActivity reverts to built-in assets.
 */
@CapacitorPlugin(name = "OtaUpdater")
public class OtaUpdaterPlugin extends Plugin {
    private static final String TAG = "AtomizeOTA";
    private static final String PREFS_NAME = "atomize_ota_prefs";
    private static final String KEY_ACTIVE_PATH = "active_bundle_path";
    private static final String KEY_ACTIVE_VERSION = "active_bundle_version";
    private static final String KEY_ACTIVE_BUILD_ID = "active_bundle_build_id";
    private static final String KEY_PENDING_VERIFY = "pending_verify";
    private static final String KEY_BOOT_ATTEMPTS = "boot_attempts";
    private static final String BUNDLES_ROOT_DIR = "ota_bundles";
    private static final long MAX_BUNDLE_BYTES = 180L * 1024L * 1024L;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 60000;
    private static final Pattern SAFE_VERSION_RE = Pattern.compile("^[a-zA-Z0-9._-]{1,48}$");
    private static final Pattern SHA256_RE = Pattern.compile("^[a-fA-F0-9]{64}$");

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    /**
     * Called from MainActivity on startup to apply a verified OTA bundle path
     * if one exists and has not repeatedly crashed before confirming readiness.
     */
    public static void applySavedBundleOnStartup(Context ctx, Bridge bridge) {
        if (ctx == null || bridge == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String activePath = prefs.getString(KEY_ACTIVE_PATH, "");
        if (activePath == null || activePath.isEmpty()) return;

        File bundleDir = new File(activePath);
        File indexFile = new File(bundleDir, "index.html");
        File rootDir = new File(ctx.getFilesDir(), BUNDLES_ROOT_DIR);

        try {
            String canonicalRoot = rootDir.getCanonicalPath() + File.separator;
            String canonicalBundle = bundleDir.getCanonicalPath();
            if (!canonicalBundle.startsWith(canonicalRoot) || !indexFile.exists()) {
                Log.w(TAG, "Saved OTA bundle missing or invalid; reverting to built-in.");
                clearActiveBundle(prefs);
                return;
            }
        } catch (Exception e) {
            clearActiveBundle(prefs);
            return;
        }

        boolean pendingVerify = prefs.getBoolean(KEY_PENDING_VERIFY, false);
        if (pendingVerify) {
            int attempts = prefs.getInt(KEY_BOOT_ATTEMPTS, 0) + 1;
            if (attempts > 2) {
                Log.w(TAG, "New OTA bundle failed to confirm readiness; rolling back to built-in.");
                clearActiveBundle(prefs);
                return;
            }
            prefs.edit().putInt(KEY_BOOT_ATTEMPTS, attempts).apply();
        }

        Log.i(TAG, "Booting OTA web bundle from " + activePath);
        bridge.setServerBasePath(activePath);
    }

    private static void clearActiveBundle(SharedPreferences prefs) {
        prefs.edit()
                .remove(KEY_ACTIVE_PATH)
                .remove(KEY_ACTIVE_VERSION)
                .remove(KEY_ACTIVE_BUILD_ID)
                .putBoolean(KEY_PENDING_VERIFY, false)
                .putInt(KEY_BOOT_ATTEMPTS, 0)
                .apply();
    }

    @PluginMethod
    public void getCurrentBundle(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String activePath = prefs.getString(KEY_ACTIVE_PATH, "");
        boolean isOta = activePath != null && !activePath.isEmpty() && new File(activePath, "index.html").exists();

        JSObject ret = new JSObject();
        ret.put("source", isOta ? "ota" : "builtin");
        ret.put("version", isOta ? prefs.getString(KEY_ACTIVE_VERSION, "") : getNativeVersionName(ctx));
        ret.put("buildId", isOta ? prefs.getString(KEY_ACTIVE_BUILD_ID, "") : "builtin");
        ret.put("nativeVersionCode", getNativeVersionCode(ctx));
        ret.put("nativeVersionName", getNativeVersionName(ctx));
        ret.put("pendingVerification", prefs.getBoolean(KEY_PENDING_VERIFY, false));
        call.resolve(ret);
    }

    @PluginMethod
    public void fetchManifest(PluginCall call) {
        String rawUrl = call.getString("url", "");
        if (!isAllowedUrl(rawUrl)) {
            call.reject("Invalid OTA manifest URL (must use HTTPS).");
            return;
        }
        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = openConnectionWithRedirects(rawUrl, 15000, 25000, "application/json", true);

                int status = conn.getResponseCode();
                InputStream stream = status >= 200 && status < 300
                        ? conn.getInputStream()
                        : conn.getErrorStream();
                String body = "";
                if (stream != null) {
                    try (InputStream in = new BufferedInputStream(stream);
                         ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[4096];
                        int n;
                        int total = 0;
                        while ((n = in.read(buf)) != -1 && total < 262144) {
                            out.write(buf, 0, n);
                            total += n;
                        }
                        body = out.toString(StandardCharsets.UTF_8.name());
                    }
                }

                JSObject ret = new JSObject();
                ret.put("status", status);
                ret.put("body", body);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Network error while checking updates.");
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void confirmBundleReady(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String activePath = prefs.getString(KEY_ACTIVE_PATH, "");
        prefs.edit()
                .putBoolean(KEY_PENDING_VERIFY, false)
                .putInt(KEY_BOOT_ATTEMPTS, 0)
                .apply();

        // Clean up superseded bundle directories to keep app storage slim
        if (activePath != null && !activePath.isEmpty()) {
            executor.execute(() -> pruneOldBundles(ctx, activePath));
        }

        JSObject ret = new JSObject();
        ret.put("confirmed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void rollbackToBuiltin(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        clearActiveBundle(prefs);
        executor.execute(() -> pruneOldBundles(ctx, ""));

        Bridge bridge = getBridge();
        if (bridge != null) {
            new Handler(Looper.getMainLooper()).post(() -> {
                bridge.setServerAssetPath("public");
                if (bridge.getWebView() != null) {
                    bridge.getWebView().reload();
                }
            });
        }
        JSObject ret = new JSObject();
        ret.put("rolledBack", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadAndApplyBundle(PluginCall call) {
        String version = call.getString("version", "");
        String buildId = call.getString("buildId", "");
        String bundleUrl = call.getString("bundleUrl", "");
        String expectedSha = call.getString("sha256", "");
        Integer minNativeObj = call.getInt("minNativeVersion", 1);
        int minNativeVersion = minNativeObj != null ? minNativeObj : 1;
        long expectedSizeBytes = 0L;
        Double sizeObj = call.getDouble("sizeBytes");
        if (sizeObj != null && sizeObj > 0) {
            expectedSizeBytes = sizeObj.longValue();
        }
        final long manifestSizeBytes = expectedSizeBytes;

        if (version == null || !SAFE_VERSION_RE.matcher(version).matches()) {
            call.reject("Invalid OTA version identifier.");
            return;
        }
        if (buildId == null || !SAFE_VERSION_RE.matcher(buildId).matches()) {
            call.reject("Invalid OTA build identifier.");
            return;
        }
        if (expectedSha == null || !SHA256_RE.matcher(expectedSha).matches()) {
            call.reject("Invalid SHA-256 checksum in OTA manifest.");
            return;
        }
        if (!isAllowedUrl(bundleUrl)) {
            call.reject("OTA bundle URL must use HTTPS.");
            return;
        }

        Context ctx = getContext();
        int currentNativeCode = getNativeVersionCode(ctx);
        if (minNativeVersion > Math.max(currentNativeCode, 1)) {
            call.reject("This update requires installing a newer APK version first.");
            return;
        }

        executor.execute(() -> {
            File tmpZip = new File(ctx.getCacheDir(), "ota-download-" + buildId + ".zip");
            File bundlesRoot = new File(ctx.getFilesDir(), BUNDLES_ROOT_DIR);
            File stagingDir = new File(bundlesRoot, ".staging-" + buildId);
            File targetDir = new File(bundlesRoot, version + "-" + buildId);

            try {
                if (!bundlesRoot.exists() && !bundlesRoot.mkdirs()) {
                    throw new IllegalStateException("Could not create OTA bundle storage directory.");
                }

                // 1. Download zip over HTTPS and compute streaming SHA-256 + live progress
                emitProgress("connecting", 0L, manifestSizeBytes, 0, 0.0, -1);
                String actualSha = downloadWithSha256(bundleUrl, tmpZip, manifestSizeBytes);
                emitProgress("verifying", Math.max(manifestSizeBytes, tmpZip.length()), Math.max(manifestSizeBytes, tmpZip.length()), 100, 0.0, -1);
                if (!actualSha.equalsIgnoreCase(expectedSha)) {
                    throw new SecurityException("Bundle integrity check failed (SHA-256 mismatch).");
                }

                // 2. Extract safely into staging directory with zip-slip protection
                long finalSize = Math.max(manifestSizeBytes, tmpZip.length());
                emitProgress("extracting", finalSize, finalSize, 100, 0.0, -1);
                deleteRecursive(stagingDir);
                if (!stagingDir.mkdirs()) {
                    throw new IllegalStateException("Could not create OTA staging directory.");
                }
                extractZipSafely(tmpZip, stagingDir);

                File stagedIndex = new File(stagingDir, "index.html");
                if (!stagedIndex.exists()) {
                    throw new IllegalStateException("Downloaded update archive is missing index.html.");
                }

                // 3. Move staging directory atomically into final versioned directory
                emitProgress("applying", finalSize, finalSize, 100, 0.0, -1);
                deleteRecursive(targetDir);
                if (!stagingDir.renameTo(targetDir)) {
                    throw new IllegalStateException("Could not finalize extracted OTA bundle.");
                }

                // 4. Record active OTA bundle with pending safe-boot verification
                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                        .putString(KEY_ACTIVE_PATH, targetDir.getAbsolutePath())
                        .putString(KEY_ACTIVE_VERSION, version)
                        .putString(KEY_ACTIVE_BUILD_ID, buildId)
                        .putBoolean(KEY_PENDING_VERIFY, true)
                        .putInt(KEY_BOOT_ATTEMPTS, 0)
                        .apply();

                JSObject ret = new JSObject();
                ret.put("applied", true);
                ret.put("version", version);
                ret.put("buildId", buildId);
                call.resolve(ret);

                // 5. Switch Capacitor WebView to the new local bundle cleanly on main thread
                Bridge bridge = getBridge();
                if (bridge != null) {
                    String newPath = targetDir.getAbsolutePath();
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        bridge.setServerBasePath(newPath);
                        if (bridge.getWebView() != null) {
                            bridge.getWebView().reload();
                        }
                    }, 350);
                }
            } catch (Exception e) {
                Log.e(TAG, "OTA update failed", e);
                deleteRecursive(stagingDir);
                call.reject(e.getMessage() != null ? e.getMessage() : "OTA update failed.");
            } finally {
                if (tmpZip.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpZip.delete();
                }
            }
        });
    }

    private boolean isAllowedUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            URL url = new URL(rawUrl);
            String proto = url.getProtocol().toLowerCase();
            String host = url.getHost().toLowerCase();
            if ("https".equals(proto)) return true;
            return "http".equals(proto) && ("localhost".equals(host) || "127.0.0.1".equals(host));
        } catch (Exception e) {
            return false;
        }
    }

    private HttpURLConnection openConnectionWithRedirects(
            String urlString,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceptHeader,
            boolean noCache
    ) throws Exception {
        String current = urlString;
        for (int hop = 0; hop < 5; hop++) {
            if (!isAllowedUrl(current)) {
                throw new SecurityException("Blocked redirect to non-HTTPS OTA URL.");
            }
            URL url = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            if (noCache) {
                conn.setUseCaches(false);
                conn.setRequestProperty("Cache-Control", "no-cache");
            }
            conn.setRequestProperty("User-Agent", "AtomizeAndroid/" + getNativeVersionName(getContext()));
            if (acceptHeader != null && !acceptHeader.isEmpty()) {
                conn.setRequestProperty("Accept", acceptHeader);
            }
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new IllegalStateException("OTA server returned redirect without Location header.");
                }
                URL resolved = new URL(url, location);
                current = resolved.toString();
                continue;
            }
            return conn;
        }
        throw new IllegalStateException("Too many redirects while contacting OTA server.");
    }

    private void emitProgress(
            String stage,
            long bytesDownloaded,
            long totalBytes,
            int percent,
            double speedBytesPerSec,
            int etaSeconds
    ) {
        JSObject payload = new JSObject();
        payload.put("stage", stage);
        payload.put("bytesDownloaded", bytesDownloaded);
        payload.put("totalBytes", totalBytes);
        payload.put("percent", percent);
        payload.put("speedBytesPerSec", speedBytesPerSec);
        payload.put("etaSeconds", etaSeconds);
        notifyListeners("otaProgress", payload);
    }

    private String downloadWithSha256(String urlString, File destFile, long fallbackTotalBytes) throws Exception {
        HttpURLConnection conn = openConnectionWithRedirects(urlString, CONNECT_TIMEOUT_MS, READ_TIMEOUT_MS, "application/zip", false);

        try {
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new IllegalStateException("Server returned HTTP " + status + " while downloading update.");
            }
            long contentLength = conn.getContentLengthLong();
            long totalExpected = contentLength > 0 ? contentLength : fallbackTotalBytes;
            if (totalExpected > MAX_BUNDLE_BYTES) {
                throw new IllegalStateException("Update bundle exceeds maximum allowed size.");
            }

            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long totalRead = 0;
            long startMs = System.currentTimeMillis();
            long lastEmitMs = startMs;
            double smoothedSpeed = 0.0;
            byte[] buffer = new byte[16384];
            emitProgress("downloading", 0L, totalExpected, 0, 0.0, -1);

            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream out = new FileOutputStream(destFile)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    totalRead += read;
                    if (totalRead > MAX_BUNDLE_BYTES) {
                        throw new IllegalStateException("Update bundle exceeded size limit while downloading.");
                    }
                    digest.update(buffer, 0, read);
                    out.write(buffer, 0, read);

                    long nowMs = System.currentTimeMillis();
                    if (nowMs - lastEmitMs >= 120) {
                        double elapsedSec = Math.max(0.05, (nowMs - startMs) / 1000.0);
                        double avgSpeed = totalRead / elapsedSec;
                        smoothedSpeed = smoothedSpeed <= 0.0
                                ? avgSpeed
                                : (smoothedSpeed * 0.65) + (avgSpeed * 0.35);
                        int pct = totalExpected > 0
                                ? (int) Math.min(100, Math.round((totalRead * 100.0) / totalExpected))
                                : 0;
                        int etaSec = (totalExpected > 0 && smoothedSpeed > 0.0)
                                ? (int) Math.ceil(Math.max(0, totalExpected - totalRead) / smoothedSpeed)
                                : -1;
                        emitProgress("downloading", totalRead, totalExpected, pct, smoothedSpeed, etaSec);
                        lastEmitMs = nowMs;
                    }
                }
            }

            long finalTotal = totalExpected > 0 ? totalExpected : totalRead;
            emitProgress("downloading", totalRead, finalTotal, 100, smoothedSpeed, 0);

            byte[] hash = digest.digest();
            StringBuilder hex = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                hex.append(String.format("%02x", b));
            }
            return hex.toString();
        } finally {
            conn.disconnect();
        }
    }

    private void extractZipSafely(File zipFile, File targetDir) throws Exception {
        String canonicalTarget = targetDir.getCanonicalPath() + File.separator;
        byte[] buffer = new byte[16384];
        long totalExtracted = 0;

        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String entryName = entry.getName();
                if (entryName == null || entryName.isEmpty() || entryName.contains("\0")) {
                    throw new SecurityException("Invalid entry inside OTA archive.");
                }
                File outFile = new File(targetDir, entryName);
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalTarget)) {
                    throw new SecurityException("Blocked unsafe path in OTA archive: " + entryName);
                }

                if (entry.isDirectory()) {
                    if (!outFile.exists() && !outFile.mkdirs()) {
                        throw new IllegalStateException("Could not create directory: " + entryName);
                    }
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists() && !parent.mkdirs()) {
                        throw new IllegalStateException("Could not create parent directory: " + entryName);
                    }
                    try (FileOutputStream out = new FileOutputStream(outFile)) {
                        int len;
                        while ((len = zis.read(buffer)) != -1) {
                            totalExtracted += len;
                            if (totalExtracted > MAX_BUNDLE_BYTES * 3L) {
                                throw new IllegalStateException("Extracted OTA bundle exceeded safety limit.");
                            }
                            out.write(buffer, 0, len);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
    }

    private void pruneOldBundles(Context ctx, String keepPath) {
        File root = new File(ctx.getFilesDir(), BUNDLES_ROOT_DIR);
        File[] children = root.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (keepPath != null && !keepPath.isEmpty() && child.getAbsolutePath().equals(keepPath)) {
                continue;
            }
            deleteRecursive(child);
        }
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private int getNativeVersionCode(Context ctx) {
        try {
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return (int) info.getLongVersionCode();
            }
            //noinspection deprecation
            return info.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 1;
        }
    }

    private String getNativeVersionName(Context ctx) {
        try {
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            return info.versionName != null ? info.versionName : "1.1.0";
        } catch (PackageManager.NameNotFoundException e) {
            return "1.1.0";
        }
    }
}
