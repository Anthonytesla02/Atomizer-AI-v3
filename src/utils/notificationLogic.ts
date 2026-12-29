export const INACTIVITY_HOUR_OPTIONS = [6, 12, 18, 24, 48] as const;

export type InactivityHoursOption = (typeof INACTIVITY_HOUR_OPTIONS)[number];

export interface NotificationPreferences {
  enabled: boolean;
  lessonCompleteEnabled: boolean;
  inactivityReminderEnabled: boolean;
  inactivityHours: InactivityHoursOption;
  lastUpdatedAt?: string;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  enabled: true,
  lessonCompleteEnabled: true,
  inactivityReminderEnabled: true,
  inactivityHours: 24,
};

export function normalizeInactivityHours(value: unknown): InactivityHoursOption {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return DEFAULT_NOTIFICATION_PREFS.inactivityHours;
  }
  const exact = INACTIVITY_HOUR_OPTIONS.find((opt) => opt === numeric);
  if (exact) return exact;
  let closest: InactivityHoursOption = DEFAULT_NOTIFICATION_PREFS.inactivityHours;
  let smallestDiff = Math.abs(numeric - closest);
  for (const opt of INACTIVITY_HOUR_OPTIONS) {
    const diff = Math.abs(numeric - opt);
    if (diff < smallestDiff) {
      smallestDiff = diff;
      closest = opt;
    }
  }
  return closest;
}

export function sanitizeNotificationPrefs(raw: unknown): NotificationPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled:
      typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_NOTIFICATION_PREFS.enabled,
    lessonCompleteEnabled:
      typeof obj.lessonCompleteEnabled === 'boolean'
        ? obj.lessonCompleteEnabled
        : DEFAULT_NOTIFICATION_PREFS.lessonCompleteEnabled,
    inactivityReminderEnabled:
      typeof obj.inactivityReminderEnabled === 'boolean'
        ? obj.inactivityReminderEnabled
        : DEFAULT_NOTIFICATION_PREFS.inactivityReminderEnabled,
    inactivityHours: normalizeInactivityHours(obj.inactivityHours),
    lastUpdatedAt: typeof obj.lastUpdatedAt === 'string' ? obj.lastUpdatedAt : undefined,
  };
}

export type CompletionKind = 'module' | 'lesson' | 'chapter' | 'course';

export interface NotificationPayload {
  id: string;
  kind: CompletionKind | 'reminder' | 'test';
  title: string;
  body: string;
  tag: string;
}

function clampText(text: string | undefined, maxLen: number): string {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

export function buildLessonCompletionNotification(params: {
  kind: CompletionKind;
  courseTitle: string;
  lessonTitle: string;
  moduleTitle?: string;
  chapterTitle?: string;
  scorePct?: number;
}): NotificationPayload {
  const score =
    typeof params.scorePct === 'number' && Number.isFinite(params.scorePct)
      ? Math.round(Math.max(0, Math.min(100, params.scorePct)))
      : undefined;
  const scoreSuffix = typeof score === 'number' ? ` (${score}%)` : '';
  const course = clampText(params.courseTitle, 48) || 'your course';
  const lesson = clampText(params.lessonTitle, 60) || 'Lesson';

  if (params.kind === 'course') {
    return {
      id: `course-${Date.now()}`,
      kind: 'course',
      title: `Course completed!${scoreSuffix}`,
      body: `You mastered ${course}. Amazing consistency!`,
      tag: 'atomize-lesson-complete',
    };
  }

  if (params.kind === 'chapter') {
    const chapter = clampText(params.chapterTitle, 52) || 'Chapter';
    return {
      id: `chapter-${Date.now()}`,
      kind: 'chapter',
      title: `Chapter complete!${scoreSuffix}`,
      body: `Finished "${chapter}" in ${course}. Keep the momentum going.`,
      tag: 'atomize-lesson-complete',
    };
  }

  if (params.kind === 'module') {
    const mod = clampText(params.moduleTitle, 52) || 'Module';
    return {
      id: `module-${Date.now()}`,
      kind: 'module',
      title: `Module passed${scoreSuffix}`,
      body: `Completed "${mod}" in ${lesson}. Ready for the next section!`,
      tag: 'atomize-lesson-complete',
    };
  }

  return {
    id: `lesson-${Date.now()}`,
    kind: 'lesson',
    title: `Lesson complete!${scoreSuffix}`,
    body: `You passed "${lesson}" in ${course}.`,
    tag: 'atomize-lesson-complete',
  };
}

export function buildInactivityReminderMessage(params: {
  inactivityHours: number;
  courseTitle?: string;
  nextLessonTitle?: string;
}): NotificationPayload {
  const hours = normalizeInactivityHours(params.inactivityHours);
  const windowLabel = hours >= 24 && hours % 24 === 0
    ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}`
    : `${hours} hours`;
  const nextLesson = clampText(params.nextLessonTitle, 56);
  const course = clampText(params.courseTitle, 44);

  if (nextLesson && course) {
    return {
      id: 'atomize-inactivity-reminder',
      kind: 'reminder',
      title: `Time for a quick study session`,
      body: `It's been ${windowLabel}. Pick up "${nextLesson}" in ${course}.`,
      tag: 'atomize-inactivity-reminder',
    };
  }

  if (nextLesson) {
    return {
      id: 'atomize-inactivity-reminder',
      kind: 'reminder',
      title: `Time for a quick study session`,
      body: `It's been ${windowLabel}. Continue with "${nextLesson}".`,
      tag: 'atomize-inactivity-reminder',
    };
  }

  return {
    id: 'atomize-inactivity-reminder',
    kind: 'reminder',
    title: `Ready to keep your streak going?`,
    body: `It's been ${windowLabel} since your last Atomize session. A few minutes goes a long way.`,
    tag: 'atomize-inactivity-reminder',
  };
}

export function shouldSendWebInactivityReminder(params: {
  prefs: NotificationPreferences;
  lastActiveAtMs: number | null;
  lastReminderSentAtMs: number | null;
  nowMs: number;
}): boolean {
  if (!params.prefs.enabled || !params.prefs.inactivityReminderEnabled) {
    return false;
  }
  if (!params.lastActiveAtMs || !Number.isFinite(params.lastActiveAtMs)) {
    return false;
  }
  const thresholdMs = normalizeInactivityHours(params.prefs.inactivityHours) * 60 * 60 * 1000;
  if (params.nowMs - params.lastActiveAtMs < thresholdMs) {
    return false;
  }
  if (
    params.lastReminderSentAtMs &&
    Number.isFinite(params.lastReminderSentAtMs) &&
    params.lastReminderSentAtMs >= params.lastActiveAtMs
  ) {
    return false;
  }
  return true;
}

export function formatInactivityLabel(hours: number): string {
  const safe = normalizeInactivityHours(hours);
  if (safe === 24) return '24h (1 day)';
  if (safe === 48) return '48h (2 days)';
  return `${safe}h`;
}
