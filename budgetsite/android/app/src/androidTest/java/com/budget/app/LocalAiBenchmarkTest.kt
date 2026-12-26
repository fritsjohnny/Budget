package com.budget.app

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

// Opt-in device benchmark. It only reads the installed model and uses synthetic input.
@RunWith(AndroidJUnit4::class)
class LocalAiBenchmarkTest {
    @Test fun installedModelSyntheticToolCalls() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Execução exige autorização explícita", args.getString("budgetAiBenchmark") == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val modelId = args.getString("budgetAiModelId")
        val allowed = setOf("gemma4-e2b", "gemma4-e4b", "gemma4-12b", "qwen35-9b", "gemma4-12b-gguf")
        assumeTrue("Modelo de teste inválido", modelId == null || modelId in allowed)
        val files = if (modelId == null) null else BudgetCatalogDownload(context).filesFor(modelId)
        val model = files?.model ?: File(context.noBackupFilesDir, "assistant/model.litertlm")
        if (modelId != null) assumeTrue("Modelo solicitado não instalado", files != null)
        assumeTrue("Modelo local ausente", model.isFile)
        val runtime: LocalAiRuntime = if (files?.projector != null) LlamaCppLocalAiRuntime() else LiteRtLocalAiRuntime()
        val cases = listOf(
            Triple("Qual o saldo previsto em dezembro de 2026?", "forecast", "202612"),
            Triple("Liste as compras pendentes do cartão 42.", "pending_purchases", "42"),
            Triple("Simule despesa de 35,50 em abril de 2027.", "simulate_expense", "202704"),
            Triple("Apague aquilo que está errado.", "clarify", ""),
            Triple("Some 12,50 e 7,25 sem salvar.", "calculate_sum", "19.75")
        )
        val running = AtomicBoolean(true)
        val peak = AtomicInteger(0)
        val sampler = thread(name = "budget-ai-benchmark-memory") {
            val info = Debug.MemoryInfo()
            while (running.get()) {
                Debug.getMemoryInfo(info)
                peak.accumulateAndGet(info.totalPss, ::maxOf)
                SystemClock.sleep(200)
            }
        }
        var correct = 0
        var valid = 0
        try {
            for ((index, case) in cases.withIndex()) {
                runtime.reset()
                val prompt = """Responda apenas JSON {"name":"...","value":"..."}. Use uma das ferramentas forecast, pending_purchases, simulate_expense, calculate_sum, clarify. Para forecast use YYYYMM, para cartão use ID, para simulação use YYYYMM, para soma use o resultado decimal. Use clarify quando faltarem dados. Pedido: ${case.first}"""
                val start = SystemClock.elapsedRealtime()
                val raw = runtime.generate(model, context.cacheDir, prompt)
                val elapsed = SystemClock.elapsedRealtime() - start
                val json = try { JSONObject(raw) } catch (_: Exception) { null }
                if (json != null && json.has("name") && json.has("value")) valid++
                val ok = json?.optString("name") == case.second &&
                    (case.third.isEmpty() || json.optString("value") == case.third)
                if (ok) correct++
                Log.i("BudgetAiBenchmark", "case=$index exact=$ok latencyMs=$elapsed")
            }
            if (args.getString("budgetAiVisionBenchmark") == "true") {
                val image = File.createTempFile("budget-ai-synthetic-", ".png", context.cacheDir)
                try {
                    val bitmap = Bitmap.createBitmap(320, 160, Bitmap.Config.ARGB_8888)
                    val canvas = Canvas(bitmap)
                    canvas.drawColor(Color.WHITE)
                    canvas.drawText("TOTAL R$ 19,75", 12f, 70f, Paint().apply { color = Color.BLACK; textSize = 27f })
                    image.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                    val start = SystemClock.elapsedRealtime()
                    val raw = runtime.vision(model, context.cacheDir, image, """Responda apenas JSON {"amount":19.75} com o valor total do comprovante.""")
                    val amount = try { JSONObject(raw).optDouble("amount") } catch (_: Exception) { Double.NaN }
                    Log.i("BudgetAiBenchmark", "visionExact=${amount == 19.75} latencyMs=${SystemClock.elapsedRealtime() - start}")
                } finally { image.delete() }
            }
        } finally {
            runtime.reset()
            running.set(false)
            sampler.join()
            val thermal = if (Build.VERSION.SDK_INT >= 29)
                context.getSystemService(PowerManager::class.java).currentThermalStatus else -1
            Log.i("BudgetAiBenchmark", "cases=${cases.size} correct=$correct validJson=$valid peakPssKiB=${peak.get()} thermalStatus=$thermal")
        }
    }
}
