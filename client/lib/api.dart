import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';

class SiteError implements Exception {
  const SiteError(this.message);
  final String message;
  @override
  String toString() => message;
}

String apiId(String id) => Uri.encodeComponent(id);

String episodePath(String courseId, String episodeId) =>
    '/courses/${apiId(courseId)}/episodes/${apiId(episodeId)}';

Json _decode(Uint8List bytes) => jsonDecode(utf8.decode(bytes)) as Json;

class SiteApi extends ChangeNotifier {
  SiteApi(this.origin, {http.Client? client})
    : _client =
          client ??
          IOClient(
            HttpClient()
              ..connectionTimeout = const Duration(seconds: 10)
              ..idleTimeout = const Duration(seconds: 20)
              ..maxConnectionsPerHost = 5,
          );

  final Uri origin;
  final http.Client _client;
  static const _storage = FlutterSecureStorage();
  String get _sessionKey =>
      'kaogong.${base64Url.encode(utf8.encode(origin.origin))}';
  String? _token;
  Json? user;
  bool get loggedIn => _token != null && user != null;
  bool _closed = false;
  bool lowMemory = true;

  Uri link(String value) {
    final target = origin.resolve(value);
    if (value.isEmpty ||
        !['https', 'http'].contains(target.scheme) ||
        target.host.isEmpty ||
        target.userInfo.isNotEmpty) {
      throw const SiteError('链接无效，请返回课程重试');
    }
    return target;
  }

