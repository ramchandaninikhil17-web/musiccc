package com.musicflow.player

import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min
import kotlin.math.pow

/**
 * Pure JVM streaming health, validation, sniffing, URL expiry, and host
 * circuit-breaker helpers shared by LocalServer and DownloadEngine.
 */
object StreamHealth {

    data class SniffResult(
        val valid: Boolean?,
        val reason: String?,
        val mime: String?,
        val ext: String?
    )

    data class HostStats(
        @Volatile var successes: Int = 0,
        @Volatile var failures: Int = 0,
        @Volatile var consecutiveFailures: Int = 0,
        @Volatile var cooldownUntilMs: Long = 0L,
        @Volatile var lastLatencyMs: Long = 0L,
        @Volatile var lastError: String? = null
    )

    private val EXPIRE_PARAM_REGEX = Regex("""[?&/]expire[=/](\d{9,12})(?:[?&/]|$)""", RegexOption.IGNORE_CASE)

    fun parseUrlExpiryMs(url: String?): Long? {
        if (url.isNullOrBlank()) return null
        return try {
            val uri = URI(url)
            val query = uri.rawQuery
            if (!query.isNullOrEmpty()) {
                for (pair in query.split('&')) {
                    if (pair.startsWith("expire=")) {
                        val v = pair.substringAfter("expire=").trim()
                        if (v.matches(Regex("""\d{9,12}"""))) return v.toLong() * 1000L
                    }
                }
            }
            EXPIRE_PARAM_REGEX.find(url)?.groupValues?.get(1)?.toLongOrNull()?.times(1000L)
        } catch (_: Exception) {
            EXPIRE_PARAM_REGEX.find(url)?.groupValues?.get(1)?.toLongOrNull()?.times(1000L)
        }
    }

    fun isUrlExpired(url: String?, skewMs: Long = 60_000L, nowMs: Long = System.currentTimeMillis()): Boolean {
        val expMs = parseUrlExpiryMs(url) ?: return false
        return nowMs + skewMs >= expMs
    }

    fun normalizeContentType(contentType: String?): String {
        return (contentType ?: "").substringBefore(';').trim().lowercase()
    }

    fun isValidAudioContentType(contentType: String?): Boolean {
        val mime = normalizeContentType(contentType)
        if (mime.isEmpty()) return true // verified by magic bytes
        if (mime.startsWith("text/") ||
            mime == "application/json" ||
            mime == "application/xml" ||
            mime == "application/javascript" ||
            mime == "application/xhtml+xml" ||
            mime.startsWith("image/")
        ) {
            return false
        }
        return mime.startsWith("audio/") ||
            mime == "video/mp4" ||
            mime == "video/webm" ||
            mime == "video/ogg" ||
            mime == "video/3gpp" ||
            mime == "application/octet-stream" ||
            mime == "binary/octet-stream"
    }

    fun isValidVideoContentType(contentType: String?): Boolean {
        val mime = normalizeContentType(contentType)
        if (mime.isEmpty()) return true
        if (mime.startsWith("text/") ||
            mime == "application/json" ||
            mime == "application/xml" ||
            mime == "application/xhtml+xml" ||
            mime.startsWith("image/")
        ) {
            return false
        }
        return mime.startsWith("video/") ||
            mime == "application/octet-stream" ||
            mime == "binary/octet-stream"
    }

