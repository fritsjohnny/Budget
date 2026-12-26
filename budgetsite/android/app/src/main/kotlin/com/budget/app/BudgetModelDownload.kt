package com.budget.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.File
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

class ModelDownloadError(val code: String) : Exception(code)

class BudgetModelDownload(private val context: Context) {
    companion object {
        const val SIZE = 2583085056L
        const val SHA256 = "ab7838cdfc8f77e54d8ca45eadceb20452d9f01e4bfade03e5dce27911b27e42"
        private const val URL_STRING = "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/7fa1d78473894f7e736a21d920c3aa80f950c0db/gemma-4-E2B-it.litertlm"
    }
    @Volatile var cancelled = false
    @Volatile var running = false
    @Volatile var bytes = 0L

    fun run(destination: File) {
        check(!running)
        cancelled = false
        running = true
        val partial = File(destination.parentFile, "recommended.part")
        try {
            destination.parentFile!!.mkdirs()
            val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val wifi = manager.allNetworks.firstOrNull {
                manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
            } ?: throw ModelDownloadError("WIFI_REQUIRED")
            val existing = if (partial.exists() && partial.length() < SIZE) partial.length() else 0L
            if (destination.parentFile!!.usableSpace + existing < SIZE + 200L * 1024 * 1024)
                throw ModelDownloadError("NO_SPACE")
            val connection = ModelHttps.open(wifi, URL(URL_STRING), existing)
            try {
                val code = connection.responseCode
                if (code != 200 && code != 206) throw ModelDownloadError("HTTP_$code")
                val resume = code == 206 && existing > 0 &&
                    connection.getHeaderField("Content-Range")?.startsWith("bytes $existing-") == true
                if (code == 206 && !resume) throw ModelDownloadError("INVALID_RESPONSE")
                bytes = if (resume) existing else 0
                connection.inputStream.use { input ->
                    java.io.FileOutputStream(partial, resume).use { output ->
                        val buffer = ByteArray(256 * 1024)
                        while (true) {
                            if (cancelled) throw ModelDownloadError("CANCELLED")
                            val count = input.read(buffer)
                            if (count < 0) break
                            if (bytes + count > SIZE) throw ModelDownloadError("INVALID_SIZE")
                            output.write(buffer, 0, count)
                            bytes += count
                        }
                    }
                }
                if (bytes != SIZE) throw ModelDownloadError("INCOMPLETE")
                val digest = MessageDigest.getInstance("SHA-256")
                partial.inputStream().use { input ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        if (cancelled) throw ModelDownloadError("CANCELLED")
                        val count = input.read(buffer)
                        if (count < 0) break
                        digest.update(buffer, 0, count)
                    }
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (actual != SHA256) { partial.delete(); throw ModelDownloadError("HASH_MISMATCH") }
                if (!partial.renameTo(destination)) throw ModelDownloadError("ACTIVATION_FAILED")
            } finally { connection.disconnect() }
        } finally { running = false }
    }
}
