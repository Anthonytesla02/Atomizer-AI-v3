import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  buildInactivityReminderMessage,
  buildLessonCompletionNotification,
  type CompletionKind,
  DEFAULT_NOTIFICATION_PREFS,
  type NotificationPayload,
  type NotificationPreferences,
  sanitizeNotificationPrefs,
  shouldSendWebInactivityReminder,
} from '../utils/notificationLogic';

export type NotificationPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

interface StudyNotificationsNativePlugin {
  getPermissionStatus(): Promise<{ granted: boolean; state: 'granted' | 'denied' | 'prompt' }>;
  requestPermission(): Promise<{ granted: boolean; state: 'granted' | 'denied' | 'prompt' }>;
  showLessonComplete(options: { title: string; body: string; id?: number }): Promise<{ shown: boolean }>;
  scheduleInactivityReminder(options: {
    delayHours: number;
    title: string;
    body: string;
  }): Promise<{ scheduled: boolean; triggerAtMs: number }>;
  cancelInactivityReminder(): Promise<{ cancelled: boolean }>;
}

const StudyNotifications = registerPlugin<StudyNotificationsNativePlugin>('StudyNotifications');

const PREFS_KEY_PREFIX = 'atomize:notif-prefs:v1:';
const LAST_ACTIVE_KEY_PREFIX = 'atomize:notif-last-active:v1:';
const LAST_REMINDER_KEY_PREFIX = 'atomize:notif-last-reminder:v1:';

function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

function hashStringToPositiveInt(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 1_000_000 + 1000;
}

