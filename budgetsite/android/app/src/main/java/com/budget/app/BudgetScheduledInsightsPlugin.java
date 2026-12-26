package com.budget.app;

import android.Manifest;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONObject;

@CapacitorPlugin(name = "BudgetScheduledInsights", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class BudgetScheduledInsightsPlugin extends Plugin {
    static final int JOB_ID = 736201;

    @PluginMethod public void configure(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        if (!enabled) {
            scheduler().cancel(JOB_ID);
            InsightSnapshot.clear(getContext());
            call.resolve();
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "permissionResult");
            return;
        }
        enable(call);
    }
    @PermissionCallback private void permissionResult(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            call.reject("Permissão de notificações negada.", "NOTIFICATIONS_DENIED");
            return;
        }
        enable(call);
    }
    private JobScheduler scheduler() { return getContext().getSystemService(JobScheduler.class); }
    private void enable(PluginCall call) {
        String summary = call.getString("summary");
        String owner = call.getString("ownerId");
        if (owner == null || !owner.matches("[0-9]{1,20}")) { call.reject("Sessão inválida."); return; }
        if (summary != null && summary.length() > 2000) { call.reject("Resumo muito longo."); return; }
        try {
            String previous = InsightSnapshot.read(getContext());
            if (!previous.isEmpty() && !owner.equals(new JSONObject(previous).optString("owner"))) InsightSnapshot.clear(getContext());
            if (summary != null && !summary.trim().isEmpty()) {
                JSONObject value = new JSONObject();
                value.put("owner", owner);
                value.put("summary", summary);
                InsightSnapshot.save(getContext(), value.toString(), System.currentTimeMillis());
            }
            JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(getContext(), BudgetInsightsJob.class))
                .setPeriodic(24L * 60 * 60 * 1000).setPersisted(true).build();
            boolean scheduled = false;
            for (JobInfo pending : scheduler().getAllPendingJobs()) if (pending.getId() == JOB_ID) scheduled = true;
            if (!scheduled && scheduler().schedule(job) != JobScheduler.RESULT_SUCCESS) throw new IllegalStateException();
            InsightSnapshot.prefs(getContext()).edit().putBoolean("enabled", true).apply();
            call.resolve();
        } catch (Exception e) { call.reject("Não foi possível agendar os resumos locais."); }
    }
    @PluginMethod public void getSummary(PluginCall call) {
        try {
            String owner = call.getString("ownerId");
            if (owner == null || !owner.matches("[0-9]{1,20}")) { call.reject("Sessão inválida."); return; }
            long at = InsightSnapshot.prefs(getContext()).getLong("updated", 0);
            SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            JSObject result = new JSObject();
            String raw = InsightSnapshot.read(getContext());
            JSONObject value = raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
            boolean matches = owner.equals(value.optString("owner"));
            result.put("summary", matches ? value.optString("summary") : "");
            result.put("updatedAt", !matches || at == 0 ? "" : format.format(new Date(at)));
            call.resolve(result);
        } catch (Exception e) { call.reject("Resumo local indisponível."); }
    }
    @PluginMethod public void consumeOpen(PluginCall call) {
        boolean open = getActivity().getIntent() != null && getActivity().getIntent().getBooleanExtra("budget_ai_summary", false);
        if (open) getActivity().getIntent().removeExtra("budget_ai_summary");
        JSObject result = new JSObject();
        result.put("open", open);
        call.resolve(result);
    }
}
