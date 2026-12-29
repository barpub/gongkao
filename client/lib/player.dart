import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'api.dart';
import 'models.dart';
import 'practice.dart';
import 'video.dart';
import 'widgets.dart';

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
      backgroundColor: Colors.white,
      appBar: AppBar(
        titleSpacing: 0,
        title: Text(
          title,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
      ),
      body: SafeArea(
        top: false,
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
  });
  final SiteApi api;
  final String courseId, provider;
  final Episode episode;
  final int initialTime;
  final Widget playlist;
  final VoidCallback next;
  @override
  State<_Lesson> createState() => _LessonState();
}

class _LessonState extends State<_Lesson> with WidgetsBindingObserver {
  final videoKey = GlobalKey<LessonVideoState>();
  final panelKey = GlobalKey<PracticePanelState>();
  late int position, duration, lastReported;
  late final Timer timer;
  late final String? viewer;
  bool fullscreen = false;
  Future<void> saving = Future.value();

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
    WidgetsBinding.instance.removeObserver(this);
    timer.cancel();
    persist();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final wide =
          box.maxWidth >= 780 ||
          (box.maxWidth >= 600 && box.maxWidth > box.maxHeight * 1.5);
      final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
      final videoWidth = wide && !fullscreen
          ? box.maxWidth * .56
          : box.maxWidth;
      final videoHeight = math.min(
        videoWidth * 9 / 16 + 40,
        box.maxHeight * (wide ? 1 : .48),
      );
      final player = SizedBox(
        height: fullscreen ? box.maxHeight : videoHeight,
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
          fullscreen: fullscreen,
          toggleFullscreen: () => setState(() => fullscreen = !fullscreen),
        ),
      );
      final panels = DefaultTabController(
        length: 4,
        child: Column(
          children: [
            if (box.maxHeight > 400 && !keyboard)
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
            const TabBar(
              labelColor: ocean,
              indicatorColor: ocean,
              labelPadding: EdgeInsets.zero,
              tabs: [
                Tab(text: '答题'),
                Tab(text: '选集'),
                Tab(text: '讲义'),
                Tab(text: '笔记'),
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
      );
      final hideVideo = keyboard && !wide && !fullscreen;
      return PopScope(
        canPop: !fullscreen,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && fullscreen) setState(() => fullscreen = false);
        },
        child: Stack(
          children: [
            Positioned(
              left: wide ? box.maxWidth * .56 : 0,
              top: wide || hideVideo ? 0 : videoHeight,
              bottom: 0,
              right: 0,
              child: Offstage(offstage: fullscreen, child: panels),
            ),
            Positioned(
              left: 0,
              top: 0,
              width: videoWidth,
              height: wide || fullscreen ? box.maxHeight : videoHeight,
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
