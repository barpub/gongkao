import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';

import 'android_video.dart';
import 'api.dart';
import 'models.dart';
import 'widgets.dart';

class LessonVideo extends StatefulWidget {
  const LessonVideo({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.startAt,
    required this.onPosition,
    required this.onPause,
    required this.onComplete,
    required this.toggleFullscreen,
    required this.toggleFullscreenPractice,
    required this.fullscreen,
    required this.fullscreenPractice,
  });
  final SiteApi api;
  final String courseId;
  final Episode episode;
  final int startAt;
  final void Function(int time, int duration) onPosition;
  final VoidCallback onPause,
      onComplete,
      toggleFullscreen,
      toggleFullscreenPractice;
  final bool fullscreen, fullscreenPractice;

  @override
  State<LessonVideo> createState() => LessonVideoState();
}

class LessonVideoState extends State<LessonVideo> with WidgetsBindingObserver {
  AndroidPlayback? _android;
  Player? _player;
  VideoController? _controller;
  final _listeners = <StreamSubscription<dynamic>>[];
  Json? _info;
  Timer? _demoTimer, _failureTimer, _startupTimer;
  int _generation = 0;
  late int _quality, _seconds;
  bool _playing = false, _tracked = false, _proxy = false;
  double _rate = 1.0;
  String? _failure;

