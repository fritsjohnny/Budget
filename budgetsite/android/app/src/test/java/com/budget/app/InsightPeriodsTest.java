package com.budget.app;

import java.util.Calendar;
import java.util.TimeZone;
import org.junit.Test;
import static org.junit.Assert.*;

public class InsightPeriodsTest {
    @Test public void weekAndMonthUseLocalCalendarAcrossYear() {
        TimeZone zone = TimeZone.getTimeZone("UTC");
        Calendar date = Calendar.getInstance(zone);
        date.clear();
        date.set(2027, Calendar.JANUARY, 1, 12, 0);
        InsightPeriods periods = new InsightPeriods(date.getTimeInMillis(), zone);
        assertEquals("2026-12-28", periods.week);
        assertEquals("2027-01", periods.month);
    }
    @Test public void staleAndFutureSnapshotsAreRejected() {
        long now = 100 * InsightPeriods.DAY;
        assertTrue(InsightPeriods.fresh(now, now - 7 * InsightPeriods.DAY, 8));
        assertFalse(InsightPeriods.fresh(now, now - 9 * InsightPeriods.DAY, 8));
        assertFalse(InsightPeriods.fresh(now, now + 1, 8));
        assertFalse(InsightPeriods.fresh(now, 0, 8));
    }
}
