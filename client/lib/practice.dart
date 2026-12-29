import 'dart:async';
import 'package:flutter/material.dart';
import 'api.dart';
import 'models.dart';
import 'widgets.dart';

int questionAt(List<Json> questions, int time) {
  final index = questions.lastIndexWhere((q) => q.number('startSec') <= time);
  return index < 0 ? 0 : index;
}

class PracticePanel extends StatefulWidget {
  const PracticePanel({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.time,
    required this.seek,
    required this.pause,
  });
  final SiteApi api;
  final String courseId;
  final Episode episode;
  final int Function() time;
  final ValueChanged<int> seek;
  final VoidCallback pause;
  @override
  State<PracticePanel> createState() => PracticePanelState();
}

class PracticePanelState extends State<PracticePanel>
    with AutomaticKeepAliveClientMixin, WidgetsBindingObserver {
  late List<Json> questions, materials;
  int selected = 0;
  bool sync = true, fetching = false, writing = false;
  String? error;
  int answerRequest = 0;
  final answers = <int, String>{};
  final drafts = <int, String>{};
  final revealed = <int>{};
  final scroll = ScrollController();
  Json? get current => questions.isEmpty ? null : questions[selected];
  int get questionId => current?.number('id') ?? 1;
  String get label => current == null
      ? widget.episode.title
      : '第$questionId题 · ${current!.text('module')}';
  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    questions = widget.episode.questions;
    materials = widget.episode.materials;
    selected = questionAt(questions, widget.time());
    final ref = widget.episode.questionRef;
    if (questions.isEmpty && ref != null && ref['storage'] != 'local') {
      loadBank();
    } else if (questions.isNotEmpty) {
      refreshAnswers();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    scroll.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && questions.isNotEmpty) {
      refreshAnswers();
    }
  }

  void follow(int time) {
    if (!sync || questions.isEmpty) return;
    final next = questionAt(questions, time);
    if (next != selected) {
      setState(() => selected = next);
      if (scroll.hasClients) scroll.jumpTo(0);
    }
  }

  void jump(int index) {
    setState(() => selected = index);
    widget.seek(questions[index].number('startSec'));
    if (scroll.hasClients) scroll.jumpTo(0);
  }

  Future<void> loadBank() async {
    setState(() {
      fetching = true;
      error = null;
    });
    try {
      final bank = await widget.api.loadEpisodeQuestions(
        widget.courseId,
        widget.episode,
      );
      if (!mounted) return;
      setState(() {
        questions = bank.rows('questions');
        if (bank.rows('materials').isNotEmpty) {
          materials = bank.rows('materials');
        }
        selected = questionAt(questions, widget.time());
      });
      await refreshAnswers();
    } catch (failure) {
      if (mounted) setState(() => error = failure.toString());
    } finally {
      if (mounted) setState(() => fetching = false);
    }
  }

  Future<void> refreshAnswers() async {
    if (!widget.api.loggedIn || writing) return;
    final ticket = ++answerRequest;
    try {
      final data = await widget.api.request(
        '/answers',
        query: {'courseId': widget.courseId, 'episodeId': widget.episode.id},
      );
      if (!mounted || ticket != answerRequest) return;
      setState(() {
        answers.clear();
        for (final item in data.rows('items')) {
          answers[item.number('questionId')] = item.text('answer');
        }
      });
    } catch (failure) {
      if (mounted) notice(context, '作答同步失败，请下拉重试');
    }
  }

  Future<void> save(Json q, String input) async {
    final value = input.trim();
    if (writing || value.isEmpty) return;
    final id = q.number('id');
    if (!widget.api.loggedIn) {
      setState(() => answers[id] = value);
      notice(context, '本次作答仅保留在本页，可在「我的」登录同步');
      return;
    }
    ++answerRequest;
    setState(() => writing = true);
    try {
      final result = await widget.api.request(
        '/answers',
        method: 'PUT',
        body: {
          'courseId': widget.courseId,
          'episodeId': widget.episode.id,
          'questionId': id,
          'stem': q.text('stem'),
          'answer': value,
        },
      );
      if (!mounted) return;
      setState(() {
        answers[id] = value;
        if (drafts[id]?.trim() == value) drafts.remove(id);
      });
      if (result['incorrect'] == true) {
        notice(context, '已同步到错题本');
      } else if (q.rows('options').isEmpty) {
        notice(context, '作答已同步');
      }
    } catch (failure) {
      if (mounted) notice(context, '保存失败，$failure');
    } finally {
      if (mounted) setState(() => writing = false);
    }
  }

  void showMaterials() {
    widget.pause();
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (context) => FractionallySizedBox(
        heightFactor: .8,
        child: ListView.builder(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 32),
          itemCount: materials.length,
          itemBuilder: (context, index) {
            final page = materials[index];
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  page.text('fullTitle', page.text('title')),
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                for (final text in page['paragraphs'] as List? ?? const [])
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    child: SelectableText(
                      text.toString(),
                      style: const TextStyle(height: 1.75, fontSize: 16),
                    ),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget option(Json q, Json item, String? answer) {
    final key = item.text('key');
    final right = answer != null && key == q.text('correct');
    final wrong = answer == key && key != q.text('correct');
    final tint = right
        ? const Color(0xff16724b)
        : wrong
        ? const Color(0xffbd2649)
        : ink;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Material(
        color: right
            ? const Color(0xffebf8ee)
            : wrong
            ? const Color(0xffffeff3)
            : canvas,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          onTap: writing ? null : () => save(q, key),
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.all(13),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  key,
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 16,
                    color: tint,
                  ),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Text(
                    item.text('text'),
                    style: TextStyle(fontSize: 15, height: 1.5, color: tint),
                  ),
                ),
                if (right || wrong)
                  Icon(
                    right ? Icons.check_circle : Icons.cancel_outlined,
                    color: tint,
                    size: 20,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    if (fetching) return const Center(child: CircularProgressIndicator());
    if (error != null) return EmptyState(error!, action: loadBank);
    final q = current;
    if (q == null) {
      return ListView(
        padding: const EdgeInsets.all(18),
        children: [
          const Text(
            '随堂作答',
            style: TextStyle(
              fontWeight: FontWeight.bold,
              color: ink,
              fontSize: 18,
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            '本集暂未绑定题目。可以对照讲义练习，作答会按视频时间保存到笔记。',
            style: TextStyle(height: 1.6, color: muted),
          ),
          const SizedBox(height: 16),
          NoteComposer(
            api: widget.api,
            courseId: widget.courseId,
            episode: widget.episode,
            time: widget.time,
            questionId: () => 1,
            asAnswer: true,
            pause: widget.pause,
          ),
        ],
      );
    }
    final id = q.number('id');
    final answer = answers[id];
    final options = q.rows('options');
    final written = options.isEmpty;
    final hasAnswer = answer != null;
    final explanation = [
      ...((q['keyPoints'] as List?) ?? []).map((point) => point.toString()),
      if (q.text('analysis').isNotEmpty) q.text('analysis'),
    ];
    return RefreshIndicator(
      onRefresh: refreshAnswers,
      child: ListView(
        controller: scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '第${selected + 1} / ${questions.length} 题',
                  style: const TextStyle(
                    fontWeight: FontWeight.bold,
                    color: ocean,
                  ),
                ),
              ),
              const Text('跟随视频', style: TextStyle(fontSize: 12, color: muted)),
              Switch(
                value: sync,
                onChanged: (value) {
                  setState(() => sync = value);
                  if (value) follow(widget.time());
                },
              ),
            ],
          ),
          SizedBox(
            height: 42,
            child: ListView.separated(
              key: ValueKey(questions.length),
              scrollDirection: Axis.horizontal,
              itemCount: questions.length,
              separatorBuilder: (_, _) => const SizedBox(width: 6),
              itemBuilder: (context, index) {
                final item = questions[index];
                final saved = answers[item.number('id')];
                final color = saved == null
                    ? muted
                    : item.rows('options').isEmpty
                    ? ocean
                    : saved == item.text('correct')
                    ? Colors.green
                    : coral;
                return OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(42, 42),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                    backgroundColor: index == selected ? ocean : Colors.white,
                    foregroundColor: index == selected ? Colors.white : color,
                    side: BorderSide(color: index == selected ? ocean : line),
                  ),
                  onPressed: () => jump(index),
                  child: Text('${index + 1}'),
                );
              },
            ),
          ),
          const SizedBox(height: 16),
          Text(
            q.text('module'),
            style: const TextStyle(color: muted, fontSize: 12),
          ),
          const SizedBox(height: 6),
          SelectableText(
            q.text('stem'),
            style: const TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              height: 1.65,
              color: ink,
            ),
          ),
          if (q.text('requirement').isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Text(
                q.text('requirement'),
                style: const TextStyle(color: muted, height: 1.6),
              ),
            ),
          if (materials.isNotEmpty)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: showMaterials,
                icon: const Icon(Icons.article_outlined),
                label: Text('给定材料 · ${materials.length} 篇'),
              ),
            ),
          if (!written)
            for (final item in options) option(q, item, answer),
          if (written) ...[
            const SizedBox(height: 12),
            TextFormField(
              key: ValueKey((id, answer)),
              initialValue: drafts[id] ?? answer ?? '',
              minLines: 4,
              maxLines: 10,
              maxLength: 20000,
              decoration: const InputDecoration(
                labelText: '我的作答',
                alignLabelWithHint: true,
              ),
              onTap: () {
                widget.pause();
                setState(() => sync = false);
              },
              onChanged: (value) => drafts[id] = value,
            ),
            Row(
              children: [
                if (explanation.isNotEmpty)
                  TextButton(
                    onPressed: () => setState(() => revealed.add(id)),
                    child: const Text('参考采分点'),
                  ),
                const Spacer(),
                FilledButton(
                  onPressed: writing
                      ? null
                      : () {
                          FocusScope.of(context).unfocus();
                          save(q, drafts[id] ?? answer ?? '');
                        },
                  child: Text(widget.api.loggedIn ? '保存并同步' : '提交作答'),
                ),
              ],
            ),
          ],
          if (writing) const LinearProgressIndicator(),
          if (hasAnswer || revealed.contains(id))
            Padding(
              padding: const EdgeInsets.only(top: 16),
              child: Container(
                decoration: BoxDecoration(
                  color: canvas,
                  borderRadius: BorderRadius.circular(12),
                ),
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      written
                          ? '参考思路'
                          : answer == q['correct']
                          ? '回答正确 · $answer'
                          : '正确答案 ${q.text('correct')}，你选择了 $answer',
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        color: ocean,
                      ),
                    ),
                    for (final part in explanation)
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: SelectableText(
                          part,
                          style: const TextStyle(height: 1.6),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          if (q.rows('anchors').isNotEmpty)
            Wrap(
              spacing: 8,
              children: [
                for (final anchor in q.rows('anchors'))
                  TextButton.icon(
                    onPressed: () => widget.seek(anchor.number('timeSec')),
                    icon: const Icon(Icons.play_arrow, size: 16),
                    label: Text(
                      '${anchor.text('label')} · ${clock(anchor.number('timeSec'))}',
                    ),
                  ),
              ],
            ),
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              OutlinedButton(
                onPressed: selected == 0 ? null : () => jump(selected - 1),
                child: const Text('上一题'),
              ),
              FilledButton.tonal(
                onPressed: selected == questions.length - 1
                    ? null
                    : () => jump(selected + 1),
                child: const Text('下一题'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class Handouts extends StatelessWidget {
  const Handouts({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.provider,
  });
  final SiteApi api;
  final String courseId, provider;
  final Episode episode;
  Future<void> transfer(BuildContext context) async {
    try {
      final uri = await api.transferEpisode(courseId, episode.id, provider);
      if (context.mounted) await openExternal(context, api, uri.toString());
    } catch (error) {
      if (context.mounted) notice(context, error.toString());
    }
  }

  @override
  Widget build(BuildContext context) => ListView.builder(
    padding: const EdgeInsets.all(16),
    itemCount: episode.files.length + 1,
    itemBuilder: (context, i) {
      if (i == 0) {
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              episode.handoutName,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: () => transfer(context),
              icon: const Icon(Icons.cloud_download_outlined),
              label: const Text('转存本集讲义'),
            ),
            const SizedBox(height: 8),
          ],
        );
      }
      final file = episode.files[i - 1];
      return ListTile(
        title: Text(file.text('name')),
        subtitle: Text(file.text('matchReason')),
        trailing: const Icon(Icons.open_in_new, size: 18),
        onTap: () {
          if (file.text('transferUrl').isEmpty) {
            transfer(context);
            return;
          }
          unawaited(
            api.track(
              'handout_transfer',
              courseId,
              episodeId: episode.id,
              provider: provider,
            ),
          );
          openExternal(context, api, file.text('transferUrl'));
        },
      );
    },
  );
}

