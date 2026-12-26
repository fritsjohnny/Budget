package com.budget.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import javax.net.ssl.HttpsURLConnection

data class ModelFiles(val model: File, val projector: File?)
data class CatalogModelStatus(
    val id: String, val installed: Boolean, val bytes: Long, val totalBytes: Long,
    val downloading: Boolean, val phase: String
)

/** Only the bundled, pinned catalog can supply URLs, hashes and local paths. */
class BudgetCatalogDownload(context: Context) {
    private val app = context.applicationContext
    private val root = File(app.noBackupFilesDir, "assistant/models")
    private val models by lazy {
        val json = app.assets.open("budget-model-catalog.json").bufferedReader().use { JSONObject(it.readText()) }
        require(json.getInt("schemaVersion") == 1)
        val array = json.getJSONArray("models")
        (0 until array.length()).associate { i ->
            val m = array.getJSONObject(i)
            val id = m.getString("id")
            require(id.matches(Regex("[a-z0-9-]+")))
            val repo = m.getString("repository")
            val revision = m.getString("revision")
            require(repo.matches(Regex("[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+")) && revision.matches(Regex("[a-f0-9]{40}")))
            val files = m.getJSONArray("files")
            val entries = (0 until files.length()).map { n ->
                val f = files.getJSONObject(n)
                val spec = Entry(f.getString("name"), f.getString("localName"), f.getLong("size"), f.getString("sha256"))
                require(spec.name.matches(Regex("[A-Za-z0-9_.-]+")) && spec.localName in setOf("model.litertlm", "model.gguf", "mmproj.gguf"))
                require(spec.size > 0 && spec.sha.matches(Regex("[a-f0-9]{64}")))
                spec
            }
            require(entries.isNotEmpty() && entries.map { it.localName }.distinct().size == entries.size)
            id to Spec(id, repo, revision, entries)
        }
    }
    private data class Entry(val name: String, val localName: String, val size: Long, val sha: String)
    private data class Spec(val id: String, val repo: String, val revision: String, val files: List<Entry>) {
        val total get() = files.sumOf { it.size }
    }
    private val verified = ConcurrentHashMap<String, String>()
    @Volatile private var active: String? = null
    @Volatile private var transferred = 0L
    @Volatile private var phase = "idle"
    @Volatile private var cancelled = false

    private fun spec(id: String) = models[id] ?: throw ModelDownloadError("UNKNOWN_MODEL")
    private fun legacy() = File(app.noBackupFilesDir, "assistant/model.litertlm")
    private fun directory(id: String) = File(root, id)
    private fun staging(id: String) = File(root, ".$id.part")
    private fun fingerprint(file: File, entry: Entry) = "${file.absolutePath}|${file.length()}|${file.lastModified()}|${entry.sha}"

