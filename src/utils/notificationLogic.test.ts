import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInactivityReminderMessage,
  buildLessonCompletionNotification,
  DEFAULT_NOTIFICATION_PREFS,
  formatInactivityLabel,
  normalizeInactivityHours,
  sanitizeNotificationPrefs,
  shouldSendWebInactivityReminder,
} from './notificationLogic.ts';

test('sanitizeNotificationPrefs returns defaults for invalid input', () => {
  assert.deepEqual(sanitizeNotificationPrefs(null), DEFAULT_NOTIFICATION_PREFS);
  assert.deepEqual(sanitizeNotificationPrefs('bad'), DEFAULT_NOTIFICATION_PREFS);
});

test('sanitizeNotificationPrefs preserves booleans and clamps hours to allowed options', () => {
  const result = sanitizeNotificationPrefs({
    enabled: false,
    lessonCompleteEnabled: true,
    inactivityReminderEnabled: false,
    inactivityHours: 14,
  });
  assert.equal(result.enabled, false);
  assert.equal(result.lessonCompleteEnabled, true);
  assert.equal(result.inactivityReminderEnabled, false);
  assert.equal(result.inactivityHours, 12);
});

test('normalizeInactivityHours snaps to nearest option', () => {
  assert.equal(normalizeInactivityHours(1), 6);
  assert.equal(normalizeInactivityHours(18), 18);
  assert.equal(normalizeInactivityHours(999), 48);
  assert.equal(normalizeInactivityHours(NaN), 24);
});

test('buildLessonCompletionNotification formats module, lesson, chapter, and course messages', () => {
  const mod = buildLessonCompletionNotification({
    kind: 'module',
    courseTitle: 'Chemistry 2e',
    lessonTitle: '1.1 Chemistry in Context',
    moduleTitle: 'The Scientific Method',
    scorePct: 88,
  });
  assert.equal(mod.title, 'Module passed (88%)');
  assert.match(mod.body, /The Scientific Method/);

  const lesson = buildLessonCompletionNotification({
    kind: 'lesson',
    courseTitle: 'Chemistry 2e',
    lessonTitle: '1.2 Phases and Classification of Matter',
    scorePct: 92.6,
  });
  assert.equal(lesson.title, 'Lesson complete! (93%)');
  assert.match(lesson.body, /1\.2 Phases and Classification of Matter/);

  const chapter = buildLessonCompletionNotification({
    kind: 'chapter',
    courseTitle: 'College Physics 2e',
    lessonTitle: '2.8 Graphical Analysis',
    chapterTitle: 'Chapter 2: Kinematics',
    scorePct: 85,
  });
  assert.equal(chapter.title, 'Chapter complete! (85%)');
  assert.match(chapter.body, /Chapter 2: Kinematics/);

  const course = buildLessonCompletionNotification({
    kind: 'course',
    courseTitle: 'Chemistry 2e',
    lessonTitle: 'Final Lesson',
  });
  assert.equal(course.title, 'Course completed!');
  assert.match(course.body, /Chemistry 2e/);
});

test('buildInactivityReminderMessage formats hour/day window and next lesson context', () => {
  const msg24 = buildInactivityReminderMessage({
    inactivityHours: 24,
    courseTitle: 'Chemistry 2e',
    nextLessonTitle: '1.3 Physical and Chemical Properties',
  });
  assert.match(msg24.body, /1 day/);
  assert.match(msg24.body, /1\.3 Physical and Chemical Properties/);

  const msg6 = buildInactivityReminderMessage({
    inactivityHours: 6,
  });
  assert.match(msg6.body, /6 hours/);
  assert.equal(formatInactivityLabel(48), '48h (2 days)');
});

test('shouldSendWebInactivityReminder respects toggles, threshold, and deduping', () => {
  const hourMs = 60 * 60 * 1000;
  const now = 1_700_000_000_000;
  const basePrefs = { ...DEFAULT_NOTIFICATION_PREFS, inactivityHours: 12 as const };

  assert.equal(
    shouldSendWebInactivityReminder({
      prefs: { ...basePrefs, enabled: false },
      lastActiveAtMs: now - 20 * hourMs,
      lastReminderSentAtMs: null,
      nowMs: now,
    }),
    false
  );

  assert.equal(
    shouldSendWebInactivityReminder({
      prefs: basePrefs,
      lastActiveAtMs: now - 11 * hourMs,
      lastReminderSentAtMs: null,
      nowMs: now,
    }),
    false
  );

  assert.equal(
    shouldSendWebInactivityReminder({
      prefs: basePrefs,
      lastActiveAtMs: now - 13 * hourMs,
      lastReminderSentAtMs: null,
      nowMs: now,
    }),
    true
  );

  assert.equal(
    shouldSendWebInactivityReminder({
      prefs: basePrefs,
      lastActiveAtMs: now - 13 * hourMs,
      lastReminderSentAtMs: now - 1 * hourMs,
      nowMs: now,
    }),
    false
  );
});
