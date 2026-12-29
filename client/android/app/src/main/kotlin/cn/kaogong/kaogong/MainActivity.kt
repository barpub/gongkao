package cn.kaogong.kaogong

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var siteChannel: MethodChannel? = null
    private var playback: VideoPlayback? = null

    private fun site(intent: Intent): String? {
        val uri = intent.data ?: return null
        if (uri.scheme != "kaogong" || uri.host != "connect") return null
        return uri.getQueryParameter("origin")
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        playback = VideoPlayback(this, flutterEngine)
        siteChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "kaogong/site").apply {
            setMethodCallHandler { call, result ->
                if (call.method == "initialSite") result.success(site(intent)) else result.notImplemented()
            }
        }
    }

    override fun onStop() {
        playback?.pause()
        super.onStop()
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        playback?.close()
        playback = null
        siteChannel?.setMethodCallHandler(null)
        siteChannel = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        site(intent)?.let { siteChannel?.invokeMethod("connect", it) }
    }
}