  int get _duration {
    final real = _android?.duration ?? _player?.state.duration.inSeconds ?? 0;
    return real > 0 ? real : widget.episode.duration;
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _quality = widget.api.lowMemory ? 360 : 480;
    _seconds = widget.startAt;
    _load();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      pause();
    }
  }

  @override
  void dispose() {
    ++_generation;
    WidgetsBinding.instance.removeObserver(this);
    _demoTimer?.cancel();
    _failureTimer?.cancel();
    _startupTimer?.cancel();
    for (final listener in _listeners) {
      unawaited(listener.cancel());
    }
    _android?.dispose();
    unawaited(_player?.dispose());
    super.dispose();
  }

  void pause() {
    if (_demoTimer != null) {
      _demoTimer?.cancel();
      _demoTimer = null;
      _setPlaying(false);
    }
    _startupTimer?.cancel();
    unawaited(_android?.command('pause'));
    unawaited(_player?.pause());
  }

  void _setPlaying(bool playing) {
    if (!mounted || _playing == playing) return;
    setState(() => _playing = playing);
    if (!playing) {
      widget.onPause();
    } else if (!_tracked) {
      _tracked = true;
      unawaited(
        widget.api.track(
          'video_play',
          widget.courseId,
          episodeId: widget.episode.id,
          provider: _info?.text('provider'),
        ),
      );
    }
  }

  void _updatePosition(int value) {
    if (!mounted || value == _seconds) return;
    if (value > _seconds) {
      _startupTimer?.cancel();
      _startupTimer = null;
    }
    _seconds = value;
    widget.onPosition(value, _duration);
    if (_demo) setState(() {});
  }

  void seek(int time) {
    final next = _duration > 0 ? time.clamp(0, _duration) : time;
    _updatePosition(next);
    unawaited(_android?.command('seek', seconds: next));
    if (_player != null) unawaited(_player!.seek(Duration(seconds: next)));
  }

  bool get _demo => _info?['mode'] == 'demo_canvas';
  bool get _redirect => _info?['mode'] == 'share_redirect';

  void _playDemo() {
    if (_playing) {
      pause();
      return;
    }
    if (_seconds >= _duration) seek(0);
    _setPlaying(true);
    _demoTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      _updatePosition(_seconds + 1);
      if (_seconds >= _duration) {
        pause();
        widget.onComplete();
      }
    });
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _failure = null;
      _info = null;
      _proxy = false;
    });
    _failureTimer?.cancel();
    try {
      final info = await widget.api.request(
        '${episodePath(widget.courseId, widget.episode.id)}/stream-info',
        query: {'deferLinks': '1', 'quality': '$_quality'},
      );
      if (!mounted || generation != _generation) return;
      setState(() => _info = info);
      if (_demo || _redirect) return;
      if (!['hls_m3u8', 'proxy_stream', 'direct_url'].contains(info['mode'])) {
        throw const SiteError('暂不支持此视频格式');
      }
      if (_player == null && _android == null) _createPlayer();
      await _open(play: true);
    } catch (error) {
      if (mounted && generation == _generation) {
        setState(
          () => _failure = error is SiteError ? error.message : '视频打开失败',
        );
      }
    }
  }

  void _createPlayer() {
    if (Platform.isAndroid) {
      _android = AndroidPlayback(
        positionChanged: _updatePosition,
        playingChanged: _setPlaying,
        failed: _handleFailure,
        completed: () {
          if (mounted) widget.onComplete();
        },
      );
      return;
    }
    MediaKit.ensureInitialized();
    final player = _player = Player(
      configuration: PlayerConfiguration(
        title: '公考智学站',
        bufferSize: (widget.api.lowMemory ? 6 : 16) * 1024 * 1024,
        protocolWhitelist: const [
          'tcp',
          'tls',
          'http',
          'https',
          'crypto',
          'data',
        ],
      ),
    );
    _controller = VideoController(
      player,
      configuration: const VideoControllerConfiguration(
        enableHardwareAcceleration: true,
      ),
    );
    _listeners.add(
      player.stream.position.listen((value) {
        if (value.inSeconds == 0 &&
            _seconds > 0 &&
            player.state.duration == Duration.zero) {
          return;
        }
        _updatePosition(value.inSeconds);
      }),
    );
    _listeners.add(player.stream.playing.listen(_setPlaying));
    _listeners.add(
      player.stream.completed.listen((completed) {
        if (!mounted || !completed || _failureTimer != null) return;
        if (_duration > 0 && _seconds + 2 < _duration) {
          _handleFailure();
        } else {
          widget.onComplete();
        }
      }),
    );
    _listeners.add(player.stream.error.listen((_) => _handleFailure()));
  }

  Future<void> _open({required bool play}) async {
    final player = _player;
    final info = _info;
    if (info == null || !mounted) return;
    final generation = ++_generation;
    _failureTimer?.cancel();
    _failureTimer = null;
    _startupTimer?.cancel();
    if (play) {
      final startPosition = _seconds;
      _startupTimer = Timer(const Duration(seconds: 20), () {
        _startupTimer = null;
        if (mounted && _seconds <= startPosition) _handleFailure();
      });
    }
    setState(() => _failure = null);
    try {
      final target = resolvePlayback(
        widget.api,
        info,
        _quality,
        proxy: _proxy,
      );
      final android = _android;
      if (android != null) {
        await android.open(
          target.uri,
          hls: target.hls,
          seconds: _seconds,
          play: play,
          rate: _rate,
          lowMemory: widget.api.lowMemory,
        );
        return;
      }
      if (player == null) return;
      final start = _seconds > 0 ? Duration(seconds: _seconds) : null;
      await player.open(
        Media(target.uri.toString(), start: start),
        play: play,
      );
      if (mounted && generation == _generation) await player.setRate(_rate);
    } catch (_) {
      if (mounted && generation == _generation) _handleFailure();
    }
  }

  void _handleFailure() {
    if (!mounted ||
        _failureTimer != null ||
        _failure != null ||
        _info == null) {
      return;
    }
    final before = _seconds;
    _failureTimer = Timer(const Duration(milliseconds: 1500), () {
      _failureTimer = null;
      if (!mounted || _seconds > before || _info == null) return;
      final info = _info!;
      final dynamicOpts = streamQualities(info);
      final canProxy =
          dynamicOpts.isEmpty &&
          !_proxy &&
          info.text('fallbackProxyStreamUrl').isNotEmpty &&
          playbackUri(widget.api, info, _quality) !=
              playbackUri(widget.api, info, _quality, proxy: true);
      if (canProxy) {
        _proxy = true;
        _open(play: true);
      } else if (dynamicOpts.length > 1 &&
          _quality > dynamicOpts.last.qualityValue) {
        setState(() => _quality = dynamicOpts.last.qualityValue);
        _open(play: true);
      } else if (info['mode'] == 'hls_m3u8' && _quality > 360) {
        setState(() => _quality = 360);
        _open(play: true);
      } else {
        pause();
        setState(() => _failure = '当前线路播放失败');
      }
    });
  }

  void _openCloud() {
    final info = _info!;
    final url = info.text(
      'shareDeepUrl',
      info.text('shareUrl', info.text('streamUrl')),
    );
    unawaited(
      widget.api.track(
        'share_open',
        widget.courseId,
        episodeId: widget.episode.id,
        provider: info.text('provider'),
      ),
    );
    openExternal(context, widget.api, url, info.text('extractCode'));
  }

  Widget _picture() {
    if (_failure != null || _redirect) {
      return Center(
        child: SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _failure ?? '本集在网盘中播放',
                  style: const TextStyle(color: Colors.white),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 10,
                  children: [
                    if (_failure != null)
                      FilledButton.icon(
                        onPressed: _load,
                        icon: const Icon(Icons.refresh),
                        label: const Text('重试'),
                      ),
                    if (_info != null)
                      FilledButton.icon(
                        onPressed: _openCloud,
                        icon: const Icon(Icons.open_in_new),
                        label: const Text('打开网盘'),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
    }
    if (_demo) {
      return Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
        child: Column(
          children: [
            Expanded(
              child: Center(
                child: Text(
                  widget.episode.title,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 17,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ),
            const Text(
              '演示课件',
              style: TextStyle(color: Colors.white70, fontSize: 12),
            ),
            Row(
              children: [
                IconButton(
                  tooltip: _playing ? '暂停' : '播放课件',
                  onPressed: _playDemo,
                  icon: Icon(
                    _playing ? Icons.pause : Icons.play_arrow,
                    color: Colors.white,
                  ),
                ),
                Expanded(
                  child: Slider(
                    value: _duration <= 0
                        ? 0
                        : (_seconds / _duration).clamp(0, 1),
                    onChanged: (progress) =>
                        seek((progress * _duration).round()),
                    activeColor: Colors.lightBlueAccent,
                  ),
                ),
                Text(
                  '${clock(_seconds)} / ${clock(_duration)}',
                  style: const TextStyle(color: Colors.white, fontSize: 12),
                ),
              ],
            ),
          ],
        ),
      );
    }
    if (_android != null && _info != null) {
      return AndroidVideo(
        playback: _android!,
        fullscreen: widget.fullscreen,
        fullscreenPractice: widget.fullscreenPractice,
        toggleFullscreen: widget.toggleFullscreen,
        toggleFullscreenPractice: widget.toggleFullscreenPractice,
      );
    }
    if (_controller == null || _info == null) {
      return const Center(
        child: CircularProgressIndicator(color: Colors.white),
      );
    }
    return Video(
      controller: _controller!,
      resumeUponEnteringForegroundMode: false,
    );
  }

  @override
  Widget build(BuildContext context) => ColoredBox(
    color: const Color(0xff0d1f30),
    child: Column(
      children: [
        Expanded(child: _picture()),
        if ((_controller != null || _android != null) &&
            _info != null &&
            _failure == null &&
            !_redirect)
          SizedBox(
            height: 40,
            child: Row(
              children: [
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    widget.episode.code,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: Colors.white70),
                  ),
                ),
                PopupMenuButton<double>(
                  tooltip: '播放倍速',
                  itemBuilder: (_) => [
                    for (final rate in [.75, 1.0, 1.25, 1.5, 2.0])
                      PopupMenuItem(value: rate, child: Text('$rate×')),
                  ],
                  onSelected: (rate) {
                    setState(() => _rate = rate);
                    _player?.setRate(rate);
                    _android?.command('speed', rate: rate);
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                    child: Text(
                      '$_rate×',
                      style: const TextStyle(color: Colors.white),
                    ),
                  ),
                ),
                if (_info!['mode'] == 'hls_m3u8' ||
                    streamQualities(_info!).length > 1)
                  Builder(
                    builder: (context) {
                      final options = streamQualities(_info!);
                      final currentTarget = resolvePlayback(
                        widget.api,
                        _info!,
                        _quality,
                        proxy: _proxy,
                      );
                      return PopupMenuButton<int>(
                        tooltip: '画质',
                        itemBuilder: (_) => options.isNotEmpty
                            ? [
                                for (final opt in options)
                                  PopupMenuItem(
                                    value: opt.qualityValue,
                                    child: Text(opt.label),
                                  ),
                              ]
                            : [
                                for (final quality in [360, 480, 720, 1080])
                                  PopupMenuItem(
                                    value: quality,
                                    child: Text('${quality}P'),
                                  ),
                              ],
                        onSelected: (quality) {
                          if (quality == _quality) return;
                          setState(() => _quality = quality);
                          _open(play: _playing);
                        },
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 8,
                          ),
                          child: Text(
                            currentTarget.shortLabel,
                            style: const TextStyle(
                              color: Colors.lightBlueAccent,
                              fontSize: 13,
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                TextButton.icon(
                  style: TextButton.styleFrom(
                    foregroundColor: widget.fullscreenPractice
                        ? const Color(0xffff9bb8)
                        : Colors.white,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    minimumSize: const Size(0, 32),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  onPressed: widget.toggleFullscreenPractice,
                  icon: Icon(
                    widget.fullscreenPractice
                        ? Icons.picture_in_picture_alt_outlined
                        : Icons.view_sidebar_outlined,
                    size: 16,
                  ),
                  label: Text(
                    widget.fullscreenPractice ? '小屏刷题' : '全屏刷题',
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
                IconButton(
                  tooltip: widget.fullscreen ? '退出全屏' : '纯全屏',
                  padding: EdgeInsets.zero,
                  constraints: const BoxConstraints.tightFor(
                    width: 34,
                    height: 34,
                  ),
                  onPressed: widget.toggleFullscreen,
                  icon: Icon(
                    widget.fullscreen
                        ? Icons.fullscreen_exit
                        : Icons.fullscreen,
                    color: Colors.white,
                    size: 20,
                  ),
                ),
                if (_info!['shareDeepUrl'] != null)
                  IconButton(
                    tooltip: '打开视频目录',
                    onPressed: _openCloud,
                    icon: const Icon(
                      Icons.cloud_outlined,
                      color: Colors.white,
                      size: 20,
                    ),
                  ),
              ],
            ),
          ),
      ],
    ),
  );
}
