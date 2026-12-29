typedef Json = Map<String, dynamic>;

extension JsonFields on Json {
  String text(String name, [String fallback = '']) =>
      this[name] is String ? this[name] as String : fallback;
  int number(String name) => (this[name] as num?)?.toInt() ?? 0;
  List<Json> rows(String name) =>
      (this[name] as List? ?? const []).cast<Json>();
  Json object(String name) => this[name] as Json? ?? const {};
}

class EpisodeSummary {
  const EpisodeSummary({
    required this.id,
    required this.code,
    required this.title,
    required this.duration,
    required this.questions,
    this.handoutName = '',
  });
  final String id, code, title, handoutName;
  final int duration, questions;
  factory EpisodeSummary.fromJson(Json value) => EpisodeSummary(
    id: value.text('id'),
    code: value.text('code'),
    title: value.text('title'),
    duration: value.number('durationSec'),
    questions: value.number('questionCount'),
    handoutName: value.text('handoutFileName'),
  );
}

class CourseCard {
  const CourseCard({
    required this.id,
    required this.title,
    required this.teacher,
    required this.category,
    required this.subject,
    required this.module,
    required this.episodeCount,
    required this.questionCount,
    required this.updatedAt,
    required this.source,
    required this.firstEpisode,
  });
  final String id, title, teacher, category, subject, module, source;
  final int episodeCount, questionCount;
  final String updatedAt;
  final EpisodeSummary? firstEpisode;

  factory CourseCard.fromJson(Json value) => CourseCard(
    id: value.text('id'),
    title: value.text('title'),
    teacher: value.text('teacher'),
    category: value.text('examCategory'),
    subject: value.text('subjectLabel'),
    module: value.text('module'),
    episodeCount: value.number('episodeCount'),
    questionCount: value.number('questionCount'),
    updatedAt: value.text('updatedAt'),
    source: value.object('shareSource').text('provider'),
    firstEpisode: value['firstEpisode'] is Json
        ? EpisodeSummary.fromJson(value['firstEpisode'] as Json)
        : null,
  );
}

class Episode {
  Episode({
    required this.id,
    required this.code,
    required this.title,
    required this.subject,
    required this.duration,
    required this.questions,
    required this.materials,
    required this.files,
    required this.handoutName,
    required this.questionRef,
  });
  final String id, code, title, subject, handoutName;
  final int duration;
  final List<Json> questions, materials, files;
  final Json? questionRef;
  factory Episode.fromJson(Json value) => Episode(
    id: value.text('id'),
    code: value.text('code'),
    title: value.text('title'),
    subject: value.text('subject'),
    duration: value.number('durationSec'),
    questions: value.rows('questions'),
    materials: value.rows('materials'),
    files: value.rows('handoutFiles'),
    handoutName: value.text('handoutFileName'),
    questionRef: value['questionBankRef'] as Json?,
  );
}
