package com.atomize.studyapp.notifications;

import android.Manifest;
import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Capacitor bridge for Atomize lesson-completion notifications and inactivity reminders.
 */
@CapacitorPlugin(
    name = "StudyNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class StudyNotificationsPlugin extends Plugin {
    @Override
    public void load() {
        super.load();
        StudyNotificationHelper.ensureChannels(getContext());
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        JSObject result = buildPermissionResult(getContext());
        call.resolve(result);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (getPermissionState("notifications") == PermissionState.GRANTED) {
                call.resolve(buildPermissionResult(getContext()));
                return;
            }
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
            return;
        }
        call.resolve(buildPermissionResult(getContext()));
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        call.resolve(buildPermissionResult(getContext()));
    }

    @PluginMethod
    public void showLessonComplete(PluginCall call) {
        String title = call.getString("title", "Lesson complete!");
        String body = call.getString("body", "Great job completing your lesson.");
        int id = call.getInt("id", (int) (System.currentTimeMillis() & 0x7fffffff));
        boolean shown = StudyNotificationHelper.showNotification(
            getContext(),
            StudyNotificationHelper.CHANNEL_LESSON_COMPLETE,
            id,
            title,
            body
        );
        JSObject result = new JSObject();
        result.put("shown", shown);
        call.resolve(result);
    }

    @PluginMethod
    public void scheduleInactivityReminder(PluginCall call) {
        int delayHours = call.getInt("delayHours", 24);
        String title = call.getString("title", "Time for a quick study session");
        String body = call.getString("body", "Open Atomize to continue your lesson streak.");
        long triggerAtMs = StudyNotificationHelper.scheduleInactivityReminder(
            getContext(),
            delayHours,
            title,
            body
        );
        JSObject result = new JSObject();
        result.put("scheduled", true);
        result.put("triggerAtMs", triggerAtMs);
        call.resolve(result);
    }

    @PluginMethod
    public void cancelInactivityReminder(PluginCall call) {
        StudyNotificationHelper.cancelInactivityReminder(getContext());
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    private JSObject buildPermissionResult(Context context) {
        boolean granted = StudyNotificationHelper.canPostNotifications(context);
        String state;
        if (granted) {
            state = "granted";
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PermissionState ps = getPermissionState("notifications");
            state = ps == PermissionState.DENIED ? "denied" : "prompt";
        } else {
            state = "denied";
        }
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", state);
        return res;
    }
}
