package com.budget.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import java.util.TimeZone;

public class BudgetInsightsJob extends JobService {
    private static final String CHANNEL = "budget_ai_summaries";
    @Override public boolean onStartJob(JobParameters params) {
        SharedPreferences prefs = InsightSnapshot.prefs(this);
        if (!prefs.getBoolean("enabled", false)) return false;
        long updated = prefs.getLong("updated", 0);
        long now = System.currentTimeMillis();
        if (!InsightPeriods.fresh(now, updated, 35)) return false;
        try {
            if (InsightSnapshot.read(this).isEmpty()) return false;
            InsightPeriods periods = new InsightPeriods(now, TimeZone.getDefault());
            String week = periods.week;
            String month = periods.month;
            SharedPreferences.Editor editor = prefs.edit();
            if (!week.equals(prefs.getString("week", "")) && InsightPeriods.fresh(now, updated, 8)) {
                if (notifySummary(736202, "Resumo semanal disponível")) editor.putString("week", week);
            }
            if (!month.equals(prefs.getString("month", ""))) {
                if (notifySummary(736203, "Resumo mensal disponível")) editor.putString("month", month);
            }
            editor.apply();
        } catch (Exception ignored) { /* A locked or unavailable key leaves the next run eligible. */ }
        return false;
    }
    private boolean notifySummary(int id, String title) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || (Build.VERSION.SDK_INT >= 24 && !manager.areNotificationsEnabled())) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Resumos Budget AI", NotificationManager.IMPORTANCE_DEFAULT));
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("budget_ai_summary", true);
        PendingIntent intent = PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification notification = builder.setSmallIcon(getApplicationInfo().icon)
            .setContentTitle(title).setContentText("Abra o Budget AI para consultar o resumo local.")
            .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setContentIntent(intent).build();
        manager.notify(id, notification);
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) { return true; }
}