    private fun hash(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(256 * 1024)
            while (true) {
                if (active != null && cancelled) throw ModelDownloadError("CANCELLED")
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun valid(file: File, entry: Entry): Boolean {
        if (!file.isFile || file.length() != entry.size) return false
        val key = fingerprint(file, entry)
        verified[key]?.let { return it == entry.sha }
        val actual = hash(file)
        verified[key] = actual
        return actual == entry.sha
    }

    /** Blocking integrity check. Call off the UI thread. The legacy E2B file is never moved. */
    fun filesFor(id: String): ModelFiles? {
        val spec = spec(id)
        if (id == "gemma4-e2b" && valid(legacy(), spec.files.first())) return ModelFiles(legacy(), null)
        val dir = directory(id)
        if (!spec.files.all { valid(File(dir, it.localName), it) }) return null
        val model = spec.files.firstOrNull { it.localName != "mmproj.gguf" } ?: return null
        val projector = spec.files.firstOrNull { it.localName == "mmproj.gguf" }
        return ModelFiles(File(dir, model.localName), projector?.let { File(dir, it.localName) })
    }

    fun legacyIsCatalogModel(id: String): Boolean = id == "gemma4-e2b" && valid(legacy(), spec(id).files.first())

    fun storageBytes(id: String): Pair<Long, Long> {
        spec(id)
        val dirs = ModelStoragePaths.directories(root, id)
        val legacyBytes = if (legacyIsCatalogModel(id)) legacy().length() else 0L
        val legacyPart = File(legacy().parentFile, "recommended.part")
        val legacyPartial = if (id == "gemma4-e2b" && legacyPart.isFile && legacyPart.canonicalFile == legacyPart.absoluteFile) legacyPart.length() else 0L
        val partialBytes = ModelStoragePaths.bytes(dirs.filter { it.name.startsWith(".") }) + legacyPartial
        return (ModelStoragePaths.bytes(dirs) + legacyBytes + legacyPartial) to partialBytes
    }

    /** Called on the same plugin worker as download and inference. */
    @Synchronized fun delete(id: String) {
        spec(id)
        if (active != null) throw ModelDownloadError("DOWNLOAD_BUSY")
        val legacyMatches = legacyIsCatalogModel(id)
        ModelStoragePaths.delete(ModelStoragePaths.directories(root, id))
        if (legacyMatches && !legacy().delete()) throw ModelDownloadError("STORAGE_ERROR")
        if (id == "gemma4-e2b") {
            val part = File(legacy().parentFile, "recommended.part")
            if (part.exists() && (part.canonicalFile != part.absoluteFile || !part.delete())) throw ModelDownloadError("STORAGE_ERROR")
        }
        verified.clear()
    }

    // Status avoids hashing gigabytes on every poll. Activation still calls filesFor.
    fun status(id: String): CatalogModelStatus {
        val spec = spec(id)
        val dir = directory(id)
        // Status is called on the plugin's background status executor. Verify
        // existing files once per fingerprint, without hashing during a poll
        // of an in-flight download.
        fun checked(file: File, entry: Entry): Boolean =
            if (active == null) valid(file, entry) else verified[fingerprint(file, entry)] == entry.sha
        val legacyPresent = id == "gemma4-e2b" && checked(legacy(), spec.files.first())
        val installed = legacyPresent || spec.files.all { checked(File(dir, it.localName), it) }
        val bytes = if (active == id) transferred else if (installed) spec.total else spec.files.sumOf {
            val complete = File(staging(id), it.localName)
            val partial = File(staging(id), it.localName + ".part")
            when {
                complete.isFile && complete.length() == it.size -> it.size
                partial.isFile -> partial.length().coerceIn(0, it.size)
                else -> 0L
            }
        }
        return CatalogModelStatus(id, installed, bytes, spec.total, active == id, if (active == id) phase else "idle")
    }

    fun cancel() { cancelled = true }

    private fun wifi(): Network {
        val manager = app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        return manager.allNetworks.firstOrNull {
            manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        } ?: throw ModelDownloadError("WIFI_REQUIRED")
    }

    private fun fetch(spec: Spec, entry: Entry, dir: File, network: Network, previous: Long) {
        val complete = File(dir, entry.localName)
        if (valid(complete, entry)) { transferred = previous + entry.size; return }
        if (complete.exists()) {
            val backup = File(dir, entry.localName + ".invalid-" + System.currentTimeMillis())
            if (backup.exists() || !complete.renameTo(backup)) throw ModelDownloadError("INSTALL_CONFLICT")
        }
        val partial = File(dir, entry.localName + ".part")
        if (partial.length() > entry.size) throw ModelDownloadError("INVALID_SIZE")
        var offset = if (partial.isFile) partial.length() else 0L
        if (offset < entry.size) {
            val url = URL("https://huggingface.co/${spec.repo}/resolve/${spec.revision}/${entry.name}")
            val connection = ModelHttps.open(network, url, offset)
            try {
                val code = connection.responseCode
                if (code != 200 && code != 206) throw ModelDownloadError("HTTP_$code")
                if (code == 206 && (offset == 0L || connection.getHeaderField("Content-Range") != "bytes $offset-${entry.size - 1}/${entry.size}"))
                    throw ModelDownloadError("INVALID_RESPONSE")
                if (code == 200) offset = 0
                transferred = previous + offset
                phase = "downloading"
                connection.inputStream.use { input ->
                    java.io.FileOutputStream(partial, offset > 0).use { output ->
                        val buffer = ByteArray(256 * 1024)
                        var position = offset
                        while (true) {
                            if (cancelled) throw ModelDownloadError("CANCELLED")
                            val n = input.read(buffer)
                            if (n < 0) break
                            if (position + n > entry.size) throw ModelDownloadError("INVALID_SIZE")
                            output.write(buffer, 0, n)
                            position += n
                            transferred = previous + position
                        }
                    }
                }
            } finally { connection.disconnect() }
        }
        if (partial.length() != entry.size) throw ModelDownloadError("INCOMPLETE")
        phase = "verifying"
        if (!valid(partial, entry)) { partial.delete(); throw ModelDownloadError("HASH_MISMATCH") }
        if (!partial.renameTo(complete)) throw ModelDownloadError("ACTIVATION_FAILED")
        transferred = previous + entry.size
    }

    /** Blocking, resumable, and atomic per model. Never overwrites an installed model. */
    @Synchronized fun download(id: String): ModelFiles {
        val spec = spec(id)
        filesFor(id)?.let { return it }
        if (active != null) throw ModelDownloadError("DOWNLOAD_BUSY")
        cancelled = false
        active = id
        transferred = 0
        phase = "checking"
        try {
            val network = wifi()
            if (!root.exists() && !root.mkdirs()) throw ModelDownloadError("STORAGE_ERROR")
            val stage = staging(id)
            if (!stage.exists() && !stage.mkdirs()) throw ModelDownloadError("STORAGE_ERROR")
            val staged = spec.files.sumOf {
                val complete = File(stage, it.localName)
                val partial = File(stage, it.localName + ".part")
                if (complete.isFile && complete.length() == it.size) it.size else if (partial.isFile) partial.length().coerceAtMost(it.size) else 0L
            }
            if (root.usableSpace < spec.total - staged + 200L * 1024 * 1024) throw ModelDownloadError("NO_SPACE")
            var previous = 0L
            for (entry in spec.files) {
                if (cancelled) throw ModelDownloadError("CANCELLED")
                fetch(spec, entry, stage, network, previous)
                previous += entry.size
            }
            if (cancelled) throw ModelDownloadError("CANCELLED")
            val target = directory(id)
            // Never delete or replace an existing directory in place. An
            // invalid catalog installation is retained in quarantine until
            // the fully verified replacement is ready.
            val backup = if (target.exists()) File(root, ".$id.previous-${System.currentTimeMillis()}") else null
            if (backup != null && (backup.exists() || !target.renameTo(backup))) throw ModelDownloadError("INSTALL_CONFLICT")
            if (!stage.renameTo(target)) {
                if (backup != null) backup.renameTo(target)
                throw ModelDownloadError("INSTALL_CONFLICT")
            }
            // Rename does not modify the verified contents or timestamps.
            for (entry in spec.files) {
                val installed = File(target, entry.localName)
                verified[fingerprint(installed, entry)] = entry.sha
            }
            phase = "verifying"
            return filesFor(id) ?: throw ModelDownloadError("HASH_MISMATCH")
        } catch (e: ModelDownloadError) { throw e }
        catch (e: java.net.SocketTimeoutException) { throw ModelDownloadError("NETWORK_TIMEOUT") }
        catch (e: java.io.IOException) { throw ModelDownloadError("NETWORK_IO") }
        finally { active = null; phase = "idle" }
    }
}
