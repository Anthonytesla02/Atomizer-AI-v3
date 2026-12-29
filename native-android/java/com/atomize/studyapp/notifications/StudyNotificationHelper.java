package com.atomize.studyapp.notifications;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;
import com.atomize.studyapp.MainActivity;

/**
 * Shared helper for Atomize lesson-completion notifications and inactivity reminders.
 * Uses standard Android NotificationChannel + AlarmManager.setAndAllowWhileIdle
 * (works on Android 12-15 without requiring exact alarm permission).
 */
public final class StudyNotificationHelper {
    private static final String TAG = "AtomizeNotifications";
    public static final String PREFS_NAME = "atomize_study_notifications";

    public static final String CHANNEL_LESSON_COMPLETE = "atomize_lesson_complete";
    public static final String CHANNEL_REMINDERS = "atomize_study_reminders";

    private static final String KEY_REMINDER_ENABLED = "reminder_enabled";
    private static final String KEY_REMINDER_HOURS = "reminder_delay_hours";
    private static final String KEY_REMINDER_TRIGGER_AT = "reminder_trigger_at_ms";
    private static final String KEY_REMINDER_TITLE = "reminder_title";
    private static final String KEY_REMINDER_BODY = "reminder_body";

    public static final String EXTRA_REMINDER_TITLE = "extra_reminder_title";
    public static final String EXTRA_REMINDER_BODY = "extra_reminder_body";

    private static final int REMINDER_ALARM_REQUEST_CODE = 4201;
    public static final int REMINDER_NOTIFICATION_ID = 4202;

    private StudyNotificationHelper() {}

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel lessonChannel = new NotificationChannel(
            CHANNEL_LESSON_COMPLETE,
            "Lesson Completions",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        lessonChannel.setDescription("Alerts when you pass a module, lesson, chapter, or course.");
        nm.createNotificationChannel(lessonChannel);

        NotificationChannel reminderChannel = new NotificationChannel(
            CHANNEL_REMINDERS,
            "Study Reminders",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        reminderChannel.setDescription("Reminders when you haven't opened Atomize for a while.");
        nm.createNotificationChannel(reminderChannel);
    }

    public static boolean canPostNotifications(Context context) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !nm.areNotificationsEnabled()) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    public static boolean showNotification(
        Context context,
        String channelId,
        int notificationId,
        String title,
        String body
    ) {
        if (!canPostNotifications(context)) {
            return false;
        }
        ensureChannels(context);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(
            context,
            notificationId,
            launchIntent,
            piFlags
        );

        int iconRes = context.getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_dialog_info;
        }

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, channelId)
            : new Notification.Builder(context);

        builder
            .setSmallIcon(iconRes)
            .setContentTitle(title != null && !title.isEmpty() ? title : "Atomize")
            .setContentText(body != null ? body : "")
            .setStyle(new Notification.BigTextStyle().bigText(body != null ? body : ""))
            .setAutoCancel(true)
            .setContentIntent(contentIntent);

        try {
            nm.notify(notificationId, builder.build());
            return true;
        } catch (SecurityException e) {
            Log.w(TAG, "Notification permission missing when trying to notify", e);
            return false;
        }
    }

    public static long scheduleInactivityReminder(
        Context context,
        int delayHours,
        String title,
        String body
    ) {
        int safeHours = Math.max(1, Math.min(168, delayHours));
        long triggerAtMs = System.currentTimeMillis() + (safeHours * 60L * 60L * 1000L);
        String safeTitle = (title != null && !title.trim().isEmpty())
            ? title.trim()
            : "Time for a quick study session";
        String safeBody = (body != null && !body.trim().isEmpty())
            ? body.trim()
            : "Open Atomize to continue your lesson streak.";

        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putBoolean(KEY_REMINDER_ENABLED, true)
            .putInt(KEY_REMINDER_HOURS, safeHours)
            .putLong(KEY_REMINDER_TRIGGER_AT, triggerAtMs)
            .putString(KEY_REMINDER_TITLE, safeTitle)
            .putString(KEY_REMINDER_BODY, safeBody)
            .apply();

        scheduleAlarmAt(context, triggerAtMs, safeTitle, safeBody);
        return triggerAtMs;
    }

    public static void cancelInactivityReminder(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            am.cancel(buildReminderPendingIntent(context, "", ""));
        }
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putBoolean(KEY_REMINDER_ENABLED, false)
            .remove(KEY_REMINDER_TRIGGER_AT)
            .apply();
    }

    public static void markReminderDelivered(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().remove(KEY_REMINDER_TRIGGER_AT).apply();
    }

    public static void rescheduleStoredReminder(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_REMINDER_ENABLED, false)) return;
        long triggerAtMs = prefs.getLong(KEY_REMINDER_TRIGGER_AT, 0L);
        if (triggerAtMs <= 0L) return;

        String title = prefs.getString(KEY_REMINDER_TITLE, "Time for a quick study session");
        String body = prefs.getString(KEY_REMINDER_BODY, "Open Atomize to continue your lesson streak.");
        long effectiveTrigger = Math.max(triggerAtMs, System.currentTimeMillis() + 60_000L);
        scheduleAlarmAt(context, effectiveTrigger, title, body);
    }

    private static void scheduleAlarmAt(
        Context context,
        long triggerAtMs,
        String title,
        String body
    ) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = buildReminderPendingIntent(context, title, body);
        am.cancel(pi);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
        } else {
            am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
        }
    }

    private static PendingIntent buildReminderPendingIntent(
        Context context,
        String title,
        String body
    ) {
        Intent intent = new Intent(context, StudyReminderReceiver.class);
        intent.putExtra(EXTRA_REMINDER_TITLE, title);
        intent.putExtra(EXTRA_REMINDER_BODY, body);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(
            context,
            REMINDER_ALARM_REQUEST_CODE,
            intent,
            flags
        );
    }
}
