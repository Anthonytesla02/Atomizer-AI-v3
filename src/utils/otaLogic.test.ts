import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareVersions,
  computeDownloadMetrics,
  evaluateOtaUpdate,
  formatBytesCompact,
  formatEtaCompact,
  formatTransferSpeed,
  isAllowedOtaBundleUrl,
  isSafeArchiveEntryPath,
  isSafeBundleFilename,
  validateOtaManifest,
} from './otaLogic';

const VALID_SHA = 'a'.repeat(64);

describe('otaLogic', () => {
  it('compares semantic versions accurately', () => {
    assert.ok(compareVersions('1.2.0', '1.1.9') > 0);
    assert.ok(compareVersions('2.0.0', '1.99.99') > 0);
    assert.equal(compareVersions('1.1.0', '1.1.0'), 0);
    assert.equal(compareVersions('v1.1.0', '1.1'), 0);
    assert.ok(compareVersions('1.0.9', '1.1.0') < 0);
  });

  it('blocks path traversal and unsafe filenames or archive paths', () => {
    assert.equal(isSafeBundleFilename('atomize-1.2.0-abc123.zip'), true);
    assert.equal(isSafeBundleFilename('../secret.zip'), false);
    assert.equal(isSafeBundleFilename('atomize-1.2.0/../../etc/passwd.zip'), false);
    assert.equal(isSafeBundleFilename('random.exe'), false);

    assert.equal(isSafeArchiveEntryPath('index.html'), true);
    assert.equal(isSafeArchiveEntryPath('assets/main-123.js'), true);
    assert.equal(isSafeArchiveEntryPath('../evil.sh'), false);
    assert.equal(isSafeArchiveEntryPath('/etc/passwd'), false);
    assert.equal(isSafeArchiveEntryPath('assets/../../evil.js'), false);
  });

  it('enforces HTTPS for remote OTA bundles while allowing localhost dev and safe relative paths', () => {
    assert.equal(isAllowedOtaBundleUrl('https://cdn.atomize.app/atomize-1.2.0.zip'), true);
    assert.equal(isAllowedOtaBundleUrl('http://insecure.example.com/bundle.zip'), false);
    assert.equal(isAllowedOtaBundleUrl('http://localhost:3000/api/ota/bundles/atomize-1.2.0.zip'), true);
    assert.equal(isAllowedOtaBundleUrl('/api/ota/bundles/atomize-1.2.0.zip'), true);
    assert.equal(isAllowedOtaBundleUrl('/api/ota/bundles/../secret.zip'), false);
    assert.equal(isAllowedOtaBundleUrl('javascript:alert(1)'), false);
  });

  it('validates manifest payloads and detects available vs native-required updates', () => {
    const manifest = validateOtaManifest({
      version: '1.2.0',
      buildId: 'b20261229a',
      buildTime: '2026-12-29T10:00:00Z',
      releaseNotes: 'Fix progress persistence and add OTA.',
      minNativeVersion: 1,
      bundleUrl: 'https://example.com/api/ota/bundles/atomize-1.2.0-b20261229a.zip',
      sha256: VALID_SHA,
      sizeBytes: 4_200_000,
      available: true,
    });
    assert.ok(manifest);

    // Reject missing/invalid sha256 when available is true
    assert.equal(
      validateOtaManifest({
        ...manifest,
        sha256: 'not-a-sha',
      }),
      null
    );

    const avail = evaluateOtaUpdate({
      manifest,
      currentVersion: '1.1.0',
      currentBuildId: 'b1',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(avail.status, 'update-available');

    const upToDate = evaluateOtaUpdate({
      manifest,
      currentVersion: '1.2.0',
      currentBuildId: 'b20261229a',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(upToDate.status, 'up-to-date');

    const nativeReq = evaluateOtaUpdate({
      manifest: { ...manifest, minNativeVersion: 2 },
      currentVersion: '1.1.0',
      currentBuildId: 'b1',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(nativeReq.status, 'native-update-required');

    // Web users never get blocked by native APK runtime requirement
    const webAvail = evaluateOtaUpdate({
      manifest: { ...manifest, minNativeVersion: 2 },
      currentVersion: '1.1.0',
      currentBuildId: 'b1',
      nativeRuntimeVersion: 1,
      isNativeAndroid: false,
    });
    assert.equal(webAvail.status, 'update-available');

    assert.equal(formatBytesCompact(4_200_000), '4.0 MB');
    assert.equal(formatBytesCompact(512_000), '500 KB');
  });

  it('detects same-version updates when buildId changes (including legacy builtin APKs)', () => {
    const manifest = validateOtaManifest({
      version: '1.1.0',
      buildId: 'b-9f8e7d6c5b4a',
      buildTime: '2026-12-29T21:00:00Z',
      releaseNotes: 'Navbar redesign and glassmorphism.',
      minNativeVersion: 1,
      runtimeVersion: 1,
      channel: 'production',
      source: 'auto-dist',
      bundleUrl: 'https://atomizer-ai.ai.studio/api/ota/bundles/atomize-1.1.0-b-9f8e7d6c5b4a.zip',
      sha256: VALID_SHA,
      sizeBytes: 30_000_000,
      available: true,
    });
    assert.ok(manifest);
    assert.equal(manifest.channel, 'production');
    assert.equal(manifest.runtimeVersion, 1);
    assert.equal(manifest.source, 'auto-dist');

    // Legacy APK with buildId "builtin" immediately detects the new auto-dist bundle
    const legacyApkCheck = evaluateOtaUpdate({
      manifest,
      currentVersion: '1.1.0',
      currentBuildId: 'builtin',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(legacyApkCheck.status, 'update-available');

    // Older stamped build detects newer build on same v1.1.0
    const olderStampedCheck = evaluateOtaUpdate({
      manifest,
      currentVersion: '1.1.0',
      currentBuildId: 'b-111111111111',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(olderStampedCheck.status, 'update-available');

    // Same buildId reports up to date
    const sameBuildCheck = evaluateOtaUpdate({
      manifest,
      currentVersion: '1.1.0',
      currentBuildId: 'b-9f8e7d6c5b4a',
      nativeRuntimeVersion: 1,
      isNativeAndroid: true,
    });
    assert.equal(sameBuildCheck.status, 'up-to-date');
  });

  it('formats transfer speed, ETA, and computes live download metrics', () => {
    assert.equal(formatTransferSpeed(0), '');
    assert.equal(formatTransferSpeed(512_000), '500 KB/s');
    assert.equal(formatTransferSpeed(2.5 * 1024 * 1024), '2.5 MB/s');

    assert.equal(formatEtaCompact(-1), '');
    assert.equal(formatEtaCompact(0.8), 'Almost done…');
    assert.equal(formatEtaCompact(14.2), '~15s left');
    assert.equal(formatEtaCompact(75), '~1m 15s left');
    assert.equal(formatEtaCompact(120), '~2m left');

    assert.deepEqual(
      computeDownloadMetrics({
        bytesDownloaded: 15_000_000,
        totalBytes: 30_000_000,
        speedBytesPerSec: 3_000_000,
      }),
      { percent: 50, etaSeconds: 5 }
    );
    assert.deepEqual(
      computeDownloadMetrics({
        bytesDownloaded: 100,
        totalBytes: 0,
        speedBytesPerSec: 50,
      }),
      { percent: 0, etaSeconds: -1 }
    );
  });
});
