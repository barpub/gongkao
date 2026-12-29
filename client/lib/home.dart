import 'dart:async';

import 'package:flutter/material.dart';
import 'api.dart';
import 'models.dart';
import 'widgets.dart';

class CourseBrowser extends StatefulWidget {
  const CourseBrowser({
    super.key,
    required this.api,
    required this.onPlay,
    required this.refresh,
  });
  final SiteApi api;
  final OpenLesson onPlay;
  final int refresh;
  @override
  State<CourseBrowser> createState() => _CourseBrowserState();
}

class _CourseBrowserState extends State<CourseBrowser>
    with WidgetsBindingObserver {
  static const categories = ['全部考试', '国考', '省考', '事业编', '选调生', '三支一扶', '军队文职'];
  static const subjects = ['全部科目', '行测', '申论', '职测', '综应', '公基'];
  static const sorts = {'hot': '最热', 'latest': '最新', 'questions': '题量'};
  String category = categories.first, subject = subjects.first, sort = 'hot';
  final query = TextEditingController();
  final scroll = ScrollController();
  Timer? debounce;
  final List<CourseCard> courses = [];
  bool loading = false, more = true;
  int page = 0, requestId = 0, historyRequest = 0;
  Object? error;
  Json? recent;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    scroll.addListener(checkMore);
    load(reset: true);
    refreshHistory();
  }

  @override
  void didUpdateWidget(CourseBrowser oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.refresh != widget.refresh ||
        !widget.api.loggedIn && recent != null) {
      refreshHistory();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        ModalRoute.of(context)?.isCurrent == true) {
      refreshHistory();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    debounce?.cancel();
    query.dispose();
    scroll.dispose();
    super.dispose();
  }

  Future<void> refreshHistory() async {
    final id = ++historyRequest;
    if (!widget.api.loggedIn) {
      setState(() => recent = null);
      return;
    }
    try {
      final data = await widget.api.request(
        '/history',
        query: const {'limit': '1'},
      );
      if (mounted && id == historyRequest) {
        setState(() => recent = data.rows('items').firstOrNull);
      }
    } on SiteError {
      // Course browsing is independent of account history.
    }
  }

  void checkMore() {
    if (scroll.hasClients &&
        scroll.position.extentAfter < 380 &&
        more &&
        !loading &&
        error == null) {
      load();
    }
  }

  Future<void> load({bool reset = false}) async {
    if (!reset && (!more || loading)) return;
    if (reset) {
      debounce?.cancel();
      if (scroll.hasClients) scroll.jumpTo(0);
    }
    final id = ++requestId;
    final nextPage = reset ? 1 : page + 1;
    setState(() {
      loading = true;
      error = null;
      if (reset) {
        courses.clear();
        page = 0;
        more = true;
      }
    });
    try {
      final result = await widget.api.courses(
        exam: category == categories.first ? 'all' : category,
        subject: subject,
        keyword: query.text,
        page: nextPage,
        sort: sort,
      );
      if (!mounted || id != requestId) return;
      final ids = courses.map((c) => c.id).toSet();
      setState(() {
        courses.addAll(result.where((card) => ids.add(card.id)));
        page = nextPage;
        more = result.length == 24;
      });
    } catch (failure) {
      if (mounted && id == requestId) setState(() => error = failure);
    } finally {
      if (mounted && id == requestId) setState(() => loading = false);
    }
  }

  Future<void> reload() async {
    await Future.wait([load(reset: true), refreshHistory()]);
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final fullWidth = box.maxWidth;
      final columns = (fullWidth / 268).floor().clamp(1, 5);
      final cardWidth = (fullWidth - 32 - (columns - 1) * 14) / columns;
      final horizontal = columns == 1;
      final fontSize = MediaQuery.textScalerOf(context).scale(14);
      final cardExtent = horizontal
          ? 72 + 4.2 * fontSize
          : cardWidth * 9 / 16 + 45 + 4.3 * fontSize;
      return RefreshIndicator(
        onRefresh: reload,
        child: CustomScrollView(
          controller: scroll,
          physics: const AlwaysScrollableScrollPhysics(),
          cacheExtent: 260,
          slivers: [
            SliverToBoxAdapter(
              child: Container(
                color: Colors.white,
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: query,
                            textInputAction: TextInputAction.search,
                            onChanged: (_) {
                              debounce?.cancel();
                              debounce = Timer(
                                const Duration(milliseconds: 300),
                                () => load(reset: true),
                              );
                            },
                            onSubmitted: (_) => load(reset: true),
                            decoration: InputDecoration(
                              hintText: '搜索课程、讲师或考点',
                              prefixIcon: const Icon(Icons.search),
                              suffixIcon: ValueListenableBuilder(
                                valueListenable: query,
                                builder: (_, value, _) => value.text.isEmpty
                                    ? const SizedBox.shrink()
                                    : IconButton(
                                        tooltip: '清空',
                                        onPressed: () {
                                          query.clear();
                                          load(reset: true);
                                        },
                                        icon: const Icon(Icons.close, size: 19),
                                      ),
                              ),
                            ),
                          ),
                        ),
                        IconButton(
                          onPressed: reload,
                          tooltip: '刷新',
                          icon: const Icon(Icons.refresh_rounded, color: muted),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: Row(
                        children: [
                          for (final item in categories)
                            Padding(
                              padding: const EdgeInsets.only(right: 8),
                              child: ChoiceChip(
                                showCheckmark: false,
                                selectedColor: ocean,
                                labelStyle: TextStyle(
                                  color: item == category ? Colors.white : ink,
                                  fontWeight: FontWeight.w600,
                                ),
                                backgroundColor: canvas,
                                side: BorderSide.none,
                                label: Text(item),
                                selected: item == category,
                                onSelected: (_) {
                                  if (category == item) return;
                                  setState(() {
                                    category = item;
                                    subject = subjects.first;
                                  });
                                  load(reset: true);
                                },
                              ),
                            ),
                        ],
                      ),
                    ),
                    Row(
                      children: [
                        DropdownButtonHideUnderline(
                          child: DropdownButton<String>(
                            value: subject,
                            isDense: true,
                            style: const TextStyle(color: ink, fontSize: 14),
                            items: [
                              for (final item in subjects)
                                DropdownMenuItem(
                                  value: item,
                                  child: Text(item),
                                ),
                            ],
                            onChanged: (value) {
                              if (value != null) {
                                setState(() => subject = value);
                                load(reset: true);
                              }
                            },
                          ),
                        ),
                        const Spacer(),
                        for (final item in sorts.entries)
                          TextButton(
                            onPressed: () {
                              if (sort == item.key) return;
                              setState(() => sort = item.key);
                              load(reset: true);
                            },
                            style: TextButton.styleFrom(
                              minimumSize: const Size(44, 40),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                              ),
                              foregroundColor: sort == item.key ? coral : muted,
                            ),
                            child: Text(item.value),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            if (recent case final record?
                when query.text.isEmpty &&
                    category == categories.first &&
                    subject == subjects.first)
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
                sliver: SliverToBoxAdapter(
                  child: Card(
                    color: ink,
                    child: ListTile(
                      leading: const Icon(
                        Icons.play_circle_fill_rounded,
                        size: 34,
                        color: Color(0xff91def6),
                      ),
                      title: const Text(
                        '继续学习',
                        style: TextStyle(
                          color: Colors.white,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      subtitle: Text(
                        '${record.text('episodeCode')} · ${record.text('episodeTitle')}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: Colors.white70),
                      ),
                      trailing: Text(
                        clock(record.number('currentSec')),
                        style: const TextStyle(color: Colors.white),
                      ),
                      onTap: () => widget.onPlay(
                        record.text('courseId'),
                        episodeId: record.text('episodeId'),
                        at:
                            record.number('durationSec') > 0 &&
                                record.number('currentSec') >=
                                    record.number('durationSec')
                            ? 0
                            : record.number('currentSec'),
                      ),
                    ),
                  ),
                ),
              ),
            if (courses.isNotEmpty)
              SliverPadding(
                padding: const EdgeInsets.all(16),
                sliver: SliverGrid.builder(
                  gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: columns,
                    mainAxisExtent: cardExtent,
                    crossAxisSpacing: 14,
                    mainAxisSpacing: 12,
                  ),
                  itemCount: courses.length,
                  itemBuilder: (context, i) => _Tile(
                    api: widget.api,
                    course: courses[i],
                    horizontal: horizontal,
                    onPlay: widget.onPlay,
                  ),
                ),
              ),
            if (loading)
              const SliverToBoxAdapter(
                child: Padding(
                  padding: EdgeInsets.all(32),
                  child: Center(child: CircularProgressIndicator()),
                ),
              )
            else if (error != null)
              SliverToBoxAdapter(
                child: EmptyState(
                  error.toString(),
                  action: () => load(reset: courses.isEmpty),
                ),
              )
            else if (courses.isEmpty)
              const SliverToBoxAdapter(child: EmptyState('没有符合条件的课程'))
            else if (more)
              SliverToBoxAdapter(
                child: TextButton(onPressed: load, child: const Text('加载更多')),
              ),
          ],
        ),
      );
    },
  );
}

