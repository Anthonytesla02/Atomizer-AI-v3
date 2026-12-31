import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, Request } from 'express';
import {
  isSafeBundleFilename,
  isSafeVersionId,
  validateOtaManifest,
  type OtaManifest,
} from '../src/utils/otaLogic.ts';
import { packageDirectoryToZipFile } from './ota-packager.ts';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const DIST_INDEX_PATH = path.join(DIST_DIR, 'index.html');
const DIST_META_PATH = path.join(DIST_DIR, 'ota-meta.json');
const OTA_DIR = path.resolve(ROOT_DIR, 'ota');
const OTA_MANIFEST_PATH = path.join(OTA_DIR, 'manifest.json');
const OTA_BUNDLES_DIR = path.join(OTA_DIR, 'bundles');
const AUTO_CACHE_DIR = path.join(os.tmpdir(), 'atomize-ota');

interface DistBuildMeta {
  version: string;
  buildId: string;
  buildTime: string;
  channel: string;
  minNativeVersion: number;
}

interface CachedAutoBundle {
  manifest: OtaManifest;
  zipPath: string;
  filename: string;
}

let cachedAuto: CachedAutoBundle | null = null;
let inFlightPackage: Promise<CachedAutoBundle | null> | null = null;

function getPackageVersion(): string {
  try {
    const pkgPath = path.resolve(ROOT_DIR, 'package.json');
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '1.1.0';
  } catch {
    return '1.1.0';
  }
}

function resolveRequestOrigin(req: Request): string {
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
    .split(',')[0]
    .trim();
  const safeProto = protoHeader === 'http' ? 'http' : 'https';
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (hostHeader && /^[a-zA-Z0-9.-]+(:\d+)?$/.test(hostHeader)) {
    return `${safeProto}://${hostHeader}`;
  }
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  return '';
}

function readManualManifest(): OtaManifest | null {
  try {
    if (!fs.existsSync(OTA_MANIFEST_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(OTA_MANIFEST_PATH, 'utf8'));
    const validated = validateOtaManifest(raw);
    if (!validated || !validated.available) return null;
    if (!manualBundleFileExists(validated.bundleUrl)) return null;
    return { ...validated, source: 'manual' };
  } catch {
    return null;
  }
}

function manualBundleFileExists(bundleUrl: string): boolean {
  if (!bundleUrl.startsWith('/api/ota/bundles/')) return true;
  const filename = bundleUrl.slice('/api/ota/bundles/'.length).split('?')[0].trim();
  if (!isSafeBundleFilename(filename)) return false;
  const baseDir = path.resolve(OTA_BUNDLES_DIR);
  const resolvedPath = path.resolve(baseDir, filename);
  if (!resolvedPath.startsWith(baseDir + path.sep)) return false;
  try {
    return fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile();
  } catch {
    return false;
  }
}

function readDistBuildMeta(): DistBuildMeta | null {
  if (!fs.existsSync(DIST_INDEX_PATH)) return null;

  const pkgVersion = getPackageVersion();
  const defaultChannel = (process.env.VITE_OTA_CHANNEL || 'production').trim() || 'production';

  if (fs.existsSync(DIST_META_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DIST_META_PATH, 'utf8')) as Partial<DistBuildMeta>;
      if (
        typeof parsed.version === 'string' &&
        isSafeVersionId(parsed.version) &&
        typeof parsed.buildId === 'string' &&
        isSafeVersionId(parsed.buildId) &&
        parsed.buildId !== 'dev-local'
      ) {
        return {
          version: parsed.version,
          buildId: parsed.buildId,
          buildTime:
            typeof parsed.buildTime === 'string' ? parsed.buildTime : new Date().toISOString(),
          channel:
            typeof parsed.channel === 'string' && isSafeVersionId(parsed.channel)
              ? parsed.channel
              : defaultChannel,
          minNativeVersion:
            typeof parsed.minNativeVersion === 'number' && parsed.minNativeVersion >= 1
              ? Math.floor(parsed.minNativeVersion)
              : 1,
        };
      }
    } catch {
      // Fall through to fallback dist hash
    }
  }

  // Fallback: compute a deterministic buildId from dist/index.html + asset names/sizes
  try {
    const hash = crypto.createHash('sha256');
    hash.update(`version:${pkgVersion}\n`);
    hash.update(fs.readFileSync(DIST_INDEX_PATH));
    const assetsDir = path.join(DIST_DIR, 'assets');
    if (fs.existsSync(assetsDir)) {
      const files = fs.readdirSync(assetsDir).sort();
      for (const name of files) {
        try {
          const stat = fs.statSync(path.join(assetsDir, name));
          if (stat.isFile()) {
            hash.update(`${name}:${stat.size}\n`);
          }
        } catch {
          // ignore
        }
      }
    }
    const stat = fs.statSync(DIST_INDEX_PATH);
    return {
      version: pkgVersion,
      buildId: `b-${hash.digest('hex').slice(0, 12)}`,
      buildTime: stat.mtime.toISOString(),
      channel: defaultChannel,
      minNativeVersion: 1,
    };
  } catch {
    return null;
  }
}

