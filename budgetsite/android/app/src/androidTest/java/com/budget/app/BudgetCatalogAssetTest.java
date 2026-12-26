package com.budget.app;

import static org.junit.Assert.*;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Read-only check of the packaged catalog. Does not download or load a model. */
@RunWith(AndroidJUnit4.class)
public class BudgetCatalogAssetTest {
    @Test public void bundledCatalogIsPinnedAndIncludesSeparateModels() throws Exception {
        try (InputStream in = InstrumentationRegistry.getInstrumentation().getTargetContext()
                .getAssets().open("budget-model-catalog.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int n;
            while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
            JSONObject catalog = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            assertEquals(1, catalog.getInt("schemaVersion"));
            JSONArray models = catalog.getJSONArray("models");
            HashSet<String> ids = new HashSet<>();
            for (int i = 0; i < models.length(); i++) {
                JSONObject model = models.getJSONObject(i);
                assertTrue(ids.add(model.getString("id")));
                assertTrue(model.getString("revision").matches("[a-f0-9]{40}"));
                JSONArray files = model.getJSONArray("files");
                assertTrue(files.length() > 0);
                for (int j = 0; j < files.length(); j++) {
                    JSONObject file = files.getJSONObject(j);
                    assertTrue(file.getLong("size") > 0);
                    assertTrue(file.getString("sha256").matches("[a-f0-9]{64}"));
                }
            }
            assertTrue(ids.contains("gemma4-e2b"));
            assertTrue(ids.contains("gemma4-e4b"));
            assertTrue(ids.contains("qwen35-9b"));
            assertTrue(ids.contains("gemma4-12b"));
            assertTrue(ids.contains("gemma4-12b-gguf"));
        }
    }
}
