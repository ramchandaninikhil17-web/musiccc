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
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat as MediaNotificationCompat
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Android Native Media Foreground Service.
 * Handles lock-screen controls, audio focus, becoming-noisy headset unplug,
 * WakeLock/WifiLock lifecycle, and task removal cleanup.
 */
class PlaybackService : Service() {

    companion object {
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
    private var pausedByAudioFocus = false
    private var currentTitle = "MusicFlow"
    private var currentArtist = ""
    private var currentAlbum = ""
    private var currentDurationMs = 0L
    private var lastPositionMs = 0L
    private var currentArtwork: Bitmap? = null
    private var currentArtworkUrl = ""
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var currentQueueJson: String = ""

    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var noisyReceiverRegistered = false

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && isPlaying) {
                sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused)audioPlayer.pause();")
            }
        }
    }

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                pausedByAudioFocus = false
                if (isPlaying) {
                    sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused)audioPlayer.pause();")
                }
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                if (isPlaying) {
                    pausedByAudioFocus = true
                    sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused)audioPlayer.pause();")
                }
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer)audioPlayer.volume=Math.min(audioPlayer.volume,0.25);")
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                sendCommandToWebView("if(typeof setVolume==='function'&&typeof volume==='number')setVolume(volume);")
                if (pausedByAudioFocus) {
                    pausedByAudioFocus = false
                    sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&audioPlayer.paused)audioPlayer.play().catch(function(){});")
                }
            }
        }
    }

    inner class LocalBinder : Binder() {
        fun getService(): PlaybackService = this@PlaybackService
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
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
                    sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&audioPlayer.paused){if(typeof togglePlayPause==='function')togglePlayPause();}")
                }

                override fun onPause() {
                    sendCommandToWebView("if(typeof audioPlayer!=='undefined'&&audioPlayer&&!audioPlayer.paused){if(typeof togglePlayPause==='function')togglePlayPause();}")
                }

                override fun onSkipToNext() {
                    sendCommandToWebView("if(typeof playNext==='function')playNext();")
                }

                override fun onSkipToPrevious() {
                    sendCommandToWebView("if(typeof playPrev==='function')playPrev();")
                }

                override fun onStop() {
                    stopPlayback()
                }

                override fun onSeekTo(pos: Long) {
                    val clamped = pos.coerceAtLeast(0L)
                    lastPositionMs = clamped
                    updatePosition(clamped, currentDurationMs)
                    val sec = clamped / 1000.0
                    sendCommandToWebView(
                        "if(typeof audioPlayer!=='undefined'&&audioPlayer){if(typeof pendingSeekTarget!=='undefined'){pendingSeekTarget=$sec;pendingSeekExpiry=Date.now()+2500;}audioPlayer.currentTime=$sec;if(typeof npCurrentTime!=='undefined'&&npCurrentTime&&typeof fmtTime==='function')npCurrentTime.textContent=fmtTime($sec);}"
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

    private fun requestFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                audioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(audioFocusListener)
                    .build()
            }
            audioFocusRequest?.let { am.requestAudioFocus(it) }
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(audioFocusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        }
    }

    private fun abandonFocus() {
        val am = audioManager ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(audioFocusListener)
        }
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
        isPlaying = true
        requestFocus()
        registerNoisyReceiver()
        try {
            if (wakeLock?.isHeld == false) wakeLock?.acquire(12 * 60 * 60 * 1000L)
            if (wifiLock?.isHeld == false) wifiLock?.acquire()
        } catch (_: Exception) {}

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
        } catch (_: Exception) {}

        updatePlaybackState()
        updateNotification()
    }

    fun pausePlayback() {
        isPlaying = false
        unregisterNoisyReceiver()
        releaseLocks()
        updatePlaybackState()
        updateNotification()
    }

    fun stopPlayback() {
        isPlaying = false
        pausedByAudioFocus = false
        unregisterNoisyReceiver()
        abandonFocus()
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
            currentArtworkUrl = artworkUrl
            executor.execute {
                var conn: HttpURLConnection? = null
                try {
                    val resolvedUrl = if (artworkUrl.startsWith("//")) "https:$artworkUrl"
                    else if (artworkUrl.startsWith("/")) "http://127.0.0.1:8765$artworkUrl"
                    else artworkUrl

                    conn = (URL(resolvedUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 8000
                        readTimeout = 8000
                        instanceFollowRedirects = true
                    }
                    val bitmap = conn.inputStream.use { BitmapFactory.decodeStream(it) }
                    if (bitmap != null) {
                        currentArtwork = bitmap
                        updateMediaSessionMetadata()
                        updateNotification()
                    }
                } catch (_: Exception) {
                } finally {
                    conn?.disconnect()
                }
            }
        }

        updateMediaSessionMetadata()
        updateNotification()
    }

    fun updatePosition(posMs: Long, durMs: Long) {
        if (durMs > 0) currentDurationMs = durMs
        if (posMs >= 0) lastPositionMs = posMs
        val state = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val speed = if (isPlaying) 1.0f else 0.0f

        val playbackState = PlaybackStateCompat.Builder()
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

        mediaSession.setPlaybackState(playbackState)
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
        val state = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val speed = if (isPlaying) 1.0f else 0.0f

        val playbackState = PlaybackStateCompat.Builder()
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

        mediaSession.setPlaybackState(playbackState)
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
            ACTION_PLAY_PAUSE -> sendCommandToWebView("if(typeof togglePlayPause==='function')togglePlayPause();")
            ACTION_NEXT -> sendCommandToWebView("if(typeof playNext==='function')playNext();")
            ACTION_PREVIOUS -> sendCommandToWebView("if(typeof playPrev==='function')playPrev();")
            ACTION_STOP -> stopPlayback()
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        stopPlayback()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        unregisterNoisyReceiver()
        abandonFocus()
        releaseLocks()
        if (::mediaSession.isInitialized) {
            mediaSession.release()
        }
        executor.shutdown()
        super.onDestroy()
    }
}
