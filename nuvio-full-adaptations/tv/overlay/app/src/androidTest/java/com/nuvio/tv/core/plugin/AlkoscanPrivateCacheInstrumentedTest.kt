package com.nuvio.tv.core.plugin

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.UUID

/** Device-only check of Android AtomicFile, with entirely fictitious data. */
class AlkoscanPrivateCacheInstrumentedTest {
    @Test fun privateCacheSurvivesReopeningAndSeparatesProfiles() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val root = File(context.cacheDir, "alkoscan-test-${UUID.randomUUID()}")
        val firstFile = File(root, "p1/source.json")
        val otherFile = File(root, "p2/source.json")
        try {
            val first = AlkoscanPrivateCache(firstFile)
            assertNull(first.read())
            assertTrue(first.write("{\"fixture\":1}"))
            assertEquals("{\"fixture\":1}", AlkoscanPrivateCache(firstFile).read())
            assertNull(AlkoscanPrivateCache(otherFile).read())
            assertTrue(first.write("{\"fixture\":2}"))
            assertEquals("{\"fixture\":2}", first.read())
        } finally {
            require(root.canonicalFile.parentFile == context.cacheDir.canonicalFile)
            root.deleteRecursively()
        }
    }
}
