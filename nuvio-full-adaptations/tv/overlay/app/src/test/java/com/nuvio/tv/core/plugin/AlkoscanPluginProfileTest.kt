package com.nuvio.tv.core.plugin

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.nuvio.tv.domain.model.PluginRepository
import com.nuvio.tv.domain.model.RepositoryType
import com.nuvio.tv.domain.model.ScraperInfo
import org.junit.Assert.*
import org.junit.Test

class AlkoscanPluginProfileTest {
    private val base = "https://example.invalid/nuvio/manifest.json"
    private fun profile(change: JsonObject.() -> Unit = {}): String = JsonObject().apply {
        addProperty("version", 1)
        add("indexPastes", JsonParser.parseString("[\"fixture-index\"]"))
        add("pastes", JsonParser.parseString("[]"))
        add("preferences", JsonObject())
        addProperty("allDebridApiKey", "fixture-private-debrid-key")
        change()
    }.toString()
    private fun url(value: String): String = base + "#alkoscan=" + value.toByteArray(Charsets.UTF_8)
        .joinToString("") { "%02x".format(it.toInt() and 0xff) }
    private fun configuredScraper(repositoryId: String = "fixture-repo") = ScraperInfo(
        id = "$repositoryId:alkoscan", name = "Alkoscan", description = "Fixture", version = "0.1.1",
        filename = "providers/alkoscan.js", supportedTypes = listOf("movie", "tv"), enabled = true,
        manifestEnabled = true, logo = null, contentLanguage = emptyList(), repositoryId = repositoryId, formats = null
    )

    @Test fun `private configuration survives repository canonicalization but not the HTTP target`() {
        val privateUrl = url(profile())
        assertEquals(privateUrl, AlkoscanPluginUrls.canonicalManifest(privateUrl))
        assertEquals(base, AlkoscanPluginUrls.withoutFragment(privateUrl))
        val fromDirectory = privateUrl.replace("/manifest.json#", "#")
        assertEquals(privateUrl, AlkoscanPluginUrls.canonicalManifest(fromDirectory))
        val decoded = AlkoscanPluginProfile.parse(privateUrl)!!
        assertEquals(5, JsonParser.parseString(decoded.json).asJsonObject.get("maxStreams").asInt)
        assertTrue(decoded.json.contains("fixture-private-debrid-key"))
        assertFalse(decoded.toString().contains("fixture-private-debrid-key"))
        assertFalse(AlkoscanPluginUrls.withoutFragment(privateUrl).contains("alkoscan="))
    }

    @Test fun `invalid encoding versions extra session fields and missing access are rejected`() {
        for (invalid in listOf(
            base, "$base#alkoscan=0", "$base#alkoscan=zz", "$base#alkoscan=ff",
            url(profile { addProperty("version", 2) }),
            url(profile { addProperty("sessionToken", "fixture-session-that-must-not-be-carried") }),
            url(profile { addProperty("allDebridApiKey", "") }),
            url(profile { add("indexPastes", JsonParser.parseString("[]")) }),
            url(profile { addProperty("maxStreams", "5") }),
            url(profile { addProperty("maxStreams", 201) }),
            url(profile { add("indexPastes", JsonParser.parseString("[\"../../secret\"]")) }),
        )) assertNull(AlkoscanPluginProfile.parse(invalid))
    }

    @Test fun `the profile bound counts UTF8 bytes and does not accept a large secret payload`() {
        val oversized = profile { add("preferences", JsonObject().apply { addProperty("preferredWords", "é".repeat(9000)) }) }
        assertTrue(oversized.toByteArray(Charsets.UTF_8).size > AlkoscanPluginUrls.MAX_PROFILE_BYTES)
        assertNull(AlkoscanPluginProfile.parse(url(oversized)))
    }

    @Test fun `a changed private profile replaces only its own validated repository`() {
        val original = url(profile())
        val changed = url(profile { addProperty("maxStreams", 8) })
        assertTrue(AlkoscanPluginUrls.sameProfileRepository(original, changed))
        assertFalse(AlkoscanPluginUrls.sameProfileRepository(base, changed))
        assertFalse(AlkoscanPluginUrls.sameProfileRepository(original, "$base#alkoscan=invalid"))
        assertFalse(AlkoscanPluginUrls.sameProfileRepository(original, changed.replace("/nuvio/", "/another/")))
    }

    @Test fun `catalog identity ignores playback preferences and debrid credentials but follows sources and Paste access`() {
        fun fingerprint(change: JsonObject.() -> Unit = {}): String = AlkoscanPluginProfile.parse(url(profile(change)))!!.sourceFingerprint
        val original = fingerprint()
        assertEquals(original, fingerprint {
            addProperty("allDebridApiKey", "fixture-replacement-debrid-key")
            addProperty("maxStreams", 9)
            add("preferences", JsonObject().apply { addProperty("displayMode", "direct") })
        })
        assertNotEquals(original, fingerprint { addProperty("pasteApiKey", "fixture-new-paste-access") })
        assertNotEquals(original, fingerprint { add("indexPastes", JsonParser.parseString("[\"another-index\"]")) })
        assertEquals(64, original.length)
    }

