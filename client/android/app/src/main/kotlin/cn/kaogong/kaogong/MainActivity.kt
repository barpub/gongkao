package cn.kaogong.kaogong

import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine

class MainActivity : FlutterActivity() {
    private var playback: VideoPlayback? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        playback = VideoPlayback(this, flutterEngine)
    }

    override fun onStop() {
        playback?.pause()
        super.onStop()
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        playback?.close()
        playback = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
