package com.budget.app

import java.io.File
import java.io.InputStream

internal object LocalModelImport {
    const val MAX_BYTES = 12L * 1024 * 1024 * 1024
    const val RESERVE_BYTES = 200L * 1024 * 1024

    fun copy(input: InputStream, temp: File, declaredSize: Long?) {
        require(declaredSize == null || declaredSize in 8..MAX_BYTES) { "INVALID_SIZE" }
        val parent = temp.parentFile ?: error("STORAGE_ERROR")
        check(parent.isDirectory || parent.mkdirs()) { "STORAGE_ERROR" }
        check(parent.usableSpace >= (declaredSize ?: 0L) + RESERVE_BYTES) { "NO_SPACE" }
        val buffered = input.buffered()
        val magic = ByteArray(8)
        var count = 0
        while (count < magic.size) {
            val n = buffered.read(magic, count, magic.size - count)
            if (n < 0) error("INVALID_FORMAT")
            count += n
        }
        require(magic.contentEquals("LITERTLM".toByteArray(Charsets.US_ASCII))) { "INVALID_FORMAT" }
        temp.outputStream().use { output ->
            output.write(magic)
            var written = 8L
            val buffer = ByteArray(256 * 1024)
            while (true) {
                val n = buffered.read(buffer)
                if (n < 0) break
                written += n
                check(written <= MAX_BYTES && (declaredSize == null || written <= declaredSize)) { "INVALID_SIZE" }
                check(parent.usableSpace >= RESERVE_BYTES) { "NO_SPACE" }
                output.write(buffer, 0, n)
            }
            check(declaredSize == null || written == declaredSize) { "INCOMPLETE" }
        }
    }
}
