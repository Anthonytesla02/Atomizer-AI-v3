export interface OtaManifest {
  version: string;
  buildId: string;
  buildTime: string;
  releaseNotes: string;
  minNativeVersion: number;
  runtimeVersion?: number;
  channel?: string;
  source?: 'auto-dist' | 'manual';
  bundleUrl: string;
  sha256: string;
  sizeBytes: number;
  mandatory?: boolean;
  available: boolean;
}

export type OtaCheckResult =
  | { status: 'up-to-date'; currentVersion: string; currentBuildId: string; manifest: OtaManifest | null }
  | { status: 'update-available'; currentVersion: string; currentBuildId: string; manifest: OtaManifest }
  | { status: 'native-update-required'; currentVersion: string; currentBuildId: string; manifest: OtaManifest }
  | { status: 'error'; message: string };

const SAFE_BUNDLE_FILENAME_RE = /^atomize-[a-zA-Z0-9._-]+\.zip$/;
const SAFE_VERSION_ID_RE = /^[a-zA-Z0-9._-]{1,48}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function isSafeBundleFilename(filename: string): boolean {
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return false;
  }
  return SAFE_BUNDLE_FILENAME_RE.test(filename);
}

export function isSafeVersionId(version: string): boolean {
  if (!version || version.includes('..') || version.includes('/') || version.includes('\\')) {
    return false;
  }
  return SAFE_VERSION_ID_RE.test(version);
}

export function isSafeArchiveEntryPath(entryPath: string): boolean {
  if (!entryPath || entryPath.includes('\0')) return false;
  if (entryPath.startsWith('/') || entryPath.startsWith('\\')) return false;
  const normalized = entryPath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..')) return false;
  return true;
}

/**
 * Compares two dot-separated semver strings (ignoring optional pre-release/build tags).
 * Returns > 0 if `a > b`, < 0 if `a < b`, and 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('+')[0]
      .split('.')
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export function isAllowedOtaBundleUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  // Relative same-origin URLs are safe and resolved by the server/client
  if (trimmed.startsWith('/api/ota/bundles/')) {
    const filename = trimmed.slice('/api/ota/bundles/'.length);
    return isSafeBundleFilename(filename);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }
  return false;
}

export function validateOtaManifest(raw: unknown): OtaManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<OtaManifest>;
  if (typeof obj.version !== 'string' || !isSafeVersionId(obj.version)) return null;
  if (typeof obj.buildId !== 'string' || !isSafeVersionId(obj.buildId)) return null;

  const available = Boolean(obj.available);
  const bundleUrl = typeof obj.bundleUrl === 'string' ? obj.bundleUrl.trim() : '';
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
  const sizeBytes =
    typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) && obj.sizeBytes >= 0
      ? Math.floor(obj.sizeBytes)
      : 0;
  const minNativeVersion =
    typeof obj.minNativeVersion === 'number' &&
    Number.isFinite(obj.minNativeVersion) &&
    obj.minNativeVersion >= 1
      ? Math.floor(obj.minNativeVersion)
      : 1;

  if (available) {
    if (!bundleUrl || !isAllowedOtaBundleUrl(bundleUrl)) return null;
    if (!SHA256_HEX_RE.test(sha256)) return null;
    if (sizeBytes <= 0 || sizeBytes > 180 * 1024 * 1024) return null;
  }

  const runtimeVersion =
    typeof obj.runtimeVersion === 'number' &&
    Number.isFinite(obj.runtimeVersion) &&
    obj.runtimeVersion >= 1
      ? Math.floor(obj.runtimeVersion)
      : minNativeVersion;
  const channel =
    typeof obj.channel === 'string' && isSafeVersionId(obj.channel)
      ? obj.channel.trim()
      : 'production';
  const source =
    obj.source === 'auto-dist' || obj.source === 'manual' ? obj.source : undefined;

  return {
    version: obj.version,
    buildId: obj.buildId,
    buildTime: typeof obj.buildTime === 'string' ? obj.buildTime : new Date().toISOString(),
    releaseNotes: typeof obj.releaseNotes === 'string' ? obj.releaseNotes.slice(0, 600) : '',
    minNativeVersion,
    runtimeVersion,
    channel,
    ...(source ? { source } : {}),
    bundleUrl,
    sha256,
    sizeBytes,
    mandatory: Boolean(obj.mandatory),
    available,
  };
}

export function evaluateOtaUpdate(params: {
  manifest: OtaManifest | null;
  currentVersion: string;
  currentBuildId: string;
  nativeRuntimeVersion: number;
  isNativeAndroid: boolean;
}): OtaCheckResult {
  const { manifest, currentVersion, currentBuildId, nativeRuntimeVersion, isNativeAndroid } = params;
  if (!manifest || !manifest.available) {
    return { status: 'up-to-date', currentVersion, currentBuildId, manifest };
  }

  const cmp = compareVersions(manifest.version, currentVersion);
  const isNewer =
    cmp > 0 || (cmp === 0 && manifest.buildId !== currentBuildId && manifest.buildId !== 'dev-local');

  if (!isNewer) {
    return { status: 'up-to-date', currentVersion, currentBuildId, manifest };
  }

  if (isNativeAndroid && manifest.minNativeVersion > nativeRuntimeVersion) {
    return { status: 'native-update-required', currentVersion, currentBuildId, manifest };
  }

  return { status: 'update-available', currentVersion, currentBuildId, manifest };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type OtaProgressStage =
  | 'connecting'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'applying';

export function formatTransferSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEtaCompact(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const rounded = Math.ceil(seconds);
  if (rounded <= 1) return 'Almost done…';
  if (rounded < 60) return `~${rounded}s left`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs > 0 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
}

export function computeDownloadMetrics(params: {
  bytesDownloaded: number;
  totalBytes: number;
  speedBytesPerSec: number;
}): { percent: number; etaSeconds: number } {
  const { bytesDownloaded, totalBytes, speedBytesPerSec } = params;
  const safeRead = Math.max(0, Number.isFinite(bytesDownloaded) ? bytesDownloaded : 0);
  const safeTotal = Math.max(0, Number.isFinite(totalBytes) ? totalBytes : 0);
  const safeSpeed = Math.max(0, Number.isFinite(speedBytesPerSec) ? speedBytesPerSec : 0);

  const percent =
    safeTotal > 0 ? Math.max(0, Math.min(100, Math.round((safeRead / safeTotal) * 100))) : 0;
  const remaining = Math.max(0, safeTotal - safeRead);
  const etaSeconds = safeTotal > 0 && safeSpeed > 0 ? remaining / safeSpeed : -1;

  return { percent, etaSeconds };
}