    @Test fun `only the Alkoscan provider and exact Paste destinations receive the larger network budget`() {
        assertTrue(AlkoscanPluginUrls.isProvider("local-uuid:alkoscan"))
        assertFalse(AlkoscanPluginUrls.isProvider("local-uuid:alkoscan-other"))
        assertFalse(AlkoscanPluginUrls.isProvider("local-uuid:other:alkoscan"))
        assertEquals(10_000_000, AlkoscanPluginUrls.fetchLimit("https://paste.lesalkodiques.com/raw/fixture-paste"))
        assertEquals(64_000_000, AlkoscanPluginUrls.fetchLimit("https://paste.lesalkodiques.com/api.php"))
        for (value in listOf("https://api.alldebrid.com/v4/link/unlock", "https://paste.lesalkodiques.com.evil.invalid/api.php", "http://paste.lesalkodiques.com/api.php", "https://name@paste.lesalkodiques.com/api.php", "https://paste.lesalkodiques.com:443/api.php", "https://paste.lesalkodiques.com/other")) {
            assertEquals(1024 * 1024, AlkoscanPluginUrls.fetchLimit(value))
        }
    }

    @Test fun `IMDb movie and episode requests preserve the base ID and reject ambiguous formats`() {
        assertEquals("tt0133093", AlkoscanPluginUrls.imdbBaseId("tt0133093", "movie"))
        assertEquals("tt0903747", AlkoscanPluginUrls.imdbBaseId("tt0903747:2:3", "series"))
        assertEquals("tt0903747", AlkoscanPluginUrls.imdbBaseId("tt0903747:0:1", "tv"))
        for (invalid in listOf("tt0133093:1:1", "tt0133093/1/1", "tt0133093?x=1", "tt123", "TT0133093", "603", "tmdb:603", "kitsu:123")) {
            assertNull(AlkoscanPluginUrls.imdbBaseId(invalid, "movie"))
        }
        for (invalid in listOf("tt0903747:2", "tt0903747:two:3", "tt0903747:2:3:4")) {
            assertNull(AlkoscanPluginUrls.imdbBaseId(invalid, "series"))
        }
        assertNull(AlkoscanPluginUrls.imdbBaseId("tt0903747", "anime"))
    }

    @Test fun `the raw IMDb route is exclusive to an enabled configured Alkoscan JavaScript provider`() {
        val repository = PluginRepository("fixture-repo", "Alkoscan", url(profile()))
        val scraper = configuredScraper(repository.id)
        fun route(candidate: ScraperInfo = scraper, repo: PluginRepository? = repository) =
            AlkoscanPluginUrls.configuredImdbId("tt0903747:2:3", "series", candidate, repo)
        assertEquals("tt0903747", route())
        assertNull(route(scraper.copy(id = "fixture-repo:other")))
        assertNull(route(scraper.copy(type = RepositoryType.EXTERNAL_DEX)))
        assertNull(route(scraper.copy(enabled = false)))
        assertNull(route(scraper.copy(manifestEnabled = false)))
        assertNull(route(scraper.copy(supportedTypes = listOf("movie"))))
        assertNull(route(repo = repository.copy(enabled = false)))
        assertNull(route(repo = repository.copy(type = RepositoryType.EXTERNAL_DEX)))
        assertNull(route(repo = repository.copy(id = "different-profile-repository")))
        assertNull(route(repo = repository.copy(url = base)))
        assertNull(route(repo = null))
    }

    @Test fun `playback sessions change with preferences or debrid access while catalogue source identity stays stable`() {
        val original = PluginRepository("fixture-repo", "Alkoscan", url(profile()))
        val preferences = original.copy(url = url(profile {
            add("preferences", JsonObject().apply { addProperty("displayMode", "direct") })
        }))
        val access = original.copy(url = url(profile { addProperty("allDebridApiKey", "fixture-new-debrid-access") }))
        fun streamKey(repository: PluginRepository) = AlkoscanPluginUrls.streamProfileFingerprint(listOf(configuredScraper()), listOf(repository))!!
        assertNotEquals(streamKey(original), streamKey(preferences))
        assertNotEquals(streamKey(original), streamKey(access))
        assertEquals(64, streamKey(original).length)
        assertFalse(streamKey(original).contains("fixture-private-debrid-key"))
        val catalogueKey = AlkoscanPluginProfile.parse(original.url)!!.sourceFingerprint
        assertEquals(catalogueKey, AlkoscanPluginProfile.parse(preferences.url)!!.sourceFingerprint)
        assertEquals(catalogueKey, AlkoscanPluginProfile.parse(access.url)!!.sourceFingerprint)
    }

    @Test fun `unrelated and inactive providers do not add private profile state to the playback session`() {
        val original = PluginRepository("fixture-repo", "Alkoscan", url(profile()))
        val other = PluginRepository("other-repo", "Other", "https://example.invalid/other/manifest.json#fixture-other")
        val scrapers = listOf(configuredScraper(), configuredScraper("other-repo").copy(id = "other-repo:other"))
        val originalKey = AlkoscanPluginUrls.streamProfileFingerprint(scrapers, listOf(original, other))
        assertNotNull(originalKey)
        assertEquals(originalKey, AlkoscanPluginUrls.streamProfileFingerprint(scrapers, listOf(original, other.copy(url = "https://example.invalid/changed"))))
        assertNull(AlkoscanPluginUrls.streamProfileFingerprint(scrapers, listOf(original.copy(enabled = false), other)))
        assertNull(AlkoscanPluginUrls.streamProfileFingerprint(scrapers, listOf(original.copy(url = base), other)))
        assertNull(AlkoscanPluginUrls.streamProfileFingerprint(scrapers.drop(1), listOf(original, other)))
    }
}