    fun sniff(bytes: ByteArray, length: Int = bytes.size): SniffResult {
        val n = min(length, bytes.size)
        if (n <= 0) return SniffResult(false, "empty", null, null)

        val headLen = min(n, 64)
        val headText = String(bytes, 0, headLen, Charsets.UTF_8)
            .trimStart('\uFEFF', ' ', '\t', '\r', '\n')
            .lowercase()

        if (headText.startsWith("<!doctype html") ||
            headText.startsWith("<html") ||
            headText.startsWith("<?xml") ||
            headText.startsWith("<error") ||
            headText.startsWith("<head") ||
            headText.startsWith("{\"error\"") ||
            headText.startsWith("{\"status\"") ||
            headText.startsWith("{\"message\"") ||
            headText.startsWith("403 forbidden") ||
            headText.startsWith("404 not found") ||
            headText.startsWith("502 bad gateway") ||
            headText.startsWith("access denied")
        ) {
            return SniffResult(false, "error-page", null, null)
        }

        // MP4 / M4A (ftyp box at offset 4)
        if (n >= 12 &&
            bytes[4] == 'f'.code.toByte() &&
            bytes[5] == 't'.code.toByte() &&
            bytes[6] == 'y'.code.toByte() &&
            bytes[7] == 'p'.code.toByte()
        ) {
            val brand = String(bytes, 8, 4, Charsets.US_ASCII).lowercase()
            val isAudio = brand.startsWith("m4a") || brand.startsWith("m4b") || brand.startsWith("dash") || brand.startsWith("iso5")
            return SniffResult(true, null, if (isAudio) "audio/mp4" else "video/mp4", if (isAudio) "m4a" else "mp4")
        }

        // WebM / Matroska (EBML header)
        if (n >= 4 &&
            (bytes[0].toInt() and 0xFF) == 0x1A &&
            (bytes[1].toInt() and 0xFF) == 0x45 &&
            (bytes[2].toInt() and 0xFF) == 0xDF &&
            (bytes[3].toInt() and 0xFF) == 0xA3
        ) {
            return SniffResult(true, null, "audio/webm", "webm")
        }

        // MP3 with ID3 tag
        if (n >= 3 &&
            bytes[0] == 'I'.code.toByte() &&
            bytes[1] == 'D'.code.toByte() &&
            bytes[2] == '3'.code.toByte()
        ) {
            return SniffResult(true, null, "audio/mpeg", "mp3")
        }

        // OGG
        if (n >= 4 &&
            bytes[0] == 'O'.code.toByte() &&
            bytes[1] == 'g'.code.toByte() &&
            bytes[2] == 'g'.code.toByte() &&
            bytes[3] == 'S'.code.toByte()
        ) {
            return SniffResult(true, null, "audio/ogg", "ogg")
        }

        // FLAC
        if (n >= 4 &&
            bytes[0] == 'f'.code.toByte() &&
            bytes[1] == 'L'.code.toByte() &&
            bytes[2] == 'a'.code.toByte() &&
            bytes[3] == 'C'.code.toByte()
        ) {
            return SniffResult(true, null, "audio/flac", "flac")
        }

        // WAV (RIFF....WAVE)
        if (n >= 12 &&
            bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'A'.code.toByte() &&
            bytes[10] == 'V'.code.toByte() &&
            bytes[11] == 'E'.code.toByte()
        ) {
            return SniffResult(true, null, "audio/wav", "wav")
        }

        // MPEG/AAC frame sync
        if (n >= 2 && (bytes[0].toInt() and 0xFF) == 0xFF && (bytes[1].toInt() and 0xE0) == 0xE0) {
            val versionBits = (bytes[1].toInt() shr 3) and 0x03
            val layerBits = (bytes[1].toInt() shr 1) and 0x03
            if (versionBits != 0x01 && layerBits != 0x00) {
                return SniffResult(true, null, "audio/mpeg", "mp3")
            }
            if (layerBits == 0x00 && (versionBits == 0x02 || versionBits == 0x03)) {
                return SniffResult(true, null, "audio/aac", "aac")
            }
        }

        if (n < 12) return SniffResult(null, "insufficient-data", null, null)
        return SniffResult(true, "unknown-binary", null, null)
    }

    fun resolveAudioExtension(contentType: String?, sniffed: SniffResult?): Pair<String, String> {
        val norm = normalizeContentType(contentType)
        return when {
            sniffed?.ext != null && sniffed.mime != null && sniffed.mime.startsWith("audio/") ->
                sniffed.ext to sniffed.mime
            norm.contains("webm") -> "webm" to "audio/webm"
            norm.contains("ogg") || norm.contains("opus") -> "ogg" to "audio/ogg"
            norm.contains("flac") -> "flac" to "audio/flac"
            norm.contains("wav") -> "wav" to "audio/wav"
            norm.contains("mp4") || norm.contains("m4a") || norm.contains("aac") -> "m4a" to "audio/mp4"
            norm.contains("mpeg") || norm.contains("mp3") -> "mp3" to "audio/mpeg"
            else -> "m4a" to "audio/mp4"
        }
    }

