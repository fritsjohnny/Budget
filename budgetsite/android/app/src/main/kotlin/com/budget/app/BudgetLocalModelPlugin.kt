package com.budget.app

import android.app.Activity
import android.content.Intent
import android.os.Build
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject

@CapacitorPlugin(name = "BudgetLocalModel")
class BudgetLocalModelPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private val download by lazy { BudgetModelDownload(context) }
    private val statusWorker = Executors.newSingleThreadExecutor()
    private val catalog by lazy { BudgetCatalogDownload(context) }
    private val preferences by lazy { context.getSharedPreferences("budget_ai_models", 0) }
    private val modelKinds by lazy {
        val json = context.assets.open("budget-model-catalog.json").bufferedReader().use { JSONObject(it.readText()) }
        val models = json.getJSONArray("models")
        (0 until models.length()).associate {
            val item = models.getJSONObject(it)
            item.getString("id") to item.getString("runtime")
        }
    }
    private val ids get() = modelKinds.keys
    private var runtime: LocalAiRuntime? = null
    private var runtimeKind: String? = null
    private val legacyModel: File get() = File(context.noBackupFilesDir, "assistant/model.litertlm")
    private val importedModel: File get() = File(context.noBackupFilesDir, "assistant/imported.litertlm")
    private fun selectedId(): String? = preferences.getString("active", null)
    private fun disabled(): Boolean = preferences.getBoolean("disabled", false)
    private fun importedSelected(): Boolean = preferences.getBoolean("imported", false)
    private fun activeCatalogId(): String? = if (disabled() || importedSelected()) null else selectedId()
        ?: if (catalog.legacyIsCatalogModel("gemma4-e2b")) "gemma4-e2b" else null
    private fun selectedModel(): File {
        if (disabled()) throw ModelDownloadError("MODEL_UNAVAILABLE")
        if (importedSelected()) return importedModel
        val id = selectedId() ?: return legacyModel
        return catalog.filesFor(id)?.model ?: throw ModelDownloadError("MODEL_UNAVAILABLE")
    }
    private fun selectedRuntime(): LocalAiRuntime {
        if (disabled()) throw ModelDownloadError("MODEL_UNAVAILABLE")
        val kind = selectedId()?.let { modelKinds[it] } ?: "litert"
        require(kind == "litert" || kind == "llama")
        if (runtimeKind != kind) {
            closeRuntime()
            runtime = if (kind == "llama") LlamaCppLocalAiRuntime() else LiteRtLocalAiRuntime()
            runtimeKind = kind
        }
        return runtime!!
    }

    @PluginMethod
    fun status(call: PluginCall) {
        statusWorker.execute {
            try {
                val id = selectedId()
                val installed = if (disabled()) false else if (importedSelected()) importedModel.isFile && importedModel.length() > 0
                    else if (id == null) legacyModel.isFile && legacyModel.length() > 0
                    else catalog.status(id).installed
                val result = JSObject()
                result.put("installed", Build.VERSION.SDK_INT >= 24 && installed)
                result.put("supported", Build.VERSION.SDK_INT >= 24)
                result.put("downloading", download.running)
                result.put("downloadBytes", download.bytes)
                result.put("activeModelId", activeCatalogId())
                call.resolve(result)
            } catch (_: Exception) { call.reject("Estado do modelo indisponível.") }
        }
    }

    @PluginMethod
    fun catalogStatus(call: PluginCall) {
        statusWorker.execute {
            try {
                val models = com.getcapacitor.JSArray()
                for (id in ids) {
                    val s = catalog.status(id)
                    val item = JSObject()
                    item.put("id", s.id); item.put("installed", s.installed)
                    item.put("bytes", s.bytes); item.put("totalBytes", s.totalBytes)
                    item.put("downloading", s.downloading); item.put("phase", s.phase)
                    val storage = catalog.storageBytes(id)
                    item.put("storageBytes", storage.first); item.put("partialBytes", storage.second)
                    models.put(item)
                }
                val result = JSObject()
                result.put("models", models); result.put("activeModelId", activeCatalogId())
                call.resolve(result)
            } catch (_: Exception) { call.reject("Catálogo indisponível.") }
        }
    }

    @PluginMethod
    fun downloadCatalogModel(call: PluginCall) {
        val id = call.getString("id")
        if (Build.VERSION.SDK_INT < 24 || id == null || id !in ids || call.getBoolean("accepted", false) != true) {
            call.reject("Consentimento e modelo válido são necessários."); return
        }
        worker.execute {
            try {
                catalog.download(id)
                call.resolve()
            } catch (e: Exception) {
                val code = (e as? ModelDownloadError)?.code ?: "DOWNLOAD_FAILED"
                call.reject("Não foi possível baixar o modelo.", code)
            }
        }
    }

    @PluginMethod
    fun cancelCatalogDownload(call: PluginCall) {
        catalog.cancel()
        call.resolve()
    }

    @PluginMethod
    fun activateCatalogModel(call: PluginCall) {
        val id = call.getString("id")
        if (id == null || id !in ids) { call.reject("Modelo inválido."); return }
        worker.execute {
            try {
                if (catalog.filesFor(id) == null) throw ModelDownloadError("MODEL_UNAVAILABLE")
                closeRuntime()
                if (!preferences.edit().putString("active", id).remove("disabled").remove("imported").commit()) throw ModelDownloadError("ACTIVATION_FAILED")
                call.resolve()
            } catch (_: Exception) { call.reject("Modelo indisponível para ativação.", "ACTIVATION_FAILED") }
        }
    }

    @PluginMethod
    fun deactivateCatalogModel(call: PluginCall) {
        if (call.getBoolean("confirmed", false) != true) { call.reject("Confirmação necessária."); return }
        worker.execute {
            try {
                closeRuntime()
                check(preferences.edit().remove("active").remove("imported").putBoolean("disabled", true).commit())
                call.resolve()
            } catch (_: Exception) { call.reject("Não foi possível desativar o modelo.") }
        }
    }

    @PluginMethod
    fun deleteCatalogModel(call: PluginCall) {
        val id = call.getString("id")
        if (call.getBoolean("confirmed", false) != true || id == null || id !in ids) {
            call.reject("Confirmação e modelo válido são necessários."); return
        }
        worker.execute {
            try {
                if (activeCatalogId() == id) { call.reject("Desative ou troque o modelo antes de excluir.", "MODEL_ACTIVE"); return@execute }
                catalog.delete(id)
                call.resolve()
            } catch (_: Exception) { call.reject("Não foi possível excluir os arquivos do modelo.", "STORAGE_ERROR") }
        }
    }

    @PluginMethod
    fun downloadModel(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 24 || call.getBoolean("accepted", false) != true) {
            call.reject("Consentimento necessário.")
            return
        }
        worker.execute {
            try {
                closeRuntime()
                download.run(legacyModel)
                preferences.edit().remove("active").remove("disabled").remove("imported").commit()
                call.resolve()
            } catch (e: Exception) {
                val code = (e as? ModelDownloadError)?.code ?: when (e) {
                    is java.net.SocketTimeoutException -> "NETWORK_TIMEOUT"
                    is java.io.IOException -> "NETWORK_IO"
                    else -> "DOWNLOAD_FAILED"
                }
                call.reject("Não foi possível baixar o modelo.", code)
            }
        }
    }

    @PluginMethod
    fun cancelDownload(call: PluginCall) {
        download.cancelled = true
        call.resolve()
    }

    @PluginMethod
    fun selectModel(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 24) { call.reject("Android 7 ou posterior necessário."); return }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        startActivityForResult(call, intent, "modelSelected")
    }

    @ActivityCallback
    private fun modelSelected(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.reject("Seleção cancelada.", "CANCELLED")
            return
        }
        val provider = if (uri.scheme == "content" && uri.authority != null && !uri.authority!!.contains("@"))
            context.packageManager.resolveContentProvider(uri.authority!!, 0) else null
        if (provider?.applicationInfo == null || provider.applicationInfo!!.uid == android.os.Process.myUid() ||
            context.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                Intent.FLAG_GRANT_READ_URI_PERMISSION) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            call.reject("Acesso ao arquivo não autorizado.")
            return
        }
        worker.execute {
            val temp = File(importedModel.parentFile, "imported.tmp")
            try {
                if (importedModel.exists()) throw ModelDownloadError("IMPORT_EXISTS")
                importedModel.parentFile!!.mkdirs()
                val name = context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0) else null
                }
                require(name?.endsWith(".litertlm", ignoreCase = true) == true)
                val size = context.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.SIZE), null, null, null)?.use {
                    if (it.moveToFirst() && !it.isNull(0)) it.getLong(0).takeIf { n -> n >= 0 } else null
                }
                context.contentResolver.openInputStream(uri)!!.use { input -> LocalModelImport.copy(input, temp, size) }
                closeRuntime()
                check(!importedModel.exists() && temp.renameTo(importedModel))
                check(preferences.edit().remove("active").remove("disabled").putBoolean("imported", true).commit())
                call.resolve()
            } catch (e: Exception) {
                temp.delete()
                val code = (e as? ModelDownloadError)?.code
                call.reject(if (code == "IMPORT_EXISTS") "Já existe um modelo importado. O arquivo anterior foi preservado."
                    else "Não foi possível importar o modelo .litertlm.", code ?: "IMPORT_FAILED")
            }
        }
    }

    @PluginMethod
    fun generate(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 24) { call.reject("Android 7 ou posterior necessário."); return }
        val prompt = call.getString("prompt")
        if (prompt.isNullOrBlank() || prompt.length > 16000) {
            call.reject("Entrada inválida.")
            return
        }
        worker.execute {
            try {
                val response = selectedRuntime().generate(selectedModel(), context.cacheDir, prompt)
                val result = JSObject()
                result.put("text", response.toString())
                call.resolve(result)
            } catch (_: Exception) {
                closeRuntime()
                call.reject("Inferência local indisponível. Verifique o modelo e a memória do aparelho.")
            } catch (_: LinkageError) {
                closeRuntime()
                call.reject("Biblioteca de inferência indisponível neste aparelho.")
            } catch (_: OutOfMemoryError) {
                closeRuntime()
                call.reject("Memória insuficiente para inferência local.", "NO_MEMORY")
            }
        }
    }

    @PluginMethod
    fun generateVision(call: PluginCall) {
        val prompt = call.getString("prompt")
        if (Build.VERSION.SDK_INT < 24 || prompt.isNullOrBlank() || prompt.length > 16000) {
            call.reject("Entrada inválida.")
            return
        }
        worker.execute {
            try {
                val image = File(context.cacheDir, "assistant-image.png")
                val response = selectedRuntime().vision(selectedModel(), context.cacheDir, image, prompt)
                val result = JSObject()
                result.put("text", response)
                call.resolve(result)
            } catch (_: Exception) {
                call.reject("Visão local indisponível para este modelo.")
            } catch (_: LinkageError) {
                call.reject("Biblioteca de visão indisponível.")
            } catch (_: OutOfMemoryError) {
                call.reject("Memória insuficiente para visão local.")
            }
        }
    }

    private fun closeRuntime() {
        runtime?.reset()
        runtime = null
        runtimeKind = null
    }

    @PluginMethod
    fun reset(call: PluginCall) {
        worker.execute { closeRuntime(); call.resolve() }
    }
}
