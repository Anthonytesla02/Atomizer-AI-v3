import { CheckCircle2, Download, RefreshCw, RotateCcw, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ActiveBundleSummary, OtaDownloadProgress } from '../lib/otaUpdater';
import {
  formatBytesCompact,
  formatEtaCompact,
  formatTransferSpeed,
  type OtaCheckResult,
  type OtaManifest,
} from '../utils/otaLogic';

const STAGE_LABELS: Record<OtaDownloadProgress['stage'], string> = {
  connecting: 'Connecting to update server…',
  downloading: 'Downloading update…',
  verifying: 'Verifying SHA-256 integrity…',
  extracting: 'Extracting update bundle…',
  applying: 'Applying & reloading app…',
};

function formatElapsed(elapsedSec: number): string {
  if (elapsedSec < 60) return `${elapsedSec}s`;
  const m = Math.floor(elapsedSec / 60);
  const s = elapsedSec % 60;
  return `${m}m ${s}s`;
}

function OtaProgressMeter({
  progress,
  startedAt,
  fallbackTotalBytes,
}: {
  progress?: OtaDownloadProgress | null;
  startedAt?: number | null;
  fallbackTotalBytes?: number;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const elapsedSec = startedAt ? Math.max(0, Math.floor((nowMs - startedAt) / 1000)) : 0;
  const hasLiveBytes = Boolean(progress && (progress.bytesDownloaded > 0 || progress.percent > 0));
  const stageLabel = progress ? STAGE_LABELS[progress.stage] || 'Downloading update…' : 'Downloading update…';
  const totalBytes = progress?.totalBytes || fallbackTotalBytes || 0;
  const pct = progress ? Math.max(0, Math.min(100, progress.percent)) : 0;
  const speedText = progress ? formatTransferSpeed(progress.speedBytesPerSec) : '';
  const etaText = progress ? formatEtaCompact(progress.etaSeconds) : '';

  return (
    <div
      role="status"
      aria-live="polite"
      className="w-full rounded-2xl bg-white/52 backdrop-blur-lg border border-white/75 px-3.5 py-3 space-y-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.88)]"
    >
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="font-semibold text-[#182230] truncate">{stageLabel}</span>
        {hasLiveBytes ? (
          <span className="font-mono font-bold text-[#1D4ED8] tabular-nums shrink-0">{pct}%</span>
        ) : (
          <span className="font-mono text-[#182230]/70 tabular-nums shrink-0">
            {formatElapsed(elapsedSec)}
          </span>
        )}
      </div>

      <div className="w-full h-2 rounded-full bg-[#182230]/10 overflow-hidden">
        {hasLiveBytes ? (
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#1D4ED8] via-[#3B82F6] to-[#60A5FA] transition-[width] duration-150 ease-out"
            style={{ width: `${pct}%` }}
          />
        ) : (
          <div className="anim-indeterminate-bar h-full w-2/5 rounded-full bg-gradient-to-r from-[#1D4ED8] via-[#3B82F6] to-[#60A5FA]" />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] font-mono text-[#182230]/70 tabular-nums">
        <span>
          {hasLiveBytes && totalBytes > 0
            ? `${formatBytesCompact(progress!.bytesDownloaded)} / ${formatBytesCompact(totalBytes)}`
            : totalBytes > 0
              ? `Package size: ${formatBytesCompact(totalBytes)} · Please keep app open`
              : `Elapsed: ${formatElapsed(elapsedSec)} · Please keep app open`}
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {progress?.stage === 'downloading' && speedText && <span>{speedText}</span>}
          {progress?.stage === 'downloading' && etaText && (
            <span className="font-semibold text-[#182230]">{etaText}</span>
          )}
          {!hasLiveBytes && <span>Elapsed {formatElapsed(elapsedSec)}</span>}
        </span>
      </div>
    </div>
  );
}

interface OtaUpdateBannerProps {
  manifest: OtaManifest;
  installing: boolean;
  progress?: OtaDownloadProgress | null;
  startedAt?: number | null;
  error?: string | null;
  onInstall: () => void;
  onDismiss: () => void;
}

export function OtaUpdateBanner({
  manifest,
  installing,
  progress = null,
  startedAt = null,
  error,
  onInstall,
  onDismiss,
}: OtaUpdateBannerProps) {
  return (
    <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 pt-3">
      <div
        role="status"
        className="glass-card p-3.5 rounded-2xl flex flex-col gap-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#182230]">
                Update v{manifest.version} ready
                {manifest.sizeBytes > 0 ? ` · ${formatBytesCompact(manifest.sizeBytes)}` : ''}
              </p>
              <p className="text-xs text-[#182230]/70 truncate">
                {error || manifest.releaseNotes || 'Apply immediately without reinstalling the APK.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={installing}
              onClick={onInstall}
              className="min-h-[38px] px-3.5 py-2 bg-[#1D4ED8] text-white text-xs font-semibold rounded-xl shadow-[0_6px_16px_rgba(29,78,216,0.28)] hover:bg-[#1D4ED8]/90 disabled:opacity-65 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {installing
                  ? progress && progress.percent > 0 && progress.stage === 'downloading'
                    ? `${progress.percent}%`
                    : 'Applying…'
                  : 'Update Now'}
              </span>
            </button>
            <button
              type="button"
              disabled={installing}
              aria-label="Dismiss update banner"
              onClick={onDismiss}
              className="p-2 text-[#182230]/55 hover:text-[#182230] disabled:opacity-40 cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {installing && (
          <OtaProgressMeter
            progress={progress}
            startedAt={startedAt}
            fallbackTotalBytes={manifest.sizeBytes}
          />
        )}
      </div>
    </div>
  );
}

interface OtaUpdatePanelProps {
  bundleInfo: ActiveBundleSummary;
  checkResult: OtaCheckResult | null;
  checking: boolean;
  installing: boolean;
  progress?: OtaDownloadProgress | null;
  startedAt?: number | null;
  feedback: { kind: 'ok' | 'err'; text: string } | null;
  onCheck: () => void;
  onInstall: (manifest: OtaManifest) => void;
  onRollback?: () => void;
}

export function OtaUpdatePanel({
  bundleInfo,
  checkResult,
  checking,
  installing,
  progress = null,
  startedAt = null,
  feedback,
  onCheck,
  onInstall,
  onRollback,
}: OtaUpdatePanelProps) {
  const sourceLabel =
    bundleInfo.source === 'ota'
      ? 'Live OTA bundle'
      : bundleInfo.source === 'builtin'
        ? 'Built-in APK bundle'
        : 'Web app';

  const pendingSize =
    checkResult?.status === 'update-available' ? checkResult.manifest.sizeBytes : 0;

  return (
    <div className="border-t border-[#182230]/10 pt-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-[#182230]">App Updates (Over-The-Air)</p>
          <p className="text-xs text-[#182230]/65 font-mono tabular-nums mt-0.5">
            v{bundleInfo.version}
            {bundleInfo.buildId && bundleInfo.buildId !== 'dev-local'
              ? ` · ${bundleInfo.buildId}`
              : ''}
            {` · ${sourceLabel}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checking || installing}
            onClick={onCheck}
            className="min-h-[40px] px-3.5 py-2 bg-white/60 backdrop-blur-md border border-white/80 text-[#182230] text-xs font-semibold rounded-xl shadow-[0_2px_10px_rgba(24,34,48,0.06)] hover:bg-white/85 disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{checking ? 'Checking…' : 'Check for Updates'}</span>
          </button>

          {checkResult?.status === 'update-available' && (
            <button
              type="button"
              disabled={installing}
              onClick={() => onInstall(checkResult.manifest)}
              className="min-h-[40px] px-3.5 py-2 bg-[#1D4ED8] text-white text-xs font-semibold rounded-xl shadow-[0_6px_16px_rgba(29,78,216,0.28)] hover:bg-[#1D4ED8]/90 disabled:opacity-65 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {installing
                  ? progress && progress.percent > 0 && progress.stage === 'downloading'
                    ? `Installing ${progress.percent}%…`
                    : 'Installing…'
                  : `Install v${checkResult.manifest.version}`}
              </span>
            </button>
          )}

          {bundleInfo.source === 'ota' && onRollback && (
            <button
              type="button"
              disabled={checking || installing}
              onClick={onRollback}
              className="min-h-[40px] px-3.5 py-2 bg-white/60 backdrop-blur-md border border-white/80 text-[#182230]/80 text-xs font-semibold rounded-xl hover:bg-white/85 disabled:opacity-60 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Revert</span>
            </button>
          )}
        </div>
      </div>

      {installing && (
        <OtaProgressMeter
          progress={progress}
          startedAt={startedAt}
          fallbackTotalBytes={pendingSize}
        />
      )}

      {checkResult?.status === 'native-update-required' && (
        <p className="text-xs text-[#182230]/80 bg-white/50 border border-white/75 rounded-xl px-3 py-2">
          Update v{checkResult.manifest.version} includes native Android changes. Install the newest APK once, then future updates will apply Over-The-Air.
        </p>
      )}

      {feedback && (
        <div
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          className={`flex items-center gap-2 text-xs px-3 py-2 rounded-xl border bg-white/52 backdrop-blur-md text-[#182230] ${
            feedback.kind === 'ok' ? 'border-[#1D4ED8]/25' : 'border-[#182230]/20'
          }`}
        >
          {feedback.kind === 'ok' && (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-[#182230]/60">
        Lessons, quizzes, UI improvements, and bug fixes apply instantly Over-The-Air without reinstalling the APK. Your progress and streaks stay untouched.
      </p>
    </div>
  );
}
