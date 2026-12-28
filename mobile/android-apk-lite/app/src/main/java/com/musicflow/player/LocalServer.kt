package com.musicflow.player

import android.content.Context
import android.content.res.AssetManager
import android.util.Log
import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import fi.iki.elonen.NanoHTTPD
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.PushbackInputStream
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.regex.Pattern

/**
 * High-performance standalone HTTP server running 100% inside the Android APK.
 *
 * - Serves bundled web frontend from assets/public/
 * - Instant on-device YouTube Search scraping + multi-instance Invidious fallback
 * - Full LRCLIB Synced & Plain Lyrics integration
 * - Google Suggest auto-complete endpoint
 * - On-device personalized recommendations & mood-mix generator
 * - Audio streaming & download proxy with Range header seeking
 * - On-device SharedPreferences user data persistence
 * - ZERO connection to PC needed: 100% standalone on Wi-Fi and mobile data
 */
class LocalServer(
    private val context: Context,
    port: Int = 8765
) : NanoHTTPD("127.0.0.1", port) {

    private val serverPort: Int = port

    companion object {
        private const val TAG = "LocalServer"
        private val gson = Gson()

        private val DEFAULT_INVIDIOUS = listOf(
            "https://yt.chocolatemoo53.com",
            "https://invidious.f5.si",
            "https://inv.nadeko.net",
            "https://invidious.nerdvpn.de",
            "https://invidious.tiekoetter.com"
        )

        private const val CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        private const val VISIONOS_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val VISITOR_TTL_MS = 4 * 60 * 60 * 1000L
        private val LRC_TIMESTAMP_PATTERN = Pattern.compile("\\[(\\d{2}):(\\d{2})(?:\\.(\\d{2,3}))?\\](.*)")
    }

    private val sharedPool = ConnectionPool(12, 5, TimeUnit.MINUTES)

    private val innerTubeClient = OkHttpClient.Builder()
        .connectionPool(sharedPool)
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val httpClient = OkHttpClient.Builder()
        .connectionPool(sharedPool)
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(3500, TimeUnit.MILLISECONDS)
        .followRedirects(true)
        .build()

    private val streamProxyClient = OkHttpClient.Builder()
        .connectionPool(sharedPool)
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    @Volatile var downloadEngine: DownloadEngine? = null
    private val staticAssetCache = ConcurrentHashMap<String, ByteArray>()
    private val prefetchInFlight = ConcurrentHashMap<String, Boolean>()
    private val playerInFlight = ConcurrentHashMap<String, Any>()
    private val playerCache = ConcurrentHashMap<String, CacheEntry>()

    @Volatile private var cachedVisitorData: String = ""
    private val visitorDataFetchedAt = AtomicLong(0L)
    private val visitorLock = Any()
    private val innerTubeSuccesses = AtomicInteger(0)
    private val innerTubeFailures = AtomicInteger(0)

    private val hostHealth = StreamHealth.HostHealthRegistry()
    private val activeStreams = AtomicInteger(0)
    private val errorPagesBlocked = AtomicInteger(0)
    private val streamFailures = AtomicInteger(0)
    private val userDataLock = Any()
    @Volatile private var stopped = false

    private val invidiousInstances = CopyOnWriteArrayList(DEFAULT_INVIDIOUS)
    private val currentInstanceIdx = AtomicInteger(0)

    private val searchCache = ConcurrentHashMap<String, CacheEntry>()
    private val audioUrlCache = ConcurrentHashMap<String, CacheEntry>()
    private val lyricsCache = ConcurrentHashMap<String, CacheEntry>()
    private val assets: AssetManager = context.assets
    private val hyperStream = HyperStreamEngine(httpClient, streamProxyClient)
    private val trackMetaCache = ConcurrentHashMap<String, Triple<String, String, Long>>() // ytId -> (title, artist, durationSec)

    data class CacheEntry(val data: Any, val ts: Long = System.currentTimeMillis(), val expiresAtMs: Long? = null)
    data class CandidateVideo(val obj: JsonObject, val height: Int, val fps: Int, val bitrate: Long)
    data class StreamCandidate(
        val url: String,
        val userAgent: String = VISIONOS_UA,
        val mimeType: String? = null,
        val contentLength: Long = -1L,
        val bitrateLabel: String = "128kbps-AAC",
        val source: String = "youtube-visionos"
    )

    init {
        Thread({
            getVisitorData(forceRefresh = false)
            refreshInvidiousInstances()
        }, "mf-inv-refresh").apply {
            isDaemon = true
            start()
        }
    }

    override fun stop() {
        stopped = true
        try { hyperStream.shutdown() } catch (_: Exception) {}
        try { innerTubeClient.dispatcher.cancelAll() } catch (_: Exception) {}
        try { httpClient.dispatcher.cancelAll() } catch (_: Exception) {}
        try { streamProxyClient.dispatcher.cancelAll() } catch (_: Exception) {}
        try { sharedPool.evictAll() } catch (_: Exception) {}
        super.stop()
    }

    fun onNetworkChanged() {
        hostHealth.resetCooldowns()
        try { sharedPool.evictAll() } catch (_: Exception) {}
        if (!stopped) {
            Thread({
                getVisitorData(forceRefresh = true)
                refreshInvidiousInstances()
            }, "mf-inv-net-refresh").apply {
                isDaemon = true
                start()
            }
        }
    }

    // ── Direct YouTube InnerTube Engine (Zero Invidious/Piped dependency, <300ms) ──

    private fun getVisitorData(forceRefresh: Boolean = false): String {
        val now = System.currentTimeMillis()
        val cur = cachedVisitorData
        if (!forceRefresh && cur.isNotEmpty() && now - visitorDataFetchedAt.get() < VISITOR_TTL_MS) {
            return cur
        }
        synchronized(visitorLock) {
            val recheck = cachedVisitorData
            if (!forceRefresh && recheck.isNotEmpty() && System.currentTimeMillis() - visitorDataFetchedAt.get() < VISITOR_TTL_MS) {
                return recheck
            }
            // Fast primary: youtubei/v1/visitor_id (~200-400ms)
            try {
                val payload = """{"context":{"client":{"clientName":"WEB","clientVersion":"2.20250201.00.00"}}}"""
                val req = Request.Builder()
                    .url("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false")
                    .post(payload.toRequestBody(JSON_MEDIA_TYPE))
                    .header("User-Agent", CHROME_UA)
                    .header("Origin", "https://www.youtube.com")
                    .build()
                innerTubeClient.newCall(req).execute().use { resp ->
                    val body = if (resp.isSuccessful) resp.body?.string() else null
                    if (!body.isNullOrEmpty() && body.trimStart().startsWith("{")) {
                        val vd = JsonParser.parseString(body).asJsonObject
                            .getAsJsonObject("responseContext")
                            ?.get("visitorData")?.asString ?: ""
                        if (vd.isNotEmpty()) {
                            cachedVisitorData = vd
                            visitorDataFetchedAt.set(System.currentTimeMillis())
                            Log.i(TAG, "InnerTube visitorData ready (len=${vd.length})")
                            return vd
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "visitor_id endpoint notice: ${e.message}")
            }

            // Fallback: YouTube homepage VISITOR_DATA extraction
            try {
                val req = Request.Builder()
                    .url("https://www.youtube.com/")
                    .header("User-Agent", CHROME_UA)
                    .header("Cookie", "SOCS=CAI; CONSENT=YES+")
                    .build()
                innerTubeClient.newCall(req).execute().use { resp ->
                    val html = if (resp.isSuccessful) resp.body?.string() else null
                    if (!html.isNullOrEmpty()) {
                        val m = Regex(""""(?:VISITOR_DATA|visitorData)"\s*:\s*"([^"]+)"""").find(html)
                        val vd = m?.groupValues?.get(1) ?: ""
                        if (vd.isNotEmpty()) {
                            cachedVisitorData = vd
                            visitorDataFetchedAt.set(System.currentTimeMillis())
                            Log.i(TAG, "InnerTube visitorData extracted from homepage (len=${vd.length})")
                            return vd
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Homepage visitorData notice: ${e.message}")
            }
            return cachedVisitorData
        }
    }

    private fun fetchInnerTubePlayer(videoId: String, allowRefresh: Boolean = true): JsonObject? {
        if (!isValidVideoId(videoId)) return null
        val cacheKey = "player_$videoId"
        (getCached(playerCache, cacheKey) as? JsonObject)?.let { return it }

        val lock = playerInFlight.computeIfAbsent(videoId) { Any() }
        synchronized(lock) {
            try {
                (getCached(playerCache, cacheKey) as? JsonObject)?.let { return it }
                val vd = getVisitorData(forceRefresh = false)
                val first = callVisionOsPlayer(videoId, vd)
                val status = first?.getAsJsonObject("playabilityStatus")?.get("status")?.asString ?: ""
                val hasDirectStream = first?.getAsJsonObject("streamingData")?.getAsJsonArray("adaptiveFormats")
                    ?.any { elem ->
                        val o = elem.asJsonObject
                        (o.get("mimeType")?.asString ?: "").startsWith("audio/") && !o.get("url")?.asString.isNullOrEmpty()
                    } == true

                val chosen = if (first != null && status == "OK" && hasDirectStream) {
                    first
                } else if (allowRefresh && (status == "UNPLAYABLE" || status == "LOGIN_REQUIRED" || status.isEmpty())) {
                    val freshVd = getVisitorData(forceRefresh = true)
                    if (freshVd.isNotEmpty() && freshVd != vd) {
                        callVisionOsPlayer(videoId, freshVd)
                    } else first
                } else {
                    first
                }

                if (chosen != null) {
                    val cStatus = chosen.getAsJsonObject("playabilityStatus")?.get("status")?.asString ?: ""
                    val adaptive = chosen.getAsJsonObject("streamingData")?.getAsJsonArray("adaptiveFormats")
                    val firstAudioUrl = adaptive?.firstOrNull { elem ->
                        val o = elem.asJsonObject
                        (o.get("mimeType")?.asString ?: "").startsWith("audio/") && !o.get("url")?.asString.isNullOrEmpty()
                    }?.asJsonObject?.get("url")?.asString
                    if (cStatus == "OK" && !firstAudioUrl.isNullOrEmpty()) {
                        innerTubeSuccesses.incrementAndGet()
                        val expMs = StreamHealth.parseUrlExpiryMs(firstAudioUrl)
                        setCache(playerCache, cacheKey, chosen, expMs)
                        return chosen
                    }
                    if (cStatus == "ERROR" || cStatus == "LOGIN_REQUIRED") {
                        innerTubeFailures.incrementAndGet()
                        return chosen
                    }
                }
                innerTubeFailures.incrementAndGet()
                return chosen
            } finally {
                playerInFlight.remove(videoId, lock)
            }
        }
    }

    private fun callVisionOsPlayer(videoId: String, visitorData: String): JsonObject? {
        return try {
            val clientObj = JsonObject().apply {
                addProperty("clientName", "VISIONOS")
                addProperty("clientVersion", "0.1")
                addProperty("deviceMake", "Apple")
                addProperty("deviceModel", "RealityDevice14,1")
                addProperty("osName", "visionOS")
                addProperty("osVersion", "2.0")
                addProperty("hl", "en")
                addProperty("gl", "IN")
                if (visitorData.isNotEmpty()) addProperty("visitorData", visitorData)
            }
            val bodyObj = JsonObject().apply {
                addProperty("videoId", videoId)
                addProperty("contentCheckOk", true)
                addProperty("racyCheckOk", true)
                add("context", JsonObject().apply { add("client", clientObj) })
            }
            val reqBuilder = Request.Builder()
                .url("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
                .post(gson.toJson(bodyObj).toRequestBody(JSON_MEDIA_TYPE))
                .header("Origin", "https://www.youtube.com")
                .header("X-YouTube-Client-Name", "101")
                .header("X-YouTube-Client-Version", "0.1")
                .header("User-Agent", VISIONOS_UA)
            if (visitorData.isNotEmpty()) {
                reqBuilder.header("X-Goog-Visitor-Id", visitorData)
            }
            innerTubeClient.newCall(reqBuilder.build()).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val text = resp.body?.string() ?: return null
                if (!text.trimStart().startsWith("{")) return null
                JsonParser.parseString(text).asJsonObject
            }
        } catch (e: Exception) {
            Log.w(TAG, "VISIONOS player error for $videoId: ${e.message}")
            null
        }
    }

    private fun pickAudioFormatsFromPlayer(player: JsonObject, quality: String): List<StreamCandidate> {
        val adaptive = player.getAsJsonObject("streamingData")?.getAsJsonArray("adaptiveFormats") ?: return emptyList()
        val audioObjs = mutableListOf<JsonObject>()
        for (elem in adaptive) {
            val obj = elem.asJsonObject
            val mime = obj.get("mimeType")?.asString ?: ""
            val url = obj.get("url")?.asString ?: ""
            if (mime.startsWith("audio/") && url.isNotEmpty() && !StreamHealth.isUrlExpired(url, 15_000L)) {
                audioObjs.add(obj)
            }
        }
        if (audioObjs.isEmpty()) return emptyList()

        // Prefer highest-quality Opus 160k (itag 251) on non-low quality, then AAC 128k (itag 140)
        val opusHigh = audioObjs.filter { it.get("itag")?.asInt == 251 || (it.get("mimeType")?.asString ?: "").contains("opus") }
            .sortedByDescending { extractFormatBitrate(it) }
        val mp4Audio = audioObjs.filter { (it.get("mimeType")?.asString ?: "").contains("mp4") }
            .sortedByDescending { extractFormatBitrate(it) }

        val ordered = when (quality) {
            "low", "64" -> audioObjs.sortedBy { extractFormatBitrate(it) }
            "128" -> {
                val itag140 = mp4Audio.firstOrNull { it.get("itag")?.asInt == 140 }
                (if (itag140 != null) listOf(itag140) else emptyList()) + mp4Audio.filterNot { it === itag140 }
            }
            else -> opusHigh + mp4Audio
        }
        val rest = audioObjs.filterNot { it in ordered }.sortedByDescending { extractFormatBitrate(it) }
        return (ordered + rest).mapNotNull { obj ->
            val u = obj.get("url")?.asString ?: return@mapNotNull null
            val mime = (obj.get("mimeType")?.asString ?: "audio/mp4").substringBefore(';').trim()
            val clen = obj.get("contentLength")?.asString?.toLongOrNull() ?: -1L
            val kbps = (extractFormatBitrate(obj) / 1000L).coerceAtLeast(32L)
            val codec = if (mime.contains("webm") || mime.contains("opus")) "Opus" else "AAC"
            StreamCandidate(u, VISIONOS_UA, mime, clen, "${kbps}kbps-$codec", "youtube-visionos")
        }
    }

    private fun searchYouTubeInnerTube(query: String): JsonArray {
        val results = JsonArray()
        try {
            val clientObj = JsonObject().apply {
                addProperty("clientName", "WEB")
                addProperty("clientVersion", "2.20250201.00.00")
                addProperty("hl", "en")
                addProperty("gl", "IN")
            }
            val bodyObj = JsonObject().apply {
                addProperty("query", query)
                add("context", JsonObject().apply { add("client", clientObj) })
            }
            val req = Request.Builder()
                .url("https://www.youtube.com/youtubei/v1/search?prettyPrint=false")
                .post(gson.toJson(bodyObj).toRequestBody(JSON_MEDIA_TYPE))
                .header("User-Agent", CHROME_UA)
                .header("Origin", "https://www.youtube.com")
                .header("Accept-Language", "en-US,en;q=0.9")
                .build()
            val body = innerTubeClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) resp.body?.string() else null
            } ?: return results

            if (!body.trimStart().startsWith("{")) return results
            val root = JsonParser.parseString(body).asJsonObject
            val contents = root.getAsJsonObject("contents")
                ?.getAsJsonObject("twoColumnSearchResultsRenderer")
                ?.getAsJsonObject("primaryContents")
                ?.getAsJsonObject("sectionListRenderer")
                ?.getAsJsonArray("contents") ?: return results

            for (sec in contents) {
                val items = sec.asJsonObject.getAsJsonObject("itemSectionRenderer")
                    ?.getAsJsonArray("contents") ?: continue
                for (item in items) {
                    val v = item.asJsonObject.getAsJsonObject("videoRenderer") ?: continue
                    val videoId = v.get("videoId")?.asString ?: continue
                    if (!isValidVideoId(videoId)) continue

                    val title = v.getAsJsonObject("title")
                        ?.getAsJsonArray("runs")?.firstOrNull()?.asJsonObject?.get("text")?.asString
                        ?: "Unknown"
                    val channel = v.getAsJsonObject("ownerText")
                        ?.getAsJsonArray("runs")?.firstOrNull()?.asJsonObject?.get("text")?.asString
                        ?: v.getAsJsonObject("longBylineText")
                            ?.getAsJsonArray("runs")?.firstOrNull()?.asJsonObject?.get("text")?.asString
                        ?: "Unknown"
                    val durText = v.getAsJsonObject("lengthText")?.get("simpleText")?.asString
                    val dur = parseDuration(durText)
                    val thumbUrl = v.getAsJsonObject("thumbnail")
                        ?.getAsJsonArray("thumbnails")?.lastOrNull()?.asJsonObject?.get("url")?.asString
                        ?: "https://i.ytimg.com/vi/$videoId/hqdefault.jpg"
                    val viewsText = v.getAsJsonObject("viewCountText")?.get("simpleText")?.asString
                    val views = parseViews(viewsText)

                    results.add(JsonObject().apply {
                        addProperty("id", videoId)
                        addProperty("title", title)
                        addProperty("channel", channel)
                        addProperty("duration", dur)
                        addProperty("thumbnail", thumbUrl)
                        addProperty("views", views)
                    })
                    if (results.size() >= 25) return results
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "InnerTube search notice: ${e.message}")
        }
        return results
    }

    private fun refreshInvidiousInstances() {
        if (stopped) return
        try {
            val req = Request.Builder()
                .url("https://api.invidious.io/instances.json?sort_by=health")
                .header("User-Agent", CHROME_UA)
                .build()
            val body = httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) resp.body?.string() else null
            } ?: ""
            if (body.isNotEmpty() && !stopped) {
                val arr = JsonParser.parseString(body).asJsonArray
                val apiHealthy = mutableListOf<String>()
                val otherHealthy = mutableListOf<String>()
                for (elem in arr) {
                    try {
                        val tuple = elem.asJsonArray
                        val info = tuple.get(1).asJsonObject
                        val type = info.get("type")?.asString ?: ""
                        val apiEnabled = info.get("api")?.asBoolean ?: false
                        val down = info.getAsJsonObject("monitor")?.get("down")?.asBoolean ?: false
                        val uri = (info.get("uri")?.asString ?: "https://${tuple.get(0).asString}").trimEnd('/')
                        if (type == "https" && !down && uri.startsWith("https://")) {
                            if (apiEnabled && apiHealthy.size < 6) apiHealthy.add(uri)
                            else if (!apiEnabled && otherHealthy.size < 3) otherHealthy.add(uri)
                        }
                    } catch (_: Exception) {}
                }
                val merged = (apiHealthy + DEFAULT_INVIDIOUS + otherHealthy).distinct().take(10)
                if (merged.isNotEmpty()) {
                    invidiousInstances.clear()
                    invidiousInstances.addAll(merged)
                    currentInstanceIdx.set(0)
                    Log.i(TAG, "Refreshed Invidious instances (${apiHealthy.size} API-enabled, ${merged.size} total)")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Instance refresh notice: ${e.message}")
        }
    }

    override fun serve(session: IHTTPSession): Response {
        val uri = session.uri ?: "/"
        val method = session.method
        val hostHeader = session.headers?.get("host")
        if (!isAllowedHost(hostHeader)) {
            return applyCorsHeaders(
                session,
                newFixedLengthResponse(Response.Status.lookup(421) ?: Response.Status.FORBIDDEN, "application/json", """{"error":"Host not allowed"}""")
            )
        }

        if (method == Method.OPTIONS) {
            return corsResponse(session, newFixedLengthResponse(Response.Status.OK, "text/plain", ""))
        }

        return try {
            val resp = when {
                uri == "/api/health" || uri == "/health" -> handleHealth()
                uri == "/api/stream-health" -> handleStreamHealth()
                uri == "/api/version" -> handleVersion()
                uri == "/api/network-info" -> handleNetworkInfo()
                uri.startsWith("/api/search") && method == Method.GET -> handleSearch(session)
                uri.startsWith("/api/stream/") -> handleStream(session, uri)
                uri.startsWith("/api/prefetch/") -> handlePrefetch(session, uri)
                uri == "/api/offline-tracks" && method == Method.GET -> handleGetOfflineTracks()
                uri.startsWith("/api/offline-tracks/") && method == Method.DELETE -> handleDeleteOfflineTrack(uri)
                uri.startsWith("/api/offline-stream/") -> handleOfflineStream(session, uri)
                uri.startsWith("/api/info/") -> handleInfo(uri)
                uri.startsWith("/api/suggestions") -> handleSuggestions(session)
                uri.startsWith("/api/recommendations") -> handleRecommendations(session)
                uri.startsWith("/api/trending") -> handleTrending(session)
                uri.startsWith("/api/charts") -> handleCharts(session)
                uri.startsWith("/api/song-radio/") -> handleSongRadio(uri)
                uri.startsWith("/api/smart-search") -> handleSmartSearch(session)
                uri.startsWith("/api/resolve-link") -> handleResolveLink(session)
                uri == "/api/user-data" && method == Method.GET -> handleGetUserData()
                uri == "/api/user-data" && method == Method.POST -> handlePostUserData(session)
                uri.startsWith("/api/lyrics-search") -> handleLyricsSearch(session)
                uri.startsWith("/api/lyrics/") -> handleLyrics(session, uri)
                uri.startsWith("/api/mood-mix") && method == Method.POST -> handleMoodMix(session)
                uri.startsWith("/api/smart-playlist") && method == Method.POST -> handleSmartPlaylist(session)
                uri.startsWith("/api/formats/") -> handleFormats(uri)
                uri == "/api/app-version" -> handleAppVersion()
                uri.startsWith("/api/check-update") -> handleCheckUpdate(session)
                uri.startsWith("/api/batch-search") && method == Method.POST -> handleBatchSearch(session)
                uri.startsWith("/api/archive-session") -> jsonOk("""{"success":true}""")
                uri.startsWith("/api/update-ytdlp") -> jsonOk("""{"ok":true,"updated":false,"from":"standalone","to":"standalone"}""")
                uri.startsWith("/api/video-pair/") -> handleVideoPair(session, uri)
                uri.startsWith("/api/stream-track/") -> handleStreamTrack(session, uri)
                uri.startsWith("/api/download/") -> handleDownload(session, uri)
                uri.startsWith("/api/playlist-download") -> handlePlaylistDownload(session)
                uri.startsWith("/api/diagnose") -> jsonOk("""{"standalone":true,"activeInstances":${invidiousInstances.size}}""")
                uri.startsWith("/api/") -> jsonError(404, "Unknown API endpoint")

                // Static web files
                uri == "/" || uri == "/index.html" -> serveAsset("public/index.html", "text/html")
                else -> serveStaticFile(uri)
            }
            applyCorsHeaders(session, resp)
        } catch (e: Exception) {
            Log.e(TAG, "Error serving $uri: ${e.message}", e)
            applyCorsHeaders(session, jsonError(500, "Internal error"))
        }
    }

    // ── Health ──

    private fun handleHealth(): Response {
        val json = JsonObject().apply {
            addProperty("app", "musicflow")
            addProperty("status", "ok")
            addProperty("standalone", true)
            addProperty("videoDownload", true)
            addProperty("ytDlpReady", true)
            addProperty("ytDlpVersion", "standalone-direct")
            addProperty("instances", invidiousInstances.size)
            addProperty("activeStreams", activeStreams.get())
            addProperty("errorPagesBlocked", errorPagesBlocked.get())
            addProperty("streamFailures", streamFailures.get())
            addProperty("visitorDataReady", cachedVisitorData.isNotEmpty())
            addProperty("innerTubeSuccesses", innerTubeSuccesses.get())
            addProperty("innerTubeFailures", innerTubeFailures.get())
            addProperty("saavnHits", hyperStream.saavnHits.get())
            addProperty("saavnFailures", hyperStream.saavnFailures.get())
            addProperty("headCacheEntries", hyperStream.headCacheCount())
            addProperty("headCacheBytes", hyperStream.headCacheSizeBytes())
            addProperty("headCacheHits", hyperStream.headCacheHits.get())
            addProperty("headCacheMisses", hyperStream.headCacheMisses.get())
        }
        return jsonOk(gson.toJson(json))
    }

    private fun handleStreamHealth(): Response {
        val payload = mapOf(
            "status" to "ok",
            "activeStreams" to activeStreams.get(),
            "errorPagesBlocked" to errorPagesBlocked.get(),
            "streamFailures" to streamFailures.get(),
            "visitorDataReady" to cachedVisitorData.isNotEmpty(),
            "innerTubeSuccesses" to innerTubeSuccesses.get(),
            "innerTubeFailures" to innerTubeFailures.get(),
            "saavnHits" to hyperStream.saavnHits.get(),
            "saavnFailures" to hyperStream.saavnFailures.get(),
            "headCacheEntries" to hyperStream.headCacheCount(),
            "headCacheBytes" to hyperStream.headCacheSizeBytes(),
            "headCacheHits" to hyperStream.headCacheHits.get(),
            "headCacheMisses" to hyperStream.headCacheMisses.get(),
            "playerCacheEntries" to playerCache.size,
            "audioCacheEntries" to audioUrlCache.size,
            "searchCacheEntries" to searchCache.size,
            "hosts" to hostHealth.snapshot()
        )
        return jsonOk(gson.toJson(payload))
    }

    // ── Search ──

    private fun handleSearch(session: IHTTPSession): Response {
        val query = session.parms?.get("q")?.trim() ?: ""
        if (query.isEmpty()) return jsonError(400, "Missing q")

        val cacheKey = "search_${query.lowercase()}"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }

        // Check if query is a direct YouTube link
        val directId = extractVideoIdFromUrl(query)
        if (directId != null) {
            try {
                val songJson = fetchVideoInfo(directId)
                if (songJson != null) {
                    val arr = JsonArray().apply { add(songJson) }
                    val json = gson.toJson(arr)
                    setCache(searchCache, cacheKey, json)
                    return jsonOk(json)
                }
            } catch (e: Exception) {}
        }

        // Parallel race: Direct JioSaavn 320 kbps studio search (~120ms) + YouTube InnerTube search
        val saavnFuture = java.util.concurrent.CompletableFuture.supplyAsync {
            hyperStream.searchSongs(query, limit = 10)
        }
        val ytFuture = java.util.concurrent.CompletableFuture.supplyAsync {
            searchYouTubeInnerTube(query)
        }

        val saavnTracks = try { saavnFuture.get(2600, TimeUnit.MILLISECONDS) } catch (_: Exception) { emptyList() }
        // Wait briefly for YouTube results so covers/remixes/unreleased tracks also appear below 320k studio tracks
        val ytWaitMs = if (saavnTracks.isNotEmpty()) 1400L else 4500L
        val ytRaw = try { ytFuture.get(ytWaitMs, TimeUnit.MILLISECONDS) } catch (_: Exception) { JsonArray() }

        // Store metadata for YT tracks so playback can auto-upgrade them to 320 kbps studio masters
        for (elem in ytRaw) {
            try {
                val o = elem.asJsonObject
                val id = o.get("id")?.asString ?: continue
                val t = o.get("title")?.asString ?: ""
                val c = o.get("channel")?.asString ?: ""
                val d = o.get("duration")?.asLong ?: 0L
                if (id.length == 11 && t.isNotBlank()) trackMetaCache[id] = Triple(t, c, d)
            } catch (_: Exception) {}
        }

        // Skip redundant 256 KB head buffer download when we're redirecting straight to the fast CDN
        // Just resolve and cache the direct URL in audioUrlCache (instant <50ms) and keep-alive the connection!
        if (!stopped && saavnTracks.isNotEmpty()) {
            saavnTracks.take(5).forEach { st ->
                val dec = hyperStream.decryptMediaUrl(st.encryptedMediaUrl)
                if (dec != null) {
                    val (url320, brLabel) = hyperStream.buildQualityUrl(dec, st.has320, "high")
                    val sc = StreamCandidate(url320, CHROME_UA, "audio/mp4", -1L, brLabel, "saavn-direct")
                    setCache(audioUrlCache, "${st.id}_high", sc, StreamHealth.parseUrlExpiryMs(url320))
                }
            }
        }

        val combined = JsonArray()
        saavnTracks.forEach { combined.add(hyperStream.toJsonObject(it)) }
        for (elem in ytRaw) {
            combined.add(elem)
            if (combined.size() >= 25) break
        }

        var results = combined

        // Tier 2: Direct YouTube HTML scraping fallback
        if (results.size() == 0) {
            results = searchYouTubeDirect(query)
        }

        // Tier 3: Invidious search fallback
        if (results.size() == 0) {
            results = searchInvidious(query)
        }

        // Tier 4: Render Cloud fallback
        val finalResults = if (results.size() > 0) {
            results
        } else {
            searchRenderCloud(query)
        }

        val json = gson.toJson(finalResults)
        if (finalResults.size() > 0) {
            setCache(searchCache, cacheKey, json)
        }
        return jsonOk(json)
    }

    private fun searchRenderCloud(query: String): JsonArray {
        val results = JsonArray()
        try {
            val url = "https://musiccc-59kv.onrender.com/api/search?q=${encode(query)}"
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", CHROME_UA)
                .build()
            var respSuccessful = false
            val body = httpClient.newCall(req).execute().use { resp ->
                respSuccessful = resp.isSuccessful
                resp.body?.string()
            } ?: ""
            if (respSuccessful && body.isNotEmpty()) {
                val parsed = JsonParser.parseString(body)
                if (parsed.isJsonArray) {
                    val arr = parsed.asJsonArray
                    if (arr.size() > 0) return arr
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Render cloud search note: ${e.message}")
        }
        return results
    }

    private fun searchYouTubeDirect(query: String): JsonArray {
        val results = JsonArray()
        try {
            val url = "https://www.youtube.com/results?search_query=${encode(query)}"
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", CHROME_UA)
                .header("Accept-Language", "en-US,en;q=0.9")
                .header("Cookie", "SOCS=CAI; CONSENT=YES+")
                .build()

            var respSuccessful = false
            val html = httpClient.newCall(req).execute().use { resp ->
                respSuccessful = resp.isSuccessful
                resp.body?.string()
            } ?: ""

            val jsonStr = StreamHealth.extractJsonObject(html, "ytInitialData") ?: ""
            if (jsonStr.isNotEmpty()) {
                        val root = JsonParser.parseString(jsonStr).asJsonObject
                        val contents = root.getAsJsonObject("contents")
                            ?.getAsJsonObject("twoColumnSearchResultsRenderer")
                            ?.getAsJsonObject("primaryContents")
                            ?.getAsJsonObject("sectionListRenderer")
                            ?.getAsJsonArray("contents")

                        if (contents != null) {
                            for (sec in contents) {
                                val items = sec.asJsonObject.getAsJsonObject("itemSectionRenderer")
                                    ?.getAsJsonArray("contents") ?: continue

                                for (item in items) {
                                    val v = item.asJsonObject.getAsJsonObject("videoRenderer") ?: continue
                                    val videoId = v.get("videoId")?.asString ?: continue
                                    if (!isValidVideoId(videoId)) continue

                                    val title = v.getAsJsonObject("title")
                                        ?.getAsJsonArray("runs")?.get(0)?.asJsonObject?.get("text")?.asString
                                        ?: "Unknown"

                                    val channel = v.getAsJsonObject("ownerText")
                                        ?.getAsJsonArray("runs")?.get(0)?.asJsonObject?.get("text")?.asString
                                        ?: v.getAsJsonObject("longBylineText")
                                            ?.getAsJsonArray("runs")?.get(0)?.asJsonObject?.get("text")?.asString
                                        ?: "Unknown"

                                    val durText = v.getAsJsonObject("lengthText")?.get("simpleText")?.asString
                                    val dur = parseDuration(durText)

                                    val thumbUrl = v.getAsJsonObject("thumbnail")
                                        ?.getAsJsonArray("thumbnails")?.lastOrNull()?.asJsonObject?.get("url")?.asString
                                        ?: "https://i.ytimg.com/vi/$videoId/hqdefault.jpg"

                                    val viewsText = v.getAsJsonObject("viewCountText")?.get("simpleText")?.asString
                                    val views = parseViews(viewsText)

                                    val song = JsonObject().apply {
                                        addProperty("id", videoId)
                                        addProperty("title", title)
                                        addProperty("channel", channel)
                                        addProperty("duration", dur)
                                        addProperty("thumbnail", thumbUrl)
                                        addProperty("views", views)
                                    }
                                    results.add(song)
                                    if (results.size() >= 25) break
                                }
                                if (results.size() >= 25) break
                            }
                        }
                    }
        } catch (e: Exception) {
            Log.w(TAG, "Direct YouTube search parse note: ${e.message}")
        }
        return results
    }

    private fun searchInvidious(query: String): JsonArray {
        val results = JsonArray()
        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 4)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val url = "$host/api/v1/search?q=${encode(query)}&type=video"
                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val arr = JsonParser.parseString(body).asJsonArray
                    for (elem in arr) {
                        val obj = elem.asJsonObject
                        val videoId = obj.get("videoId")?.asString ?: continue
                        if (!isValidVideoId(videoId)) continue

                        val song = JsonObject().apply {
                            addProperty("id", videoId)
                            addProperty("title", obj.get("title")?.asString ?: "Unknown")
                            addProperty("channel", obj.get("author")?.asString ?: "Unknown")
                            addProperty("duration", obj.get("lengthSeconds")?.asLong ?: 0L)
                            addProperty("thumbnail", "https://i.ytimg.com/vi/$videoId/hqdefault.jpg")
                            addProperty("views", obj.get("viewCount")?.asLong ?: 0L)
                        }
                        results.add(song)
                        if (results.size() >= 20) break
                    }
                    if (results.size() > 0) {
                        currentInstanceIdx.set(idx)
                        return results
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Invidious search error on $host: ${e.message}")
            }
        }
        return results
    }

    // ── Stream ──

    private fun handleStream(session: IHTTPSession, uri: String): Response {
        val trackId = uri.removePrefix("/api/stream/").split("?")[0].trim()
        if (!isValidTrackId(trackId)) return jsonError(400, "Invalid video ID", retryable = false)

        val quality = session.parms?.get("quality") ?: "high"
        val isRetry = session.parms?.containsKey("retry") == true
        val titleHint = session.parms?.get("title")?.trim() ?: ""
        val artistHint = session.parms?.get("artist")?.trim() ?: ""
        val cacheKey = "${trackId}_$quality"
        val rangeHeader = session.headers?.get("range")

        if (isRetry) {
            audioUrlCache.remove(cacheKey)
            playerCache.remove("player_$trackId")
        }

        // Zero-overhead direct CDN redirect helper — lets Chromium <audio> & DownloadEngine stream at FULL 15-20 MB/s!
        fun redirectToCdn(url: String, brLabel: String, source: String): Response {
            val host = try { java.net.URI(url).host ?: "unknown" } catch (_: Exception) { "unknown" }
            Log.i("StreamDiag", "id=$trackId status=302 source=$source quality=$brLabel targetHost=$host range=${rangeHeader ?: "none"}")
            val r = newFixedLengthResponse(Response.Status.lookup(302) ?: Response.Status.REDIRECT, "text/plain", "")
            r.addHeader("Location", url)
            r.addHeader("Cache-Control", "no-store")
            r.addHeader("X-Audio-Quality", brLabel)
            r.addHeader("X-Stream-Source", source)
            r.addHeader("X-Head-Cache", "REDIRECT")
            return r
        }

        try {
            // Tier 0: Cached resolved StreamCandidate
            val cachedEntry = if (!isRetry) getCached(audioUrlCache, cacheKey) else null
            val cachedCand = when (cachedEntry) {
                is StreamCandidate -> cachedEntry
                is String -> StreamCandidate(cachedEntry, VISIONOS_UA)
                else -> null
            }
            if (cachedCand != null && !StreamHealth.isUrlExpired(cachedCand.url, 20_000L)) {
                // Direct 302 redirect for JioSaavn 320 kbps CDN (full 15-20 MB/s, zero NanoHTTPD bottleneck!)
                if (cachedCand.url.contains("saavncdn.com")) {
                    return redirectToCdn(cachedCand.url, cachedCand.bitrateLabel, cachedCand.source)
                }
                // High-speed 1 MB parallel chunked reader for YouTube googlevideo (6-11 MB/s vs 30 KB/s!)
                if (cachedCand.url.contains("googlevideo.com") && cachedCand.contentLength > 0L) {
                    val ytResp = serveChunkedYouTube(cachedCand, session)
                    if (ytResp != null) return ytResp
                }
                val resp = tryProxyAudio(cachedCand.url, session, cachedCand.userAgent, cachedCand.bitrateLabel, cachedCand.source, "MISS")
                if (resp != null) return resp
                audioUrlCache.remove(cacheKey)
            }

            // Tier 1A: Direct JioSaavn 320 kbps AAC MP4 (`sv_*`) -> 302 straight to Akamai/Azure CDN (15-20 MB/s!)
            if (hyperStream.isSaavnId(trackId)) {
                val resolved = hyperStream.resolveDirectSaavnUrl(trackId, quality)
                if (resolved != null) {
                    val (sUrl, brLabel) = resolved
                    val sc = StreamCandidate(sUrl, CHROME_UA, "audio/mp4", -1L, brLabel, "saavn-direct")
                    setCache(audioUrlCache, cacheKey, sc, StreamHealth.parseUrlExpiryMs(sUrl))
                    return redirectToCdn(sUrl, brLabel, "saavn-direct")
                }
                streamFailures.incrementAndGet()
                return jsonError(502, "320k studio stream temporarily unavailable for $trackId")
            }

            // Tier 1B (for 11-char YouTube IDs): Smart 320 kbps JioSaavn studio upgrade -> 302 straight to CDN!
            val meta = trackMetaCache[trackId]
            val matchTitle = titleHint.ifBlank { meta?.first ?: "" }
            val matchArtist = artistHint.ifBlank { meta?.second ?: "" }
            val matchDur = meta?.third ?: 0L
            if (matchTitle.isNotBlank() && quality != "low" && !isRetry) {
                val saavnMatch = hyperStream.findBestMatch(matchTitle, matchArtist, matchDur)
                if (saavnMatch != null) {
                    val dec = hyperStream.decryptMediaUrl(saavnMatch.encryptedMediaUrl)
                    if (dec != null) {
                        val (sUrl, brLabel) = hyperStream.buildQualityUrl(dec, saavnMatch.has320, quality)
                        val sc = StreamCandidate(sUrl, CHROME_UA, "audio/mp4", -1L, brLabel, "saavn-upgrade")
                        setCache(audioUrlCache, cacheKey, sc, StreamHealth.parseUrlExpiryMs(sUrl))
                        return redirectToCdn(sUrl, brLabel, "saavn-upgrade")
                    }
                }
            }

            // Tier 2: Direct YouTube InnerTube VISIONOS (Opus 160k itag 251 first, then AAC 128k itag 140)
            // Uses parallel 1 MB ChunkedCdnInputStream -> 6-11 MB/s (eliminates 30 KB/s open-Range throttling!)
            val player = fetchInnerTubePlayer(trackId, allowRefresh = true)
            if (player != null) {
                val itCandidates = pickAudioFormatsFromPlayer(player, quality)
                for (cand in itCandidates) {
                    if (cand.url.contains("googlevideo.com") && cand.contentLength > 0L) {
                        val ytResp = serveChunkedYouTube(cand, session)
                        if (ytResp != null) {
                            setCache(audioUrlCache, cacheKey, cand, StreamHealth.parseUrlExpiryMs(cand.url))
                            return ytResp
                        }
                    }
                    val resp = tryProxyAudio(cand.url, session, cand.userAgent, cand.bitrateLabel, cand.source, "MISS")
                    if (resp != null) {
                        setCache(audioUrlCache, cacheKey, cand, StreamHealth.parseUrlExpiryMs(cand.url))
                        return resp
                    }
                }
                val pStatus = player.getAsJsonObject("playabilityStatus")?.get("status")?.asString ?: ""
                val pReason = player.getAsJsonObject("playabilityStatus")?.get("reason")?.asString ?: ""
                if (pStatus == "ERROR" && pReason.contains("unavailable", ignoreCase = true)) {
                    streamFailures.incrementAndGet()
                    return jsonError(404, pReason.ifBlank { "Video unavailable" }, retryable = false)
                }
            }

            // Tier 3 (Fallback only): Healthy Invidious / Piped / Render Cloud
            val usedHosts = mutableSetOf<String>()
            val candidates = resolveAudioCandidates(trackId, quality, emptySet(), usedHosts)
            for (candidateUrl in candidates) {
                if (StreamHealth.isUrlExpired(candidateUrl, 15_000L)) continue
                val resp = tryProxyAudio(candidateUrl, session, CHROME_UA, "128kbps-AAC", "fallback", "MISS")
                if (resp != null) {
                    setCache(audioUrlCache, cacheKey, StreamCandidate(candidateUrl, CHROME_UA, null, -1L, "128kbps-AAC", "fallback"), StreamHealth.parseUrlExpiryMs(candidateUrl))
                    return resp
                }
            }

            if (usedHosts.isNotEmpty()) {
                usedHosts.forEach { hostHealth.recordFailure(it, "candidate proxy failed") }
            }

            streamFailures.incrementAndGet()
            return jsonError(502, "All audio stream sources failed for $trackId")
        } catch (e: Exception) {
            streamFailures.incrementAndGet()
            Log.e(TAG, "Stream error for $trackId: ${e.message}", e)
            audioUrlCache.remove(cacheKey)
            return jsonError(502, "Stream failed: ${e.message?.take(80)}")
        }
    }

    private fun serveChunkedYouTube(cand: StreamCandidate, session: IHTTPSession): Response? {
        val total = cand.contentLength
        if (total <= 0L) return null
        val rangeHeader = session.headers?.get("range")
        val hasRange = !rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=", ignoreCase = true)
        val start: Long
        val end: Long
        if (hasRange) {
            val spec = rangeHeader!!.substringAfter("bytes=").substringBefore(',').trim()
            val sStr = spec.substringBefore('-').trim()
            val eStr = spec.substringAfter('-', "").trim()
            if (sStr.isEmpty() && eStr.isNotEmpty()) {
                val suffix = eStr.toLongOrNull() ?: return null
                if (suffix <= 0L) return null
                start = (total - suffix).coerceAtLeast(0L)
                end = total - 1L
            } else {
                start = sStr.toLongOrNull() ?: 0L
                end = if (eStr.isNotEmpty()) eStr.toLongOrNull()?.coerceAtMost(total - 1L) ?: (total - 1L) else (total - 1L)
            }
        } else {
            start = 0L
            end = total - 1L
        }
        if (start < 0L || start > end || start >= total) return null

        return try {
            activeStreams.incrementAndGet()
            val stream = hyperStream.openChunkedYouTubeStream(cand.url, cand.userAgent, start, end) {
                activeStreams.decrementAndGet()
            }
            val len = end - start + 1L
            val status = if (hasRange) Response.Status.PARTIAL_CONTENT else Response.Status.OK
            val ct = cand.mimeType?.takeIf { it.isNotBlank() } ?: "audio/webm"
            Log.i("StreamDiag", "chunked status=${status.requestStatus} contentType=$ct contentLength=$len total=$total acceptRanges=bytes source=${cand.source} quality=${cand.bitrateLabel} range=${rangeHeader ?: "none"}")
            val resp = newFixedLengthResponse(status, ct, stream, len)
            resp.addHeader("Accept-Ranges", "bytes")
            resp.addHeader("Cache-Control", "no-store")
            resp.addHeader("X-Audio-Quality", cand.bitrateLabel)
            resp.addHeader("X-Stream-Source", cand.source)
            resp.addHeader("X-Head-Cache", "CHUNKED-1MB")
            if (hasRange) {
                resp.addHeader("Content-Range", "bytes $start-$end/$total")
            }
            resp
        } catch (e: Exception) {
            Log.w(TAG, "serveChunkedYouTube notice: ${e.message}")
            null
        }
    }

    private fun extractAudioUrl(videoId: String, quality: String): String? {
        val candidates = resolveAudioCandidates(videoId, quality)
        return candidates.firstOrNull()
    }

    private fun resolveAudioCandidates(
        videoId: String,
        quality: String,
        excludeHosts: Set<String> = emptySet(),
        outUsedHosts: MutableSet<String>? = null
    ): List<String> {
        val candidates = mutableListOf<String>()
        val orderedHosts = hostHealth.orderHosts(invidiousInstances.toList()).filterNot { it in excludeHosts }

        // 1. Healthy Invidious instances (return immediately on first healthy host for low latency)
        var healthyFound = 0
        for (host in orderedHosts.take(5)) {
            if (healthyFound >= 1) break
            val t0 = System.currentTimeMillis()
            try {
                val url = "$host/api/v1/videos/$videoId"
                val req = Request.Builder()
                    .url(url)
                    .header("User-Agent", CHROME_UA)
                    .build()
                val body = httpClient.newCall(req).execute().use { resp ->
                    val ct = StreamHealth.normalizeContentType(resp.header("Content-Type"))
                    if (!resp.isSuccessful || ct.startsWith("text/html") || ct.startsWith("text/plain")) null
                    else resp.body?.string()
                }
                if (body == null) {
                    hostHealth.recordFailure(host, "http/content-type error")
                    continue
                }

                if (body.isNotEmpty() && body.trimStart().startsWith("{")) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val adaptive = root.getAsJsonArray("adaptiveFormats") ?: JsonArray()
                    val formats = root.getAsJsonArray("formatStreams") ?: JsonArray()

                    val allAudio = mutableListOf<JsonObject>()
                    for (elem in adaptive) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("audio/")) allAudio.add(obj)
                    }
                    for (elem in formats) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("audio/")) allAudio.add(obj)
                    }

                    if (allAudio.isNotEmpty()) {
                        val mp4Audio = allAudio.filter {
                            val t = it.get("type")?.asString ?: it.get("mimeType")?.asString ?: ""
                            t.contains("mp4") || t.contains("m4a")
                        }
                        val sorted = (if (mp4Audio.isNotEmpty()) mp4Audio else allAudio)
                            .sortedByDescending { it.get("bitrate")?.asLong ?: 0L }

                        val chosen = when (quality) {
                            "low", "64" -> sorted.last()
                            "128" -> sorted.getOrNull(sorted.size / 2) ?: sorted.last()
                            "192" -> sorted.getOrNull(1) ?: sorted.first()
                            else -> sorted.first()
                        }
                        val rawUrl = chosen.get("url")?.asString
                        if (!rawUrl.isNullOrEmpty() && !StreamHealth.isUrlExpired(rawUrl, 15_000L)) {
                            hostHealth.recordSuccess(host, System.currentTimeMillis() - t0)
                            outUsedHosts?.add(host)
                            healthyFound++
                            // Try direct CDN URL first (avoids overloading proxy), then Invidious proxy fallback
                            if (rawUrl.startsWith("https://") && !candidates.contains(rawUrl)) {
                                candidates.add(rawUrl)
                            }
                            if (rawUrl.contains("/videoplayback")) {
                                try {
                                    val uriObj = java.net.URI(rawUrl)
                                    val proxied = "$host/videoplayback?" + (uriObj.rawQuery ?: "")
                                    if (!candidates.contains(proxied)) candidates.add(proxied)
                                } catch (_: Exception) {}
                            } else if (rawUrl.startsWith("/")) {
                                val full = "$host$rawUrl"
                                if (!candidates.contains(full)) candidates.add(full)
                            }
                        } else {
                            hostHealth.recordFailure(host, "missing or expired audio url")
                        }
                    } else {
                        hostHealth.recordFailure(host, "no audio formats")
                    }
                } else {
                    hostHealth.recordFailure(host, "invalid json body")
                }
            } catch (e: Exception) {
                hostHealth.recordFailure(host, e.message)
                Log.w(TAG, "Audio candidate notice on $host: ${e.message}")
            }
        }

        // 2. Piped instances fallback (only if Invidious yielded no candidates)
        if (candidates.isEmpty()) {
            val pipedHosts = hostHealth.orderHosts(listOf(
                "https://api.piped.private.coffee",
                "https://pipedapi.kavin.rocks",
                "https://piped-api.lunar.icu",
                "https://api.piped.projectsegfau.lt"
            ))
            for (pipedHost in pipedHosts) {
                val t0 = System.currentTimeMillis()
                try {
                    val pUrl = "$pipedHost/streams/$videoId"
                    val pReq = Request.Builder().url(pUrl).header("User-Agent", CHROME_UA).build()
                    val pBody = httpClient.newCall(pReq).execute().use { pResp ->
                        val ct = StreamHealth.normalizeContentType(pResp.header("Content-Type"))
                        if (pResp.isSuccessful && !ct.startsWith("text/html")) pResp.body?.string() else null
                    }
                    if (!pBody.isNullOrEmpty() && pBody.trimStart().startsWith("{")) {
                        val pRoot = JsonParser.parseString(pBody).asJsonObject
                        val pAudio = pRoot.getAsJsonArray("audioStreams") ?: JsonArray()
                        var added = 0
                        for (item in pAudio) {
                            val sUrl = item.asJsonObject.get("url")?.asString
                            if (!sUrl.isNullOrEmpty() && !StreamHealth.isUrlExpired(sUrl, 15_000L) && !candidates.contains(sUrl)) {
                                candidates.add(sUrl)
                                added++
                            }
                        }
                        if (added > 0) {
                            hostHealth.recordSuccess(pipedHost, System.currentTimeMillis() - t0)
                            break
                        } else {
                            hostHealth.recordFailure(pipedHost, "empty audioStreams")
                        }
                    } else {
                        hostHealth.recordFailure(pipedHost, "bad piped response")
                    }
                } catch (e: Exception) {
                    hostHealth.recordFailure(pipedHost, e.message)
                }
            }
        }

        // 3. Render Cloud fallback (last resort when direct/Invidious/Piped unavailable)
        val cloudUrl = "https://musiccc-59kv.onrender.com/api/stream/$videoId?quality=$quality"
        if (!candidates.contains(cloudUrl)) {
            candidates.add(cloudUrl)
        }

        return candidates
    }

    private fun tryProxyAudio(
        audioUrl: String,
        session: IHTTPSession,
        userAgent: String = VISIONOS_UA,
        bitrateLabel: String = "128kbps-AAC",
        source: String = "youtube-visionos",
        headCacheHeader: String = "MISS"
    ): Response? {
        return try {
            val reqBuilder = Request.Builder()
                .url(audioUrl)
                .header("User-Agent", userAgent)
                .apply {
                    if (audioUrl.contains("googlevideo.com")) {
                        header("Origin", "https://www.youtube.com")
                        header("Referer", "https://www.youtube.com/")
                    }
                }

            val clientRange = session.headers?.get("range")
            val sentUpstreamRange = if (!clientRange.isNullOrEmpty()) {
                reqBuilder.header("Range", clientRange)
                true
            } else {
                // Request open-ended Range upstream on googlevideo.com to avoid non-Range throttling
                reqBuilder.header("Range", "bytes=0-")
                false
            }

            val response = streamProxyClient.newCall(reqBuilder.build()).execute()
            if (!response.isSuccessful && response.code != 206) {
                response.close()
                return null
            }

            val body = response.body ?: run {
                response.close()
                return null
            }

            val rawCt = response.header("Content-Type") ?: ""
            if (!StreamHealth.isValidAudioContentType(rawCt)) {
                errorPagesBlocked.incrementAndGet()
                response.close()
                return null
            }

            val contentLength = body.contentLength()
            if (contentLength == 0L) {
                response.close()
                return null
            }

            val contentRange = response.header("Content-Range")
            val isRangeStart = contentRange == null || contentRange.startsWith("bytes 0-", ignoreCase = true)
            val pb = PushbackInputStream(body.byteStream(), 64)
            var effectiveCt = rawCt.ifBlank { "audio/mp4" }
            if (isRangeStart) {
                val peek = ByteArray(64)
                val read = pb.read(peek)
                if (read <= 0) {
                    pb.close()
                    response.close()
                    return null
                }
                val sniff = StreamHealth.sniff(peek, read)
                if (sniff.valid == false) {
                    errorPagesBlocked.incrementAndGet()
                    pb.close()
                    response.close()
                    return null
                }
                if (effectiveCt.contains("octet-stream", ignoreCase = true) && sniff.mime != null) {
                    effectiveCt = sniff.mime
                }
                pb.unread(peek, 0, read)
            }

            activeStreams.incrementAndGet()
            val trackedStream = object : FilterInputStream(pb) {
                @Volatile private var closed = false
                override fun close() {
                    if (!closed) {
                        closed = true
                        activeStreams.decrementAndGet()
                        try { super.close() } finally { try { response.close() } catch (_: Exception) {} }
                    }
                }
            }

            val status = if (sentUpstreamRange && response.code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK
            Log.i("StreamDiag", "proxy status=${status.requestStatus} upstreamStatus=${response.code} contentType=$effectiveCt contentLength=$contentLength acceptRanges=bytes source=$source quality=$bitrateLabel range=${clientRange ?: "none"}")
            val nanoResponse = if (contentLength > 0L) {
                newFixedLengthResponse(status, effectiveCt, trackedStream, contentLength)
            } else {
                newChunkedResponse(status, effectiveCt, trackedStream)
            }
            nanoResponse.addHeader("Accept-Ranges", "bytes")
            nanoResponse.addHeader("Cache-Control", "no-store")
            nanoResponse.addHeader("X-Audio-Quality", bitrateLabel)
            nanoResponse.addHeader("X-Stream-Source", source)
            nanoResponse.addHeader("X-Head-Cache", headCacheHeader)
            if (sentUpstreamRange) {
                contentRange?.let { nanoResponse.addHeader("Content-Range", it) }
            }

            nanoResponse
        } catch (e: Exception) {
            Log.w(TAG, "tryProxyAudio notice for $audioUrl: ${e.message}")
            null
        }
    }

    // ── Info ──

    private fun handleInfo(uri: String): Response {
        val videoId = uri.removePrefix("/api/info/").split("?")[0].trim()
        if (!isValidTrackId(videoId)) return jsonError(400, "Invalid video ID")

        if (hyperStream.isSaavnId(videoId)) {
            val st = hyperStream.getStoredTrack(videoId)
            if (st != null) return jsonOk(gson.toJson(hyperStream.toJsonObject(st)))
        }

        val cacheKey = "info_$videoId"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }

        val info = fetchVideoInfo(videoId) ?: return jsonError(500, "Failed to fetch video info")
        val json = gson.toJson(info)
        setCache(searchCache, cacheKey, json)
        return jsonOk(json)
    }

    private fun fetchVideoInfo(videoId: String): JsonObject? {
        try {
            val player = fetchInnerTubePlayer(videoId, allowRefresh = false)
            val vd = player?.getAsJsonObject("videoDetails")
            if (vd != null && !vd.get("title")?.asString.isNullOrEmpty()) {
                return JsonObject().apply {
                    addProperty("id", videoId)
                    addProperty("title", vd.get("title")?.asString ?: "Unknown")
                    addProperty("channel", vd.get("author")?.asString ?: "Unknown")
                    addProperty("duration", vd.get("lengthSeconds")?.asString?.toLongOrNull() ?: 0L)
                    addProperty("thumbnail", "https://i.ytimg.com/vi/$videoId/hqdefault.jpg")
                    addProperty("views", vd.get("viewCount")?.asString?.toLongOrNull() ?: 0L)
                    addProperty("description", vd.get("shortDescription")?.asString ?: "")
                }
            }
        } catch (_: Exception) {}

        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 4)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val url = "$host/api/v1/videos/$videoId"
                val req = Request.Builder().url(url).header("User-Agent", CHROME_UA).build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val data = JsonParser.parseString(body).asJsonObject
                    return JsonObject().apply {
                        addProperty("id", videoId)
                        addProperty("title", data.get("title")?.asString ?: "Unknown")
                        addProperty("channel", data.get("author")?.asString ?: "Unknown")
                        addProperty("duration", data.get("lengthSeconds")?.asLong ?: 0L)
                        addProperty("thumbnail", "https://i.ytimg.com/vi/$videoId/hqdefault.jpg")
                        addProperty("views", data.get("viewCount")?.asLong ?: 0L)
                        addProperty("description", data.get("description")?.asString ?: "")
                    }
                }
            } catch (e: Exception) {}
        }

        return JsonObject().apply {
            addProperty("id", videoId)
            addProperty("title", "YouTube Track")
            addProperty("channel", "MusicFlow")
            addProperty("duration", 210L)
            addProperty("thumbnail", "https://i.ytimg.com/vi/$videoId/hqdefault.jpg")
            addProperty("views", 0L)
            addProperty("description", "")
        }
    }

    // ── Suggestions ──

    private fun handleSuggestions(session: IHTTPSession): Response {
        val query = session.parms?.get("q")?.trim() ?: ""
        if (query.isEmpty()) return jsonOk("[]")

        val cacheKey = "sug_${query.lowercase()}"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }

        try {
            val url = "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encode(query)}"
            val req = Request.Builder().url(url).header("User-Agent", CHROME_UA).build()
            var respSuccessful = false
            val body = httpClient.newCall(req).execute().use { resp ->
                respSuccessful = resp.isSuccessful
                resp.body?.string()
            } ?: ""

            if (body.isNotEmpty()) {
                val arr = JsonParser.parseString(body).asJsonArray
                if (arr.size() >= 2) {
                    val list = arr.get(1).asJsonArray
                    val results = JsonArray()
                    for (i in 0 until minOf(list.size(), 8)) {
                        results.add(JsonObject().apply {
                            addProperty("id", "")
                            addProperty("title", list[i].asString)
                            addProperty("channel", "")
                        })
                    }
                    val json = gson.toJson(results)
                    setCache(searchCache, cacheKey, json)
                    return jsonOk(json)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Suggestion query note: ${e.message}")
        }
        return jsonOk("[]")
    }

    // ── Recommendations ──

    private fun handleRecommendations(session: IHTTPSession): Response {
        val seedQueries = session.parms?.get("seedQueries")?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() } ?: emptyList()
        val seedArtists = session.parms?.get("seedArtists")?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() } ?: emptyList()

        val cacheKey = "rec_${(seedArtists + seedQueries).take(4).sorted().joinToString("_").take(80)}"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }

        val term = when {
            seedArtists.isNotEmpty() -> "${seedArtists.first()} top songs"
            seedQueries.isNotEmpty() -> "${seedQueries.first()} songs"
            else -> "top music hits 2026"
        }

        val results = searchYouTubeInnerTube(term).let { if (it.size() > 0) it else searchYouTubeDirect(term) }
        val json = gson.toJson(results)
        if (results.size() > 0) {
            setCache(searchCache, cacheKey, json)
        }
        return jsonOk(json)
    }

    // ── Trending, Charts & Song Radio ──

    private fun handleTrending(session: IHTTPSession): Response {
        val region = session.parms?.get("region") ?: "global"
        val q = when (region) {
            "india" -> "trending songs india hindi hits 2026"
            "punjabi" -> "trending punjabi hit songs 2026"
            "kpop" -> "trending kpop songs 2026"
            "english" -> "trending english billboard hits 2026"
            else -> "trending songs global hits 2026"
        }
        val cacheKey = "trending_$region"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }
        val results = searchYouTubeInnerTube(q).let { if (it.size() > 0) it else searchYouTubeDirect(q) }
        val json = gson.toJson(results)
        if (results.size() > 0) setCache(searchCache, cacheKey, json)
        return jsonOk(json)
    }

    private fun handleCharts(session: IHTTPSession): Response {
        val chart = session.parms?.get("chart") ?: "global50"
        val q = when (chart) {
            "india40" -> "top songs india hindi hits 2026"
            "viral" -> "viral hits songs tiktok reels"
            "new_releases" -> "new music releases latest songs 2026"
            "decades90s" -> "90s greatest hit songs"
            "decades2000s" -> "2000s greatest hit songs"
            else -> "top 50 songs global billboard hits 2026"
        }
        val cacheKey = "chart_$chart"
        getCached(searchCache, cacheKey)?.let { return jsonOk(it as String) }
        val results = searchYouTubeInnerTube(q).let { if (it.size() > 0) it else searchYouTubeDirect(q) }
        val json = gson.toJson(results)
        if (results.size() > 0) setCache(searchCache, cacheKey, json)
        return jsonOk(json)
    }

    private fun handleSongRadio(uri: String): Response {
        val videoId = uri.removePrefix("/api/song-radio/").substringBefore('?')
        val q = "related songs hits $videoId"
        val results = searchYouTubeInnerTube(q).let { if (it.size() > 0) it else searchYouTubeDirect(q) }
        return jsonOk(gson.toJson(results))
    }

    // ── Smart Search ──

    private fun handleSmartSearch(session: IHTTPSession): Response {
        val query = session.parms?.get("q")?.trim() ?: ""
        if (query.isEmpty()) return jsonError(400, "Missing q")

        val results = searchYouTubeInnerTube(query).let { if (it.size() > 0) it else searchYouTubeDirect(query) }
        if (results.size() == 0) return jsonError(404, "No match found")

        val candidates = JsonArray()
        for (i in 0 until minOf(results.size(), 4)) {
            candidates.add(results[i])
        }

        val result = JsonObject().apply {
            addProperty("query", query)
            add("bestMatch", results[0])
            addProperty("score", 100)
            add("candidates", candidates)
        }
        return jsonOk(gson.toJson(result))
    }

    // ── Resolve Link ──

    private fun handleResolveLink(session: IHTTPSession): Response {
        val rawUrl = session.parms?.get("url")?.trim() ?: ""
        if (rawUrl.isEmpty()) return jsonError(400, "Missing url")

        val videoId = extractVideoIdFromUrl(rawUrl) ?: return jsonError(400, "Cannot extract YouTube video ID")
        val info = fetchVideoInfo(videoId) ?: return jsonError(404, "Video not found")
        info.addProperty("isDirectLink", true)

        val result = JsonObject().apply {
            addProperty("success", true)
            add("song", info)
        }
        return jsonOk(gson.toJson(result))
    }

    // ── Full Synchronized Lyrics Engine (LRCLIB API) ──

    private fun handleLyrics(session: IHTTPSession, uri: String): Response {
        val videoId = uri.removePrefix("/api/lyrics/").split("?")[0].trim()
        val titleHint = session.parms?.get("title")?.trim() ?: ""
        val artistHint = session.parms?.get("artist")?.trim() ?: ""

        val cacheKey = "lyrics_${videoId}_${titleHint.take(20)}"
        getCached(lyricsCache, cacheKey)?.let { return jsonOk(it as String) }

        var queryTitle = cleanSongTitle(titleHint)
        var queryArtist = cleanArtistName(artistHint)

        // If title hint missing, resolve video info
        if (queryTitle.isEmpty() && isValidVideoId(videoId)) {
            val info = fetchVideoInfo(videoId)
            if (info != null) {
                queryTitle = cleanSongTitle(info.get("title")?.asString ?: "")
                queryArtist = cleanArtistName(info.get("channel")?.asString ?: "")
            }
        }

        if (queryTitle.isNotEmpty()) {
            try {
                val lrcUrl = "https://lrclib.net/api/get?track_name=${encode(queryTitle)}&artist_name=${encode(queryArtist)}"
                val req = Request.Builder().url(lrcUrl).header("User-Agent", "MusicFlow/4.0.0-OLEDPro").build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val syncedText = root.get("syncedLyrics")?.asString
                    val plainText = root.get("plainLyrics")?.asString

                    if (!syncedText.isNullOrEmpty()) {
                        val lines = parseLrcLines(syncedText)
                        val result = JsonObject().apply {
                            addProperty("title", root.get("trackName")?.asString ?: queryTitle)
                            addProperty("artist", root.get("artistName")?.asString ?: queryArtist)
                            addProperty("synced", true)
                            add("lines", lines)
                        }
                        val json = gson.toJson(result)
                        setCache(lyricsCache, cacheKey, json)
                        return jsonOk(json)
                    }

                    if (!plainText.isNullOrEmpty()) {
                        val lines = JsonArray()
                        plainText.split("\n").map { it.trim() }.filter { it.isNotEmpty() }.forEach {
                            lines.add(JsonObject().apply {
                                addProperty("time", 0.0)
                                addProperty("text", it)
                            })
                        }
                        val result = JsonObject().apply {
                            addProperty("title", root.get("trackName")?.asString ?: queryTitle)
                            addProperty("artist", root.get("artistName")?.asString ?: queryArtist)
                            addProperty("synced", false)
                            add("lines", lines)
                        }
                        val json = gson.toJson(result)
                        setCache(lyricsCache, cacheKey, json)
                        return jsonOk(json)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "LRCLIB fetch error: ${e.message}")
            }
        }

        val emptyResult = JsonObject().apply {
            addProperty("title", queryTitle)
            addProperty("artist", queryArtist)
            addProperty("synced", false)
            add("lines", JsonArray())
        }
        return jsonOk(gson.toJson(emptyResult))
    }

    private fun parseLrcLines(lrcText: String): JsonArray {
        val linesArray = JsonArray()
        for (rawLine in lrcText.split("\n")) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val matcher = LRC_TIMESTAMP_PATTERN.matcher(line)
            if (matcher.find()) {
                val min = matcher.group(1)?.toIntOrNull() ?: 0
                val sec = matcher.group(2)?.toIntOrNull() ?: 0
                val fracStr = matcher.group(3) ?: "0"
                val frac = if (fracStr.length == 3) fracStr.toDouble() / 1000.0 else fracStr.toDouble() / 100.0
                val time = (min * 60) + sec + frac
                val text = matcher.group(4)?.trim() ?: ""
                linesArray.add(JsonObject().apply {
                    addProperty("time", time)
                    addProperty("text", text)
                })
            }
        }
        return linesArray
    }

    private fun handleLyricsSearch(session: IHTTPSession): Response {
        val query = session.parms?.get("q")?.trim() ?: ""
        if (query.isEmpty()) return jsonOk("""{"results":[]}""")

        try {
            val url = "https://lrclib.net/api/search?q=${encode(query)}"
            val req = Request.Builder().url(url).header("User-Agent", "MusicFlow/4.0.0-OLEDPro").build()
            var respSuccessful = false
            val body = httpClient.newCall(req).execute().use { resp ->
                respSuccessful = resp.isSuccessful
                resp.body?.string()
            } ?: ""

            if (respSuccessful && body.isNotEmpty()) {
                val arr = JsonParser.parseString(body).asJsonArray
                val candidates = JsonArray()
                for (elem in arr) {
                    val hit = elem.asJsonObject
                    val trackName = hit.get("trackName")?.asString ?: continue
                    val artist = hit.get("artistName")?.asString ?: ""
                    candidates.add(JsonObject().apply {
                        addProperty("title", trackName)
                        addProperty("artist", artist)
                        addProperty("album", hit.get("albumName")?.asString ?: "")
                        addProperty("duration", hit.get("duration")?.asLong ?: 0L)
                        addProperty("confidence", 95)
                        addProperty("matchedSnippet", query)
                        addProperty("rawLyrics", hit.get("plainLyrics")?.asString ?: "")
                        addProperty("syncedLyrics", hit.get("syncedLyrics")?.asString ?: "")
                    })
                    if (candidates.size() >= 10) break
                }
                return jsonOk(gson.toJson(candidates))
            }
        } catch (e: Exception) {
            Log.w(TAG, "Lyrics search error: ${e.message}")
        }
        return jsonOk("[]")
    }

    // ── Mood Mix & Smart Playlist ──

    private fun handleMoodMix(session: IHTTPSession): Response {
        try {
            val body = HashMap<String, String>()
            session.parseBody(body)
            val postData = body["postData"] ?: return jsonError(400, "No body")
            val parsed = gson.fromJson(postData, JsonObject::class.java)
            val queries = parsed.getAsJsonArray("queries") ?: JsonArray()

            val combinedResults = JsonArray()
            val seenIds = HashSet<String>()

            for (elem in queries) {
                val q = elem.asString.trim()
                if (q.isEmpty()) continue
                val tracks = searchYouTubeInnerTube(q).let { if (it.size() > 0) it else searchYouTubeDirect(q) }
                for (t in tracks) {
                    val obj = t.asJsonObject
                    val id = obj.get("id")?.asString ?: continue
                    if (!seenIds.contains(id)) {
                        seenIds.add(id)
                        combinedResults.add(obj)
                    }
                    if (combinedResults.size() >= 24) break
                }
                if (combinedResults.size() >= 24) break
            }

            val resp = JsonObject().apply {
                addProperty("total", combinedResults.size())
                add("results", combinedResults)
            }
            return jsonOk(gson.toJson(resp))
        } catch (e: Exception) {
            return jsonError(500, "Mood mix failed: ${e.message}")
        }
    }

    private fun handleSmartPlaylist(session: IHTTPSession): Response {
        try {
            val body = HashMap<String, String>()
            session.parseBody(body)
            val postData = body["postData"] ?: "{}"
            val parsed = gson.fromJson(postData, JsonObject::class.java)
            val prompt = parsed.get("prompt")?.asString?.trim() ?: "Favorites"

            val tracks = searchYouTubeInnerTube("$prompt songs playlist").let { if (it.size() > 0) it else searchYouTubeDirect("$prompt songs playlist") }
            val resp = JsonObject().apply {
                addProperty("success", true)
                addProperty("name", prompt)
                add("tracks", tracks)
            }
            return jsonOk(gson.toJson(resp))
        } catch (e: Exception) {
            return jsonError(500, "Smart playlist failed: ${e.message}")
        }
    }

    private fun handleVersion(): Response {
        val json = JsonObject().apply {
            addProperty("version", "4.0.0-OLEDPro")
            addProperty("semver", "4.0.0")
            addProperty("versionCode", 400)
            addProperty("buildDate", "2026-12-15")
        }
        return jsonOk(gson.toJson(json))
    }

    private fun handleNetworkInfo(): Response {
        val localUrl = "http://127.0.0.1:$serverPort"
        val json = JsonObject().apply {
            addProperty("port", serverPort)
            addProperty("isCloud", false)
            add("cloudUrl", null)
            addProperty("localUrl", localUrl)
            add("ips", JsonArray())
            add("networkUrls", JsonArray().apply { add(localUrl) })
            addProperty("primaryNetworkUrl", localUrl)
        }
        return jsonOk(gson.toJson(json))
    }

    private fun handleAppVersion(): Response {
        val json = JsonObject().apply {
            addProperty("version", "4.0.0-OLEDPro")
            addProperty("versionCode", 400)
            addProperty("buildDate", "2026-12-15")
            addProperty("apkUrl", "/MusicFlow.apk")
            addProperty("engine", "Zero-Latency Dual-Buffer 120FPS")
        }
        return jsonOk(gson.toJson(json))
    }

    private fun handleCheckUpdate(session: IHTTPSession): Response {
        val clientVer = session.parms?.get("v") ?: ""
        val json = JsonObject().apply {
            addProperty("version", "4.0.0-OLEDPro")
            addProperty("versionCode", 400)
            addProperty("buildDate", "2026-12-15")
            addProperty("hasUpdate", false) // standalone APK: updates come from a new APK, not this local server
            addProperty("apkUrl", "/MusicFlow.apk")
            val notes = JsonArray().apply {
                add("🚀 120FPS Butter-Smooth UI with GPU Hardware Acceleration")
                add("⚡ Zero-Latency Predictive Pre-fetching Audio Engine (<100ms track switch)")
                add("🎚️ Dual-Buffer Gapless & 0-10s Crossfade Controller")
                add("🎤 Real-Time Synced LRC Lyrics with tap-to-seek")
                add("📥 Multi-Format Video (4K/1080p/720p/480p) & Audio (320k/192k/128k) Downloader")
                add("🎨 Dynamic Ambient Glow with real-time album art color extraction")
                add("📅 Sensible Daily Listening Diary & persistent IndexedDB backup")
                add("🔄 1-Click App Update System")
            }
            add("releaseNotes", notes)
        }
        return jsonOk(gson.toJson(json))
    }

    private fun extractFormatHeight(obj: JsonObject): Int? {
        val h = obj.get("height")?.asInt
        if (h != null && h > 0) return h
        val ql = obj.get("qualityLabel")?.asString
        if (!ql.isNullOrEmpty()) {
            val m = Regex("""(\d+)p""").find(ql)
            val v = m?.groupValues?.get(1)?.toIntOrNull()
            if (v != null && v > 0) return v
        }
        val res = obj.get("resolution")?.asString
        if (!res.isNullOrEmpty()) {
            val m = Regex("""(\d{3,4})""").find(res)
            val v = m?.groupValues?.get(1)?.toIntOrNull()
            if (v != null && v > 0) return v
        }
        return null
    }

    private fun extractFormatFps(obj: JsonObject): Int {
        val f = obj.get("fps")?.asInt
        if (f != null && f > 0) return f
        val ql = obj.get("qualityLabel")?.asString
        if (!ql.isNullOrEmpty()) {
            val m = Regex("""\d+p(\d+)""").find(ql)
            val v = m?.groupValues?.get(1)?.toIntOrNull()
            if (v != null && v > 0) return v
        }
        return 30
    }

    private fun extractFormatBitrate(obj: JsonObject): Long {
        val b = obj.get("bitrate")?.asLong ?: obj.get("averageBitrate")?.asLong
        if (b != null && b > 0L) return b
        val brStr = obj.get("bitrate")?.asString
        return brStr?.toLongOrNull() ?: 0L
    }

    private fun handleFormats(uri: String): Response {
        val videoId = uri.removePrefix("/api/formats/").split("?")[0].trim()
        if (hyperStream.isSaavnId(videoId)) {
            return jsonOk("""{"heights":[360,480,720,1080],"maxHeight":1080,"hasVideo":true,"audioBitrates":[96,160,320],"maxAudioBitrate":320}""")
        }
        if (!isValidVideoId(videoId)) {
            return jsonOk("""{"heights":[360,480,720,1080,1440,2160],"maxHeight":2160,"hasVideo":true,"audioBitrates":[128,192,256,320],"maxAudioBitrate":320}""")
        }

        try {
            val player = fetchInnerTubePlayer(videoId, allowRefresh = false)
            val adaptive = player?.getAsJsonObject("streamingData")?.getAsJsonArray("adaptiveFormats")
            if (adaptive != null && adaptive.size() > 0) {
                val heights = mutableSetOf<Int>()
                for (elem in adaptive) {
                    val obj = elem.asJsonObject
                    val mime = obj.get("mimeType")?.asString ?: ""
                    if (mime.startsWith("video/") && !obj.get("url")?.asString.isNullOrEmpty()) {
                        val h = extractFormatHeight(obj)
                        if (h != null && h > 0) heights.add(h)
                    }
                }
                if (heights.isNotEmpty()) {
                    val sorted = heights.sorted()
                    val respObj = JsonObject().apply {
                        add("heights", JsonArray().apply { sorted.forEach { add(it) } })
                        addProperty("maxHeight", sorted.last())
                        addProperty("hasVideo", true)
                        add("audioBitrates", JsonArray().apply { add(128); add(192); add(256); add(320) })
                        addProperty("maxAudioBitrate", 320)
                    }
                    return jsonOk(gson.toJson(respObj))
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "InnerTube formats notice for $videoId: ${e.message}")
        }

        // Probe real heights from video metadata
        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 4)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val req = Request.Builder()
                    .url("$host/api/v1/videos/$videoId")
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val formats = root.getAsJsonArray("formatStreams") ?: JsonArray()
                    val adaptive = root.getAsJsonArray("adaptiveFormats") ?: JsonArray()

                    val heights = mutableSetOf<Int>()
                    for (elem in formats) {
                        val h = extractFormatHeight(elem.asJsonObject)
                        if (h != null && h > 0) heights.add(h)
                    }
                    for (elem in adaptive) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("video/")) {
                            val h = extractFormatHeight(obj)
                            if (h != null && h > 0) heights.add(h)
                        }
                    }

                    if (heights.isNotEmpty()) {
                        val sorted = heights.sorted()
                        val maxH = sorted.last()
                        val heightsJson = JsonArray().apply { sorted.forEach { add(it) } }
                        val audioBitratesJson = JsonArray().apply {
                            add(128); add(192); add(256); add(320)
                        }
                        val respObj = JsonObject().apply {
                            add("heights", heightsJson)
                            addProperty("maxHeight", maxH)
                            addProperty("hasVideo", true)
                            add("audioBitrates", audioBitratesJson)
                            addProperty("maxAudioBitrate", 320)
                        }
                        return jsonOk(gson.toJson(respObj))
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Formats query notice for $videoId: ${e.message}")
            }
        }
        try {
            val req = Request.Builder()
                .url("https://musiccc-59kv.onrender.com/api/formats/$videoId")
                .header("User-Agent", CHROME_UA)
                .build()
            var respSuccessful = false
            val body = httpClient.newCall(req).execute().use { resp ->
                respSuccessful = resp.isSuccessful
                resp.body?.string()
            } ?: ""
            if (respSuccessful && body.isNotEmpty()) {
                return jsonOk(body)
            }
        } catch (e: Exception) {}
        return jsonOk("""{"heights":[360,480,720,1080,1440,2160],"maxHeight":2160,"hasVideo":true,"audioBitrates":[128,192,256,320],"maxAudioBitrate":320}""")
    }

    // ── Video Pair & Adaptive Stream Engine ──

    private fun handleVideoPair(session: IHTTPSession, uri: String): Response {
        val videoId = uri.removePrefix("/api/video-pair/").split("?")[0].trim()
        val quality = session.parms?.get("quality")?.trim() ?: "1080"
        if (!isValidVideoId(videoId)) return jsonError(400, "Invalid video ID")

        val targetHeight = quality.toIntOrNull() ?: 1080

        // Probe formats from Invidious
        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 5)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val req = Request.Builder()
                    .url("$host/api/v1/videos/$videoId")
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val formatStreams = root.getAsJsonArray("formatStreams") ?: JsonArray()
                    val adaptiveFormats = root.getAsJsonArray("adaptiveFormats") ?: JsonArray()

                    // Adaptive stream: separate video and audio tracks for ultra quality (up to 60fps & 320k audio)
                    val videoCandidates = mutableListOf<CandidateVideo>()
                    for (elem in adaptiveFormats) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("video/")) {
                            val container = obj.get("container")?.asString ?: ""
                            val isMp4 = type.contains("mp4") || container.contains("mp4")
                            if (isMp4) {
                                val h = extractFormatHeight(obj) ?: 0
                                if (h > 0) {
                                    val fps = extractFormatFps(obj)
                                    val bitrate = extractFormatBitrate(obj)
                                    videoCandidates.add(CandidateVideo(obj, h, fps, bitrate))
                                }
                            }
                        }
                    }

                    // Prioritize avc1 (H.264) for 100% Android MediaMuxer compatibility
                    val avcCandidates = videoCandidates.filter {
                        val type = it.obj.get("type")?.asString ?: ""
                        type.contains("avc1") || type.contains("avc")
                    }
                    val pool = if (avcCandidates.isNotEmpty()) avcCandidates else videoCandidates

                    if (pool.isNotEmpty()) {
                        // Multi-tier sort:
                        // 1. Target height closeness
                        // 2. Highest FPS descending (60fps > 50fps > 30fps > 24fps)
                        // 3. Highest Bitrate descending
                        val sortedPool = pool.sortedWith(
                            compareBy<CandidateVideo> {
                                if (it.height == targetHeight) 0
                                else if (it.height < targetHeight) (targetHeight - it.height) * 1000
                                else (it.height - targetHeight) * 2000
                            }.thenByDescending { it.fps }
                             .thenByDescending { it.bitrate }
                        )

                        val bestVideo = sortedPool.first()
                        val resolvedHeight = bestVideo.height
                        val resolvedFps = bestVideo.fps

                        val result = JsonObject().apply {
                            addProperty("isProgressive", false)
                            addProperty("videoUrl", "http://127.0.0.1:$serverPort/api/stream-track/$videoId?type=video&quality=$resolvedHeight")
                            addProperty("audioUrl", "http://127.0.0.1:$serverPort/api/stream-track/$videoId?type=audio&quality=320")
                            addProperty("height", resolvedHeight)
                            addProperty("fps", resolvedFps)
                        }
                        currentInstanceIdx.set(idx)
                        return jsonOk(gson.toJson(result))
                    }

                    // Fallback to progressive only if no adaptive MP4 video exists
                    for (elem in formatStreams) {
                        val obj = elem.asJsonObject
                        val container = obj.get("container")?.asString ?: "mp4"
                        if (container.contains("mp4") || obj.get("type")?.asString?.contains("mp4") == true) {
                            val h = extractFormatHeight(obj) ?: 0
                            val fps = extractFormatFps(obj)
                            val result = JsonObject().apply {
                                addProperty("isProgressive", true)
                                addProperty("videoUrl", "http://127.0.0.1:$serverPort/api/stream-track/$videoId?type=progressive&quality=$quality")
                                add("audioUrl", null)
                                addProperty("height", h)
                                addProperty("fps", fps)
                            }
                            currentInstanceIdx.set(idx)
                            return jsonOk(gson.toJson(result))
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Video pair metadata probe note on $host: ${e.message}")
            }
        }

        // Fallback pair
        val fallback = JsonObject().apply {
            addProperty("isProgressive", false)
            addProperty("videoUrl", "http://127.0.0.1:$serverPort/api/stream-track/$videoId?type=video&quality=$quality")
            addProperty("audioUrl", "http://127.0.0.1:$serverPort/api/stream-track/$videoId?type=audio&quality=320")
            addProperty("height", targetHeight)
            addProperty("fps", 30)
        }
        return jsonOk(gson.toJson(fallback))
    }

    private fun handleStreamTrack(session: IHTTPSession, uri: String): Response {
        val videoId = uri.removePrefix("/api/stream-track/").split("?")[0].trim()
        val type = session.parms?.get("type") ?: "video"
        val quality = session.parms?.get("quality") ?: "1080"
        if (!isValidVideoId(videoId)) return jsonError(400, "Invalid video ID")

        val candidates = when (type) {
            "video" -> resolveVideoTrackCandidates(videoId, quality)
            "audio" -> resolveAudioTrackCandidates(videoId)
            "progressive" -> resolveProgressiveTrackCandidates(videoId, quality)
            else -> resolveVideoTrackCandidates(videoId, quality)
        }

        val defaultMime = when (type) {
            "video" -> "video/mp4"
            "audio" -> "audio/mp4"
            "progressive" -> "video/mp4"
            else -> "video/mp4"
        }

        for (cand in candidates) {
            val resp = tryProxyTrackStream(cand, session, defaultMime)
            if (resp != null) return resp
        }

        return jsonError(502, "Could not resolve active stream track for $videoId ($type)")
    }

    private fun resolveVideoTrackCandidates(videoId: String, quality: String): List<String> {
        val targetHeight = quality.toIntOrNull() ?: 1080
        val candidates = mutableListOf<String>()

        try {
            val player = fetchInnerTubePlayer(videoId, allowRefresh = true)
            val adaptive = player?.getAsJsonObject("streamingData")?.getAsJsonArray("adaptiveFormats")
            if (adaptive != null) {
                val matches = mutableListOf<CandidateVideo>()
                for (elem in adaptive) {
                    val obj = elem.asJsonObject
                    val mime = obj.get("mimeType")?.asString ?: ""
                    val url = obj.get("url")?.asString ?: ""
                    if (mime.startsWith("video/mp4") && url.isNotEmpty() && !StreamHealth.isUrlExpired(url, 15_000L)) {
                        val h = extractFormatHeight(obj) ?: 0
                        if (h > 0) matches.add(CandidateVideo(obj, h, extractFormatFps(obj), extractFormatBitrate(obj)))
                    }
                }
                val avc = matches.filter { (it.obj.get("mimeType")?.asString ?: "").contains("avc1") }
                val pool = if (avc.isNotEmpty()) avc else matches
                pool.sortedWith(
                    compareBy<CandidateVideo> {
                        if (it.height == targetHeight) 0
                        else if (it.height < targetHeight) (targetHeight - it.height) * 1000
                        else (it.height - targetHeight) * 2000
                    }.thenByDescending { it.fps }.thenByDescending { it.bitrate }
                ).take(3).forEach { cand ->
                    cand.obj.get("url")?.asString?.let { if (!candidates.contains(it)) candidates.add(it) }
                }
                if (candidates.isNotEmpty()) return candidates
            }
        } catch (e: Exception) {
            Log.w(TAG, "InnerTube video candidate error for $videoId: ${e.message}")
        }

        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 5)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val req = Request.Builder()
                    .url("$host/api/v1/videos/$videoId")
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val adaptive = root.getAsJsonArray("adaptiveFormats") ?: JsonArray()

                    val matches = mutableListOf<CandidateVideo>()
                    for (elem in adaptive) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("video/")) {
                            val container = obj.get("container")?.asString ?: ""
                            if (type.contains("mp4") || container.contains("mp4")) {
                                val h = extractFormatHeight(obj) ?: 0
                                if (h > 0) {
                                    val fps = extractFormatFps(obj)
                                    val bitrate = extractFormatBitrate(obj)
                                    matches.add(CandidateVideo(obj, h, fps, bitrate))
                                }
                            }
                        }
                    }

                    val avcMatches = matches.filter {
                        val type = it.obj.get("type")?.asString ?: ""
                        type.contains("avc1") || type.contains("avc")
                    }
                    val pool = if (avcMatches.isNotEmpty()) avcMatches else matches

                    if (pool.isNotEmpty()) {
                        val sortedPool = pool.sortedWith(
                            compareBy<CandidateVideo> {
                                if (it.height == targetHeight) 0
                                else if (it.height < targetHeight) (targetHeight - it.height) * 1000
                                else (it.height - targetHeight) * 2000
                            }.thenByDescending { it.fps }
                             .thenByDescending { it.bitrate }
                        )

                        for (cand in sortedPool.take(3)) {
                            val rawUrl = cand.obj.get("url")?.asString
                            if (!rawUrl.isNullOrEmpty()) {
                                if (rawUrl.contains("googlevideo.com")) {
                                    try {
                                        val u = java.net.URI(rawUrl)
                                        val pathAndQuery = if (u.rawQuery != null) "${u.rawPath}?${u.rawQuery}" else u.rawPath
                                        candidates.add("$host$pathAndQuery")
                                    } catch (e: Exception) {
                                        candidates.add(rawUrl)
                                    }
                                } else if (rawUrl.startsWith("/")) {
                                    candidates.add("$host$rawUrl")
                                } else {
                                    candidates.add(rawUrl)
                                }
                                if (!candidates.contains(rawUrl)) {
                                    candidates.add(rawUrl)
                                }
                            }
                        }
                        if (candidates.isNotEmpty()) {
                            currentInstanceIdx.set(idx)
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Video track candidate error on $host: ${e.message}")
            }
        }

        val cloudUrl = "https://musiccc-59kv.onrender.com/api/download/$videoId?format=video&quality=$quality"
        if (!candidates.contains(cloudUrl)) {
            candidates.add(cloudUrl)
        }

        return candidates
    }

    private fun resolveAudioTrackCandidates(videoId: String): List<String> {
        val candidates = mutableListOf<String>()

        try {
            val player = fetchInnerTubePlayer(videoId, allowRefresh = true)
            if (player != null) {
                pickAudioFormatsFromPlayer(player, "high").forEach { sc ->
                    if (!candidates.contains(sc.url)) candidates.add(sc.url)
                }
                if (candidates.isNotEmpty()) return candidates
            }
        } catch (e: Exception) {
            Log.w(TAG, "InnerTube audio track notice for $videoId: ${e.message}")
        }

        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 5)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val req = Request.Builder()
                    .url("$host/api/v1/videos/$videoId")
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val adaptive = root.getAsJsonArray("adaptiveFormats") ?: JsonArray()

                    val audioMatches = mutableListOf<JsonObject>()
                    for (elem in adaptive) {
                        val obj = elem.asJsonObject
                        val type = obj.get("type")?.asString ?: obj.get("mimeType")?.asString ?: ""
                        if (type.startsWith("audio/")) {
                            val container = obj.get("container")?.asString ?: ""
                            if (type.contains("mp4") || container.contains("m4a") || container.contains("mp4")) {
                                audioMatches.add(obj)
                            }
                        }
                    }

                    // Sort audio matches by highest bitrate descending for studio sound quality!
                    val sortedAudios = audioMatches.sortedByDescending {
                        extractFormatBitrate(it)
                    }

                    val bestAudios = if (sortedAudios.isNotEmpty()) sortedAudios else {
                        adaptive.filter {
                            (it.asJsonObject.get("type")?.asString ?: "").startsWith("audio/")
                        }.map { it.asJsonObject }.sortedByDescending { extractFormatBitrate(it) }
                    }

                    for (bestAudio in bestAudios.take(3)) {
                        val rawUrl = bestAudio.get("url")?.asString
                        if (!rawUrl.isNullOrEmpty()) {
                            if (rawUrl.contains("googlevideo.com")) {
                                try {
                                    val u = java.net.URI(rawUrl)
                                    val pathAndQuery = if (u.rawQuery != null) "${u.rawPath}?${u.rawQuery}" else u.rawPath
                                    candidates.add("$host$pathAndQuery")
                                } catch (e: Exception) {
                                    candidates.add(rawUrl)
                                }
                            } else if (rawUrl.startsWith("/")) {
                                candidates.add("$host$rawUrl")
                            } else {
                                candidates.add(rawUrl)
                            }
                            if (!candidates.contains(rawUrl)) {
                                candidates.add(rawUrl)
                            }
                        }
                    }
                    if (candidates.isNotEmpty()) {
                        currentInstanceIdx.set(idx)
                        break
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Audio track candidate error on $host: ${e.message}")
            }
        }

        val generalAudio = resolveAudioCandidates(videoId, "320")
        for (g in generalAudio) {
            if (!candidates.contains(g)) candidates.add(g)
        }

        return candidates
    }

    private fun resolveProgressiveTrackCandidates(videoId: String, quality: String): List<String> {
        val targetHeight = quality.toIntOrNull() ?: 720
        val candidates = mutableListOf<String>()

        val count = invidiousInstances.size
        for (i in 0 until minOf(count, 5)) {
            val idx = (currentInstanceIdx.get() + i) % count
            val host = invidiousInstances[idx]
            try {
                val req = Request.Builder()
                    .url("$host/api/v1/videos/$videoId")
                    .header("User-Agent", CHROME_UA)
                    .build()
                var respSuccessful = false
                val body = httpClient.newCall(req).execute().use { resp ->
                    respSuccessful = resp.isSuccessful
                    resp.body?.string()
                } ?: ""

                if (respSuccessful && body.isNotEmpty()) {
                    val root = JsonParser.parseString(body).asJsonObject
                    val formats = root.getAsJsonArray("formatStreams") ?: JsonArray()

                    val matches = mutableListOf<CandidateVideo>()
                    for (elem in formats) {
                        val obj = elem.asJsonObject
                        val container = obj.get("container")?.asString ?: "mp4"
                        if (container.contains("mp4") || obj.get("type")?.asString?.contains("mp4") == true) {
                            val h = extractFormatHeight(obj) ?: 0
                            val fps = extractFormatFps(obj)
                            val bitrate = extractFormatBitrate(obj)
                            matches.add(CandidateVideo(obj, h, fps, bitrate))
                        }
                    }

                    if (matches.isNotEmpty()) {
                        val best = matches.sortedWith(
                            compareBy<CandidateVideo> {
                                if (it.height == targetHeight) 0
                                else if (it.height < targetHeight) (targetHeight - it.height) * 10
                                else (it.height - targetHeight) * 20
                            }.thenByDescending { it.fps }
                             .thenByDescending { it.bitrate }
                        ).first().obj

                        val rawUrl = best.get("url")?.asString
                        if (!rawUrl.isNullOrEmpty()) {
                            if (rawUrl.contains("googlevideo.com")) {
                                try {
                                    val u = java.net.URI(rawUrl)
                                    val pathAndQuery = if (u.rawQuery != null) "${u.rawPath}?${u.rawQuery}" else u.rawPath
                                    candidates.add("$host$pathAndQuery")
                                } catch (e: Exception) {
                                    candidates.add(rawUrl)
                                }
                            } else if (rawUrl.startsWith("/")) {
                                candidates.add("$host$rawUrl")
                            } else {
                                candidates.add(rawUrl)
                            }
                            if (!candidates.contains(rawUrl)) {
                                candidates.add(rawUrl)
                            }
                            currentInstanceIdx.set(idx)
                            break
                        }
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Progressive candidate error on $host: ${e.message}")
            }
        }

        val cloudUrl = "https://musiccc-59kv.onrender.com/api/download/$videoId?format=video&quality=$quality"
        if (!candidates.contains(cloudUrl)) {
            candidates.add(cloudUrl)
        }

        return candidates
    }

    private fun tryProxyTrackStream(streamUrl: String, session: IHTTPSession, defaultMime: String): Response? {
        return try {
            val reqBuilder = Request.Builder()
                .url(streamUrl)
                .header("User-Agent", CHROME_UA)
                .header("Referer", "https://www.youtube.com/")
                .header("Origin", "https://www.youtube.com")

            val range = session.headers?.get("range")
            if (!range.isNullOrEmpty()) {
                reqBuilder.header("Range", range)
            }

            val response = streamProxyClient.newCall(reqBuilder.build()).execute()
            if (!response.isSuccessful && response.code != 206) {
                response.close()
                return null
            }

            val body = response.body ?: run {
                response.close()
                return null
            }

            val contentType = response.header("Content-Type") ?: defaultMime
            if (contentType.startsWith("text/html") || contentType.startsWith("application/json") || contentType.startsWith("text/plain")) {
                errorPagesBlocked.incrementAndGet()
                response.close()
                return null
            }

            val status = if (response.code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK
            val contentLength = body.contentLength()
            if (contentLength == 0L) {
                response.close()
                return null
            }
            val trackedStream = object : FilterInputStream(body.byteStream()) {
                @Volatile private var closed = false
                override fun close() {
                    if (!closed) {
                        closed = true
                        try { super.close() } finally { try { response.close() } catch (_: Exception) {} }
                    }
                }
            }

            val nanoResponse = if (contentLength > 0L) {
                newFixedLengthResponse(status, contentType, trackedStream, contentLength)
            } else {
                newChunkedResponse(status, contentType, trackedStream)
            }
            nanoResponse.addHeader("Accept-Ranges", "bytes")
            nanoResponse.addHeader("Cache-Control", "no-store")

            response.header("Content-Range")?.let { nanoResponse.addHeader("Content-Range", it) }

            nanoResponse
        } catch (e: Exception) {
            Log.w(TAG, "tryProxyTrackStream notice for $streamUrl: ${e.message}")
            null
        }
    }

    // ── Downloads (Supports Both Multi-Quality Video MP4 & Audio MP3) ──

    private fun handleDownload(session: IHTTPSession, uri: String): Response {
        val rawTrackId = uri.removePrefix("/api/download/").split("?")[0].trim()
        val titleHint = session.parms?.get("title")?.trim() ?: "Song"
        val format = session.parms?.get("format")?.trim() ?: "audio"
        val quality = session.parms?.get("quality")?.trim() ?: (if (format == "video") "1080" else "320")

        if (!isValidTrackId(rawTrackId)) return jsonError(400, "Invalid video ID")

        // Direct 320 kbps studio audio download for JioSaavn tracks (`sv_*`) -> 302 straight to Akamai/Azure CDN (15-20 MB/s!)
        if (hyperStream.isSaavnId(rawTrackId) && format != "video") {
            val resolved = hyperStream.resolveDirectSaavnUrl(rawTrackId, quality)
            if (resolved != null) {
                val (sUrl, brLabel) = resolved
                val r = newFixedLengthResponse(Response.Status.lookup(302) ?: Response.Status.REDIRECT, "text/plain", "")
                r.addHeader("Location", sUrl)
                r.addHeader("Cache-Control", "no-store")
                r.addHeader("X-Audio-Quality", brLabel)
                return r
            }
            return jsonError(502, "Could not download 320k studio audio for $rawTrackId")
        }

        // Fast 320 kbps studio upgrade for audio downloads on 11-char YT IDs too!
        if (format != "video" && isValidVideoId(rawTrackId)) {
            val meta = trackMetaCache[rawTrackId]
            val mTitle = titleHint.takeIf { it != "Song" && it.isNotBlank() } ?: (meta?.first ?: "")
            val mArtist = meta?.second ?: ""
            if (mTitle.isNotBlank() && quality != "low") {
                val saavnMatch = hyperStream.findBestMatch(mTitle, mArtist, meta?.third ?: 0L)
                if (saavnMatch != null) {
                    val dec = hyperStream.decryptMediaUrl(saavnMatch.encryptedMediaUrl)
                    if (dec != null) {
                        val (sUrl, brLabel) = hyperStream.buildQualityUrl(dec, saavnMatch.has320, quality)
                        val r = newFixedLengthResponse(Response.Status.lookup(302) ?: Response.Status.REDIRECT, "text/plain", "")
                        r.addHeader("Location", sUrl)
                        r.addHeader("Cache-Control", "no-store")
                        r.addHeader("X-Audio-Quality", brLabel)
                        return r
                    }
                }
            }
        }

        // For video downloads on `sv_*`, resolve matching YouTube video ID seamlessly
        val videoId = if (hyperStream.isSaavnId(rawTrackId)) {
            val st = hyperStream.getStoredTrack(rawTrackId)
            val q = if (st != null) "${st.title} ${st.artist}" else titleHint
            val yt = searchYouTubeInnerTube(q)
            val matched = if (yt.size() > 0) yt[0].asJsonObject.get("id")?.asString else null
            if (matched.isNullOrEmpty() || !isValidVideoId(matched)) return jsonError(404, "Matching video not found for $rawTrackId")
            matched
        } else {
            rawTrackId
        }

        val isVideo = format == "video"
        val safeTitle = titleHint.replace(Regex("[^a-zA-Z0-9 _.-]"), "").trim().ifEmpty { "Media" }
        val ext = if (isVideo) "mp4" else "mp3"
        val mimeType = if (isVideo) "video/mp4" else "audio/mpeg"
        val filename = "$safeTitle.$ext"

        // 1. For video: if high-res, first attempt Render Cloud muxer (which has full ffmpeg)
        val targetHeight = quality.toIntOrNull() ?: 720
        if (isVideo && targetHeight >= 1080) {
            try {
                val encodedTitle = java.net.URLEncoder.encode(safeTitle, "UTF-8")
                val cloudUrl = "https://musiccc-59kv.onrender.com/api/download/$videoId?format=$format&quality=$quality&title=$encodedTitle"
                val reqBuilder = Request.Builder()
                    .url(cloudUrl)
                    .header("User-Agent", CHROME_UA)
                val range = session.headers?.get("range")
                if (!range.isNullOrEmpty()) reqBuilder.header("Range", range)

                val cloudResp = streamProxyClient.newCall(reqBuilder.build()).execute()
                if (cloudResp.isSuccessful && cloudResp.body != null) {
                    val body = cloudResp.body!!
                    val cType = cloudResp.header("Content-Type") ?: ""
                    if (!cType.startsWith("text/html") && !cType.startsWith("application/json")) {
                        val status = if (cloudResp.code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK
                        val contentLength = body.contentLength()
                        val nanoResponse = if (contentLength >= 0) {
                            newFixedLengthResponse(status, mimeType, body.byteStream(), contentLength)
                        } else {
                            newChunkedResponse(status, mimeType, body.byteStream())
                        }
                        nanoResponse.addHeader("Accept-Ranges", "bytes")
                        nanoResponse.addHeader("Content-Disposition", "attachment; filename=\"$filename\"")
                        nanoResponse.addHeader("Access-Control-Expose-Headers", "Content-Length, Content-Disposition")
                        cloudResp.header("Content-Range")?.let { nanoResponse.addHeader("Content-Range", it) }
                        if (contentLength > 0) nanoResponse.addHeader("Content-Length", contentLength.toString())
                        return nanoResponse
                    }
                }
                cloudResp.close()
            } catch (e: Exception) {
                Log.w(TAG, "Cloud mux download fallback for $videoId: ${e.message}")
            }
        }

        // 2. Candidate-based streaming: Direct InnerTube VISIONOS first, then fallback
        val candidates = mutableListOf<String>()
        if (isVideo) {
            candidates.addAll(resolveProgressiveTrackCandidates(videoId, quality))
            resolveVideoTrackCandidates(videoId, quality).forEach { if (!candidates.contains(it)) candidates.add(it) }
        } else {
            val player = fetchInnerTubePlayer(videoId, allowRefresh = true)
            if (player != null) {
                pickAudioFormatsFromPlayer(player, quality).forEach { sc ->
                    if (!candidates.contains(sc.url)) candidates.add(sc.url)
                }
            }
            resolveAudioCandidates(videoId, quality).forEach { if (!candidates.contains(it)) candidates.add(it) }
        }

        for (cand in candidates) {
            try {
                val reqBuilder = Request.Builder()
                    .url(cand)
                    .header("User-Agent", VISIONOS_UA)
                    .header("Referer", "https://www.youtube.com/")
                    .header("Origin", "https://www.youtube.com")

                val range = session.headers?.get("range")
                if (!range.isNullOrEmpty()) {
                    reqBuilder.header("Range", range)
                } else {
                    reqBuilder.header("Range", "bytes=0-")
                }

                val response = streamProxyClient.newCall(reqBuilder.build()).execute()
                if (!response.isSuccessful && response.code != 206) {
                    response.close()
                    continue
                }

                val body = response.body
                if (body == null) {
                    response.close()
                    continue
                }

                val contentType = response.header("Content-Type") ?: ""
                val validType = if (isVideo) StreamHealth.isValidVideoContentType(contentType) else StreamHealth.isValidAudioContentType(contentType)
                if (!validType) {
                    errorPagesBlocked.incrementAndGet()
                    response.close()
                    continue
                }

                val status = if (response.code == 206) Response.Status.PARTIAL_CONTENT else Response.Status.OK
                val contentLength = body.contentLength()
                if (contentLength == 0L) {
                    response.close()
                    continue
                }
                val pb = PushbackInputStream(body.byteStream(), 64)
                val peek = ByteArray(64)
                val peekLen = pb.read(peek)
                if (peekLen <= 0) {
                    pb.close()
                    response.close()
                    continue
                }
                val sniff = StreamHealth.sniff(peek, peekLen)
                if (sniff.valid == false) {
                    errorPagesBlocked.incrementAndGet()
                    pb.close()
                    response.close()
                    continue
                }
                pb.unread(peek, 0, peekLen)

                val (realExt, realMime) = if (isVideo) {
                    (if (contentType.contains("webm")) "webm" else "mp4") to (if (contentType.contains("webm")) "video/webm" else "video/mp4")
                } else {
                    StreamHealth.resolveAudioExtension(contentType, sniff)
                }
                val realFilename = "$safeTitle.$realExt"

                val wrappedStream = object : FilterInputStream(pb) {
                    override fun close() {
                        try { super.close() } finally { try { response.close() } catch (_: Exception) {} }
                    }
                }
                val nanoResponse = if (contentLength > 0L) {
                    newFixedLengthResponse(status, realMime, wrappedStream, contentLength)
                } else {
                    newChunkedResponse(status, realMime, wrappedStream)
                }
                nanoResponse.addHeader("Accept-Ranges", "bytes")
                nanoResponse.addHeader("Cache-Control", "no-store")
                nanoResponse.addHeader("Content-Disposition", "attachment; filename=\"$realFilename\"")
                nanoResponse.addHeader("Access-Control-Expose-Headers", "Content-Length, Content-Disposition")
                response.header("Content-Range")?.let { nanoResponse.addHeader("Content-Range", it) }
                return nanoResponse
            } catch (e: Exception) {
                Log.w(TAG, "Candidate download error for $cand: ${e.message}")
            }
        }

        return jsonError(502, "Could not resolve active download stream for $videoId")
    }

    private fun extractVideoUrl(videoId: String, quality: String): String? {
        val candidates = resolveProgressiveTrackCandidates(videoId, quality).ifEmpty {
            resolveVideoTrackCandidates(videoId, quality)
        }
        return candidates.firstOrNull()
    }

    private fun handlePlaylistDownload(session: IHTTPSession): Response {
        return jsonError(501, "Batch ZIP playlist export is available on MusicFlow Desktop. Tap Download on individual tracks to save them offline on Android.", retryable = false)
    }

    private fun handlePrefetch(session: IHTTPSession, uri: String): Response {
        val trackId = uri.removePrefix("/api/prefetch/").split("?")[0].trim()
        if (!isValidTrackId(trackId)) return jsonError(400, "Invalid video ID", retryable = false)
        val quality = session.parms?.get("quality") ?: "high"
        val titleHint = session.parms?.get("title")?.trim() ?: ""
        val artistHint = session.parms?.get("artist")?.trim() ?: ""
        val cacheKey = "${trackId}_$quality"

        val existing = getCached(audioUrlCache, cacheKey)
        val existingUrl = when (existing) {
            is StreamCandidate -> existing.url
            is String -> existing
            else -> null
        }
        if (existingUrl != null && !StreamHealth.isUrlExpired(existingUrl, 30_000L)) {
            return jsonOk("""{"status":"cached","id":"$trackId"}""")
        }
        if (prefetchInFlight.putIfAbsent(cacheKey, true) == null && !stopped) {
            Thread({
                try {
                    if (hyperStream.isSaavnId(trackId)) {
                        val resolved = hyperStream.resolveDirectSaavnUrl(trackId, quality)
                        if (resolved != null) {
                            val (sUrl, brLabel) = resolved
                            setCache(audioUrlCache, cacheKey, StreamCandidate(sUrl, CHROME_UA, "audio/mp4", -1L, brLabel, "saavn-direct"), StreamHealth.parseUrlExpiryMs(sUrl))
                        }
                        return@Thread
                    }
                    val meta = trackMetaCache[trackId]
                    val matchTitle = titleHint.ifBlank { meta?.first ?: "" }
                    val matchArtist = artistHint.ifBlank { meta?.second ?: "" }
                    if (matchTitle.isNotBlank() && quality != "low") {
                        val saavnMatch = hyperStream.findBestMatch(matchTitle, matchArtist, meta?.third ?: 0L)
                        if (saavnMatch != null) {
                            val dec = hyperStream.decryptMediaUrl(saavnMatch.encryptedMediaUrl)
                            if (dec != null) {
                                val (sUrl, brLabel) = hyperStream.buildQualityUrl(dec, saavnMatch.has320, quality)
                                setCache(audioUrlCache, cacheKey, StreamCandidate(sUrl, CHROME_UA, "audio/mp4", -1L, brLabel, "saavn-upgrade"), StreamHealth.parseUrlExpiryMs(sUrl))
                                return@Thread
                            }
                        }
                    }
                    val player = fetchInnerTubePlayer(trackId, allowRefresh = false)
                    val firstIt = player?.let { pickAudioFormatsFromPlayer(it, quality).firstOrNull() }
                    if (firstIt != null && !StreamHealth.isUrlExpired(firstIt.url, 30_000L)) {
                        setCache(audioUrlCache, cacheKey, firstIt, StreamHealth.parseUrlExpiryMs(firstIt.url))
                    } else {
                        val candidates = resolveAudioCandidates(trackId, quality)
                        val first = candidates.firstOrNull { !StreamHealth.isUrlExpired(it, 30_000L) }
                        if (first != null && !first.contains("musiccc-59kv.onrender.com")) {
                            setCache(audioUrlCache, cacheKey, StreamCandidate(first, CHROME_UA, null, -1L, "128kbps-AAC", "fallback"), StreamHealth.parseUrlExpiryMs(first))
                        }
                    }
                } catch (_: Exception) {
                } finally {
                    prefetchInFlight.remove(cacheKey)
                }
            }, "mf-prefetch-$trackId").apply {
                isDaemon = true
                start()
            }
        }
        return jsonOk("""{"status":"warming","id":"$trackId"}""")
    }

    private fun handleGetOfflineTracks(): Response {
        val json = downloadEngine?.getOfflineTracksJson() ?: "[]"
        return jsonOk(json)
    }

    private fun handleDeleteOfflineTrack(uri: String): Response {
        val id = uri.removePrefix("/api/offline-tracks/").split("?")[0].trim()
        if (!isValidVideoId(id)) return jsonError(400, "Invalid track ID", retryable = false)
        val removed = downloadEngine?.removeOfflineTrack(id) ?: false
        return jsonOk("""{"removed":$removed}""")
    }

    private fun handleOfflineStream(session: IHTTPSession, uri: String): Response {
        val trackId = uri.removePrefix("/api/offline-stream/").split("?")[0].trim()
        if (!isValidVideoId(trackId)) return jsonError(400, "Invalid track ID", retryable = false)
        val entry = downloadEngine?.findOfflineTrackEntry(trackId)
            ?: return jsonError(404, "Offline track not found", retryable = false)
        val mime = entry.get("mime")?.asString ?: "audio/mp4"
        val localPath = entry.get("localPath")?.asString
        val contentUriStr = entry.get("contentUri")?.asString

        val rangeHeader = session.headers?.get("range")
        try {
            val file = if (!localPath.isNullOrEmpty()) java.io.File(localPath) else null
            if (file != null && file.exists() && file.length() > 0L) {
                val total = file.length()
                return serveSeekableStream(java.io.FileInputStream(file), total, mime, rangeHeader)
            }
            if (!contentUriStr.isNullOrEmpty()) {
                val pfd = context.contentResolver.openFileDescriptor(android.net.Uri.parse(contentUriStr), "r")
                if (pfd != null) {
                    val total = pfd.statSize
                    val fis = object : java.io.FileInputStream(pfd.fileDescriptor) {
                        override fun close() {
                            try { super.close() } finally { try { pfd.close() } catch (_: Exception) {} }
                        }
                    }
                    if (total > 0L) return serveSeekableStream(fis, total, mime, rangeHeader)
                    return newChunkedResponse(Response.Status.OK, mime, fis)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Offline stream failed for $trackId: ${e.message}")
        }
        return jsonError(404, "Offline audio file unavailable", retryable = false)
    }

    private fun serveSeekableStream(
        fis: java.io.FileInputStream,
        totalLen: Long,
        mime: String,
        rangeHeader: String?
    ): Response {
        if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=")) {
            val spec = rangeHeader.removePrefix("bytes=").substringBefore(',').trim()
            val startStr = spec.substringBefore('-').trim()
            val endStr = spec.substringAfter('-', "").trim()
            val start = startStr.toLongOrNull() ?: 0L
            val end = if (endStr.isNotEmpty()) endStr.toLongOrNull()?.coerceAtMost(totalLen - 1L) ?: (totalLen - 1L) else (totalLen - 1L)
            if (start >= 0L && start <= end && start < totalLen) {
                val skipCount = if (start > 0L) fis.channel.position(start).let { start } else 0L
                val length = end - skipCount + 1L
                val resp = newFixedLengthResponse(Response.Status.PARTIAL_CONTENT, mime, fis, length)
                resp.addHeader("Accept-Ranges", "bytes")
                resp.addHeader("Content-Range", "bytes $skipCount-$end/$totalLen")
                resp.addHeader("Cache-Control", "no-store")
                return resp
            }
        }
        val resp = newFixedLengthResponse(Response.Status.OK, mime, fis, totalLen)
        resp.addHeader("Accept-Ranges", "bytes")
        resp.addHeader("Cache-Control", "no-store")
        return resp
    }

    // ── Batch Search ──

    private fun handleBatchSearch(session: IHTTPSession): Response {
        try {
            val body = HashMap<String, String>()
            session.parseBody(body)
            val postData = body["postData"] ?: return jsonError(400, "No body")
            val parsed = gson.fromJson(postData, JsonObject::class.java)
            val queries = parsed.getAsJsonArray("queries") ?: return jsonError(400, "No queries")

            val results = JsonArray()
            for (i in 0 until minOf(queries.size(), 15)) {
                val q = queries[i].asString.trim()
                if (q.isEmpty()) continue
                val items = searchYouTubeInnerTube(q).let { if (it.size() > 0) it else searchYouTubeDirect(q) }
                if (items.size() > 0) {
                    results.add(JsonObject().apply {
                        addProperty("query", q)
                        add("song", items[0])
                    })
                }
            }

            val response = JsonObject().apply {
                addProperty("total", queries.size())
                addProperty("found", results.size())
                add("results", results)
            }
            return jsonOk(gson.toJson(response))
        } catch (e: Exception) {
            return jsonError(500, "Batch search failed")
        }
    }

    // ── User Data Persistence (On-device SharedPreferences) ──

    private fun scrubSecretsJson(elem: com.google.gson.JsonElement?) {
        if (elem == null || elem.isJsonNull) return
        if (elem.isJsonObject) {
            val obj = elem.asJsonObject
            obj.remove("geminiApiKey")
            for (entry in obj.entrySet()) {
                scrubSecretsJson(entry.value)
            }
        } else if (elem.isJsonArray) {
            for (item in elem.asJsonArray) {
                scrubSecretsJson(item)
            }
        }
    }

    private fun handleGetUserData(): Response {
        synchronized(userDataLock) {
            val prefs = context.getSharedPreferences("musicflow_userdata", Context.MODE_PRIVATE)
            val raw = prefs.getString("data", "{}") ?: "{}"
            return try {
                val parsed = JsonParser.parseString(raw)
                if (parsed.isJsonObject) {
                    val obj = parsed.asJsonObject
                    scrubSecretsJson(obj)
                    jsonOk(gson.toJson(obj))
                } else {
                    jsonOk("{}")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Corrupt userData detected, restoring backup: ${e.message}")
                val backup = prefs.getString("data_backup", null)
                if (!backup.isNullOrEmpty()) {
                    try {
                        val bObj = JsonParser.parseString(backup).asJsonObject
                        scrubSecretsJson(bObj)
                        val clean = gson.toJson(bObj)
                        prefs.edit().putString("data", clean).apply()
                        return jsonOk(clean)
                    } catch (_: Exception) {}
                }
                jsonOk("{}")
            }
        }
    }

    private fun handlePostUserData(session: IHTTPSession): Response {
        return try {
            val body = HashMap<String, String>()
            session.parseBody(body)
            val postData = body["postData"] ?: return jsonError(400, "Body must be a JSON object")
            val parsed = JsonParser.parseString(postData)
            if (!parsed.isJsonObject) {
                return jsonError(400, "Body must be a JSON object")
            }
            val patchObj = parsed.asJsonObject
            scrubSecretsJson(patchObj)

            synchronized(userDataLock) {
                val prefs = context.getSharedPreferences("musicflow_userdata", Context.MODE_PRIVATE)
                val existingRaw = prefs.getString("data", "{}") ?: "{}"
                val merged = try {
                    val cur = JsonParser.parseString(existingRaw)
                    if (cur.isJsonObject) cur.asJsonObject else JsonObject()
                } catch (_: Exception) {
                    try {
                        val b = prefs.getString("data_backup", "{}") ?: "{}"
                        val cur = JsonParser.parseString(b)
                        if (cur.isJsonObject) cur.asJsonObject else JsonObject()
                    } catch (_: Exception) { JsonObject() }
                }
                scrubSecretsJson(merged)
                for (entry in patchObj.entrySet()) {
                    merged.add(entry.key, entry.value)
                }
                merged.addProperty("lastSaved", System.currentTimeMillis())

                val serialized = gson.toJson(merged)
                val editor = prefs.edit().putString("data", serialized)
                if (existingRaw.trimStart().startsWith("{")) {
                    editor.putString("data_backup", existingRaw)
                }
                editor.apply()
            }
            jsonOk("""{"success":true}""")
        } catch (e: Exception) {
            jsonError(400, "Invalid JSON payload")
        }
    }

    // ── Static Asset Serving ──

    private fun serveStaticFile(uri: String): Response {
        val rawPath = uri.substringBefore('?').replace('\\', '/')
        if (rawPath.contains('\u0000') || rawPath.contains("..")) {
            return jsonError(400, "Invalid path")
        }
        val cleanSegments = rawPath.split('/').filter { it.isNotEmpty() && it != "." }
        if (cleanSegments.any { it == ".." }) {
            return jsonError(400, "Invalid path")
        }
        val filePath = if (cleanSegments.isEmpty()) "index.html" else cleanSegments.joinToString("/")
        return try {
            serveAsset("public/$filePath", getMimeType(filePath))
        } catch (e: Exception) {
            if (filePath.contains('.') && !filePath.endsWith(".html", ignoreCase = true)) {
                return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not found")
            }
            try { serveAsset("public/index.html", "text/html") }
            catch (err: Exception) { jsonError(404, "Not found") }
        }
    }

    private fun serveAsset(path: String, mimeType: String): Response {
        val bytes = staticAssetCache[path] ?: assets.open(path).use { it.readBytes() }.also {
            if (it.size <= 1024 * 1024 && staticAssetCache.size < 40) {
                staticAssetCache[path] = it
            }
        }
        val response = newFixedLengthResponse(
            Response.Status.OK, mimeType, ByteArrayInputStream(bytes), bytes.size.toLong()
        )
        val isStaticBinary = mimeType.startsWith("image/") || mimeType.startsWith("font/")
        response.addHeader("Cache-Control", if (isStaticBinary) "public, max-age=300" else "no-cache")
        return response
    }

    // ── Utilities & Cleaners ──

    private fun cleanSongTitle(title: String): String {
        return title.replace(Regex("(?i)\\b(official|video|audio|lyrics?|full song|hd|4k|remastered|visualizer)\\b"), "")
            .replace(Regex("[\\[\\(].*?[\\]\\)]"), "")
            .trim()
    }

    private fun cleanArtistName(artist: String): String {
        return artist.replace(Regex("(?i)-?\\s*topic$"), "")
            .replace(Regex("(?i)\\bvevo\\b"), "")
            .trim()
    }

    private fun extractVideoId(url: String): String {
        if (url.length == 11 && url.matches(Regex("[a-zA-Z0-9_-]{11}"))) return url
        val patterns = listOf(
            Regex("""(?:youtu\.be/|youtube(?:-nocookie)?\.com/(?:watch\?(?:.*&)?v=|v/|embed/|shorts/|live/))([a-zA-Z0-9_-]{11})"""),
            Regex("""[?&]v=([a-zA-Z0-9_-]{11})""")
        )
        for (p in patterns) { p.find(url)?.let { return it.groupValues[1] } }
        return ""
    }

    private fun extractVideoIdFromUrl(s: String): String? {
        val t = s.trim()
        if (t.matches(Regex("[a-zA-Z0-9_-]{11}"))) return t
        val id = extractVideoId(t)
        return if (id.isNotEmpty()) id else null
    }

    private fun isValidVideoId(id: String) = id.matches(Regex("[a-zA-Z0-9_-]{11}"))
    private fun isValidTrackId(id: String) = isValidVideoId(id) || hyperStream.isSaavnId(id)

    private fun parseDuration(text: String?): Long {
        if (text.isNullOrEmpty()) return 0L
        val parts = text.split(":")
        return when (parts.size) {
            1 -> parts[0].toLongOrNull() ?: 0L
            2 -> (parts[0].toLongOrNull() ?: 0L) * 60L + (parts[1].toLongOrNull() ?: 0L)
            3 -> (parts[0].toLongOrNull() ?: 0L) * 3600L + (parts[1].toLongOrNull() ?: 0L) * 60L + (parts[2].toLongOrNull() ?: 0L)
            else -> 0L
        }
    }

    private fun parseViews(text: String?): Long {
        if (text.isNullOrEmpty()) return 0L
        val cleaned = text.replace("views", "").replace(",", "").trim()
        return try {
            when {
                cleaned.endsWith("B", ignoreCase = true) -> (cleaned.dropLast(1).trim().toDouble() * 1_000_000_000).toLong()
                cleaned.endsWith("M", ignoreCase = true) -> (cleaned.dropLast(1).trim().toDouble() * 1_000_000).toLong()
                cleaned.endsWith("K", ignoreCase = true) -> (cleaned.dropLast(1).trim().toDouble() * 1_000).toLong()
                else -> cleaned.filter { it.isDigit() }.toLongOrNull() ?: 0L
            }
        } catch (e: Exception) { 0L }
    }

    private fun encode(s: String): String = try {
        URLEncoder.encode(s, "UTF-8")
    } catch (e: Exception) {
        s
    }

    private fun getCached(map: ConcurrentHashMap<String, CacheEntry>, key: String): Any? {
        val entry = map[key] ?: return null
        val now = System.currentTimeMillis()
        if (now - entry.ts > 30 * 60 * 1000L || (entry.expiresAtMs != null && now + 20_000L >= entry.expiresAtMs)) {
            map.remove(key)
            return null
        }
        return entry.data
    }

    private fun setCache(map: ConcurrentHashMap<String, CacheEntry>, key: String, data: Any, expiresAtMs: Long? = null) {
        if (map.size >= 400) {
            var evicted = 0
            val it = map.entries.iterator()
            val now = System.currentTimeMillis()
            while (it.hasNext()) {
                val e = it.next()
                if (now - e.value.ts > 30 * 60 * 1000L || evicted < 50) {
                    it.remove()
                    evicted++
                }
            }
        }
        map[key] = CacheEntry(data, System.currentTimeMillis(), expiresAtMs)
    }

    private fun isAllowedHost(hostHeader: String?): Boolean = SecurityPolicy.isAllowedHost(hostHeader)

    private fun allowedOriginFor(session: IHTTPSession?): String? {
        val origin = session?.headers?.get("origin")?.trim() ?: return null
        return if (SecurityPolicy.isAllowedLocalOrigin(origin, serverPort)) origin else null
    }

    private fun applyCorsHeaders(session: IHTTPSession?, r: Response): Response {
        val allowed = allowedOriginFor(session)
        if (allowed != null) {
            r.addHeader("Access-Control-Allow-Origin", allowed)
            r.addHeader("Vary", "Origin")
        }
        return r
    }

    private fun corsResponse(session: IHTTPSession?, r: Response): Response {
        applyCorsHeaders(session, r)
        r.addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        r.addHeader("Access-Control-Allow-Headers", "Content-Type, Range, X-Gemini-Key, X-MusicFlow-Pin")
        return r
    }

    private fun jsonOk(json: String): Response {
        return newFixedLengthResponse(Response.Status.OK, "application/json", json)
    }

    private fun jsonError(code: Int, msg: String, retryable: Boolean? = null): Response {
        val status = when (code) {
            400 -> Response.Status.BAD_REQUEST
            403 -> Response.Status.FORBIDDEN
            404 -> Response.Status.NOT_FOUND
            422 -> Response.Status.lookup(422) ?: Response.Status.BAD_REQUEST
            429 -> Response.Status.TOO_MANY_REQUESTS
            501 -> Response.Status.lookup(501) ?: Response.Status.INTERNAL_ERROR
            502 -> Response.Status.lookup(502) ?: Response.Status.INTERNAL_ERROR
            503 -> Response.Status.SERVICE_UNAVAILABLE
            504 -> Response.Status.lookup(504) ?: Response.Status.INTERNAL_ERROR
            else -> Response.Status.INTERNAL_ERROR
        }
        val payload = LinkedHashMap<String, Any>()
        payload["error"] = msg
        payload["retryable"] = retryable ?: (code == 429 || code >= 500)
        return newFixedLengthResponse(status, "application/json", gson.toJson(payload))
    }

    private fun getMimeType(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "html", "htm" -> "text/html"
            "js" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "svg" -> "image/svg+xml"
            "ico" -> "image/x-icon"
            "woff" -> "font/woff"
            "woff2" -> "font/woff2"
            "ttf" -> "font/ttf"
            "mp3" -> "audio/mpeg"
            "mp4", "m4a" -> "audio/mp4"
            "webm" -> "audio/webm"
            "ogg", "opus" -> "audio/ogg"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "webp" -> "image/webp"
            "mjs" -> "application/javascript"
            else -> "application/octet-stream"
        }
    }
}
