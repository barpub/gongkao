import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'api.dart';
import 'models.dart';
import 'practice.dart';
import 'video.dart';
import 'widgets.dart';

enum PlayerViewMode { compact, fullscreenPractice, fullscreenVideo }

class CoursePlayer extends StatefulWidget {
  const CoursePlayer({
    super.key,
    required this.api,
    required this.courseId,
    this.initialEpisode,
    this.resumeAt,
  });
  final SiteApi api;
  final String courseId;
  final String? initialEpisode;
  final int? resumeAt;
  @override
  State<CoursePlayer> createState() => _CoursePlayerState();
}

class _CoursePlayerState extends State<CoursePlayer> {
  List<EpisodeSummary> playlist = [];
  Episode? episode;
  String title = '正在加载课程', provider = '', search = '';
  int generation = 0, resumeAt = 0;
  String? error, selecting;
  bool autoNext = true;
  bool immersive = false;
  final query = TextEditingController();

  @override
  void initState() {
    super.initState();
    loadCourse();
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  Future<void> loadCourse() async {
    final ticket = ++generation;
    setState(() {
      error = null;
    });
    try {
      final params = {
        'view': 'player',
        if (widget.initialEpisode != null) 'episodeId': widget.initialEpisode!,
      };
      final response = await widget.api.request(
        '/courses/${apiId(widget.courseId)}',
        query: params,
      );
      if (!mounted || ticket != generation) return;
      final course = response.object('course');
      if (response['episode'] == null) throw const SiteError('本课程暂无可播放的选集');
      setState(() {
        title = course.text('title');
        provider = course.object('shareSource').text('provider');
        playlist = course
            .rows('episodes')
            .map(EpisodeSummary.fromJson)
            .toList(growable: false);
        final selected = Episode.fromJson(response.object('episode'));
        episode = selected;
        resumeAt =
            widget.initialEpisode == null ||
                widget.initialEpisode == selected.id
            ? widget.resumeAt ?? response.number('resumeSec')
            : 0;
      });
    } catch (failure) {
      if (mounted && ticket == generation) {
        setState(() => error = failure.toString());
      }
    }
  }

  Future<void> selectEpisode(EpisodeSummary target) async {
    if (target.id == episode?.id || target.id == selecting) return;
    final ticket = ++generation;
    setState(() => selecting = target.id);
    try {
      final data = await widget.api.request(
        episodePath(widget.courseId, target.id),
      );
      if (!mounted || ticket != generation) return;
      setState(() {
        episode = Episode.fromJson(data.object('episode'));
        resumeAt = 0;
      });
    } catch (failure) {
      if (mounted && ticket == generation) notice(context, failure.toString());
    } finally {
      if (mounted && ticket == generation) setState(() => selecting = null);
    }
  }

  void next() {
    if (!autoNext || selecting != null) return;
    final index = playlist.indexWhere((item) => item.id == episode?.id);
    if (index >= 0 && index + 1 < playlist.length) {
      selectEpisode(playlist[index + 1]);
    }
  }

  Widget episodes() {
    final filtered = search.isEmpty
        ? playlist
        : playlist
              .where(
                (ep) => ('${ep.code} ${ep.title} ${ep.handoutName}')
                    .toLowerCase()
                    .contains(search),
              )
              .toList();
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 8, 4),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: query,
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: '筛选 ${playlist.length} 集',
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: search.isEmpty
                        ? null
                        : IconButton(
                            onPressed: () {
                              query.clear();
                              setState(() => search = '');
                            },
                            icon: const Icon(Icons.close),
                          ),
                  ),
                  onChanged: (value) =>
                      setState(() => search = value.trim().toLowerCase()),
                ),
              ),
              const SizedBox(width: 8),
              const Text('连播'),
              Switch(
                value: autoNext,
                onChanged: (value) => setState(() => autoNext = value),
              ),
            ],
          ),
        ),
        Expanded(
          child: filtered.isEmpty
              ? const EmptyState('没有匹配的选集')
              : ListView.builder(
                  itemExtent: 76,
                  itemCount: filtered.length,
                  cacheExtent: 160,
                  itemBuilder: (context, i) {
                    final item = filtered[i];
                    final playing = episode?.id == item.id;
                    return Material(
                      color: playing ? const Color(0xffeaf7fc) : Colors.white,
                      child: ListTile(
                        selected: playing,
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14,
                        ),
                        leading: SizedBox(
                          width: 50,
                          child: Text(
                            item.code,
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              color: playing ? ocean : muted,
                            ),
                          ),
                        ),
                        title: Text(
                          item.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 14),
                        ),
                        subtitle: Text(
                          [
                            if (item.duration > 0) clock(item.duration),
                            if (item.questions > 0) '${item.questions} 题',
                            if (playing) '当前选集',
                          ].join(' · '),
                          maxLines: 1,
                        ),
                        trailing: selecting == item.id
                            ? const SizedBox.square(
                                dimension: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : null,
                        onTap: () => selectEpisode(item),
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final active = episode;
    return Scaffold(
      backgroundColor: immersive ? Colors.black : Colors.white,
      appBar: immersive
          ? null
          : AppBar(
              titleSpacing: 0,
              title: Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
      body: SafeArea(
        top: !immersive,
        bottom: !immersive,
        left: !immersive,
        right: !immersive,
        child: error != null
            ? EmptyState(error!, action: loadCourse)
            : active == null
            ? const Center(child: CircularProgressIndicator())
            : _Lesson(
                key: ValueKey(active.id),
                api: widget.api,
                courseId: widget.courseId,
                episode: active,
                provider: provider,
                initialTime: resumeAt,
                playlist: episodes(),
                next: next,
                onImmersiveChanged: (value) {
                  if (immersive != value) {
                    setState(() => immersive = value);
                  }
                },
              ),
      ),
    );
  }
}

class _Lesson extends StatefulWidget {
  const _Lesson({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.provider,
    required this.initialTime,
    required this.playlist,
    required this.next,
    required this.onImmersiveChanged,
  });
  final SiteApi api;
  final String courseId, provider;
  final Episode episode;
  final int initialTime;
  final Widget playlist;
  final VoidCallback next;
  final ValueChanged<bool> onImmersiveChanged;
  @override
  State<_Lesson> createState() => _LessonState();
}

class _LessonState extends State<_Lesson> with WidgetsBindingObserver {
  final videoKey = GlobalKey<LessonVideoState>();
  final panelKey = GlobalKey<PracticePanelState>();
  late int position, duration, lastReported;
  late final Timer timer;
  late final String? viewer;
  PlayerViewMode viewMode = PlayerViewMode.compact;
  Future<void> saving = Future.value();

  void _applySystemUi(PlayerViewMode mode) {
    final isImmersive = mode != PlayerViewMode.compact;
    unawaited(
      SystemChrome.setEnabledSystemUIMode(
        isImmersive ? SystemUiMode.immersiveSticky : SystemUiMode.edgeToEdge,
      ),
    );
    if (Platform.isAndroid) {
      unawaited(
        SystemChrome.setPreferredOrientations(
          isImmersive
              ? const [
                  DeviceOrientation.landscapeLeft,
                  DeviceOrientation.landscapeRight,
                ]
              : const [],
        ),
      );
    }
  }

  void setViewMode(PlayerViewMode next) {
    if (viewMode == next) return;
    setState(() => viewMode = next);
    widget.onImmersiveChanged(next != PlayerViewMode.compact);
    _applySystemUi(next);
  }

  void toggleFullscreenPractice() {
    setViewMode(
      viewMode == PlayerViewMode.fullscreenPractice
          ? PlayerViewMode.compact
          : PlayerViewMode.fullscreenPractice,
    );
  }

  void toggleFullscreenVideo() {
    setViewMode(
      viewMode == PlayerViewMode.fullscreenVideo
          ? PlayerViewMode.compact
          : PlayerViewMode.fullscreenVideo,
    );
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    viewer = widget.api.user?.text('id');
    lastReported = position = widget.initialTime;
    duration = widget.episode.duration;
    timer = Timer.periodic(const Duration(seconds: 15), (_) => persist());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      persist();
    }
  }

  void updatePosition(int seconds, int total) {
    position = seconds;
    if (total > 0) duration = total;
    panelKey.currentState?.follow(seconds);
  }

  void persist() {
    final api = widget.api;
    if (viewer == null ||
        api.user?.text('id') != viewer ||
        position <= 0 ||
        position == lastReported) {
      return;
    }
    final time = position;
    final length = duration;
    final courseId = widget.courseId;
    final episode = widget.episode;
    final label = panelKey.currentState?.label ?? episode.title;
    lastReported = time;
    saving = saving.then((_) async {
      if (api.user?.text('id') != viewer) return;
      try {
        await api.history(
          courseId: courseId,
          episodeId: episode.id,
          current: time,
          duration: length,
          questionLabel: label,
        );
      } catch (_) {
        if (lastReported == time) lastReported = -1;
      }
    });
  }

  @override
  void dispose() {
    if (viewMode != PlayerViewMode.compact) {
      _applySystemUi(PlayerViewMode.compact);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        widget.onImmersiveChanged(false);
      });
    }
    WidgetsBinding.instance.removeObserver(this);
    timer.cancel();
    persist();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final isFullscreenVideo = viewMode == PlayerViewMode.fullscreenVideo;
      final isFullscreenPractice =
          viewMode == PlayerViewMode.fullscreenPractice;
      final wide =
          box.maxWidth >= 780 ||
          (box.maxWidth >= 600 && box.maxWidth > box.maxHeight * 1.5);
      final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;

      // 全屏刷题模式下，右侧独立刷题面板并排显示且绝不遮挡左侧放大视频
      final splitPracticeWidth = isFullscreenPractice
          ? math.min(math.max(box.maxWidth * 0.38, 280.0), 440.0)
          : (wide ? box.maxWidth * 0.44 : box.maxWidth);
      final sideBySide = isFullscreenPractice || (wide && !isFullscreenVideo);

      final videoWidth = isFullscreenVideo
          ? box.maxWidth
          : sideBySide
          ? math.max(220.0, box.maxWidth - splitPracticeWidth)
          : box.maxWidth;
      final videoHeight = isFullscreenVideo || sideBySide
          ? box.maxHeight
          : math.min(videoWidth * 9 / 16 + 40, box.maxHeight * .45);

      final player = SizedBox(
        height: videoHeight,
        width: videoWidth,
        child: LessonVideo(
          key: videoKey,
          api: widget.api,
          courseId: widget.courseId,
          episode: widget.episode,
          startAt: widget.initialTime,
          onPosition: updatePosition,
          onPause: persist,
          onComplete: widget.next,
          fullscreen: isFullscreenVideo,
          fullscreenPractice: isFullscreenPractice,
          toggleFullscreen: toggleFullscreenVideo,
          toggleFullscreenPractice: toggleFullscreenPractice,
        ),
      );
      final panels = DefaultTabController(
        length: 4,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.white,
            border: sideBySide
                ? const Border(left: BorderSide(color: line))
                : null,
          ),
          child: Column(
            children: [
              if (isFullscreenPractice)
                Container(
                  color: canvas,
                  padding: const EdgeInsets.fromLTRB(10, 4, 6, 4),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${widget.episode.code}  ${widget.episode.title}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: ink,
                            fontSize: 13,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      TextButton.icon(
                        style: TextButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                          minimumSize: const Size(0, 32),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        onPressed: () => setViewMode(PlayerViewMode.compact),
                        icon: const Icon(
                          Icons.picture_in_picture_alt_outlined,
                          size: 16,
                        ),
                        label: const Text('小屏', style: TextStyle(fontSize: 12)),
                      ),
                      IconButton(
                        tooltip: '纯全屏视频',
                        padding: EdgeInsets.zero,
                        constraints: const BoxConstraints.tightFor(
                          width: 32,
                          height: 32,
                        ),
                        onPressed: () =>
                            setViewMode(PlayerViewMode.fullscreenVideo),
                        icon: const Icon(Icons.fullscreen, size: 18),
                      ),
                    ],
                  ),
                )
              else if (box.maxHeight > 400 && !keyboard)
                Padding(
                  padding: const EdgeInsets.fromLTRB(15, 10, 15, 0),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: Text(
                      '${widget.episode.code}  ${widget.episode.title}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: ink,
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
              TabBar(
                labelColor: ocean,
                indicatorColor: ocean,
                labelPadding: EdgeInsets.zero,
                isScrollable: false,
                tabs: [
                  Tab(height: isFullscreenPractice ? 36 : 44, text: '答题'),
                  Tab(height: isFullscreenPractice ? 36 : 44, text: '选集'),
                  Tab(height: isFullscreenPractice ? 36 : 44, text: '讲义'),
                  Tab(height: isFullscreenPractice ? 36 : 44, text: '笔记'),
                ],
              ),
              Expanded(
                child: TabBarView(
                  children: [
                    PracticePanel(
                      key: panelKey,
                      api: widget.api,
                      courseId: widget.courseId,
                      episode: widget.episode,
                      time: () => position,
                      seek: (sec) {
                        videoKey.currentState?.seek(sec);
                      },
                      pause: () => videoKey.currentState?.pause(),
                    ),
                    widget.playlist,
                    Handouts(
                      api: widget.api,
                      courseId: widget.courseId,
                      episode: widget.episode,
                      provider: widget.provider,
                    ),
                    LessonNotes(
                      api: widget.api,
                      courseId: widget.courseId,
                      episode: widget.episode,
                      time: () => position,
                      questionId: () => panelKey.currentState?.questionId ?? 1,
                      seek: (sec) => videoKey.currentState?.seek(sec),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      );
      final hideVideo = keyboard && !sideBySide && !isFullscreenVideo;
      return PopScope(
        canPop: viewMode == PlayerViewMode.compact,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && viewMode != PlayerViewMode.compact) {
            setViewMode(PlayerViewMode.compact);
          }
        },
        child: Stack(
          children: [
            Positioned(
              left: sideBySide ? videoWidth : 0,
              top: sideBySide || hideVideo ? 0 : videoHeight,
              bottom: 0,
              right: 0,
              child: Offstage(offstage: isFullscreenVideo, child: panels),
            ),
            Positioned(
              left: 0,
              top: 0,
              width: videoWidth,
              height: videoHeight,
              child: Offstage(
                offstage: hideVideo,
                child: ColoredBox(
                  color: const Color(0xff0d1f30),
                  child: Center(child: player),
                ),
              ),
            ),
          ],
        ),
      );
    },
  );
}
