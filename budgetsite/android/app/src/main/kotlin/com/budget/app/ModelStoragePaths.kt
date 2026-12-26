package com.budget.app

import java.io.File

/** Restricts deletion to catalog-owned directories and known model files. */
internal object ModelStoragePaths {
    private val idPattern = Regex("[a-z0-9-]+")
    private val filePattern = Regex("(model\\.litertlm|model\\.gguf|mmproj\\.gguf)(\\.part|\\.invalid-[0-9]+)?")

    fun directories(root: File, id: String): List<File> {
        require(idPattern.matches(id))
        return (listOf(id, ".$id.part") + (root.list() ?: emptyArray()).filter {
            it.matches(Regex("\\.${Regex.escape(id)}\\.previous-[0-9]+"))
        }).map { File(root, it) }
    }

    private fun confined(file: File): Boolean = file.canonicalFile == file.absoluteFile

    fun bytes(dirs: List<File>): Long = dirs.filter { confined(it) && it.isDirectory }.sumOf { dir ->
        (dir.listFiles() ?: emptyArray()).filter { confined(it) && it.isFile && filePattern.matches(it.name) }.sumOf { it.length() }
    }

    fun delete(dirs: List<File>) {
        // Validate all entries first. Never follow a link or delete unknown files.
        val existing = dirs.filter { it.exists() }
        require(existing.all { confined(it) && it.isDirectory })
        val entries = existing.flatMap { dir -> (dir.listFiles() ?: error("STORAGE_ERROR")).toList() }
        require(entries.all { confined(it) && it.isFile && filePattern.matches(it.name) })
        entries.forEach { check(it.delete()) }
        existing.forEach { check(it.delete()) }
    }
}
