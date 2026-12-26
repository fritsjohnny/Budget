package com.budget.app

import java.io.File

internal object BudgetLlamaNative {
    private val loaded: Boolean = try {
        System.loadLibrary("budget_llama")
        nativeAvailable()
    } catch (_: LinkageError) { false }

    fun available(): Boolean = loaded
    external fun nativeAvailable(): Boolean
    external fun nativeCreate(model: String, projector: String, preferGpu: Boolean): Long
    external fun nativeGenerate(handle: Long, image: String?, prompt: ByteArray): ByteArray
    external fun nativeClose(handle: Long)
}

// The plugin calls this runtime on its single inference worker.
internal class LlamaCppLocalAiRuntime(private val preferGpu: Boolean = false) : LocalAiRuntime {
    private var handle: Long = 0
    private var loadedPath: String? = null

    private fun ensureModel(model: File) {
        check(BudgetLlamaNative.available() && model.isFile)
        val projector = File(model.parentFile, "mmproj.gguf")
        if (handle != 0L && loadedPath == model.absolutePath) return
        reset()
        handle = BudgetLlamaNative.nativeCreate(model.absolutePath, if (projector.isFile) projector.absolutePath else "", preferGpu)
        check(handle != 0L)
        loadedPath = model.absolutePath
    }

    @Synchronized
    override fun generate(model: File, cache: File, prompt: String): String {
        ensureModel(model)
        return BudgetLlamaNative.nativeGenerate(handle, null, prompt.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)
    }

    @Synchronized
    override fun vision(model: File, cache: File, image: File, prompt: String): String {
        check(image.isFile && File(model.parentFile, "mmproj.gguf").isFile)
        ensureModel(model)
        return BudgetLlamaNative.nativeGenerate(handle, image.absolutePath, prompt.toByteArray(Charsets.UTF_8)).toString(Charsets.UTF_8)
    }

    @Synchronized
    override fun reset() {
        if (handle != 0L) BudgetLlamaNative.nativeClose(handle)
        handle = 0
        loadedPath = null
    }
}
