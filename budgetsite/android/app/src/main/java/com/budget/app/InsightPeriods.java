package com.budget.app;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

final class InsightPeriods {
    static final long DAY = 24L * 60 * 60 * 1000;
    final String week;
    final String month;
    InsightPeriods(long now, TimeZone zone) {
        Calendar monday = Calendar.getInstance(zone, Locale.US);
        monday.setTimeInMillis(now);
        int days = (monday.get(Calendar.DAY_OF_WEEK) + 5) % 7;
        monday.add(Calendar.DAY_OF_MONTH, -days);
        SimpleDateFormat dayFormat = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        SimpleDateFormat monthFormat = new SimpleDateFormat("yyyy-MM", Locale.US);
        dayFormat.setTimeZone(zone);
        monthFormat.setTimeZone(zone);
        week = dayFormat.format(monday.getTime());
        month = monthFormat.format(new Date(now));
    }
    static boolean fresh(long now, long updated, int days) {
        return updated > 0 && now >= updated && now - updated <= days * DAY;
    }
}
