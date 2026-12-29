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

Uri siteOrigin(String value) {
  final raw = value.trim();
  final uri = Uri.tryParse(raw.contains('://') ? raw : 'https://$raw');
  if (uri == null ||
      !['https', 'http'].contains(uri.scheme) ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.host.contains('%') ||
      uri.port > 65535 ||
      uri.port == 0) {
    throw const SiteError('请填写完整的网站地址，含域名或 IP 和端口');
  }
  return Uri.parse(uri.origin);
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
      if (_closed) throw const SiteError('站点已切换');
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
      throw const SiteError('无法连接网站，请检查地址和网络');
    } on HandshakeException {
      throw const SiteError('安全连接失败，请检查网站证书');
    } on FormatException {
      throw const SiteError('站点返回的数据无法读取，请检查网站地址和版本');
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

  Future<void> verify() async {
    final overview = await request('/site/overview');
    if (overview['announcement'] == null || overview['stats'] == null) {
      throw const SiteError('该地址没有提供公考智学站服务');
    }
  }

  Future<void> restore() async {
    lowMemory = await SharedPreferencesAsync().getBool('lowMemory') ?? true;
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