export function loadNotificationPrefs(scopeId: string): NotificationPreferences {
  try {
    const raw = window.localStorage.getItem(`${PREFS_KEY_PREFIX}${scopeId}`);
    if (!raw) return { ...DEFAULT_NOTIFICATION_PREFS };
    return sanitizeNotificationPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
}

export function saveNotificationPrefs(
  scopeId: string,
  prefs: NotificationPreferences
): NotificationPreferences {
  const sanitized = {
    ...sanitizeNotificationPrefs(prefs),
    lastUpdatedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(`${PREFS_KEY_PREFIX}${scopeId}`, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }
  return sanitized;
}

export function recordNotificationActivity(scopeId: string, timestampMs = Date.now()): void {
  try {
    window.localStorage.setItem(`${LAST_ACTIVE_KEY_PREFIX}${scopeId}`, String(timestampMs));
  } catch {
    // Ignore storage errors
  }
}

function readStoredTimestamp(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export async function getNotificationPermissionState(): Promise<NotificationPermissionState> {
  if (isNativeAndroid()) {
    try {
      const res = await StudyNotifications.getPermissionStatus();
      return res.granted ? 'granted' : res.state;
    } catch {
      return 'unsupported';
    }
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return 'prompt';
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (isNativeAndroid()) {
    try {
      const res = await StudyNotifications.requestPermission();
      return res.granted ? 'granted' : res.state;
    } catch {
      return 'unsupported';
    }
  }
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const res = await Notification.requestPermission();
    if (res === 'granted') return 'granted';
    if (res === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'unsupported';
  }
}

async function dispatchSystemNotification(payload: NotificationPayload): Promise<boolean> {
  if (isNativeAndroid()) {
    try {
      const res = await StudyNotifications.showLessonComplete({
        title: payload.title,
        body: payload.body,
        id: hashStringToPositiveInt(payload.id),
      });
      return Boolean(res?.shown);
    } catch {
      return false;
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(payload.title, {
        body: payload.body,
        tag: payload.tag,
        icon: '/favicon.ico',
      });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export async function notifyLessonCompletion(params: {
  prefs: NotificationPreferences;
  kind: CompletionKind;
  courseTitle: string;
  lessonTitle: string;
  moduleTitle?: string;
  chapterTitle?: string;
  scorePct?: number;
  onInAppToast?: (payload: NotificationPayload) => void;
}): Promise<{ payload: NotificationPayload | null; systemShown: boolean }> {
  if (!params.prefs.enabled || !params.prefs.lessonCompleteEnabled) {
    return { payload: null, systemShown: false };
  }

  const payload = buildLessonCompletionNotification({
    kind: params.kind,
    courseTitle: params.courseTitle,
    lessonTitle: params.lessonTitle,
    moduleTitle: params.moduleTitle,
    chapterTitle: params.chapterTitle,
    scorePct: params.scorePct,
  });

  params.onInAppToast?.(payload);
  const systemShown = await dispatchSystemNotification(payload);
  return { payload, systemShown };
}

export async function cancelInactivityReminder(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await StudyNotifications.cancelInactivityReminder();
  } catch {
    // Ignore on older APKs without the plugin injected yet
  }
}

export async function refreshInactivityReminder(params: {
  scopeId: string;
  prefs: NotificationPreferences;
  courseTitle?: string;
  nextLessonTitle?: string;
}): Promise<void> {
  if (!isNativeAndroid()) return;
  if (!params.prefs.enabled || !params.prefs.inactivityReminderEnabled) {
    await cancelInactivityReminder();
    return;
  }

  const payload = buildInactivityReminderMessage({
    inactivityHours: params.prefs.inactivityHours,
    courseTitle: params.courseTitle,
    nextLessonTitle: params.nextLessonTitle,
  });

  try {
    await StudyNotifications.scheduleInactivityReminder({
      delayHours: params.prefs.inactivityHours,
      title: payload.title,
      body: payload.body,
    });
  } catch {
    // Ignore on older APKs without the plugin injected yet
  }
}

export async function checkWebInactivityReminder(params: {
  scopeId: string;
  prefs: NotificationPreferences;
  courseTitle?: string;
  nextLessonTitle?: string;
  onInAppToast?: (payload: NotificationPayload) => void;
}): Promise<boolean> {
  if (isNativeAndroid()) return false;
  const nowMs = Date.now();
  const lastActiveAtMs = readStoredTimestamp(`${LAST_ACTIVE_KEY_PREFIX}${params.scopeId}`);
  const lastReminderSentAtMs = readStoredTimestamp(`${LAST_REMINDER_KEY_PREFIX}${params.scopeId}`);

  if (
    !shouldSendWebInactivityReminder({
      prefs: params.prefs,
      lastActiveAtMs,
      lastReminderSentAtMs,
      nowMs,
    })
  ) {
    return false;
  }

  const payload = buildInactivityReminderMessage({
    inactivityHours: params.prefs.inactivityHours,
    courseTitle: params.courseTitle,
    nextLessonTitle: params.nextLessonTitle,
  });

  try {
    window.localStorage.setItem(`${LAST_REMINDER_KEY_PREFIX}${params.scopeId}`, String(nowMs));
  } catch {
    // Ignore storage errors
  }

  params.onInAppToast?.(payload);
  await dispatchSystemNotification(payload);
  return true;
}

export async function sendTestNotification(params: {
  courseTitle?: string;
  nextLessonTitle?: string;
  onInAppToast?: (payload: NotificationPayload) => void;
}): Promise<{ systemShown: boolean; payload: NotificationPayload }> {
  const payload: NotificationPayload = {
    id: `test-${Date.now()}`,
    kind: 'test',
    title: 'Atomize notifications are on',
    body: params.nextLessonTitle
      ? `You'll get alerts for completions and reminders for "${params.nextLessonTitle}".`
      : `You'll get alerts when you complete lessons and reminders when you're away.`,
    tag: 'atomize-test-notification',
  };

  params.onInAppToast?.(payload);
  const systemShown = await dispatchSystemNotification(payload);
  return { systemShown, payload };
}

export function isNativeNotificationPlatform(): boolean {
  return isNativeAndroid();
}
