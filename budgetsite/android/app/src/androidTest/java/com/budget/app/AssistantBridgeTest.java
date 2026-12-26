package com.budget.app;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.assertNotNull;

@RunWith(AndroidJUnit4.class)
public class AssistantBridgeTest {
    @Test public void registersAssistantPluginsOnActualBridge() {
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            activity.onActivity(main -> {
                assertNotNull(main.getBridge());
                assertNotNull(main.getBridge().getPlugin("BudgetLocalModel"));
                assertNotNull(main.getBridge().getPlugin("BudgetLocalVoice"));
                assertNotNull(main.getBridge().getPlugin("BudgetImage"));
                assertNotNull(main.getBridge().getPlugin("BudgetScheduledInsights"));
            });
        }
    }
}