  Future<Json> request(
    String path, {
    String method = 'GET',
    Map<String, String>? query,
    Json? body,
  }) async {
    final uri = origin.replace(path: '/api$path', queryParameters: query);
    final token = _token;
    final message = http.Request(method, uri)
      ..followRedirects = false
      ..maxRedirects = 0;
    message.headers['Accept'] = 'application/json';
    if (token != null) message.headers['Authorization'] = 'Bearer $token';
    if (body != null) {
      message.headers['Content-Type'] = 'application/json; charset=utf-8';
      message.bodyBytes = utf8.encode(jsonEncode(body));
    }
    try {
      final response = await _client
          .send(message)
          .then(http.Response.fromStream)
          .timeout(const Duration(seconds: 32));
      if (_closed) throw const SiteError('请求已取消');
      if (response.statusCode == 401 &&
          token != null &&
          _token == token &&
          !path.startsWith('/auth/')) {
        await _clearSession();
      }
      final bytes = response.bodyBytes;
      final data = bytes.length > 96 * 1024
          ? await compute(_decode, bytes)
          : _decode(bytes);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw SiteError(data.text('error', '请求失败（${response.statusCode}）'));
      }
      return data;
    } on TimeoutException {
      throw const SiteError('连接超时，请检查网络后重试');
    } on http.ClientException {
      throw const SiteError('暂时无法连接公考智学站，请检查网络后重试');
    } on HandshakeException {
      throw const SiteError('安全连接失败，请检查网站证书');
    } on FormatException {
      throw const SiteError('暂时无法读取网站数据，请稍后重试');
    } on TypeError {
      throw const SiteError('网站接口版本不匹配，请更新网站或客户端');
    }
  }

  Future<List<CourseCard>> courses({
    String exam = 'all',
    String subject = '全部科目',
    String? keyword,
    String sort = 'hot',
    int page = 1,
  }) async {
    final query = <String, String>{
      'view': 'cards',
      'sort': sort,
      'page': '$page',
      'pageSize': '24',
    };
    if (exam != 'all') query['exam'] = exam;
    if (subject != '全部科目') query['subject'] = subject;
    if (keyword != null && keyword.trim().isNotEmpty) {
      query['q'] = keyword.trim();
    }
    final data = await request('/courses', query: query);
    return data.rows('items').map(CourseCard.fromJson).toList(growable: false);
  }

  Future<Json> loadEpisodeQuestions(String courseId, Episode episode) =>
      request('${episodePath(courseId, episode.id)}/questions');

  Future<Uri> transferEpisode(
    String courseId,
    String episodeId,
    String provider,
  ) async {
    final response = await request(
      '${episodePath(courseId, episodeId)}/handout-transfer',
      method: 'POST',
      body: {'provider': provider},
    );
    return link(response.text('transferUrl'));
  }

  Future<void> history({
    required String courseId,
    required String episodeId,
    required int current,
    required int duration,
    required String questionLabel,
  }) async {
    if (!loggedIn) return;
    await request(
      '/history',
      method: 'POST',
      body: {
        'courseId': courseId,
        'episodeId': episodeId,
        'currentSec': current,
        'durationSec': duration,
        'lastQuestionLabel': questionLabel,
      },
    );
  }

  Future<void> restore() async {
    try {
      lowMemory = await SharedPreferencesAsync().getBool('lowMemory') ?? true;
    } catch (_) {
      // Keep the low-memory default if the platform settings are unavailable.
    }
    try {
      final saved = await _storage.read(key: _sessionKey);
      if (saved == null) return;
      final session = jsonDecode(saved) as Json;
      if (session['origin'] != origin.origin || _closed) return;
      _token = session['token'] as String?;
      if (_token == null) return;
      user = (await request('/user/me')).object('user');
    } catch (_) {
      // A locked keyring or an offline launch must still allow guest browsing.
      _token = null;
    }
  }

  Future<void> setLowMemory(bool enabled) async {
    lowMemory = enabled;
    notifyListeners();
    await SharedPreferencesAsync().setBool('lowMemory', enabled);
  }

  Future<bool> authenticate({
    required bool register,
    required String username,
    required String password,
    required String captchaId,
    required String captchaCode,
  }) async {
    final result = await request(
      register ? '/auth/register' : '/auth/password-login',
      method: 'POST',
      body: {
        'username': username.trim(),
        'password': password,
        'captchaId': captchaId,
        'captchaCode': captchaCode.trim(),
      },
    );
    _token = result['token'] as String;
    user = result.object('user');
    notifyListeners();
    try {
      await _storage.write(
        key: _sessionKey,
        value: jsonEncode({'origin': origin.origin, 'token': _token}),
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _clearSession() async {
    _token = null;
    user = null;
    if (!_closed) notifyListeners();
    try {
      await _storage.delete(key: _sessionKey);
    } catch (_) {
      // Some Linux sessions have no unlocked Secret Service keyring.
    }
  }

  Future<void> logout() async {
    try {
      await request('/auth/logout', method: 'POST');
    } finally {
      await _clearSession();
    }
  }

  Future<void> track(
    String type,
    String courseId, {
    String? episodeId,
    String? provider,
  }) async {
    try {
      final body = <String, dynamic>{'type': type, 'courseId': courseId};
      if (episodeId != null) body['episodeId'] = episodeId;
      if (provider != null) body['provider'] = provider;
      await request('/analytics/event', method: 'POST', body: body);
    } on SiteError {
      // Telemetry never blocks playback or cloud transfers.
    }
  }

  @override
  void dispose() {
    _closed = true;
    _client.close();
    super.dispose();
  }
}

class QualityChoice {
  const QualityChoice({
    required this.id,
    required this.qualityValue,
    required this.label,
    required this.shortLabel,
    required this.format,
    required this.url,
  });

  final String id, label, shortLabel, format, url;
  final int qualityValue;
}

int qualityIdToInt(String id) => switch (id) {
  'M3U8_AUTO_1080' => 1080,
  'M3U8_AUTO_720' => 720,
  'M3U8_AUTO_480' => 480,
  _ => 360,
};

List<QualityChoice> streamQualities(Json stream) => [
  for (final row in stream.rows('availableQualities'))
    if (row.text('streamUrl').isNotEmpty)
      QualityChoice(
        id: row.text('id'),
        qualityValue: qualityIdToInt(row.text('id')),
        label: row.text('label', row.text('shortLabel', '原画')),
        shortLabel: row.text('shortLabel', row.text('label', '原画')),
        format: row.text('format', 'mp4'),
        url: row.text('streamUrl'),
      ),
];

({Uri uri, bool hls, String shortLabel}) resolvePlayback(
  SiteApi api,
  Json stream,
  int quality, {
  bool proxy = false,
}) {
  final options = streamQualities(stream);
  if (options.isNotEmpty) {
    QualityChoice? picked;
    for (final opt in options) {
      if (opt.qualityValue == quality) {
        picked = opt;
        break;
      }
    }
    picked ??= quality >= 720
        ? options.firstWhere(
            (o) => o.format == 'mp4',
            orElse: () => options.first,
          )
        : options.last;
    return (
      uri: api.link(picked.url),
      hls: picked.format == 'hls',
      shortLabel: picked.shortLabel,
    );
  }
  if (quality >= 720 &&
      stream.text('provider') == 'quark' &&
      stream.text('hdMp4StreamUrl').isNotEmpty) {
    return (
      uri: api.link(stream.text('hdMp4StreamUrl')),
      hls: false,
      shortLabel: '原画',
    );
  }
  final hls = stream.text('mode') == 'hls_m3u8';
  return (
    uri: playbackUri(api, stream, quality, proxy: proxy),
    hls: hls,
    shortLabel: '${quality}P',
  );
}

Uri playbackUri(SiteApi api, Json stream, int quality, {bool proxy = false}) {
  final hls = stream.text('mode') == 'hls_m3u8';
  final fallback = stream.text('fallbackProxyStreamUrl');
  final forceProxy = proxy || (hls && stream.text('provider') == 'quark');
  final uri = api.link(
    forceProxy && fallback.isNotEmpty ? fallback : stream.text('streamUrl'),
  );
  if (!hls || !uri.path.startsWith('/api/stream/hls/')) return uri;
  return uri.replace(
    queryParameters: {...uri.queryParameters, 'quality': '$quality'},
  );
}
