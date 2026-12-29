package com.atomize.studyapp.notifications;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Receives scheduled AlarmManager inactivity reminders and posts the study notification.
 */
public class StudyReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String title = intent != null ? intent.getStringExtra(StudyNotificationHelper.EXTRA_REMINDER_TITLE) : null;
        String body = intent != null ? intent.getStringExtra(StudyNotificationHelper.EXTRA_REMINDER_BODY) : null;
        StudyNotificationHelper.showNotification(
            context,
            StudyNotificationHelper.CHANNEL_REMINDERS,
            StudyNotificationHelper.REMINDER_NOTIFICATION_ID,
            title != null && !title.isEmpty() ? title : "Time for a quick study session",
            body != null && !body.isEmpty() ? body : "Open Atomize to continue your lesson streak."
        );
        StudyNotificationHelper.markReminderDelivered(context);
    }
}
