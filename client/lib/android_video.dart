import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'widgets.dart';

/// Media3 writes decoded frames directly to a Flutter surface. Only controls and
/// progress updates cross the channel, never image or video buffers.
class AndroidPlayback extends ChangeNotifier {
  AndroidPlayback({
    required this.positionChanged,
    required this.playingChanged,
    required this.failed,
    required this.completed,
  }) {
    _current = this;
    _channel.setMethodCallHandler(_event);
  }
  static const _channel = MethodChannel('kaogong/video');
  static int _lastSession = 0;
  static AndroidPlayback? _current;
  final int _session = ++_lastSession;
  final ValueChanged<int> positionChanged;
  final ValueChanged<bool> playingChanged;
  final VoidCallback failed, completed;
  int? texture;
  int position = 0, duration = 0;
  double aspect = 16 / 9;
  bool playing = false, waiting = true, ended = false;

  Future<void> _event(MethodCall call) async {
    final data = call.arguments as Map;
    if (_current != this || data['session'] != _session) return;
    if (call.method == 'error') {
      failed();
      return;
    }
    if (call.method != 'state') return;
    playing = data['playing'] as bool;
    waiting = data['waiting'] as bool;
    final wasEnded = ended;
    ended = data['ended'] as bool;
    position = data['seconds'] as int;
    duration = data['duration'] as int;
    aspect = data['aspect'] as double;
    positionChanged(position);
    playingChanged(playing);
    notifyListeners();
    if (ended && !wasEnded) completed();
  }

  Future<void> open(
    Uri url, {
    required bool hls,
    required int seconds,
    required bool play,
    required double rate,
    required bool lowMemory,
  }) async {
    waiting = true;
    ended = false;
    position = seconds;
    final next = await _channel.invokeMethod<int>('open', {
      'session': _session,
      'url': url.toString(),
      'hls': hls,
      'seconds': seconds,
      'play': play,
      'rate': rate,
      'lowMemory': lowMemory,
    });
    if (_current != this) return;
    texture = next;
    notifyListeners();
  }

  Future<void> command(String method, {int? seconds, double? rate}) async {
    if (_current != this) return;
    try {
      await _channel.invokeMethod<void>(method, {
        'session': _session,
        'seconds': seconds,
        'rate': rate,
      });
    } on PlatformException {
      if (_current == this) failed();
    }
  }

  @override
  void dispose() {
    if (_current == this) {
      _current = null;
      _channel.setMethodCallHandler(null);
    }
    unawaited(_channel.invokeMethod<void>('release', {'session': _session}));
    super.dispose();
  }
}

class AndroidVideo extends StatefulWidget {
  const AndroidVideo({
    super.key,
    required this.playback,
    required this.toggleFullscreen,
    required this.toggleFullscreenPractice,
    required this.fullscreen,
    required this.fullscreenPractice,
  });
  final AndroidPlayback playback;
  final VoidCallback toggleFullscreen, toggleFullscreenPractice;
  final bool fullscreen, fullscreenPractice;
  @override
  State<AndroidVideo> createState() => _AndroidVideoState();
}

class _AndroidVideoState extends State<AndroidVideo> {
  Timer? timer;
  bool visible = true;
  double? dragging;

  @override
  void initState() {
    super.initState();
    hideLater();
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  void hideLater() {
    timer?.cancel();
    timer = Timer(const Duration(seconds: 3), () {
      if (mounted) setState(() => visible = false);
    });
  }

  void togglePlay() {
    final playback = widget.playback;
    unawaited(playback.command(playback.playing ? 'pause' : 'play'));
    setState(() => visible = true);
    hideLater();
  }

  @override
  Widget build(BuildContext context) {
    final playback = widget.playback;
    return ListenableBuilder(
      listenable: playback,
      builder: (context, _) {
        final position = dragging ?? playback.position.toDouble();
        final total = playback.duration.toDouble();
        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onDoubleTap: togglePlay,
          onTap: () {
            setState(() => visible = !visible);
            hideLater();
          },
          child: Stack(
            fit: StackFit.expand,
            children: [
              const ColoredBox(color: Colors.black),
              if (playback.texture != null)
                Center(
                  child: AspectRatio(
                    aspectRatio: playback.aspect > 0 ? playback.aspect : 16 / 9,
                    child: Texture(
                      textureId: playback.texture!,
                      filterQuality: FilterQuality.low,
                    ),
                  ),
                ),
              if (playback.waiting)
                const Center(
                  child: CircularProgressIndicator(color: Colors.white),
                ),
              if (visible || !playback.playing || dragging != null) ...[
                if (!playback.waiting)
                  Center(
                    child: IconButton.filled(
                      style: IconButton.styleFrom(
                        backgroundColor: Colors.black54,
                        foregroundColor: Colors.white,
                      ),
                      tooltip: playback.playing ? '暂停' : '播放',
                      onPressed: togglePlay,
                      icon: Icon(
                        playback.playing
                            ? Icons.pause_rounded
                            : Icons.play_arrow_rounded,
                        size: 34,
                      ),
                    ),
                  ),
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: 46,
                  child: ColoredBox(
                    color: Colors.black54,
                    child: Row(
                      children: [
                        const SizedBox(width: 10),
                        if (playback.waiting && total <= 0) ...[
                          const Text(
                            '加载中',
                            style: TextStyle(
                              color: Colors.white70,
                              fontSize: 12,
                            ),
                          ),
                          const SizedBox(width: 10),
                          const Expanded(
                            child: ClipRRect(
                              borderRadius: BorderRadius.all(
                                Radius.circular(4),
                              ),
                              child: LinearProgressIndicator(
                                minHeight: 4,
                                backgroundColor: Colors.white24,
                                color: Colors.lightBlueAccent,
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                        ] else ...[
                          Text(
                            clock(position.toInt()),
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 12,
                            ),
                          ),
                          Expanded(
                            child: Slider(
                              value: total > 0
                                  ? (position / total).clamp(0, 1)
                                  : 0,
                              activeColor: Colors.lightBlueAccent,
                              inactiveColor: Colors.white38,
                              onChanged: total > 0
                                  ? (ratio) =>
                                        setState(() => dragging = ratio * total)
                                  : null,
                              onChangeEnd: (ratio) {
                                unawaited(
                                  playback.command(
                                    'seek',
                                    seconds: (ratio * total).round(),
                                  ),
                                );
                                setState(() => dragging = null);
                                hideLater();
                              },
                            ),
                          ),
                          Text(
                            clock(playback.duration),
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 12,
                            ),
                          ),
                        ],
                        IconButton(
                          tooltip: widget.fullscreenPractice ? '切回小屏刷题' : '全屏分栏刷题',
                          onPressed: widget.toggleFullscreenPractice,
                          icon: Icon(
                            widget.fullscreenPractice
                                ? Icons.picture_in_picture_alt_outlined
                                : Icons.view_sidebar_outlined,
                            color: widget.fullscreenPractice
                                ? const Color(0xffff9bb8)
                                : Colors.white,
                            size: 20,
                          ),
                        ),
                        IconButton(
                          tooltip: widget.fullscreen ? '退出全屏' : '全屏',
                          onPressed: widget.toggleFullscreen,
                          icon: Icon(
                            widget.fullscreen
                                ? Icons.fullscreen_exit
                                : Icons.fullscreen,
                            color: Colors.white,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ],
          ),
        );
      },
    );
  }
}
