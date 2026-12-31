import { Capacitor, registerPlugin } from '@capacitor/core';
import { buildApiUrl, resolveApiBaseUrl } from './apiBase';
import { APP_BUILD_ID, APP_VERSION, NATIVE_RUNTIME_VERSION, OTA_CHANNEL } from './appVersion';
import {
  evaluateOtaUpdate,
  type OtaCheckResult,
  type OtaManifest,
  type OtaProgressStage,
  validateOtaManifest,
} from '../utils/otaLogic';

export interface OtaDownloadProgress {
  stage: OtaProgressStage;
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number;
}

interface OtaNativeBundleInfo {
  source: 'builtin' | 'ota';
  version: string;
  buildId: string;
  nativeVersionCode: number;
  nativeVersionName: string;
  pendingVerification: boolean;
}

interface OtaUpdaterNativePlugin {
  getCurrentBundle(): Promise<OtaNativeBundleInfo>;
  fetchManifest(options: { url: string }): Promise<{ status: number; body: string }>;
  confirmBundleReady(): Promise<{ confirmed: boolean }>;
  rollbackToBuiltin(): Promise<{ rolledBack: boolean }>;
  downloadAndApplyBundle(options: {
    version: string;
    buildId: string;
    bundleUrl: string;
    sha256: string;
    minNativeVersion: number;
    sizeBytes?: number;
  }): Promise<{ applied: boolean; version: string; buildId: string }>;
  addListener(
    eventName: 'otaProgress',
    listenerFunc: (progress: OtaDownloadProgress) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const OtaUpdaterNative = registerPlugin<OtaUpdaterNativePlugin>('OtaUpdater');

const LAST_CHECK_STORAGE_KEY = 'atomize_ota_last_check_v1';
const AUTO_CHECK_INTERVAL_MS = 15 * 60 * 1000;

export function isNativeAndroidOtaAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function resolveOtaManifestUrl(): string {
  const explicit = (import.meta.env.VITE_OTA_MANIFEST_URL || '').trim();
  if (explicit) return explicit;
  return buildApiUrl('/api/ota/manifest');
}

export interface ActiveBundleSummary {
  source: 'builtin' | 'ota' | 'web';
  version: string;
  buildId: string;
  channel: string;
  nativeVersionCode: number;
}

export async function getActiveBundleInfo(): Promise<ActiveBundleSummary> {
  if (isNativeAndroidOtaAvailable()) {
    try {
      const info = await OtaUpdaterNative.getCurrentBundle();
      const isOta = info.source === 'ota';
      const hasStampedBuildId =
        Boolean(APP_BUILD_ID) && APP_BUILD_ID !== 'dev-local' && APP_BUILD_ID !== 'builtin';
      const resolvedBuildId = isOta
        ? info.buildId || APP_BUILD_ID
        : info.buildId && info.buildId !== 'builtin'
          ? info.buildId
          : hasStampedBuildId
            ? APP_BUILD_ID
            : 'builtin';
      return {
        source: isOta ? 'ota' : 'builtin',
        version: info.version || APP_VERSION,
        buildId: resolvedBuildId,
        channel: OTA_CHANNEL,
        nativeVersionCode: info.nativeVersionCode || NATIVE_RUNTIME_VERSION,
      };
    } catch {
      // Fallback if running on an older APK shell built before OtaUpdaterPlugin existed
    }
  }
  return {
    source: isNativeAndroidOtaAvailable() ? 'builtin' : 'web',
    version: APP_VERSION,
    buildId: APP_BUILD_ID,
    channel: OTA_CHANNEL,
    nativeVersionCode: NATIVE_RUNTIME_VERSION,
  };
}

/**
 * Confirms to the native safe-boot guard that the active OTA web bundle mounted cleanly.
 * Must be called on startup so the bundle is never rolled back automatically.
 */
export async function confirmOtaBundleReady(): Promise<void> {
  if (!isNativeAndroidOtaAvailable()) return;
  try {
    await OtaUpdaterNative.confirmBundleReady();
  } catch {
    // Ignore cleanly on older APK shells without the native plugin
  }
}

export function shouldRunAutoOtaCheck(nowMs: number = Date.now()): boolean {
  try {
    const raw = localStorage.getItem(LAST_CHECK_STORAGE_KEY);
    if (!raw) return true;
    const lastMs = Number(raw);
    if (!Number.isFinite(lastMs)) return true;
    return nowMs - lastMs >= AUTO_CHECK_INTERVAL_MS;
  } catch {
    return true;
  }
}

export async function checkForOtaUpdate(): Promise<OtaCheckResult> {
  try {
    localStorage.setItem(LAST_CHECK_STORAGE_KEY, String(Date.now()));
  } catch {
    // ignore storage errors
  }

  const active = await getActiveBundleInfo();
  const manifestUrl = resolveOtaManifestUrl();
  const separator = manifestUrl.includes('?') ? '&' : '?';
  const params = new URLSearchParams({
    channel: active.channel,
    runtimeVersion: String(active.nativeVersionCode || NATIVE_RUNTIME_VERSION),
    platform: isNativeAndroidOtaAvailable() ? 'android' : 'web',
    t: String(Date.now()),
  });
  const requestUrl = `${manifestUrl}${separator}${params.toString()}`;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 25_000);

  const safeHost = (() => {
    try {
      return new URL(manifestUrl, window.location.origin).host;
    } catch {
      return manifestUrl;
    }
  })();

  try {
    let status = 0;
    let rawText = '';
    let usedNative = false;

    if (isNativeAndroidOtaAvailable()) {
      try {
        const nativeRes = await OtaUpdaterNative.fetchManifest({ url: requestUrl });
        status = nativeRes.status;
        rawText = nativeRes.body || '';
        usedNative = true;
      } catch (nativeErr) {
        const msg = nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
        const canFallbackToFetch =
          msg.includes('not implemented') ||
          msg.includes('Unimplemented') ||
          msg.includes('OtaUpdater') ||
          msg.includes('Already connected') ||
          msg.includes('IllegalStateException');
        if (!canFallbackToFetch) {
          throw nativeErr;
        }
        // Older APKs hit HttpURLConnection "Already connected" inside native fetchManifest;
        // fall back cleanly to CORS-enabled fetch().
      }
    }

    if (!usedNative) {
      const res = await fetch(requestUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      status = res.status;
      if (!res.ok) {
        return {
          status: 'error',
          message:
            status === 404
              ? `Update endpoint returned HTTP 404 at ${safeHost}. Verify the deployed app URL is live.`
              : `Could not reach update server (${safeHost}, HTTP ${status}).`,
        };
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return { status: 'error', message: `Update server (${safeHost}) returned an unexpected response.` };
      }
      rawText = await res.text();
    } else if (status < 200 || status >= 300) {
      return {
        status: 'error',
        message:
          status === 404
            ? `Update endpoint returned HTTP 404 at ${safeHost}. Verify the deployed app URL is live.`
            : `Could not reach update server (${safeHost}, HTTP ${status}).`,
      };
    }

    let raw: unknown;
    try {
      raw = JSON.parse(rawText);
    } catch {
      return { status: 'error', message: `Update server (${safeHost}) returned invalid JSON.` };
    }

    const manifest = validateOtaManifest(raw);
    if (!manifest) {
      return { status: 'error', message: 'Update manifest was invalid or incomplete.' };
    }

    return evaluateOtaUpdate({
      manifest,
      currentVersion: active.version,
      currentBuildId: active.buildId,
      nativeRuntimeVersion: active.nativeVersionCode || NATIVE_RUNTIME_VERSION,
      isNativeAndroid: isNativeAndroidOtaAvailable(),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '';
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? `Update check timed out reaching ${safeHost}. Check your internet connection.`
        : isNativeAndroidOtaAvailable()
          ? `Could not reach update server at ${safeHost}${rawMsg ? ` (${rawMsg})` : ''}.`
          : 'Could not check for updates right now.';
    return { status: 'error', message: msg };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function addOtaProgressListener(
  onProgress: (progress: OtaDownloadProgress) => void
): Promise<() => void> {
  if (!isNativeAndroidOtaAvailable()) {
    return () => {};
  }
  try {
    const handle = await OtaUpdaterNative.addListener('otaProgress', (data) => {
      if (!data || typeof data !== 'object') return;
      onProgress({
        stage: data.stage || 'downloading',
        bytesDownloaded: Number(data.bytesDownloaded) || 0,
        totalBytes: Number(data.totalBytes) || 0,
        percent: Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0))),
        speedBytesPerSec: Number(data.speedBytesPerSec) || 0,
        etaSeconds: typeof data.etaSeconds === 'number' ? data.etaSeconds : -1,
      });
    });
    return () => {
      void handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export async function applyOtaUpdate(
  manifest: OtaManifest
): Promise<{ ok: boolean; message: string }> {
  if (!isNativeAndroidOtaAvailable()) {
    // Web / browser mode: hard reload fetches the latest deployed bundle immediately
    window.location.reload();
    return { ok: true, message: 'Reloading to apply the latest update…' };
  }

  try {
    const resolvedUrl = manifest.bundleUrl.startsWith('/api/ota/bundles/')
      ? `${resolveApiBaseUrl()}${manifest.bundleUrl}`
      : manifest.bundleUrl;

    await OtaUpdaterNative.downloadAndApplyBundle({
      version: manifest.version,
      buildId: manifest.buildId,
      bundleUrl: resolvedUrl,
      sha256: manifest.sha256,
      minNativeVersion: manifest.minNativeVersion,
      sizeBytes: manifest.sizeBytes,
    });
    return { ok: true, message: `Updated to v${manifest.version}. Reloading…` };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.includes('not implemented') || raw.includes('OtaUpdater')) {
      return {
        ok: false,
        message:
          'Install the latest APK once to activate instant Over-The-Air updates on this phone.',
      };
    }
    return { ok: false, message: raw || 'Failed to download and install the update.' };
  }
}

export async function rollbackOtaToBuiltin(): Promise<{ ok: boolean; message: string }> {
  if (!isNativeAndroidOtaAvailable()) {
    return { ok: false, message: 'Rollback is only available inside the Android app.' };
  }
  try {
    await OtaUpdaterNative.rollbackToBuiltin();
    return { ok: true, message: 'Reverted to the built-in APK bundle.' };
  } catch {
    return { ok: false, message: 'Could not roll back right now.' };
  }
}
