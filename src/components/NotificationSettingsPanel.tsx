import { Bell, BellOff, CheckCircle2, Clock, Send } from 'lucide-react';
import { useState } from 'react';
import type { NotificationPermissionState } from '../lib/notifications';
import {
  formatInactivityLabel,
  INACTIVITY_HOUR_OPTIONS,
  type InactivityHoursOption,
  type NotificationPreferences,
} from '../utils/notificationLogic';

interface NotificationSettingsPanelProps {
  prefs: NotificationPreferences;
  permissionState: NotificationPermissionState;
  isNativeAndroid: boolean;
  onChangePrefs: (next: NotificationPreferences) => void;
  onRequestPermission: () => Promise<NotificationPermissionState>;
  onSendTest: () => Promise<{ systemShown: boolean }>;
}

export function NotificationSettingsPanel({
  prefs,
  permissionState,
  isNativeAndroid,
  onChangePrefs,
  onRequestPermission,
  onSendTest,
}: NotificationSettingsPanelProps) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'info'; text: string } | null>(null);

  async function handleEnablePermission() {
    setBusy(true);
    setFeedback(null);
    try {
      const nextState = await onRequestPermission();
      if (nextState === 'granted') {
        setFeedback({ kind: 'ok', text: 'System notifications enabled.' });
      } else if (nextState === 'denied') {
        setFeedback({
          kind: 'info',
          text: isNativeAndroid
            ? 'Blocked by Android settings. Enable notifications in App Info to get background alerts.'
            : 'Blocked by your browser settings. You will still see in-app completion alerts.',
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSendTest() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await onSendTest();
      setFeedback({
        kind: 'ok',
        text: res.systemShown
          ? 'Test notification sent.'
          : 'Shown in-app. Allow system notifications for background alerts.',
      });
    } finally {
      setBusy(false);
    }
  }

  function handleMasterToggle() {
    onChangePrefs({ ...prefs, enabled: !prefs.enabled });
  }

  return (
    <section
      aria-label="Study Notifications"
      className="mt-4 pt-4 border-t border-white/60 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[#2563EB]/12 text-[#2563EB] flex items-center justify-center shrink-0">
            {prefs.enabled ? (
              <Bell className="w-4 h-4" aria-hidden="true" />
            ) : (
              <BellOff className="w-4 h-4 text-[#182230]/50" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#182230]">Study Notifications</h3>
            <p className="text-xs text-[#182230]/65">
              {isNativeAndroid
                ? 'Lesson completions and background Android reminders'
                : 'Lesson completions and reminders when you return'}
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={prefs.enabled}
          aria-label="Toggle study notifications"
          onClick={handleMasterToggle}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
            prefs.enabled ? 'bg-[#2563EB]' : 'bg-[#182230]/20'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
              prefs.enabled ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {prefs.enabled && (
        <div className="space-y-3">
          <div className="glass-card rounded-2xl p-3 space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" aria-hidden="true" />
                <span className="text-xs font-semibold text-[#182230]">
                  Lesson, chapter &amp; course completions
                </span>
              </div>
              <input
                type="checkbox"
                checked={prefs.lessonCompleteEnabled}
                onChange={(e) =>
                  onChangePrefs({ ...prefs, lessonCompleteEnabled: e.target.checked })
                }
                className="h-4 w-4 accent-[#2563EB] cursor-pointer"
              />
            </label>

            <div className="h-px bg-[#182230]/8" />

            <div className="space-y-2">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-center gap-2 min-w-0">
                  <Clock className="w-4 h-4 text-[#2563EB] shrink-0" aria-hidden="true" />
                  <span className="text-xs font-semibold text-[#182230]">
                    Inactivity reminder when away
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={prefs.inactivityReminderEnabled}
                  onChange={(e) =>
                    onChangePrefs({ ...prefs, inactivityReminderEnabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#2563EB] cursor-pointer"
                />
              </label>

              {prefs.inactivityReminderEnabled && (
                <div className="flex items-center justify-between gap-2 pl-6">
                  <span className="text-[11px] font-medium text-[#182230]/65">
                    Remind me after
                  </span>
                  <select
                    aria-label="Inactivity reminder delay"
                    value={prefs.inactivityHours}
                    onChange={(e) =>
                      onChangePrefs({
                        ...prefs,
                        inactivityHours: Number(e.target.value) as InactivityHoursOption,
                      })
                    }
                    className="text-xs font-semibold text-[#182230] bg-white/75 border border-white/80 rounded-lg px-2.5 py-1.5 shadow-sm focus:outline-none focus:ring-2 focus:ring-[#2563EB]/30 cursor-pointer"
                  >
                    {INACTIVITY_HOUR_OPTIONS.map((hours) => (
                      <option key={hours} value={hours}>
                        {formatInactivityLabel(hours)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {permissionState !== 'granted' && permissionState !== 'unsupported' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleEnablePermission()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#2563EB] text-white text-xs font-semibold hover:bg-[#1D4ED8] transition-colors disabled:opacity-60 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                Allow System Alerts
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSendTest()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/75 hover:bg-white text-[#182230] border border-white/80 text-xs font-semibold shadow-sm transition-colors disabled:opacity-60 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              Send Test
            </button>

            <span className="text-[11px] font-medium text-[#182230]/60 ml-auto">
              {permissionState === 'granted'
                ? 'System alerts active'
                : permissionState === 'denied'
                  ? 'System alerts blocked'
                  : permissionState === 'unsupported'
                    ? 'In-app alerts active'
                    : 'Permission not requested'}
            </span>
          </div>

          {feedback && (
            <p
              role="status"
              className={`text-xs rounded-xl px-3 py-2 ${
                feedback.kind === 'ok'
                  ? 'bg-[#059669]/10 text-[#065F46]'
                  : 'bg-[#2563EB]/10 text-[#1E3A8A]'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
