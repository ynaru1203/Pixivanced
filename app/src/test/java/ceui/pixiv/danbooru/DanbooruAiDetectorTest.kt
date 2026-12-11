package ceui.pixiv.danbooru

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DanbooruAiDetectorTest {

    @Test
    fun `containsAiMarker detects ai-generated and ai-assisted case-insensitively`() {
        assertTrue(DanbooruAiDetector.containsAiMarker("This artist posts ai-generated works."))
        assertTrue(DanbooruAiDetector.containsAiMarker("Tag: AI-GENERATED"))
        assertTrue(DanbooruAiDetector.containsAiMarker("Uses Ai-Assisted coloring."))
        assertFalse(DanbooruAiDetector.containsAiMarker("Traditional digital illustrator."))
        assertFalse(DanbooruAiDetector.containsAiMarker(""))
        assertFalse(DanbooruAiDetector.containsAiMarker(null))
    }

    @Test
    fun `DanbooruArtistRecord encode and decode round-trips with and without danbooruArtistId`() {
        val withId = DanbooruArtistRecord(
            pixivUserId = 59290023L,
            danbooruArtistId = 666767L,
            isAi = true,
            checkedAtMs = 1_700_000_000_000L,
        )
        assertEquals(withId, DanbooruArtistRecord.decode(59290023L, withId.encode()))

        val withoutId = DanbooruArtistRecord(
            pixivUserId = 12345L,
            danbooruArtistId = null,
            isAi = false,
            checkedAtMs = 1_700_000_000_000L,
        )
        val decoded = DanbooruArtistRecord.decode(12345L, withoutId.encode())
        assertEquals(withoutId, decoded)
        assertNull(decoded?.danbooruArtistId)
    }

    @Test
    fun `shouldRecheckRecord only rechecks non-AI artists at most once per day`() {
        val now = 10_000_000_000L
        assertTrue(DanbooruAiDetector.shouldRecheckRecord(null, now))

        val aiArtist = DanbooruArtistRecord(1L, 10L, isAi = true, checkedAtMs = now - DanbooruAiDetector.ONE_DAY_MS * 10)
        assertFalse(DanbooruAiDetector.shouldRecheckRecord(aiArtist, now))

        val recentNonAi = DanbooruArtistRecord(2L, 20L, isAi = false, checkedAtMs = now - DanbooruAiDetector.ONE_DAY_MS + 1000L)
        assertFalse(DanbooruAiDetector.shouldRecheckRecord(recentNonAi, now))

        val staleNonAi = DanbooruArtistRecord(3L, 30L, isAi = false, checkedAtMs = now - DanbooruAiDetector.ONE_DAY_MS)
        assertTrue(DanbooruAiDetector.shouldRecheckRecord(staleNonAi, now))
    }

    @Test
    fun `buildArtistLookupUrl formats pixiv user url_matches query`() {
        assertEquals(
            "https://danbooru.donmai.us/artists.json?search[url_matches]=https://www.pixiv.net/users/59290023&only=id,name,wiki_page",
            DanbooruAiDetector.buildArtistLookupUrl(59290023L),
        )
    }
}