function pruneOldTempBundles(keepFilename: string): void {
  try {
    if (!fs.existsSync(AUTO_CACHE_DIR)) return;
    for (const name of fs.readdirSync(AUTO_CACHE_DIR)) {
      if (name === keepFilename) continue;
      if (name.startsWith('atomize-') && (name.endsWith('.zip') || name.includes('.tmp-'))) {
        try {
          fs.unlinkSync(path.join(AUTO_CACHE_DIR, name));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

async function ensureAutoDistBundle(): Promise<CachedAutoBundle | null> {
  const meta = readDistBuildMeta();
  if (!meta) return null;

  const filename = `atomize-${meta.version}-${meta.buildId}.zip`;
  if (!isSafeBundleFilename(filename)) return null;
  const zipPath = path.join(AUTO_CACHE_DIR, filename);

  if (
    cachedAuto &&
    cachedAuto.filename === filename &&
    cachedAuto.manifest.buildId === meta.buildId &&
    fs.existsSync(cachedAuto.zipPath)
  ) {
    return cachedAuto;
  }

  if (inFlightPackage) {
    return inFlightPackage;
  }

  inFlightPackage = Promise.resolve()
    .then(() => {
      fs.mkdirSync(AUTO_CACHE_DIR, { recursive: true });
      const packaged = packageDirectoryToZipFile(DIST_DIR, zipPath);
      pruneOldTempBundles(filename);

      const manifest: OtaManifest = {
        version: meta.version,
        buildId: meta.buildId,
        buildTime: meta.buildTime,
        releaseNotes: `Live production bundle (${meta.buildId}).`,
        minNativeVersion: meta.minNativeVersion,
        runtimeVersion: meta.minNativeVersion,
        channel: meta.channel,
        source: 'auto-dist',
        bundleUrl: `/api/ota/bundles/${filename}`,
        sha256: packaged.sha256,
        sizeBytes: packaged.sizeBytes,
        mandatory: false,
        available: true,
      };

      const entry: CachedAutoBundle = { manifest, zipPath, filename };
      cachedAuto = entry;
      console.log(
        `[OTA] Ready auto-bundle ${filename} (${packaged.fileCount} files, ${(
          packaged.sizeBytes /
          (1024 * 1024)
        ).toFixed(2)} MB, sha256=${packaged.sha256.slice(0, 12)}...)`
      );
      return entry;
    })
    .catch((err) => {
      console.error('[OTA] Failed to auto-package dist/ bundle:', err);
      return null;
    })
    .finally(() => {
      inFlightPackage = null;
    });

  return inFlightPackage;
}

function resolveBundleDiskPath(filename: string): string | null {
  if (!isSafeBundleFilename(filename)) return null;

  const manualBase = path.resolve(OTA_BUNDLES_DIR);
  const manualPath = path.resolve(manualBase, filename);
  if (manualPath.startsWith(manualBase + path.sep) && fs.existsSync(manualPath)) {
    return manualPath;
  }

  const autoBase = path.resolve(AUTO_CACHE_DIR);
  const autoPath = path.resolve(autoBase, filename);
  if (autoPath.startsWith(autoBase + path.sep) && fs.existsSync(autoPath)) {
    return autoPath;
  }

  return null;
}

export function registerOtaRoutes(app: Express): void {
  fs.mkdirSync(OTA_BUNDLES_DIR, { recursive: true });
  fs.mkdirSync(AUTO_CACHE_DIR, { recursive: true });

  // Warm the auto-packaged bundle in the background once the server starts
  if (fs.existsSync(DIST_INDEX_PATH) && !readManualManifest()) {
    setImmediate(() => {
      void ensureAutoDistBundle();
    });
  }

  const setOtaCorsHeaders = (res: { setHeader: (name: string, value: string) => void }) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Cache-Control');
  };

  app.options('/api/ota/manifest', (_req, res) => {
    setOtaCorsHeaders(res);
    res.status(204).end();
  });

  app.options('/api/ota/health', (_req, res) => {
    setOtaCorsHeaders(res);
    res.status(204).end();
  });

  app.options('/api/ota/bundles/:filename', (_req, res) => {
    setOtaCorsHeaders(res);
    res.status(204).end();
  });

  app.get('/api/ota/manifest', async (req, res) => {
    setOtaCorsHeaders(res);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const requestedChannel = String(req.query.channel || 'production').trim() || 'production';

    const manual = readManualManifest();
    const manifest = manual ?? (await ensureAutoDistBundle())?.manifest ?? null;

    if (!manifest) {
      res.json({
        version: getPackageVersion(),
        buildId: 'dev-local',
        buildTime: new Date().toISOString(),
        releaseNotes: '',
        minNativeVersion: 1,
        runtimeVersion: 1,
        channel: requestedChannel,
        bundleUrl: '',
        sha256: '',
        sizeBytes: 0,
        mandatory: false,
        available: false,
      } satisfies OtaManifest);
      return;
    }

    let resolvedUrl = manifest.bundleUrl;
    if (resolvedUrl.startsWith('/api/ota/bundles/')) {
      const origin = resolveRequestOrigin(req);
      if (origin) {
        resolvedUrl = `${origin}${resolvedUrl}`;
      }
    }

    res.json({
      ...manifest,
      channel: manifest.channel || requestedChannel,
      runtimeVersion: manifest.runtimeVersion || manifest.minNativeVersion || 1,
      bundleUrl: resolvedUrl,
    });
  });

  app.get('/api/ota/bundles/:filename', async (req, res) => {
    setOtaCorsHeaders(res);
    const filename = String(req.params.filename || '').trim();
    if (!isSafeBundleFilename(filename)) {
      res.status(400).json({ error: 'Invalid bundle filename.' });
      return;
    }

    let diskPath = resolveBundleDiskPath(filename);
    if (!diskPath) {
      // Attempt on-demand auto-packaging in case this container restarted cold
      const auto = await ensureAutoDistBundle();
      if (auto && auto.filename === filename && fs.existsSync(auto.zipPath)) {
        diskPath = auto.zipPath;
      }
    }

    if (!diskPath || !fs.existsSync(diskPath) || !fs.statSync(diskPath).isFile()) {
      res.status(404).json({ error: 'OTA bundle not found.' });
      return;
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(diskPath);
  });

  app.get('/api/ota/health', async (_req, res) => {
    setOtaCorsHeaders(res);
    const manual = readManualManifest();
    const auto = manual ? null : await ensureAutoDistBundle();
    const active = manual ?? auto?.manifest ?? null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      hasPublishedBundle: Boolean(active?.available),
      source: active?.source ?? 'none',
      version: active?.version ?? getPackageVersion(),
      buildId: active?.buildId ?? 'dev-local',
      channel: active?.channel ?? 'production',
      runtimeVersion: active?.runtimeVersion ?? active?.minNativeVersion ?? 1,
      sizeBytes: active?.sizeBytes ?? 0,
    });
  });
}
