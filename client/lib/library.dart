import 'dart:async';
import 'package:flutter/material.dart';
import 'api.dart';
import 'models.dart';
import 'widgets.dart';

class ResourceLibrary extends StatefulWidget {
  const ResourceLibrary({super.key, required this.api, required this.onPlay});
  final SiteApi api;
  final OpenLesson onPlay;
  @override
  State<ResourceLibrary> createState() => _ResourceLibraryState();
}

class _ResourceLibraryState extends State<ResourceLibrary> {
  final search = TextEditingController();
  final filters = <String, String>{};
  Timer? timer;
  bool papers = false;
  int page = 1;
  late Future<Json> result;

  @override
  void initState() {
    super.initState();
    result = fetch();
  }

  @override
  void dispose() {
    timer?.cancel();
    search.dispose();
    super.dispose();
  }

  Future<Json> fetch() => widget.api.request(
    papers ? '/papers/files' : '/handouts/library',
    query: {
      ...filters,
      'page': '$page',
      'pageSize': '30',
      'q': search.text.trim(),
    },
  );

  void reload([int next = 1]) {
    timer?.cancel();
    setState(() {
      page = next;
      result = fetch();
    });
  }

  void transfer(Json item) {
    final url = item.text('transferUrl', item.text('shareUrl'));
    unawaited(
      widget.api.track(
        'handout_transfer',
        item.text('courseId', item.text('collectionId', item.text('id'))),
        provider: item.text('provider'),
      ),
    );
    openExternal(context, widget.api, url, item.text('extractCode'));
  }

  Widget facet(Json facets, String list, String key, String name) {
    final values = facets.rows(list);
    return PopupMenuButton<String>(
      tooltip: name,
      itemBuilder: (_) => [
        PopupMenuItem(value: '', child: Text('全部$name')),
        for (final entry in values)
          PopupMenuItem(
            value: entry.text('label'),
            child: Text('${entry.text('label')}  ${entry.number('count')}'),
          ),
      ],
      onSelected: (value) {
        if (value.isEmpty) {
          filters.remove(key);
        } else {
          filters[key] = value;
        }
        reload();
      },
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 8),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              filters[key] ?? name,
              style: TextStyle(
                color: filters.containsKey(key) ? ocean : muted,
                fontWeight: FontWeight.w600,
              ),
            ),
            const Icon(Icons.arrow_drop_down, color: muted),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Container(
        color: Colors.white,
        padding: const EdgeInsets.fromLTRB(14, 6, 14, 12),
        child: Row(
          children: [
            SegmentedButton<bool>(
              showSelectedIcon: false,
              style: SegmentedButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 8),
              ),
              segments: const [
                ButtonSegment(value: false, label: Text('讲义')),
                ButtonSegment(value: true, label: Text('真题')),
              ],
              selected: {papers},
              onSelectionChanged: (selection) {
                papers = selection.first;
                filters.clear();
                reload();
              },
            ),
            const SizedBox(width: 10),
            Expanded(
              child: TextField(
                controller: search,
                decoration: const InputDecoration(
                  hintText: '搜索资料',
                  prefixIcon: Icon(Icons.search),
                ),
                onSubmitted: (_) => reload(),
                onChanged: (_) {
                  timer?.cancel();
                  timer = Timer(const Duration(milliseconds: 300), reload);
                },
              ),
            ),
          ],
        ),
      ),
      Expanded(
        child: FutureBuilder<Json>(
          future: result,
          builder: (context, state) {
            if (state.connectionState == ConnectionState.waiting) {
              return const Center(child: CircularProgressIndicator());
            }
            if (state.hasError) {
              return EmptyState(
                state.error.toString(),
                action: () => reload(page),
              );
            }
            final data = state.requireData;
            final items = data.rows('items');
            final facets = data.object('facets');
            final total = data.number('total');
            final last = (total / 30).ceil();
            return ListView.builder(
              key: ValueKey(result),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              itemCount: items.length + 2,
              itemBuilder: (context, i) {
                if (i == 0) {
                  return Wrap(
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (papers) ...[
                        facet(facets, 'examTypes', 'examType', '类型'),
                        facet(facets, 'regions', 'region', '地区'),
                        facet(facets, 'years', 'year', '年份'),
                      ] else ...[
                        facet(facets, 'institutions', 'institution', '机构'),
                        facet(facets, 'examCategories', 'examCategory', '考试'),
                        facet(facets, 'subjects', 'subject', '科目'),
                      ],
                      if (filters.isNotEmpty)
                        TextButton(
                          onPressed: () {
                            filters.clear();
                            reload();
                          },
                          child: const Text('重置'),
                        ),
                      Text(
                        '$total 份',
                        style: const TextStyle(color: muted, fontSize: 12),
                      ),
                    ],
                  );
                }
                if (i == items.length + 1) {
                  if (total == 0) return const EmptyState('没有找到符合条件的资料');
                  return Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      IconButton(
                        tooltip: '上一页',
                        onPressed: page > 1 ? () => reload(page - 1) : null,
                        icon: const Icon(Icons.chevron_left),
                      ),
                      Text('$page / $last'),
                      IconButton(
                        tooltip: '下一页',
                        onPressed: page < last ? () => reload(page + 1) : null,
                        icon: const Icon(Icons.chevron_right),
                      ),
                    ],
                  );
                }
                final item = items[i - 1];
                final id = item.text('courseId');
                return Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Card(
                    child: ListTile(
                      leading: const Icon(
                        Icons.description_outlined,
                        color: ocean,
                      ),
                      title: Text(
                        item.text('name'),
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                      ),
                      subtitle: Text(
                        papers
                            ? '${item.text('examType')} · ${item.text('year')} · ${item.text('region')}'
                            : item.text('courseTitle'),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (id.isNotEmpty)
                            IconButton(
                              tooltip: '配套课程',
                              onPressed: () => widget.onPlay(id),
                              icon: const Icon(Icons.play_circle_outline),
                            ),
                          IconButton(
                            tooltip: '转存到网盘',
                            onPressed: () => transfer(item),
                            icon: const Icon(
                              Icons.cloud_download_outlined,
                              color: ocean,
                            ),
                          ),
                        ],
                      ),
                      onTap: () => transfer(item),
                    ),
                  ),
                );
              },
            );
          },
        ),
      ),
    ],
  );
}
