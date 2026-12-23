package com.nuvio.tv.core.plugin

import android.util.AtomicFile
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.nuvio.tv.domain.model.PluginRepository
import com.nuvio.tv.domain.model.RepositoryType
import com.nuvio.tv.domain.model.ScraperInfo
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/** Experimental Alkoscan Full integration. The repository fragment is private
 * account configuration; it is deliberately excluded from every HTTP request.
 */
object AlkoscanPluginUrls {
    const val PROVIDER_ID = "alkoscan"
    const val MAX_PROFILE_BYTES = 16_384
    const val MAX_CACHE_BYTES = 64_000_000
    const val DEFAULT_FETCH_BYTES = 1024 * 1024
    const val RAW_PASTE_FETCH_BYTES = 10_000_000
    const val API_PASTE_FETCH_BYTES = 64_000_000

    fun withoutFragment(value: String): String = value.substringBefore('#')

    fun canonicalManifest(value: String): String {
        val base = withoutFragment(value).trimEnd('/')
        val fragment = value.indexOf('#').let { if (it >= 0) value.substring(it) else "" }
        return (if (base.endsWith("/manifest.json", ignoreCase = true)) base else "$base/manifest.json") + fragment
    }

    fun isProvider(scraperId: String): Boolean = scraperId.substringAfter(':') == PROVIDER_ID

    fun isImdbRequest(value: String): Boolean = value.startsWith("tt", ignoreCase = true)

    fun imdbBaseId(value: String, mediaType: String): String? {
        val type = mediaType.lowercase()
        if (value.length > 64 || type !in setOf("movie", "series", "tv", "show")) return null
        val parts = value.split(':')
        if (parts.size != 1 && (type == "movie" || parts.size != 3 ||
                    !Regex("^[0-9]{1,5}$").matches(parts[1]) || !Regex("^[0-9]{1,5}$").matches(parts[2]))) return null
        return parts.first().takeIf { Regex("^tt[0-9]{7,10}$").matches(it) }
    }

    /** The raw IMDb route belongs only to an active, configured Alkoscan JS
     * provider. Other plugins retain their original TMDb/anime contracts.
     */
    fun configuredImdbId(value: String, mediaType: String, scraper: ScraperInfo, repository: PluginRepository?): String? {
        val id = imdbBaseId(value, mediaType) ?: return null
        if (!scraper.supportsType(mediaType) || !isConfiguredProvider(scraper, repository)) return null
        return id
    }

    private fun isConfiguredProvider(scraper: ScraperInfo, repository: PluginRepository?): Boolean =
        scraper.enabled && scraper.manifestEnabled && scraper.type == RepositoryType.NUVIO_JS && isProvider(scraper.id) &&
            repository != null && repository.enabled && repository.type == RepositoryType.NUVIO_JS &&
            scraper.repositoryId == repository.id && AlkoscanPluginProfile.parse(repository.url) != null

    /** Playback sessions follow the entire private profile; the catalogue cache
     * deliberately keeps its separate source-only fingerprint.
     */
    fun streamProfileFingerprint(scrapers: List<ScraperInfo>, repositories: List<PluginRepository>): String? {
        val byId = repositories.associateBy { it.id }
        val hashes = scrapers.mapNotNull { scraper ->
            val repository = byId[scraper.repositoryId]
            if (repository != null && isConfiguredProvider(scraper, repository)) sha256(repository.url.substringAfter('#')) else null
        }.distinct().sorted()
        return if (hashes.isEmpty()) null else sha256(hashes.joinToString(":"))
    }

    private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    fun sameProfileRepository(first: String, second: String): Boolean =
        AlkoscanPluginProfile.parse(first) != null && AlkoscanPluginProfile.parse(second) != null &&
            withoutFragment(canonicalManifest(first)).equals(withoutFragment(canonicalManifest(second)), ignoreCase = true)

    /** Larger bodies are restricted to the known Paste service, including the
     * final URL after redirects. AllDebrid and unrelated providers keep 1 MiB.
     */
    fun fetchLimit(value: String): Int = try {
        val uri = URI(withoutFragment(value))
        if (uri.scheme != "https" || uri.host != "paste.lesalkodiques.com" ||
            uri.port != -1 || uri.rawUserInfo != null) DEFAULT_FETCH_BYTES
        else when {
            uri.path == "/api.php" -> API_PASTE_FETCH_BYTES
            Regex("^/raw/[A-Za-z0-9_-]{4,100}$").matches(uri.path ?: "") -> RAW_PASTE_FETCH_BYTES
            else -> DEFAULT_FETCH_BYTES
        }
    } catch (_: Exception) { DEFAULT_FETCH_BYTES }
}

