package com.musicflow.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamHealthTest {

    @Test
    fun urlExpiryDetectionHandlesFuturePastAndMissing() {
        val now = 1_700_000_000_000L
        val futureSec = (now / 1000L) + 3600L
        val pastSec = (now / 1000L) - 120L

        assertEquals(futureSec * 1000L, StreamHealth.parseUrlExpiryMs("https://rr1.googlevideo.com/videoplayback?expire=$futureSec&itag=140"))
        assertNull(StreamHealth.parseUrlExpiryMs("https://example.com/audio.mp3"))
        assertFalse(StreamHealth.isUrlExpired("https://rr1.googlevideo.com/videoplayback?expire=$futureSec&itag=140", 60_000L, now))
        assertTrue(StreamHealth.isUrlExpired("https://rr1.googlevideo.com/videoplayback?expire=$pastSec&itag=140", 60_000L, now))
    }

    @Test
    fun contentTypeValidationBlocksErrorPages() {
        assertTrue(StreamHealth.isValidAudioContentType("audio/mp4; codecs=\"mp4a.40.2\""))
        assertTrue(StreamHealth.isValidAudioContentType("audio/webm"))
        assertTrue(StreamHealth.isValidAudioContentType("application/octet-stream"))
        assertFalse(StreamHealth.isValidAudioContentType("text/html; charset=utf-8"))
        assertFalse(StreamHealth.isValidAudioContentType("application/json"))
        assertFalse(StreamHealth.isValidAudioContentType("text/plain"))
        assertFalse(StreamHealth.isValidAudioContentType("image/png"))
        assertTrue(StreamHealth.isValidVideoContentType("video/mp4"))
        assertFalse(StreamHealth.isValidVideoContentType("text/html"))
    }

    @Test
    fun mediaSnifferDistinguishesAudioContainersFromHtmlErrors() {
        assertEquals(false, StreamHealth.sniff("<!DOCTYPE html><html>err</html>".toByteArray()).valid)
        assertEquals(false, StreamHealth.sniff("{\"error\":\"blocked\"}".toByteArray()).valid)
        assertEquals(false, StreamHealth.sniff("<?xml version=\"1.0\"?>".toByteArray()).valid)
        assertEquals(false, StreamHealth.sniff(ByteArray(0)).valid)

        val m4a = byteArrayOf(0, 0, 0, 0x18, 'f'.code.toByte(), 't'.code.toByte(), 'y'.code.toByte(), 'p'.code.toByte(), 'M'.code.toByte(), '4'.code.toByte(), 'A'.code.toByte(), ' '.code.toByte(), 0, 0, 0, 0)
        assertEquals("audio/mp4", StreamHealth.sniff(m4a).mime)
        assertEquals("m4a", StreamHealth.resolveAudioExtension("application/octet-stream", StreamHealth.sniff(m4a)).first)

        val webm = byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte(), 0, 0, 0, 0, 0, 0, 0, 0)
        assertEquals("audio/webm", StreamHealth.sniff(webm).mime)
        assertEquals("webm", StreamHealth.resolveAudioExtension("audio/webm", StreamHealth.sniff(webm)).first)

        val id3 = "ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000".toByteArray()
        assertEquals("audio/mpeg", StreamHealth.sniff(id3).mime)
    }

    @Test
    fun balancedJsonExtractorIgnoresScriptTokensInsideStrings() {
        val html = "<script>var ytInitialData = {\"title\":\"bad ;</script> string\",\"nested\":{\"ok\":true}};</script>"
        val extracted = StreamHealth.extractJsonObject(html, "ytInitialData")
        assertNotNull(extracted)
        assertEquals("{\"title\":\"bad ;</script> string\",\"nested\":{\"ok\":true}}", extracted)
    }

    @Test
    fun hostHealthRegistryDemotesFailuresAndResetsOnNetworkChange() {
        val reg = StreamHealth.HostHealthRegistry()
        val now = 1_700_000_000_000L
        reg.recordSuccess("https://fast.example", 150L)
        reg.recordFailure("https://dead.example", "502", now)

        val ordered = reg.orderHosts(listOf("https://dead.example", "https://new.example", "https://fast.example"), now)
        assertEquals("https://fast.example", ordered.first())
        assertEquals("https://dead.example", ordered.last())
        assertFalse(reg.isHealthy("https://dead.example", now + 1000L))
        assertTrue(reg.isHealthy("https://dead.example", now + 31_000L))

        reg.recordFailure("https://dead.example", "503", now + 31_000L)
        assertFalse(reg.isHealthy("https://dead.example", now + 60_000L))

        reg.resetCooldowns()
        assertTrue(reg.isHealthy("https://dead.example", now + 60_000L))
    }
}
