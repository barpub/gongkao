import 'package:flutter/material.dart';
import 'api.dart';
import 'models.dart';
import 'widgets.dart';

class StudyRecords extends StatefulWidget {
  const StudyRecords({
    super.key,
    required this.api,
    required this.wrongbook,
    required this.login,
    required this.onPlay,
    required this.refresh,
  });
  final SiteApi api;
  final bool wrongbook;
  final VoidCallback login;
  final OpenLesson onPlay;
  final int refresh;
  @override
  State<StudyRecords> createState() => _StudyRecordsState();
}

class _StudyRecordsState extends State<StudyRecords>
    with WidgetsBindingObserver {
  bool notes = false, onlyPending = false;
  Future<Json>? records;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    fetch();
  }

  @override
  void didUpdateWidget(StudyRecords oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.refresh != oldWidget.refresh) fetch();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed &&
        ModalRoute.of(context)?.isCurrent == true) {
      refresh();
    }
  }

  void fetch() {
    if (!widget.api.loggedIn) return;
    records = widget.wrongbook
        ? widget.api.request(
            '/wrongbook',
            query: {'onlyUnmastered': '$onlyPending'},
          )
        : widget.api.request(notes ? '/notes' : '/history');
  }

  void refresh() => setState(fetch);

  Future<void> toggle(Json row) async {
    try {
      await widget.api.request(
        '/wrongbook/${apiId(row.text('id'))}',
        method: 'PATCH',
        body: {'mastered': row['mastered'] != true},
      );
      if (mounted) refresh();
    } catch (error) {
      if (mounted) notice(context, error.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.api.loggedIn) {
      return EmptyState(
        '登录后查看网站和客户端的学习记录',
        icon: Icons.person_outline,
        action: widget.login,
        label: '登录',
      );
    }
    return Column(
      children: [
        Container(
          color: Colors.white,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
          child: Row(
            children: [
              if (!widget.wrongbook)
                SegmentedButton<bool>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: false, label: Text('观看历史')),
                    ButtonSegment(value: true, label: Text('我的笔记')),
                  ],
                  selected: {notes},
                  onSelectionChanged: (value) {
                    notes = value.first;
                    refresh();
                  },
                )
              else
                FilterChip(
                  label: const Text('仅看未掌握'),
                  selected: onlyPending,
                  onSelected: (value) {
                    onlyPending = value;
                    refresh();
                  },
                ),
              const Spacer(),
              IconButton(
                tooltip: '同步最新记录',
                onPressed: refresh,
                icon: const Icon(Icons.sync_rounded),
              ),
            ],
          ),
        ),
        Expanded(
          child: FutureBuilder<Json>(
            future: records,
            builder: (context, state) {
              if (state.connectionState == ConnectionState.waiting) {
                return const Center(child: CircularProgressIndicator());
              }
              if (state.hasError) {
                return EmptyState(state.error.toString(), action: refresh);
              }
              final rows = state.data?.rows('items') ?? [];
              if (rows.isEmpty) {
                return EmptyState(
                  widget.wrongbook
                      ? '暂时没有错题'
                      : notes
                      ? '还没有笔记'
                      : '还没有观看记录',
                );
              }
              return ListView.separated(
                padding: const EdgeInsets.all(14),
                itemCount: rows.length,
                separatorBuilder: (_, _) => const SizedBox(height: 10),
                itemBuilder: (context, i) {
                  final row = rows[i];
                  final at = row.number(
                    widget.wrongbook
                        ? 'videoTimeSec'
                        : notes
                        ? 'timestampSec'
                        : 'currentSec',
                  );
                  void open() => widget.onPlay(
                    row.text('courseId'),
                    episodeId: row.text('episodeId'),
                    at: at,
                  );
                  if (widget.wrongbook) {
                    return Card(
                      child: ExpansionTile(
                        leading: Icon(
                          row['mastered'] == true
                              ? Icons.task_alt
                              : Icons.bookmark_outline,
                          color: row['mastered'] == true ? Colors.green : coral,
                        ),
                        title: Text(
                          row.text('stem'),
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          '${row.text('episodeCode')} · ${row.text('module')}',
                        ),
                        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
                        childrenPadding: const EdgeInsets.all(16),
                        children: [
                          SelectableText(row.text('stem')),
                          for (final option in row.rows('options'))
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text(
                                '${option.text('key')}. ${option.text('text')}',
                              ),
                            ),
                          const SizedBox(height: 12),
                          Text(
                            '上次作答 ${row.text('wrongPick', '—')}    正确答案 ${row.text('correct')}',
                            style: const TextStyle(
                              fontWeight: FontWeight.bold,
                              color: ocean,
                            ),
                          ),
                          SelectableText(row.text('analysis')),
                          Wrap(
                            alignment: WrapAlignment.end,
                            children: [
                              TextButton.icon(
                                onPressed: open,
                                icon: const Icon(Icons.play_arrow),
                                label: Text('回看 ${clock(at)}'),
                              ),
                              TextButton(
                                onPressed: () => toggle(row),
                                child: Text(
                                  row['mastered'] == true ? '标为未掌握' : '标为已掌握',
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    );
                  }
                  return Card(
                    child: ListTile(
                      contentPadding: const EdgeInsets.symmetric(
                        vertical: 8,
                        horizontal: 14,
                      ),
                      leading: Icon(
                        notes
                            ? Icons.edit_note_rounded
                            : Icons.play_circle_outline,
                        color: ocean,
                      ),
                      title: Text(
                        row.text(notes ? 'content' : 'episodeTitle'),
                        maxLines: notes ? 5 : 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                      subtitle: Text(
                        '${row.text('episodeCode')} · ${row.text(notes ? 'episodeTitle' : 'courseTitle')} · ${clock(at)}',
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                      ),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: open,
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
}
