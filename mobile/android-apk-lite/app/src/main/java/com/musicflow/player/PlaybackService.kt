package com.musicflow.player

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat as MediaNotificationCompat
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Android Native Media Foreground Service.
 * Handles lock-screen controls, becoming-noisy headset unplug,
 * WakeLock/WifiLock lifecycle, notification controls, and task removal cleanup.
 *
 * NOTE: Audio focus is intentionally NOT requested here. Chromium WebView owns
 * audio focus for the <audio> element; requesting a second focus handle inside
 * the same app causes Android to send AUDIOFOCUS_LOSS back to Chromium ~1s after
 * playback starts, pausing the song.
 */
class PlaybackService : Service() {

    companion object {
        private const val TAG = "PlaybackService"
        private const val NOTIFICATION_ID = 1
        private const val ACTION_PLAY_PAUSE = "com.musicflow.player.PLAY_PAUSE"
        private const val ACTION_NEXT = "com.musicflow.player.NEXT"
        private const val ACTION_PREVIOUS = "com.musicflow.player.PREVIOUS"
        private const val ACTION_STOP = "com.musicflow.player.STOP"
    }

    private val binder = LocalBinder()
    private lateinit var mediaSession: MediaSessionCompat
    private val executor = Executors.newSingleThreadExecutor()

    private var isPlaying = false
    private var isForeground = false
    @Volatile private var engineState = "IDLE"
    @Volatile private var currentTitle = "MusicFlow"
    @Volatile private var currentArtist = ""
    @Volatile private var currentAlbum = ""
    @Volatile private var currentDurationMs = 0L
    @Volatile private var lastPositionMs = 0L
    @Volatile private var currentArtwork: Bitmap? = null
    @Volatile private var currentArtworkUrl = ""
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var currentQueueJson: String = ""