class LessonNotes extends StatefulWidget {
  const LessonNotes({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.time,
    required this.questionId,
    required this.seek,
  });
  final SiteApi api;
  final String courseId;
  final Episode episode;
  final int Function() time, questionId;
  final ValueChanged<int> seek;
  @override
  State<LessonNotes> createState() => _LessonNotesState();
}

class _LessonNotesState extends State<LessonNotes>
    with AutomaticKeepAliveClientMixin {
  Future<Json>? notes;
  @override
  bool get wantKeepAlive => true;
  @override
  void initState() {
    super.initState();
    refresh();
  }

  void refresh() {
    if (widget.api.loggedIn) {
      setState(
        () => notes = widget.api.request(
          '/notes',
          query: {'courseId': widget.courseId, 'episodeId': widget.episode.id},
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        NoteComposer(
          api: widget.api,
          courseId: widget.courseId,
          episode: widget.episode,
          time: widget.time,
          questionId: widget.questionId,
          onSaved: refresh,
        ),
        if (widget.api.loggedIn) ...[
          Row(
            children: [
              const Expanded(
                child: Text(
                  '本集笔记',
                  style: TextStyle(fontWeight: FontWeight.bold),
                ),
              ),
              IconButton(
                tooltip: '同步网站笔记',
                onPressed: refresh,
                icon: const Icon(Icons.sync),
              ),
            ],
          ),
          FutureBuilder<Json>(
            future: notes,
            builder: (context, state) {
              if (state.hasError) return Text(state.error.toString());
              if (!state.hasData) return const LinearProgressIndicator();
              final items = state.requireData.rows('items');
              return Column(
                children: [
                  for (final note in items)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(note.text('content')),
                      subtitle: Text(
                        '${clock(note.number('timestampSec'))} · ${note.text('tag')}',
                      ),
                      trailing: const Icon(Icons.play_circle_outline),
                      onTap: () => widget.seek(note.number('timestampSec')),
                    ),
                ],
              );
            },
          ),
        ],
      ],
    );
  }
}

