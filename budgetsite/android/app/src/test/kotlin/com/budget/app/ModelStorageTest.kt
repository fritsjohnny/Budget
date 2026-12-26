package com.budget.app

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.URL

class ModelStorageTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun deleteOnlyKnownModelFiles() {
        val root = temp.newFolder("models")
        val dir = java.io.File(root, "qwen").apply { mkdir() }
        val staged = java.io.File(root, ".qwen.part").apply { mkdir() }
        val other = java.io.File(root, "other").apply { mkdir() }
        java.io.File(dir, "model.gguf").writeText("synthetic")
        java.io.File(staged, "mmproj.gguf.part").writeText("partial")
        java.io.File(other, "model.gguf").writeText("keep")
        val dirs = ModelStoragePaths.directories(root, "qwen")
        assertEquals(16L, ModelStoragePaths.bytes(dirs))
        ModelStoragePaths.delete(dirs)
        assertFalse(dir.exists()); assertFalse(staged.exists()); assertTrue(other.exists())
    }

    @Test fun rejectTraversalAndUnknownFilesBeforeDeleting() {
        val root = temp.newFolder("models")
        assertTrue(runCatching { ModelStoragePaths.directories(root, "../other") }.isFailure)
        val dir = java.io.File(root, "qwen").apply { mkdir() }
        val model = java.io.File(dir, "model.gguf").apply { writeText("keep") }
        java.io.File(dir, "unrelated.txt").writeText("keep")
        assertTrue(runCatching { ModelStoragePaths.delete(ModelStoragePaths.directories(root, "qwen")) }.isFailure)
        assertTrue(model.exists())
    }

    @Test fun importRequiresMagicAndExpectedSize() {
        val target = java.io.File(temp.newFolder("import"), "model.tmp")
        val data = "LITERTLMsynthetic".toByteArray()
        LocalModelImport.copy(data.inputStream(), target, data.size.toLong())
        assertArrayEquals(data, target.readBytes())
        assertTrue(runCatching { LocalModelImport.copy("NOTMODEL".byteInputStream(), target, 8) }.isFailure)
        assertTrue(runCatching { LocalModelImport.copy(data.inputStream(), target, 100) }.isFailure)
    }

    @Test fun redirectsRequireTrustedHttps() {
        assertTrue(ModelHttps.allowed(URL("https://cas-bridge.xethub.hf.co/file")))
        assertFalse(ModelHttps.allowed(URL("http://huggingface.co/file")))
        assertFalse(ModelHttps.allowed(URL("https://huggingface.co.example.org/file")))
        assertFalse(ModelHttps.allowed(URL("https://user@huggingface.co/file")))
        assertFalse(ModelHttps.allowed(URL("https://huggingface.co:444/file")))
    }
}