    /**
     * Extracts a balanced JSON object starting after [marker] (e.g. "ytInitialData").
     * Immune to "};" or ";</script>" appearing inside video title strings.
     */
    fun extractJsonObject(source: String, marker: String): String? {
        val idx = source.indexOf(marker)
        if (idx == -1) return null
        val start = source.indexOf('{', idx)
        if (start == -1) return null

        var depth = 0
        var inString = false
        var escaped = false
        for (i in start until source.length) {
            val ch = source[i]
            if (inString) {
                if (escaped) {
                    escaped = false
                } else if (ch == '\\') {
                    escaped = true
                } else if (ch == '"') {
                    inString = false
                }
                continue
            }
            when (ch) {
                '"' -> inString = true
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) return source.substring(start, i + 1)
                }
            }
        }
        return null
    }

    class HostHealthRegistry {
        private val stats = ConcurrentHashMap<String, HostStats>()

        private fun getOrCreate(host: String): HostStats {
            return stats.getOrPut(host) { HostStats() }
        }

        fun recordSuccess(host: String, latencyMs: Long = 0L) {
            if (host.isBlank()) return
            val s = getOrCreate(host)
            synchronized(s) {
                s.successes++
                s.consecutiveFailures = 0
                s.cooldownUntilMs = 0L
                s.lastError = null
                if (latencyMs > 0L) s.lastLatencyMs = latencyMs
            }
        }

        fun recordFailure(host: String, error: String? = null, nowMs: Long = System.currentTimeMillis()) {
            if (host.isBlank()) return
            val s = getOrCreate(host)
            synchronized(s) {
                s.failures++
                s.consecutiveFailures++
                val sec = min(300.0, 30.0 * 2.0.pow((s.consecutiveFailures - 1).coerceAtLeast(0))).toLong()
                s.cooldownUntilMs = nowMs + sec * 1000L
                s.lastError = error?.take(120)
            }
        }

        fun isHealthy(host: String, nowMs: Long = System.currentTimeMillis()): Boolean {
            val s = stats[host] ?: return true
            return nowMs >= s.cooldownUntilMs
        }

        fun orderHosts(hosts: List<String>, nowMs: Long = System.currentTimeMillis()): List<String> {
            return hosts.distinct().sortedByDescending { host ->
                val s = stats[host]
                if (s == null) {
                    500.0
                } else if (nowMs < s.cooldownUntilMs) {
                    -10000.0 - s.consecutiveFailures * 100.0
                } else {
                    val total = s.successes + s.failures
                    val rate = if (total > 0) s.successes.toDouble() / total.toDouble() else 0.5
                    val latPenalty = if (s.lastLatencyMs > 0L) min(300.0, s.lastLatencyMs / 25.0) else 100.0
                    rate * 1000.0 - latPenalty
                }
            }
        }

        fun resetCooldowns() {
            for (s in stats.values) {
                synchronized(s) {
                    s.cooldownUntilMs = 0L
                    s.consecutiveFailures = 0
                }
            }
        }

        fun snapshot(nowMs: Long = System.currentTimeMillis()): Map<String, Map<String, Any?>> {
            val out = LinkedHashMap<String, Map<String, Any?>>()
            for ((host, s) in stats) {
                out[host] = mapOf(
                    "successes" to s.successes,
                    "failures" to s.failures,
                    "consecutiveFailures" to s.consecutiveFailures,
                    "coolingDown" to (nowMs < s.cooldownUntilMs),
                    "lastLatencyMs" to s.lastLatencyMs,
                    "lastError" to s.lastError
                )
            }
            return out
        }
    }
}
