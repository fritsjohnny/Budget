package com.budget.app

import android.net.Network
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal object ModelHttps {
    fun allowed(url: URL): Boolean {
        val host = url.host.lowercase(java.util.Locale.ROOT)
        return url.protocol.equals("https", true) && url.userInfo == null && (url.port == -1 || url.port == 443) &&
            (host == "huggingface.co" || host.endsWith(".huggingface.co") || host == "hf.co" || host.endsWith(".hf.co"))
    }

    fun open(network: Network, initial: URL, offset: Long): HttpsURLConnection {
        var url = initial
        repeat(6) {
            if (!allowed(url)) throw ModelDownloadError("INVALID_REDIRECT")
            val connection = network.openConnection(url) as HttpsURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 30000
            connection.readTimeout = 30000
            if (offset > 0) connection.setRequestProperty("Range", "bytes=$offset-")
            val code = try { connection.responseCode } catch (e: Exception) { connection.disconnect(); throw e }
            if (code !in setOf(301, 302, 303, 307, 308)) return connection
            val location = connection.getHeaderField("Location")
            connection.disconnect()
            if (location.isNullOrBlank()) throw ModelDownloadError("INVALID_REDIRECT")
            url = URL(url, location)
        }
        throw ModelDownloadError("INVALID_REDIRECT")
    }
}
