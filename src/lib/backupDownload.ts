import { Capacitor, registerPlugin } from '@capacitor/core';

interface BackupExportNativePlugin {
  saveJsonBackup(options: {
    filename: string;
    content: string;
  }): Promise<{ ok: boolean; filename: string; location: string }>;
}

const BackupExportNative = registerPlugin<BackupExportNativePlugin>('BackupExport');

export interface BackupExportResult {
  ok: boolean;
  message: string;
  fallbackJson?: string;
}

function isSafeJsonFilename(filename: string): string {
  const cleaned = filename.replace(/[^a-zA-Z0-9._-]/g, '-');
  return cleaned.endsWith('.json') ? cleaned : `${cleaned}.json`;
}

/**
 * Exports a JSON backup reliably across Android APKs, mobile browsers, and desktop web.
 * - On Android APK: uses MediaStore via BackupExportPlugin (saves to Downloads/Atomize).
 * - On older Android APKs without the plugin: tries Web Share Files API, then falls back
 *   to returning JSON for one-tap clipboard copy instead of silently failing.
 * - On web browsers: uses <a download> with a delayed revokeObjectURL so downloads never abort.
 */
export async function exportBackupJsonFile(
  rawFilename: string,
  jsonText: string
): Promise<BackupExportResult> {
  const filename = isSafeJsonFilename(rawFilename);
  const isNativeAndroid =
    Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

  if (isNativeAndroid) {
    // 1. Try native MediaStore Downloads writer
    try {
      const saved = await BackupExportNative.saveJsonBackup({
        filename,
        content: jsonText,
      });
      if (saved?.ok) {
        return {
          ok: true,
          message: `Backup saved to ${saved.location || `Downloads/${filename}`}.`,
        };
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isMissingPlugin =
        rawMsg.includes('not implemented') ||
        rawMsg.includes('Unimplemented') ||
        rawMsg.includes('BackupExport');
      if (!isMissingPlugin) {
        return {
          ok: false,
          message: `Could not save backup file (${rawMsg}). You can copy the backup below.`,
          fallbackJson: jsonText,
        };
      }
    }

    // 2. Older APK fallback: Android WebView Share sheet (Save to Files / Drive / etc.)
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const file = new File([jsonText], filename, { type: 'application/json' });
        if (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: 'Atomize Backup',
            text: `Backup file (${filename})`,
          });
          return {
            ok: true,
            message: 'Backup ready in the share menu. Choose Save to Files or Drive.',
          };
        }
      }
    } catch (shareErr) {
      const errName = shareErr instanceof Error ? shareErr.name : '';
      if (errName === 'AbortError') {
        return { ok: false, message: 'Backup export was canceled.' };
      }
    }

    // 3. Honest fallback if WebView cannot save files natively yet
    return {
      ok: false,
      message:
        'This APK version cannot save files directly to Downloads yet. Tap Copy Backup below, or rebuild the APK for direct Downloads saving.',
      fallbackJson: jsonText,
    };
  }

  // Standard web browser / desktop / mobile Chrome & Safari
  try {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Delay revocation so mobile Safari / Chrome finish reading the blob before cleanup
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return {
      ok: true,
      message: `Backup download started (${filename}).`,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Download failed';
    return {
      ok: false,
      message: `Could not download backup (${rawMsg}). You can copy the backup below.`,
      fallbackJson: jsonText,
    };
  }
}