class _Tile extends StatelessWidget {
  const _Tile({
    required this.course,
    required this.api,
    required this.horizontal,
    required this.onPlay,
  });
  final CourseCard course;
  final SiteApi api;
  final bool horizontal;
  final OpenLesson onPlay;

  Future<void> transfer(BuildContext context) async {
    final ep = course.firstEpisode;
    if (ep == null) return;
    try {
      final uri = await api.transferEpisode(course.id, ep.id, course.source);
      if (context.mounted) await openExternal(context, api, uri.toString());
    } catch (failure) {
      if (context.mounted) notice(context, failure.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final size = horizontal ? 'thumb' : 'card';
    final uri = api.link(
      '/api/courses/${apiId(course.id)}/cover?size=$size&raster=1&v=${Uri.encodeQueryComponent(course.updatedAt)}',
    );
    final cover = Stack(
      fit: StackFit.expand,
      children: [
        ColoredBox(
          color: switch (course.category) {
            '国考' => ink,
            '省考' => const Color(0xff185874),
            _ => const Color(0xff136565),
          },
        ),
        if (course.source == 'baidu')
          Image.network(
            uri.toString(),
            cacheWidth: horizontal ? 300 : 460,
            filterQuality: FilterQuality.low,
            fit: BoxFit.cover,
            errorBuilder: (_, _, _) => const SizedBox.shrink(),
          ),
        const DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Colors.black38, Colors.transparent, Colors.black45],
            ),
          ),
        ),
        Positioned(
          left: 10,
          right: 6,
          top: 10,
          child: Text(
            '${course.category} · ${course.subject}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              color: Colors.white,
              fontWeight: FontWeight.w600,
              fontSize: 12,
            ),
          ),
        ),
        const Center(
          child: Icon(
            Icons.play_circle_outline_rounded,
            size: 36,
            color: Colors.white,
          ),
        ),
        Positioned(
          bottom: 9,
          left: 10,
          right: 6,
          child: Text(
            course.module,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(color: Colors.white, fontSize: 12),
          ),
        ),
      ],
    );
    final detail = Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 6, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            course.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontWeight: FontWeight.w700,
              color: ink,
              height: 1.35,
              fontSize: 15,
            ),
          ),
          const Spacer(),
          Row(
            children: [
              Expanded(
                child: Text(
                  '${course.teacher} · ${course.episodeCount} 集${course.questionCount > 0 ? ' · ${course.questionCount} 题' : ''}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 12, color: muted),
                ),
              ),
              if (course.firstEpisode != null)
                IconButton(
                  iconSize: 20,
                  tooltip: '转存首集讲义',
                  color: ocean,
                  onPressed: () => transfer(context),
                  icon: const Icon(Icons.cloud_download_outlined),
                ),
            ],
          ),
        ],
      ),
    );
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => onPlay(course.id),
        child: horizontal
            ? Row(
                children: [
                  Expanded(flex: 4, child: cover),
                  Expanded(flex: 6, child: detail),
                ],
              )
            : Column(
                children: [
                  AspectRatio(aspectRatio: 16 / 9, child: cover),
                  Expanded(child: detail),
                ],
              ),
      ),
    );
  }
}
