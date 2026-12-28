package com.musicflow.player

import android.Manifest
import android.app.NotificationManager
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.MediaStore
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Reliable Android Download Engine:
 * - Shared OkHttpClient & connection pool (no per-download thread/socket leaks)
 * - Bounded 2-worker queue with duplicate detection
 * - Pause/Resume (HTTP Range on .part temp file), Cancel, Retry
 * - Storage space check (StatFs)
 * - Magic-byte integrity verification & container-accurate extension/MIME
 * - Atomic finalization (temp .part -> verify -> MediaStore IS_PENDING=0 / rename)
 * - Persistent download history in SharedPreferences
 */
class DownloadEngine(
    private val context: Context,
    private val localPort: Int,
    private val onStatusEvent: (JsonObject) -> Unit
) {
    companion object {
        private const val TAG = "DownloadEngine"
        private const val PREFS_NAME = "musicflow_downloads"
        private const val KEY_HISTORY = "history_json"
        private const val KEY_OFFLINE = "offline_tracks_json"
        private const val MAX_HISTORY = 100
        private const val MIN_FREE_BYTES = 25L * 1024L * 1024L
        private const val CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    }

    enum class State { QUEUED, DOWNLOADING, PAUSED, VERIFYING, COMPLETED, FAILED, CANCELLED }

    class Task(
        val id: String,
        val url: String,
        val title: String,
        val artist: String,
        val format: String,
        val quality: String,
        val notifId: Int,
        @Volatile var state: State = State.QUEUED,
        @Volatile var paused: Boolean = false,
        @Volatile var cancelled: Boolean = false,
        @Volatile var activeCall: Call? = null,
        @Volatile var downloadedBytes: Long = 0L,
        @Volatile var totalBytes: Long = -1L,
        @Volatile var errorMessage: String? = null
    )

    private val gson = Gson()
    private val notifSeq = AtomicInteger(2100)
    private val workerPool = Executors.newFixedThreadPool(2)
    private val activeTasks = ConcurrentHashMap<String, Task>()
    private val historyLock = Any()

    private val client = OkHttpClient.Builder()
        .connectionPool(ConnectionPool(4, 2, TimeUnit.MINUTES))
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    fun enqueue(url: String, title: String, artist: String, format: String, quality: String) {
        val isVideo = format.equals("video", ignoreCase = true) || url.contains("format=video")
        val normalizedFormat = if (isVideo) "video" else "audio"
        val videoId = extractVideoId(url)
        val taskId = if (videoId.isNotEmpty()) "${videoId}_$normalizedFormat" else "dl_${url.hashCode()}_$normalizedFormat"

        val existing = activeTasks[taskId]
        if (existing != null && (existing.state == State.QUEUED || existing.state == State.DOWNLOADING || existing.state == State.VERIFYING)) {
            emit(existing, 0, "Download already in progress")
            return
        }

        val task = Task(
            id = taskId,
            url = url,
            title = title.ifBlank { "Track" },
            artist = artist,
            format = normalizedFormat,
            quality = quality.ifBlank { if (isVideo) "1080" else "192" },
            notifId = notifSeq.incrementAndGet()
        )
        activeTasks[taskId] = task
        emit(task, 0, "Queued…")
        submit(task)
    }

    fun pause(idOrVideoId: String): Boolean {
        val task = findTask(idOrVideoId) ?: return false
        task.paused = true
        task.state = State.PAUSED
        try { task.activeCall?.cancel() } catch (_: Exception) {}
        emit(task, percentOf(task.downloadedBytes, task.totalBytes), "Paused")
        updateNotification(task, "Paused", percentOf(task.downloadedBytes, task.totalBytes), false, ongoing = false)
        return true
    }

    fun resume(idOrVideoId: String): Boolean {
        val task = findTask(idOrVideoId) ?: return false
        if (task.state != State.PAUSED && task.state != State.FAILED) return false
        task.paused = false
        task.cancelled = false
        task.errorMessage = null
        task.state = State.QUEUED
        emit(task, percentOf(task.downloadedBytes, task.totalBytes), "Resuming…")
        submit(task)
        return true
    }

    fun cancel(idOrVideoId: String): Boolean {
        val task = findTask(idOrVideoId) ?: return false
        task.cancelled = true
        task.paused = false
        task.state = State.CANCELLED
        try { task.activeCall?.cancel() } catch (_: Exception) {}
        cleanupPartFiles(task)
        activeTasks.remove(task.id)
        emit(task, 0, "Cancelled")
        recordHistory(task, null)
        updateNotification(task, "Download cancelled", 0, false, ongoing = false)
        return true
    }

    fun getHistoryJson(): String {
        synchronized(historyLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getString(KEY_HISTORY, "[]") ?: "[]"
        }
    }

    fun getOfflineTracksJson(): String {
        synchronized(historyLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val arr = try {
                JsonParser.parseString(prefs.getString(KEY_OFFLINE, "[]") ?: "[]").asJsonArray
            } catch (_: Exception) {
                JsonArray()
            }
            val valid = JsonArray()
            for (elem in arr) {
                try {
                    val obj = elem.asJsonObject
                    val p = obj.get("localPath")?.asString
                    val u = obj.get("contentUri")?.asString
                    val exists = (!p.isNullOrEmpty() && File(p).exists() && File(p).length() > 0L) || !u.isNullOrEmpty()
                    if (exists) {
                        val copy = obj.deepCopy()
                        copy.remove("localPath")
                        copy.remove("contentUri")
                        valid.add(copy)
                    }
                } catch (_: Exception) {}
            }
            return gson.toJson(valid)
        }
    }

    fun findOfflineTrackEntry(trackId: String): JsonObject? {
        synchronized(historyLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val arr = try {
                JsonParser.parseString(prefs.getString(KEY_OFFLINE, "[]") ?: "[]").asJsonArray
            } catch (_: Exception) {
                return null
            }
            for (elem in arr) {
                try {
                    val obj = elem.asJsonObject
                    if (obj.get("id")?.asString == trackId) return obj
                } catch (_: Exception) {}
            }
            return null
        }
    }

    fun removeOfflineTrack(trackId: String): Boolean {
        synchronized(historyLock) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val arr = try {
                JsonParser.parseString(prefs.getString(KEY_OFFLINE, "[]") ?: "[]").asJsonArray
            } catch (_: Exception) {
                return false
            }
            val next = JsonArray()
            var removed = false
            for (elem in arr) {
                try {
                    val obj = elem.asJsonObject
                    if (obj.get("id")?.asString == trackId) {
                        removed = true
                        obj.get("localPath")?.asString?.let { p ->
                            try { File(p).delete() } catch (_: Exception) {}
                        }
                    } else {
                        next.add(obj)
                    }
                } catch (_: Exception) {}
            }
            if (removed) {
                prefs.edit().putString(KEY_OFFLINE, gson.toJson(next)).apply()
            }
            return removed
        }
    }

    private fun recordOfflineTrack(
        trackId: String,
        title: String,
        artist: String,
        filename: String,
        mime: String,
        size: Long,
        localPath: String?,
        contentUri: String?
    ) {
        synchronized(historyLock) {
            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val arr = try {
                    JsonParser.parseString(prefs.getString(KEY_OFFLINE, "[]") ?: "[]").asJsonArray
                } catch (_: Exception) {
                    JsonArray()
                }
                val entry = JsonObject().apply {
                    addProperty("id", trackId)
                    addProperty("title", title)
                    addProperty("artist", artist.ifBlank { "Downloaded" })
                    addProperty("channel", artist.ifBlank { "Downloaded" })
                    addProperty("filename", filename)
                    addProperty("mime", mime)
                    addProperty("size", size)
                    addProperty("thumbnail", "https://i.ytimg.com/vi/$trackId/hqdefault.jpg")
                    addProperty("addedAt", System.currentTimeMillis())
                    addProperty("isLocal", true)
                    addProperty("isDownloaded", true)
                    addProperty("isNativeOffline", true)
                    addProperty("offlineStreamUrl", "/api/offline-stream/$trackId")
                    if (!localPath.isNullOrEmpty()) addProperty("localPath", localPath)
                    if (!contentUri.isNullOrEmpty()) addProperty("contentUri", contentUri)
                }
                val next = JsonArray().apply { add(entry) }
                for (elem in arr) {
                    try {
                        val obj = elem.asJsonObject
                        if (obj.get("id")?.asString != trackId) next.add(obj)
                    } catch (_: Exception) {}
                }
                prefs.edit().putString(KEY_OFFLINE, gson.toJson(next)).apply()
            } catch (_: Exception) {}
        }
    }

    fun shutdown() {
        for (task in activeTasks.values) {
            task.cancelled = true
            try { task.activeCall?.cancel() } catch (_: Exception) {}
        }
        try { client.dispatcher.cancelAll() } catch (_: Exception) {}
        try { client.connectionPool.evictAll() } catch (_: Exception) {}
        workerPool.shutdownNow()
    }

    private fun findTask(idOrVideoId: String): Task? {
        activeTasks[idOrVideoId]?.let { return it }
        return activeTasks.values.firstOrNull { it.id.startsWith("${idOrVideoId}_") || it.id == idOrVideoId }
    }

    private fun submit(task: Task) {
        if (workerPool.isShutdown) return
        try {
            workerPool.execute { executeTask(task) }
        } catch (e: Exception) {
            task.state = State.FAILED
            task.errorMessage = e.message
            emit(task, 0, "Could not start download")
            recordHistory(task, null)
        }
    }

    private fun hasEnoughSpace(dir: File): Boolean {
        return try {
            dir.mkdirs()
            val stat = StatFs(dir.absolutePath)
            stat.availableBytes >= MIN_FREE_BYTES
        } catch (_: Exception) {
            true
        }
    }

    private fun executeTask(task: Task) {
        if (task.cancelled || task.paused) return
        task.state = State.DOWNLOADING
        val isVideo = task.format == "video"
        val cleanBase = task.title.replace(Regex("[^a-zA-Z0-9 _.-]"), "").trim().ifEmpty { "Track" }

        val workDir = File(context.cacheDir, "mf_downloads").apply { mkdirs() }
        if (!hasEnoughSpace(workDir)) {
            failTask(task, "Insufficient storage space (< 25 MB free)")
            return
        }

        val partFile = File(workDir, "${task.id}.part")
        val resolvedUrl = if (task.url.startsWith("/")) "http://127.0.0.1:$localPort${task.url}" else task.url
        val videoId = extractVideoId(task.url)

        updateNotification(task, "Preparing ${if (isVideo) "${task.quality}p video" else "audio"}…", 0, true, ongoing = true)
        emit(task, 0, "Connecting…")

        try {
            var finalExt = if (isVideo) "mp4" else "m4a"
            var finalMime = if (isVideo) "video/mp4" else "audio/mp4"
            val readyFile = File(workDir, "${task.id}.verified")

            if (isVideo && videoId.isNotEmpty()) {
                val pairObj = fetchVideoPair(videoId, task.quality)
                val isProgressive = pairObj?.get("isProgressive")?.asBoolean ?: false
                val vUrl = pairObj?.get("videoUrl")?.asString
                val aUrl = pairObj?.get("audioUrl")?.asString
                val fps = pairObj?.get("fps")?.asInt ?: 30
                val fpsLabel = if (fps >= 48) " ${fps}FPS" else ""

                if (!isProgressive && !vUrl.isNullOrEmpty() && !aUrl.isNullOrEmpty()) {
                    val tempVid = File(workDir, "${task.id}_vid.part")
                    val tempAud = File(workDir, "${task.id}_aud.part")
                    try {
                        downloadResumable(task, vUrl, tempVid, isVideo = true) { pct, got, total ->
                            val overall = (pct * 0.72).toInt()
                            val msg = "Video$fpsLabel: $pct% (${got / (1024 * 1024)} MB)"
                            updateNotification(task, msg, overall, total <= 0, ongoing = true)
                            emit(task, overall, msg)
                        }
                        if (task.cancelled || task.paused) return

                        downloadResumable(task, aUrl, tempAud, isVideo = false) { pct, got, total ->
                            val overall = 72 + (pct * 0.20).toInt()
                            val msg = "Audio: $pct% (${got / 1024} KB)"
                            updateNotification(task, msg, overall, total <= 0, ongoing = true)
                            emit(task, overall, msg)
                        }
                        if (task.cancelled || task.paused) return

                        task.state = State.VERIFYING
                        updateNotification(task, "Merging audio & video…", 95, true, ongoing = true)
                        emit(task, 95, "Merging audio & video…")

                        if (!muxVideoAndAudio(tempVid, tempAud, readyFile)) {
                            throw IllegalStateException("Failed to merge audio and video tracks")
                        }
                        finalExt = "mp4"
                        finalMime = "video/mp4"
                    } finally {
                        if (!task.paused) {
                            try { tempVid.delete() } catch (_: Exception) {}
                            try { tempAud.delete() } catch (_: Exception) {}
                        }
                    }
                } else {
                    val streamUrl = if (!vUrl.isNullOrEmpty()) vUrl else resolvedUrl
                    val ct = downloadResumable(task, streamUrl, partFile, isVideo = true) { pct, got, total ->
                        val msg = "Video: $pct% (${got / (1024 * 1024)} MB)"
                        updateNotification(task, msg, pct, total <= 0, ongoing = true)
                        emit(task, pct, msg)
                    }
                    if (task.cancelled || task.paused) return
                    val sniff = verifyFile(partFile, isVideo = true)
                    finalExt = if (ct.contains("webm")) "webm" else "mp4"
                    finalMime = if (finalExt == "webm") "video/webm" else (sniff.mime ?: "video/mp4")
                    atomicReplace(partFile, readyFile)
                }
            } else {
                val ct = downloadResumable(task, resolvedUrl, partFile, isVideo = false) { pct, got, total ->
                    val msg = "Audio: $pct% (${got / 1024} KB)"
                    updateNotification(task, msg, pct, total <= 0, ongoing = true)
                    emit(task, pct, msg)
                }
                if (task.cancelled || task.paused) return
                val sniff = verifyFile(partFile, isVideo = false)
                val (ext, mime) = StreamHealth.resolveAudioExtension(ct, sniff)
                finalExt = ext
                finalMime = mime
                atomicReplace(partFile, readyFile)
            }

            if (task.cancelled || task.paused) return

            task.state = State.VERIFYING
            emit(task, 98, "Verifying & saving…")
            if (!readyFile.exists() || readyFile.length() <= 0L) {
                throw IllegalStateException("Verified file is empty")
            }

            val finalFilename = "$cleanBase.$finalExt"
            val finalSize = readyFile.length()
            val savedResult = saveToPublicMedia(readyFile, finalFilename, finalMime, isVideo, task.title, task.artist)
            val savedLabel = savedResult.first
            var appOfflinePath: String? = null
            if (!isVideo && videoId.isNotEmpty()) {
                // Keep a private app copy so offline playback works even without MediaStore permissions/URI revocation
                try {
                    val offDir = File(context.filesDir, "offline_audio").apply { mkdirs() }
                    val offFile = File(offDir, "$videoId.$finalExt")
                    val offTmp = File(offDir, "$videoId.$finalExt.tmp")
                    readyFile.copyTo(offTmp, overwrite = true)
                    atomicReplace(offTmp, offFile)
                    appOfflinePath = offFile.absolutePath
                } catch (_: Exception) {}
                recordOfflineTrack(
                    trackId = videoId,
                    title = task.title,
                    artist = task.artist,
                    filename = finalFilename,
                    mime = finalMime,
                    size = finalSize,
                    localPath = appOfflinePath,
                    contentUri = savedResult.second
                )
            }
            try { readyFile.delete() } catch (_: Exception) {}

            task.state = State.COMPLETED
            activeTasks.remove(task.id)
            emit(task, 100, "Saved to $savedLabel")
            recordHistory(task, finalFilename)
            updateNotification(task, "Saved: $finalFilename ($savedLabel)", 100, false, ongoing = false, titleOverride = "Download Complete")
        } catch (e: Exception) {
            if (task.cancelled || task.paused) return
            Log.e(TAG, "Download failed for ${task.id}: ${e.message}", e)
            failTask(task, e.message ?: "Download failed")
        }
    }

    private fun failTask(task: Task, message: String) {
        task.state = State.FAILED
        task.errorMessage = message.take(180)
        emit(task, percentOf(task.downloadedBytes, task.totalBytes), task.errorMessage ?: "Failed")
        recordHistory(task, null)
        updateNotification(task, task.errorMessage ?: "Download failed", 0, false, ongoing = false, titleOverride = "Download Failed")
    }

    private fun fetchVideoPair(videoId: String, quality: String): JsonObject? {
        return try {
            val req = Request.Builder()
                .url("http://127.0.0.1:$localPort/api/video-pair/$videoId?quality=$quality")
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string()
                if (resp.isSuccessful && !body.isNullOrEmpty()) {
                    JsonParser.parseString(body).asJsonObject
                } else null
            }
        } catch (e: Exception) {
            Log.w(TAG, "Video-pair fetch note: ${e.message}")
            null
        }
    }

    /**
     * Streams [url] into [destFile] with Range resume when [destFile] already has bytes.
     * Verifies Content-Type and magic bytes on first chunk, and checks Content-Length completeness.
     * Returns upstream Content-Type header.
     */
    private fun downloadResumable(
        task: Task,
        url: String,
        destFile: File,
        isVideo: Boolean,
        onProgress: (percent: Int, got: Long, total: Long) -> Unit
    ): String {
        val resolved = if (url.startsWith("/")) "http://127.0.0.1:$localPort$url" else url
        var resumeFrom = if (destFile.exists()) destFile.length() else 0L
        var attempts = 0

        while (attempts < 2) {
            if (task.cancelled || task.paused) throw IllegalStateException("Interrupted")
            val reqBuilder = Request.Builder()
                .url(resolved)
                .header("User-Agent", CHROME_UA)
                .apply {
                    if (resolved.contains("googlevideo.com") || resolved.contains("youtube.com")) {
                        header("Referer", "https://www.youtube.com/")
                        header("Origin", "https://www.youtube.com")
                    }
                }
            if (resumeFrom > 0L) {
                reqBuilder.header("Range", "bytes=$resumeFrom-")
            }

            val call = client.newCall(reqBuilder.build())
            task.activeCall = call
            val resp = call.execute()
            resp.use { r ->
                if (r.code == 416 && resumeFrom > 0L) {
                    // Range no longer satisfiable — restart cleanly once
                    try { destFile.delete() } catch (_: Exception) {}
                    resumeFrom = 0L
                    attempts++
                    return@use
                }
                val contentType = r.header("Content-Type") ?: ""
                val validType = if (isVideo) StreamHealth.isValidVideoContentType(contentType) else StreamHealth.isValidAudioContentType(contentType)
                if ((!r.isSuccessful && r.code != 206) || r.body == null || !validType) {
                    throw IllegalStateException("Invalid stream response (HTTP ${r.code}, $contentType)")
                }

                val isResumed = r.code == 206 && resumeFrom > 0L
                val body = r.body!!
                val bodyLen = body.contentLength()
                val totalExpected = if (isResumed) {
                    val cr = r.header("Content-Range") ?: ""
                    val slash = cr.substringAfterLast('/', "").toLongOrNull()
                    slash ?: if (bodyLen > 0) resumeFrom + bodyLen else -1L
                } else {
                    resumeFrom = 0L
                    bodyLen
                }

                task.totalBytes = totalExpected
                var written = if (isResumed) resumeFrom else 0L
                var checkedMagic = isResumed && written >= 16L
                var lastEmit = 0L

                body.byteStream().use { input ->
                    FileOutputStream(destFile, isResumed).use { output ->
                        val buf = ByteArray(256 * 1024)
                        while (true) {
                            if (task.cancelled) throw IllegalStateException("Cancelled")
                            if (task.paused) throw IllegalStateException("Paused")
                            val read = input.read(buf)
                            if (read == -1) break
                            if (!checkedMagic) {
                                val sniff = StreamHealth.sniff(buf, read)
                                if (sniff.valid == false) {
                                    throw IllegalStateException("Server returned ${sniff.reason} instead of media")
                                }
                                checkedMagic = true
                            }
                            output.write(buf, 0, read)
                            written += read
                            task.downloadedBytes = written
                            val now = System.currentTimeMillis()
                            if (now - lastEmit >= 350L) {
                                lastEmit = now
                                onProgress(percentOf(written, totalExpected), written, totalExpected)
                            }
                        }
                        output.flush()
                    }
                }

                if (totalExpected > 0L && written < totalExpected) {
                    throw IllegalStateException("Incomplete download ($written/$totalExpected bytes)")
                }
                if (written <= 0L) {
                    throw IllegalStateException("Downloaded file was empty")
                }
                onProgress(100, written, totalExpected)
                return contentType
            }
        }
        throw IllegalStateException("Download failed after restart attempt")
    }

    private fun verifyFile(file: File, isVideo: Boolean): StreamHealth.SniffResult {
        if (!file.exists() || file.length() <= 0L) {
            throw IllegalStateException("Downloaded file is empty")
        }
        val head = ByteArray(minOf(64L, file.length()).toInt())
        file.inputStream().use { inp -> inp.read(head) }
        val sniff = StreamHealth.sniff(head, head.size)
        if (sniff.valid == false) {
            throw IllegalStateException("Integrity check failed: ${sniff.reason}")
        }
        return sniff
    }

    private fun atomicReplace(src: File, dst: File) {
        if (dst.exists()) dst.delete()
        if (!src.renameTo(dst)) {
            src.copyTo(dst, overwrite = true)
            src.delete()
        }
    }

    private fun saveToPublicMedia(srcFile: File, filename: String, mime: String, isVideo: Boolean, title: String, artist: String): Pair<String, String?> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val collection = if (isVideo) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
            val relFolder = if (isVideo) "${Environment.DIRECTORY_MOVIES}/MusicFlow" else "${Environment.DIRECTORY_MUSIC}/MusicFlow"
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
                put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, relFolder)
                if (title.isNotBlank()) put(MediaStore.MediaColumns.TITLE, title)
                if (!isVideo && artist.isNotBlank()) put(MediaStore.Audio.Media.ARTIST, artist)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(collection, values)
                ?: throw IllegalStateException("MediaStore insert returned null")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    srcFile.inputStream().use { inp -> inp.copyTo(out) }
                } ?: throw IllegalStateException("Could not open MediaStore output stream")
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (ex: Exception) {
                try { resolver.delete(uri, null, null) } catch (_: Exception) {}
                throw ex
            }
            relFolder to uri.toString()
        } else {
            val subDir = if (isVideo) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_MUSIC
            @Suppress("DEPRECATION")
            var targetDir = File(Environment.getExternalStoragePublicDirectory(subDir), "MusicFlow")
            if (!targetDir.exists()) targetDir.mkdirs()
            if (!targetDir.canWrite()) {
                @Suppress("DEPRECATION")
                targetDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "MusicFlow")
                if (!targetDir.exists()) targetDir.mkdirs()
            }
            if (!targetDir.canWrite()) {
                targetDir = context.getExternalFilesDir(subDir) ?: context.filesDir
            }
            val tmp = File(targetDir, "$filename.tmp")
            val finalFile = File(targetDir, filename)
            srcFile.copyTo(tmp, overwrite = true)
            atomicReplace(tmp, finalFile)
            MediaScannerConnection.scanFile(context, arrayOf(finalFile.absolutePath), arrayOf(mime), null)
            "${targetDir.name}/MusicFlow" to null
        }
    }

    private fun muxVideoAndAudio(videoFile: File, audioFile: File, outputFile: File): Boolean {
        var videoExtractor: MediaExtractor? = null
        var audioExtractor: MediaExtractor? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        return try {
            outputFile.parentFile?.mkdirs()
            videoExtractor = MediaExtractor().apply { setDataSource(videoFile.absolutePath) }
            audioExtractor = MediaExtractor().apply { setDataSource(audioFile.absolutePath) }
            muxer = MediaMuxer(outputFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            var muxerVideoIdx = -1
            for (i in 0 until videoExtractor.trackCount) {
                val format = videoExtractor.getTrackFormat(i)
                if ((format.getString(MediaFormat.KEY_MIME) ?: "").startsWith("video/")) {
                    muxerVideoIdx = muxer.addTrack(format)
                    videoExtractor.selectTrack(i)
                    break
                }
            }
            var muxerAudioIdx = -1
            for (i in 0 until audioExtractor.trackCount) {
                val format = audioExtractor.getTrackFormat(i)
                if ((format.getString(MediaFormat.KEY_MIME) ?: "").startsWith("audio/")) {
                    muxerAudioIdx = muxer.addTrack(format)
                    audioExtractor.selectTrack(i)
                    break
                }
            }
            if (muxerVideoIdx == -1) return false

            muxer.start()
            muxerStarted = true
            val buffer = ByteBuffer.allocateDirect(2 * 1024 * 1024)
            val info = MediaCodec.BufferInfo()
            var videoDone = false
            var audioDone = muxerAudioIdx == -1
            var baseV = -1L
            var baseA = -1L

            while (!videoDone || !audioDone) {
                val rawV = if (!videoDone) videoExtractor.sampleTime else Long.MAX_VALUE
                val rawA = if (!audioDone) audioExtractor.sampleTime else Long.MAX_VALUE
                val vPts = if (!videoDone && rawV >= 0 && baseV >= 0) maxOf(0L, rawV - baseV) else rawV
                val aPts = if (!audioDone && rawA >= 0 && baseA >= 0) maxOf(0L, rawA - baseA) else rawA

                if (!videoDone && (audioDone || vPts <= aPts)) {
                    info.size = videoExtractor.readSampleData(buffer, 0)
                    if (info.size < 0) videoDone = true
                    else {
                        if (baseV < 0 && rawV >= 0) baseV = rawV
                        info.offset = 0
                        info.presentationTimeUs = if (rawV >= 0 && baseV >= 0) maxOf(0L, rawV - baseV) else 0L
                        info.flags = if ((videoExtractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                        muxer.writeSampleData(muxerVideoIdx, buffer, info)
                        videoExtractor.advance()
                    }
                } else if (!audioDone) {
                    info.size = audioExtractor.readSampleData(buffer, 0)
                    if (info.size < 0) audioDone = true
                    else {
                        if (baseA < 0 && rawA >= 0) baseA = rawA
                        info.offset = 0
                        info.presentationTimeUs = if (rawA >= 0 && baseA >= 0) maxOf(0L, rawA - baseA) else 0L
                        info.flags = if ((audioExtractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                        muxer.writeSampleData(muxerAudioIdx, buffer, info)
                        audioExtractor.advance()
                    }
                }
            }
            muxer.stop()
            muxerStarted = false
            outputFile.exists() && outputFile.length() > 0L
        } catch (e: Exception) {
            Log.e(TAG, "Mux error: ${e.message}", e)
            try { outputFile.delete() } catch (_: Exception) {}
            false
        } finally {
            try { videoExtractor?.release() } catch (_: Exception) {}
            try { audioExtractor?.release() } catch (_: Exception) {}
            try {
                if (muxerStarted) muxer?.stop()
                muxer?.release()
            } catch (_: Exception) {}
        }
    }

    private fun cleanupPartFiles(task: Task) {
        val dir = File(context.cacheDir, "mf_downloads")
        listOf("${task.id}.part", "${task.id}_vid.part", "${task.id}_aud.part", "${task.id}.verified").forEach {
            try { File(dir, it).delete() } catch (_: Exception) {}
        }
    }

    private fun percentOf(got: Long, total: Long): Int {
        if (total <= 0L) return 0
        return ((got * 100L) / total).toInt().coerceIn(0, 100)
    }

    private fun extractVideoId(url: String): String {
        return Regex("""/api/download/(sv_[a-zA-Z0-9_-]{4,24}|[a-zA-Z0-9_-]{11})""").find(url)?.groupValues?.get(1)
            ?: Regex("""[?&]v=([a-zA-Z0-9_-]{11})""").find(url)?.groupValues?.get(1)
            ?: ""
    }

    private fun emit(task: Task, progress: Int, message: String) {
        val payload = JsonObject().apply {
            addProperty("id", task.id)
            addProperty("title", task.title)
            addProperty("format", task.format)
            addProperty("quality", task.quality)
            addProperty("state", task.state.name)
            addProperty("progress", progress.coerceIn(0, 100))
            addProperty("bytes", task.downloadedBytes)
            addProperty("totalBytes", task.totalBytes)
            addProperty("message", message)
            task.errorMessage?.let { addProperty("error", it) }
        }
        try { onStatusEvent(payload) } catch (_: Exception) {}
    }

    private fun recordHistory(task: Task, filename: String?) {
        synchronized(historyLock) {
            try {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val arr = try {
                    JsonParser.parseString(prefs.getString(KEY_HISTORY, "[]") ?: "[]").asJsonArray
                } catch (_: Exception) {
                    JsonArray()
                }
                val entry = JsonObject().apply {
                    addProperty("id", task.id)
                    addProperty("title", task.title)
                    addProperty("format", task.format)
                    addProperty("quality", task.quality)
                    addProperty("status", task.state.name.lowercase())
                    addProperty("bytes", task.downloadedBytes)
                    addProperty("at", System.currentTimeMillis())
                    filename?.let { addProperty("filename", it) }
                    task.errorMessage?.let { addProperty("error", it) }
                }
                val next = JsonArray().apply { add(entry) }
                for (i in 0 until minOf(arr.size(), MAX_HISTORY - 1)) {
                    next.add(arr[i])
                }
                prefs.edit().putString(KEY_HISTORY, gson.toJson(next)).apply()
            } catch (_: Exception) {}
        }
    }

    private fun updateNotification(
        task: Task,
        text: String,
        progress: Int,
        indeterminate: Boolean,
        ongoing: Boolean,
        titleOverride: String? = null
    ) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                return
            }
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val builder = NotificationCompat.Builder(context, MusicFlowApp.CHANNEL_DOWNLOAD)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(titleOverride ?: "Downloading ${task.title}")
                .setContentText(text)
                .setOngoing(ongoing)
                .setAutoCancel(!ongoing)
                .setPriority(NotificationCompat.PRIORITY_LOW)
            if (ongoing || indeterminate) {
                builder.setProgress(100, progress.coerceIn(0, 100), indeterminate)
            } else {
                builder.setProgress(0, 0, false)
            }
            nm.notify(task.notifId, builder.build())
        } catch (_: Exception) {}
    }
}
