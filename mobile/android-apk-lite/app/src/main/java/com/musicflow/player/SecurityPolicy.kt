package com.musicflow.player

import java.net.URI

/**
 * Pure JVM security and media decoding helpers shared by LocalServer and PlaybackService.
 */
object SecurityPolicy {

    fun isAllowedHost(hostHeader: String?): Boolean {
        if (hostHeader.isNullOrBlank()) return true
        val h = hostHeader.trim().lowercase()
        val hostOnly = if (h.startsWith("[")) {
            val close = h.indexOf(']')
            if (close == -1) return false
            h.substring(0, close + 1)
        } else {
            h.substringBefore(':')
        }
        return hostOnly == "127.0.0.1" || hostOnly == "localhost" || hostOnly == "[::1]"
    }

    fun isAllowedLocalOrigin(origin: String?, serverPort: Int): Boolean {
        val raw = origin?.trim() ?: return false
        if (raw.isEmpty()) return false
        return try {
            val u = URI(raw)
            val scheme = u.scheme?.lowercase()
            val host = u.host?.lowercase()
            scheme == "http" && (host == "127.0.0.1" || host == "localhost") && u.port == serverPort
        } catch (_: Exception) {
            false
        }
    }

    fun resolveSafeArtworkUrl(artworkUrl: String?, localPort: Int = 8765): String? {
        val raw = artworkUrl?.trim() ?: return null
        if (raw.isEmpty()) return null
        val candidate = when {
            raw.startsWith("//") -> "https:$raw"
            raw.startsWith("/") -> "http://127.0.0.1:$localPort$raw"
            else -> raw
        }
        return try {
            val u = URI(candidate)
            val scheme = u.scheme?.lowercase()
            val host = u.host?.lowercase()
            when {
                scheme == "https" && !host.isNullOrBlank() -> candidate
                scheme == "http" && (host == "127.0.0.1" || host == "localhost") && (u.port == localPort || u.port == -1) -> candidate
                else -> null
            }
        } catch (_: Exception) {
            null
        }
    }

    fun calculateInSampleSize(width: Int, height: Int, maxDim: Int = 512): Int {
        if (width <= 0 || height <= 0 || maxDim <= 0) return 1
        var sample = 1
        var w = width
        var h = height
        while (w > maxDim || h > maxDim) {
            sample *= 2
            w /= 2
            h /= 2
        }
        return sample
    }
}
