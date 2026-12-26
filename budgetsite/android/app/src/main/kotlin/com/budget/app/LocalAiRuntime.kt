package com.budget.app

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.SamplerConfig
import java.io.File

// Called only on the plugin's single worker. No runtime may execute app tools.
internal interface LocalAiRuntime {
    fun generate(model: File, cache: File, prompt: String): String
    fun vision(model: File, cache: File, image: File, prompt: String): String
    fun reset()
}

internal class LiteRtLocalAiRuntime : LocalAiRuntime {
    private var engine: Engine? = null
    private var conversation: Conversation? = null

    override fun generate(model: File, cache: File, prompt: String): String {
        check(model.isFile)
        if (engine == null) {
            val created = Engine(EngineConfig(modelPath = model.path, backend = Backend.CPU(), cacheDir = cache.path))
            try { created.initialize() } catch (e: Exception) { created.close(); throw e }
            engine = created
        }
        if (conversation == null) {
            conversation = engine!!.createConversation(ConversationConfig(
                systemInstruction = Contents.of("Você interpreta pedidos da Budget AI em português. Responda somente com um objeto JSON válido conforme o esquema fornecido na mensagem. Nunca execute ações nem confirme pagamentos."),
                samplerConfig = SamplerConfig(topK = 10, topP = 0.9, temperature = 0.2)
            ))
        }
        return conversation!!.sendMessage(prompt).toString()
    }

    override fun vision(model: File, cache: File, image: File, prompt: String): String {
        check(model.isFile && image.isFile)
        reset()
        return Engine(EngineConfig(modelPath = model.path, backend = Backend.CPU(),
            visionBackend = Backend.GPU(), cacheDir = cache.path)).use { vision ->
            vision.initialize()
            vision.createConversation().use { chat ->
                chat.sendMessage(Contents.of(Content.ImageFile(image.path), Content.Text(prompt))).toString()
            }
        }
    }

    override fun reset() {
        try { conversation?.close() } catch (_: Exception) {}
        conversation = null
        try { engine?.close() } catch (_: Exception) {}
        engine = null
    }
}