    private var noisyReceiverRegistered = false

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && isPlaying) {
                Log.i(TAG, "ACTION_AUDIO_BECOMING_NOISY -> pausing playback (source=noisy)")
                sendCommandToWebView("if(window.PlaybackController){window.PlaybackController.pause({source:'noisy'});}else if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused)audioPlayer.pause();")
            }
        }
    }

    inner class LocalBinder : Binder() {
        fun getService(): PlaybackService = this@PlaybackService
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        try {
            val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MusicFlow:PlaybackWakeLock")

            val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val wifiMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL_HIGH_PERF
            wifiLock = wifiManager?.createWifiLock(wifiMode, "MusicFlow:PlaybackWifiLock")
        } catch (_: Exception) {}
        setupMediaSession()
    }

    private fun setupMediaSession() {
        mediaSession = MediaSessionCompat(this, "MusicFlowSession").apply {
            setFlags(
                MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS or
                    MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS
            )

            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    Log.i(TAG, "MediaSession.onPlay")
                    sendCommandToWebView("if(window.PlaybackController){window.PlaybackController.resume({source:'media_session'});}else if(typeof togglePlayPause==='function')togglePlayPause();")
                }

                override fun onPause() {
                    Log.i(TAG, "MediaSession.onPause")
                    sendCommandToWebView("if(window.PlaybackController){window.PlaybackController.pause({source:'media_session'});}else if(typeof togglePlayPause==='function')togglePlayPause();")
                }

                override fun onSkipToNext() {
                    Log.i(TAG, "MediaSession.onSkipToNext")
                    sendCommandToWebView("if(window.PlaybackController&&typeof window.PlaybackController.next==='function'){window.PlaybackController.next();}else if(typeof playNext==='function')playNext();")
                }

                override fun onSkipToPrevious() {
                    Log.i(TAG, "MediaSession.onSkipToPrevious")
                    sendCommandToWebView("if(window.PlaybackController&&typeof window.PlaybackController.prev==='function'){window.PlaybackController.prev();}else if(typeof playPrev==='function')playPrev();")
                }

                override fun onStop() {
                    Log.i(TAG, "MediaSession.onStop")
                    sendCommandToWebView("if(window.PlaybackController){window.PlaybackController.stop({source:'media_session'});}")
                    stopPlayback()
                }

                override fun onSeekTo(pos: Long) {
                    val clamped = pos.coerceAtLeast(0L)
                    lastPositionMs = clamped
                    updatePosition(clamped, currentDurationMs)
                    val sec = clamped / 1000.0
                    sendCommandToWebView(
                        "if(window.PlaybackController){window.PlaybackController.seekTo($sec);}else if(typeof audioPlayer!=='undefined'&&audioPlayer){audioPlayer.currentTime=$sec;}"
                    )
                }

                override fun onFastForward() {
                    val target = (lastPositionMs + 10_000L).let { if (currentDurationMs > 0) it.coerceAtMost(currentDurationMs) else it }
                    onSeekTo(target)
                }

                override fun onRewind() {
                    onSeekTo((lastPositionMs - 10_000L).coerceAtLeast(0L))
                }
            })

            isActive = true
        }
    }

    private fun sendCommandToWebView(js: String) {
        val intent = Intent("com.musicflow.player.WEBVIEW_COMMAND").apply {
            setPackage(packageName)
            putExtra("js", js)
        }
        sendBroadcast(intent)
    }

    private fun registerNoisyReceiver() {
        if (noisyReceiverRegistered) return
        try {
            val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(noisyReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                registerReceiver(noisyReceiver, filter)
            }
            noisyReceiverRegistered = true
        } catch (_: Exception) {}
    }

    private fun unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Exception) {}
        noisyReceiverRegistered = false
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {}
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {}
    }

    fun startPlayback() {
        val wasPlaying = isPlaying
        isPlaying = true
        engineState = "PLAYING"
        if (::mediaSession.isInitialized && !mediaSession.isActive) {
            mediaSession.isActive = true
        }
        // NOTE: Do NOT call requestAudioFocus() here — Chromium WebView owns
        // audio focus for <audio>. Requesting focus a second time steals it
        // from Chromium and pauses playback after ~1s.
        registerNoisyReceiver()
        try {
            if (wakeLock?.isHeld == false) wakeLock?.acquire(12 * 60 * 60 * 1000L)
            if (wifiLock?.isHeld == false) wifiLock?.acquire()
        } catch (_: Exception) {}

        if (!isForeground) {
            try {
                val notification = buildNotification()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
                isForeground = true
            } catch (e: Exception) {
                Log.w(TAG, "startForeground failed: ${e.message}")
            }
        }

        if (!wasPlaying) {
            Log.i(TAG, "startPlayback -> playing (title=$currentTitle, focusOwner=WebView)")
            updatePlaybackState()
            updateNotification()
        }
    }

    fun pausePlayback() {
        val wasPlaying = isPlaying
        isPlaying = false
        if (engineState == "PLAYING") engineState = "PAUSED"
        unregisterNoisyReceiver()
        releaseLocks()
        if (isForeground) {
            try {
                stopForeground(STOP_FOREGROUND_DETACH)
            } catch (_: Exception) {}
            isForeground = false
        }
        if (wasPlaying) {
            Log.i(TAG, "pausePlayback -> paused (title=$currentTitle)")
            updatePlaybackState()
            updateNotification()
        }
    }

    fun updateEngineState(stateName: String, posMs: Long, durMs: Long) {
        engineState = stateName.uppercase()
        if (durMs > 0L) currentDurationMs = durMs
        if (posMs >= 0L) lastPositionMs = posMs
        when (engineState) {
            "PLAYING" -> if (!isPlaying) startPlayback() else updatePlaybackState()
            "PAUSED" -> if (isPlaying) pausePlayback() else updatePlaybackState()
            "IDLE", "COMPLETED" -> {
                isPlaying = false
                unregisterNoisyReceiver()
                releaseLocks()
                if (isForeground) {
                    try { stopForeground(STOP_FOREGROUND_DETACH) } catch (_: Exception) {}
                    isForeground = false
                }
                updatePlaybackState()
                updateNotification()
            }
            else -> updatePlaybackState()
        }
    }

    fun stopPlayback() {
        Log.i(TAG, "stopPlayback")
        isPlaying = false
        isForeground = false
        unregisterNoisyReceiver()
        releaseLocks()
        if (::mediaSession.isInitialized) {
            mediaSession.isActive = false
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    fun updateQueue(queueJson: String) {
        currentQueueJson = queueJson
    }

    fun updateMetadata(title: String, artist: String, album: String, artworkUrl: String, durationMs: Long = 0L) {
        currentTitle = title.ifEmpty { "MusicFlow" }
        currentArtist = artist
        currentAlbum = album
        if (durationMs > 0) currentDurationMs = durationMs

        if (artworkUrl.isNotEmpty() && artworkUrl != currentArtworkUrl) {
            val resolvedUrl = SecurityPolicy.resolveSafeArtworkUrl(artworkUrl, 8765)
            if (resolvedUrl != null) {
                currentArtworkUrl = artworkUrl
                if (!executor.isShutdown) {
                    try {
                        executor.execute {
                            var conn: HttpURLConnection? = null
                            try {
                                conn = (URL(resolvedUrl).openConnection() as HttpURLConnection).apply {
                                    connectTimeout = 8000
                                    readTimeout = 8000
                                    instanceFollowRedirects = true
                                }
                                if (conn.responseCode !in 200..299) return@execute
                                val bytes = conn.inputStream.use { input ->
                                    val out = java.io.ByteArrayOutputStream()
                                    val buf = ByteArray(8192)
                                    var total = 0
                                    while (true) {
                                        val n = input.read(buf)
                                        if (n <= 0) break
                                        total += n
                                        if (total > 2 * 1024 * 1024) return@use null // cap 2 MB
                                        out.write(buf, 0, n)
                                    }
                                    out.toByteArray()
                                }
                                // Drop stale artwork if user already switched tracks
                                if (artworkUrl != currentArtworkUrl) return@execute
                                if (bytes != null && bytes.isNotEmpty()) {
                                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                                    val sampleOpts = BitmapFactory.Options().apply {
                                        inSampleSize = SecurityPolicy.calculateInSampleSize(bounds.outWidth, bounds.outHeight, 512)
                                    }
                                    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, sampleOpts)
                                    if (bitmap != null && artworkUrl == currentArtworkUrl) {
                                        currentArtwork = bitmap
                                        updateMediaSessionMetadata()
                                        updateNotification()
                                    }
                                }
                            } catch (_: Exception) {
                            } finally {
                                conn?.disconnect()
                            }
                        }
                    } catch (_: Exception) {}
                }
            }
        }

        updateMediaSessionMetadata()
        updateNotification()
    }

    private fun buildPlaybackState(): PlaybackStateCompat {
        val state = when (engineState) {
            "PLAYING" -> PlaybackStateCompat.STATE_PLAYING
            "INITIALIZING", "LOADING", "RECOVERING" -> PlaybackStateCompat.STATE_CONNECTING
            "BUFFERING" -> PlaybackStateCompat.STATE_BUFFERING
            "PAUSED" -> PlaybackStateCompat.STATE_PAUSED
            "FAILED" -> PlaybackStateCompat.STATE_ERROR
            "IDLE", "COMPLETED" -> PlaybackStateCompat.STATE_STOPPED
            else -> if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        }
        val speed = if (state == PlaybackStateCompat.STATE_PLAYING) 1.0f else 0.0f

        return PlaybackStateCompat.Builder()
            .setActions(
                PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PAUSE or
                    PlaybackStateCompat.ACTION_PLAY_PAUSE or
                    PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                    PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackStateCompat.ACTION_FAST_FORWARD or
                    PlaybackStateCompat.ACTION_REWIND or
                    PlaybackStateCompat.ACTION_STOP or
                    PlaybackStateCompat.ACTION_SEEK_TO
            )
            .setState(state, lastPositionMs, speed)
            .build()
    }

    fun updatePosition(posMs: Long, durMs: Long) {
        if (durMs > 0) currentDurationMs = durMs
        if (posMs >= 0) lastPositionMs = posMs
        mediaSession.setPlaybackState(buildPlaybackState())
    }

    private fun updateMediaSessionMetadata() {
        val builder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentArtist)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, currentAlbum)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_TITLE, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE, currentArtist)

        if (currentDurationMs > 0) {
            builder.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs)
        }

        currentArtwork?.let {
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it)
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, it)
        }

        mediaSession.setMetadata(builder.build())
    }

    private fun updatePlaybackState() {
        mediaSession.setPlaybackState(buildPlaybackState())
    }

    private fun buildNotification(): Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingLaunch = PendingIntent.getActivity(
            this, 0, launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val prevIntent = PendingIntent.getService(
            this, 1,
            Intent(this, PlaybackService::class.java).apply { action = ACTION_PREVIOUS },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val playPauseIntent = PendingIntent.getService(
            this, 2,
            Intent(this, PlaybackService::class.java).apply { action = ACTION_PLAY_PAUSE },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val nextIntent = PendingIntent.getService(
            this, 3,
            Intent(this, PlaybackService::class.java).apply { action = ACTION_NEXT },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = PendingIntent.getService(
            this, 4,
            Intent(this, PlaybackService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val playPauseIcon = if (isPlaying) R.drawable.ic_pause else R.drawable.ic_play
        val playPauseLabel = if (isPlaying) "Pause" else "Play"

        val builder = NotificationCompat.Builder(this, MusicFlowApp.CHANNEL_PLAYBACK)
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSubText(currentAlbum)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(0xFF1F3D2B.toInt())
            .setContentIntent(pendingLaunch)
            .setDeleteIntent(stopIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(isPlaying)
            .setShowWhen(false)
            .addAction(R.drawable.ic_previous, "Previous", prevIntent)
            .addAction(playPauseIcon, playPauseLabel, playPauseIntent)
            .addAction(R.drawable.ic_next, "Next", nextIntent)
            .setStyle(
                MediaNotificationCompat.MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
                    .setShowCancelButton(true)
                    .setCancelButtonIntent(stopIntent)
            )
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)

        currentArtwork?.let {
            builder.setLargeIcon(it)
        }

        return builder.build()
    }

    private fun updateNotification() {
        try {
            val notification = buildNotification()
            val manager = getSystemService(NOTIFICATION_SERVICE) as android.app.NotificationManager
            manager.notify(NOTIFICATION_ID, notification)
        } catch (_: Exception) {}
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY_PAUSE -> sendCommandToWebView("if(window.PlaybackController&&typeof window.PlaybackController.toggle==='function'){window.PlaybackController.toggle({source:'notification'});}else if(typeof togglePlayPause==='function')togglePlayPause();")
            ACTION_NEXT -> sendCommandToWebView("if(window.PlaybackController&&typeof window.PlaybackController.next==='function'){window.PlaybackController.next();}else if(typeof playNext==='function')playNext();")
            ACTION_PREVIOUS -> sendCommandToWebView("if(window.PlaybackController&&typeof window.PlaybackController.prev==='function'){window.PlaybackController.prev();}else if(typeof playPrev==='function')playPrev();")
            ACTION_STOP -> {
                sendCommandToWebView("if(window.PlaybackController){window.PlaybackController.stop({source:'notification'});}")
                stopPlayback()
            }
        }
        return if (isPlaying) START_STICKY else START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!isPlaying) {
            stopPlayback()
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        unregisterNoisyReceiver()
        releaseLocks()
        if (::mediaSession.isInitialized) {
            mediaSession.release()
        }
        executor.shutdown()
        super.onDestroy()
    }
}
