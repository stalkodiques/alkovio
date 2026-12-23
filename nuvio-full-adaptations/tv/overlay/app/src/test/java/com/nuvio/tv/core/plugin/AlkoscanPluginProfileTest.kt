package com.nuvio.tv.core.plugin

import com.google.gson.JsonObject
import com.google.gson.JsonParser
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
}
