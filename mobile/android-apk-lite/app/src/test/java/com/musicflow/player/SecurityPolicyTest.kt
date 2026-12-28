package com.musicflow.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SecurityPolicyTest {

    @Test
    fun hostGuardAllowsLoopbackOnly() {
        assertTrue(SecurityPolicy.isAllowedHost(null))
        assertTrue(SecurityPolicy.isAllowedHost(""))
        assertTrue(SecurityPolicy.isAllowedHost("127.0.0.1:8765"))
        assertTrue(SecurityPolicy.isAllowedHost("localhost:8765"))
        assertTrue(SecurityPolicy.isAllowedHost("[::1]:8765"))
        assertFalse(SecurityPolicy.isAllowedHost("127.0.0.1.evil.com"))
        assertFalse(SecurityPolicy.isAllowedHost("evil.example:8765"))
        assertFalse(SecurityPolicy.isAllowedHost("[invalid"))
    }

    @Test
    fun originGuardRequiresExactSchemeHostAndPort() {
        assertTrue(SecurityPolicy.isAllowedLocalOrigin("http://127.0.0.1:8765", 8765))
        assertTrue(SecurityPolicy.isAllowedLocalOrigin("http://localhost:8765", 8765))
        assertFalse(SecurityPolicy.isAllowedLocalOrigin("http://127.0.0.1", 8765))
        assertFalse(SecurityPolicy.isAllowedLocalOrigin("http://127.0.0.1:9999", 8765))
        assertFalse(SecurityPolicy.isAllowedLocalOrigin("https://127.0.0.1:8765", 8765))
        assertFalse(SecurityPolicy.isAllowedLocalOrigin("http://127.0.0.1.evil.com:8765", 8765))
        assertFalse(SecurityPolicy.isAllowedLocalOrigin(null, 8765))
    }

    @Test
    fun artworkUrlResolverBlocksUnsafeSchemesAndHosts() {
        assertEquals("https://i.ytimg.com/vi/abc/hq.jpg", SecurityPolicy.resolveSafeArtworkUrl("https://i.ytimg.com/vi/abc/hq.jpg"))
        assertEquals("https://i.ytimg.com/vi/abc/hq.jpg", SecurityPolicy.resolveSafeArtworkUrl("//i.ytimg.com/vi/abc/hq.jpg"))
        assertEquals("http://127.0.0.1:8765/icons/icon-192.png", SecurityPolicy.resolveSafeArtworkUrl("/icons/icon-192.png", 8765))
        assertNotNull(SecurityPolicy.resolveSafeArtworkUrl("http://localhost:8765/art.jpg", 8765))
        assertNull(SecurityPolicy.resolveSafeArtworkUrl("file:///etc/passwd"))
        assertNull(SecurityPolicy.resolveSafeArtworkUrl("javascript:alert(1)"))
        assertNull(SecurityPolicy.resolveSafeArtworkUrl("http://evil.example/art.jpg", 8765))
        assertNull(SecurityPolicy.resolveSafeArtworkUrl("http://127.0.0.1:9999/art.jpg", 8765))
    }

    @Test
    fun sampleSizeDownsamplesOversizedArtwork() {
        assertEquals(1, SecurityPolicy.calculateInSampleSize(480, 360, 512))
        assertEquals(1, SecurityPolicy.calculateInSampleSize(512, 512, 512))
        assertEquals(2, SecurityPolicy.calculateInSampleSize(1024, 768, 512))
        assertEquals(4, SecurityPolicy.calculateInSampleSize(2048, 2048, 512))
        assertEquals(8, SecurityPolicy.calculateInSampleSize(4096, 4096, 512))
    }
}
