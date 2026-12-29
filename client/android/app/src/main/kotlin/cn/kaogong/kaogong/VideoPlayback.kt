package cn.kaogong.kaogong

import android.app.Activity
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import androidx.media3.common.AudioAttributes
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import io.flutter.view.TextureRegistry

// One MediaCodec-backed surface per activity, shared across quality changes.
@UnstableApi
class VideoPlayback(private val activity: Activity, private val engine: FlutterEngine) :
    Player.Listener, TextureRegistry.SurfaceProducer.Callback {
    private val channel = MethodChannel(engine.dartExecutor.binaryMessenger, "kaogong/video")
    private val handler = Handler(Looper.getMainLooper())
    private var output: TextureRegistry.SurfaceProducer? = null
    private var player: ExoPlayer? = null
    private var session = 0
    private var aspectRatio = 16.0 / 9.0
    private val tick = object : Runnable {
        override fun run() {
            notifyState()
            if (player?.isPlaying == true) handler.postDelayed(this, 750)
        }
    }

    init { channel.setMethodCallHandler(::command) }

    private fun command(call: MethodCall, result: MethodChannel.Result) {
        val request = call.argument<Int>("session") ?: 0
        if (call.method != "open" && request != session) {
            result.success(null)
            return
        }
        try {
            when (call.method) {
                "open" -> {
                    val uri = Uri.parse(call.argument<String>("url"))
                    require(uri.scheme in listOf("https", "http") && !uri.host.isNullOrEmpty())
                    if (request != session) release()
                    session = request
                    val active = player ?: createPlayer(call.argument<Boolean>("lowMemory") == true)
                    val item = MediaItem.Builder().setUri(uri)
                    if (call.argument<Boolean>("hls") == true) item.setMimeType(MimeTypes.APPLICATION_M3U8)
                    active.setMediaItem(item.build(), (call.argument<Number>("seconds")?.toLong() ?: 0) * 1000)
                    active.setPlaybackSpeed(call.argument<Number>("rate")?.toFloat() ?: 1f)
                    active.playWhenReady = call.argument<Boolean>("play") == true
                    active.prepare()
                    result.success(output?.id())
                    return
                }
                "play" -> {
                    if (player?.playbackState == Player.STATE_ENDED) player?.seekTo(0)
                    player?.play()
                }
                "pause" -> pause()
                "seek" -> player?.seekTo((call.argument<Number>("seconds")?.toLong() ?: 0) * 1000)
                "speed" -> player?.setPlaybackSpeed(call.argument<Number>("rate")?.toFloat() ?: 1f)
                "release" -> release()
                else -> { result.notImplemented(); return }
            }
            result.success(null)
        } catch (error: Exception) {
            if (call.method == "open") release()
            result.error("playback", error.javaClass.simpleName, null)
        }
    }

    private fun createPlayer(lowMemory: Boolean): ExoPlayer {
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(if (lowMemory) 4000 else 10000, if (lowMemory) 15000 else 32000, 750, 1500)
            .setTargetBufferBytes((if (lowMemory) 6 else 16) * 1024 * 1024)
            .setPrioritizeTimeOverSizeThresholds(false)
            .setBackBuffer(0, false)
            .build()
        val renderers = DefaultRenderersFactory(activity).setEnableDecoderFallback(true)
        val active = ExoPlayer.Builder(activity, renderers).setLoadControl(loadControl).build()
        player = active
        active.setAudioAttributes(AudioAttributes.DEFAULT, true)
        active.setHandleAudioBecomingNoisy(true)
        val producer = engine.renderer.createSurfaceProducer()
        output = producer
        producer.setSize(640, 360)
        producer.setCallback(this)
        active.setVideoSurface(producer.surface)
        active.addListener(this)
        return active
    }

    override fun onSurfaceAvailable() { player?.setVideoSurface(output?.surface) }
    override fun onSurfaceCleanup() { player?.clearVideoSurface() }

    override fun onVideoSizeChanged(videoSize: VideoSize) {
        if (videoSize.width <= 0 || videoSize.height <= 0) return
        aspectRatio = videoSize.width.toDouble() * videoSize.pixelWidthHeightRatio / videoSize.height
        output?.setSize(videoSize.width, videoSize.height)
        notifyState()
    }

    override fun onEvents(player: Player, events: Player.Events) {
        if (events.contains(Player.EVENT_IS_PLAYING_CHANGED)) {
            handler.removeCallbacks(tick)
            if (player.isPlaying) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                handler.postDelayed(tick, 750)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
        notifyState()
    }

    private fun notifyState() {
        val active = player ?: return
        channel.invokeMethod("state", mapOf(
            "session" to session, "seconds" to active.currentPosition / 1000,
            "duration" to active.duration.coerceAtLeast(0) / 1000, "aspect" to aspectRatio,
            "playing" to active.isPlaying, "waiting" to (active.playbackState == Player.STATE_BUFFERING),
            "ended" to (active.playbackState == Player.STATE_ENDED),
        ))
    }

    override fun onPlayerError(error: PlaybackException) {
        channel.invokeMethod("error", mapOf("session" to session, "code" to error.errorCode))
    }

    fun pause() { player?.pause() }

    private fun release() {
        handler.removeCallbacks(tick)
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        output?.setCallback(null)
        player?.removeListener(this)
        player?.release()
        player = null
        output?.release()
        output = null
        session = 0
    }

    fun close() {
        release()
        channel.setMethodCallHandler(null)
    }
}