data class AlkoscanPluginProfile private constructor(
    val json: String,
    val sourceFingerprint: String,
) {
    override fun toString(): String = "AlkoscanPluginProfile(version=1, private=true)"
    companion object {
        private val fields = setOf("version", "indexPastes", "pastes", "preferences", "allDebridApiKey", "pasteApiKey", "maxStreams")
        private val pasteId = Regex("^[A-Za-z0-9_-]{4,100}$")

        private fun validSecret(objectValue: JsonObject, key: String, required: Boolean): Boolean {
            val value = objectValue.get(key) ?: return !required
            if (!value.isJsonPrimitive || !value.asJsonPrimitive.isString) return false
            val text = value.asString
            return text.length <= AlkoscanPluginUrls.MAX_PROFILE_BYTES &&
                (!required || text.isNotBlank()) && text.none { it.code < 32 || it.code == 127 }
        }

        private fun normalizedSources(objectValue: JsonObject, key: String, maximum: Int, named: Boolean): JsonArray? {
            val source = objectValue.get(key) ?: return JsonArray()
            if (!source.isJsonArray || source.asJsonArray.size() > maximum) return null
            val result = JsonArray()
            for (entry in source.asJsonArray) {
                if (entry.isJsonPrimitive && entry.asJsonPrimitive.isString && pasteId.matches(entry.asString)) result.add(entry.asString)
                else if (named && entry.isJsonObject) {
                    val item = entry.asJsonObject
                    if (item.keySet().any { it != "id" && it != "name" }) return null
                    val id = item.get("id") ?: return null
                    if (!id.isJsonPrimitive || !id.asJsonPrimitive.isString || !pasteId.matches(id.asString)) return null
                    val name = item.get("name")
                    if (name != null && (!name.isJsonPrimitive || !name.asJsonPrimitive.isString ||
                                name.asString.length > 200 || name.asString.any { it.code < 32 || it.code == 127 })) return null
                    result.add(JsonObject().apply { addProperty("id", id.asString); addProperty("name", name?.asString ?: "") })
                } else return null
            }
            return result
        }

        fun parse(repositoryUrl: String): AlkoscanPluginProfile? = try {
            val fragment = repositoryUrl.substringAfter('#', "")
            if (!fragment.startsWith("alkoscan=")) null else {
                val hex = fragment.removePrefix("alkoscan=")
                require(hex.isNotEmpty() && hex.length <= AlkoscanPluginUrls.MAX_PROFILE_BYTES * 2 &&
                    hex.length % 2 == 0 && Regex("^[0-9a-f]+$").matches(hex))
                val bytes = ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
                val source = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString()
                val parsed = JsonParser.parseString(source)
                require(parsed.isJsonObject)
                val value = parsed.asJsonObject
                require(value.keySet().all { it in fields })
                val version = value.get("version")
                require(version?.isJsonPrimitive == true && version.asJsonPrimitive.isNumber && version.asDouble == 1.0)
                require(validSecret(value, "allDebridApiKey", true) && validSecret(value, "pasteApiKey", false))
                val indexes = normalizedSources(value, "indexPastes", 32, false) ?: error("indexes")
                val pastes = normalizedSources(value, "pastes", 128, true) ?: error("pastes")
                require(indexes.size() + pastes.size() > 0)
                val preferences = value.get("preferences")
                require(preferences == null || preferences.isJsonObject)
                val maximum = value.get("maxStreams")
                require(maximum == null || maximum.isJsonPrimitive && maximum.asJsonPrimitive.isNumber &&
                    maximum.asDouble.isFinite() && maximum.asDouble % 1.0 == 0.0 && maximum.asDouble in 1.0..200.0)
                val canonical = JsonObject().apply {
                    addProperty("version", 1)
                    add("indexPastes", indexes)
                    add("pastes", pastes)
                    add("preferences", preferences?.deepCopy() ?: JsonObject())
                    addProperty("allDebridApiKey", value.get("allDebridApiKey").asString)
                    addProperty("pasteApiKey", value.get("pasteApiKey")?.asString ?: "")
                    addProperty("maxStreams", maximum?.asInt ?: 5)
                }
                val sources = JsonObject().apply {
                    addProperty("version", 1)
                    add("indexPastes", indexes)
                    add("pastes", pastes)
                    addProperty("pasteApiKey", canonical.get("pasteApiKey").asString)
                }
                val fingerprint = MessageDigest.getInstance("SHA-256").digest(sources.toString().toByteArray(Charsets.UTF_8))
                    .joinToString("") { "%02x".format(it.toInt() and 0xff) }
                AlkoscanPluginProfile(canonical.toString(), fingerprint)
            }
        } catch (_: Exception) { null }
    }
}

class AlkoscanPrivateCache(private val file: File) {
    companion object {
        private val locks = ConcurrentHashMap<String, Any>()
    }
    private val lock = locks.getOrPut(file.absolutePath) { Any() }

    fun read(): String? = synchronized(lock) {
        try {
            val atomic = AtomicFile(file)
            atomic.openRead().use { input ->
                if (input.channel.size() > AlkoscanPluginUrls.MAX_CACHE_BYTES) return@synchronized null
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val length = input.read(buffer)
                    if (length < 0) break
                    total += length
                    if (total > AlkoscanPluginUrls.MAX_CACHE_BYTES) return@synchronized null
                    output.write(buffer, 0, length)
                }
                Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(output.toByteArray())).toString()
            }
        } catch (_: Exception) { null }
    }

    fun write(value: String): Boolean = synchronized(lock) {
        // Check UTF-16 length first to avoid allocating a needlessly large byte array.
        if (value.length > AlkoscanPluginUrls.MAX_CACHE_BYTES) return@synchronized false
        val bytes = value.toByteArray(Charsets.UTF_8)
        if (bytes.size > AlkoscanPluginUrls.MAX_CACHE_BYTES) return@synchronized false
        val atomic = AtomicFile(file)
        var stream: java.io.FileOutputStream? = null
        try {
            if (file.parentFile?.let { it.isDirectory || it.mkdirs() } != true) return@synchronized false
            stream = atomic.startWrite()
            stream.write(bytes)
            atomic.finishWrite(stream)
            stream = null
            file.setReadable(false, false); file.setReadable(true, true)
            file.setWritable(false, false); file.setWritable(true, true)
            true
        } catch (_: Exception) {
            stream?.let { atomic.failWrite(it) }
            false
        }
    }
}

data class AlkoscanPluginContext(val profile: AlkoscanPluginProfile, val cache: AlkoscanPrivateCache) {
    override fun toString(): String = "AlkoscanPluginContext(private=true)"
}