class NoteComposer extends StatefulWidget {
  const NoteComposer({
    super.key,
    required this.api,
    required this.courseId,
    required this.episode,
    required this.time,
    required this.questionId,
    this.asAnswer = false,
    this.onSaved,
    this.pause,
  });
  final SiteApi api;
  final String courseId;
  final Episode episode;
  final bool asAnswer;
  final int Function() time, questionId;
  final VoidCallback? onSaved, pause;
  @override
  State<NoteComposer> createState() => _NoteComposerState();
}

class _NoteComposerState extends State<NoteComposer> {
  final text = TextEditingController();
  bool saving = false;
  @override
  void dispose() {
    text.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    final value = text.text.trim();
    if (value.isEmpty || saving) return;
    if (!widget.api.loggedIn) {
      notice(context, '请先在「我的」登录网站账号');
      return;
    }
    setState(() => saving = true);
    try {
      await widget.api.request(
        '/notes',
        method: 'POST',
        body: {
          'courseId': widget.courseId,
          'episodeId': widget.episode.id,
          'timestampSec': widget.time(),
          'questionId': widget.questionId(),
          'tag': widget.asAnswer ? '答题思路' : '个人讲解',
          'content': value,
        },
      );
      if (!mounted) return;
      if (text.text.trim() == value) text.clear();
      widget.onSaved?.call();
      notice(context, '已保存到网站笔记');
    } catch (error) {
      if (mounted) notice(context, error.toString());
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextField(
        controller: text,
        minLines: 4,
        maxLines: 10,
        maxLength: 20000,
        onTap: widget.pause,
        decoration: InputDecoration(
          labelText: widget.asAnswer ? '我的作答' : '记录本集要点',
          alignLabelWithHint: true,
        ),
      ),
      FilledButton.icon(
        onPressed: saving ? null : submit,
        icon: const Icon(Icons.save_outlined),
        label: Text(widget.asAnswer ? '存为答题笔记' : '保存笔记'),
      ),
    ],
  );
}
