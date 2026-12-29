import 'dart:async';
import 'dart:ffi' as ffi;
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:pub_semver/pub_semver.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'models.dart';

class AppUpdate {
  const AppUpdate({
    required this.platform,
    required this.version,
    required this.buildNumber,
    required this.size,
    required this.sha256,
    required this.url,
  });

  final String platform, version, sha256, url;
  final int buildNumber, size;
}

class UpdateService {
  static const _channel = MethodChannel('kaogong/update');

  static Future<AppUpdate?> check(SiteApi api) async {
    final info = await PackageInfo.fromPlatform();
    final platform = _platform();
    if (platform == null) return null;
    final overview = await api.request('/site/overview');
    Json? row;
    for (final item in overview.rows('downloads')) {
      if (item.text('platform') == platform &&
          item.text('version').isNotEmpty &&
          item.number('buildNumber') > 0 &&
          item.text('sha256').length == 64) {
        row = item;
        break;
      }
    }
    if (row == null) return null;
    final currentBuild = int.tryParse(info.buildNumber) ?? 0;
    final candidateVersion = Version.parse(row.text('version'));
    final currentVersion = Version.parse(info.version);
    if (row.number('buildNumber') <= currentBuild &&
        candidateVersion <= currentVersion) {
      return null;
    }
    return AppUpdate(
      platform: platform,
      version: row.text('version'),
      buildNumber: row.number('buildNumber'),
      size: row.number('size'),
      sha256: row.text('sha256'),
      url: api.link(row.text('url')).toString(),
    );
  }

  static String? _platform() {
    if (Platform.isLinux) return 'linux-x64';
    if (!Platform.isAndroid) return null;
    return ffi.Abi.current() == ffi.Abi.androidArm64
        ? 'android-arm64'
        : 'android-arm';
  }

  static Future<void> install(AppUpdate update) async {
    final directory = await getTemporaryDirectory();
    final extension = Platform.isAndroid ? 'apk' : 'deb';
    final file = File(
      '${directory.path}/kaogong-${update.version}-${update.buildNumber}.$extension',
    );
    final client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 15);
    try {
      final request = await client.getUrl(Uri.parse(update.url));
      request.followRedirects = false;
      final response = await request.close().timeout(
        const Duration(minutes: 2),
      );
      if (response.statusCode != HttpStatus.ok) {
        throw const SiteError('下载新版本失败，请稍后重试');
      }
      final output = file.openWrite();
      try {
        await for (final chunk in response) {
          output.add(chunk);
        }
      } finally {
        await output.close();
      }
      if (sha256.convert(await file.readAsBytes()).toString() !=
          update.sha256) {
        await file.delete().catchError((_) => file);
        throw const SiteError('新版本校验失败，安装已取消');
      }
      if (Platform.isAndroid) {
        await _channel.invokeMethod<void>('installApk', {'path': file.path});
        return;
      }
      if (Platform.isLinux &&
          await launchUrl(
            Uri.file(file.path),
            mode: LaunchMode.externalApplication,
          )) {
        return;
      }
      throw const SiteError('当前系统没有可用的安装器');
    } on SiteError {
      rethrow;
    } on TimeoutException {
      throw const SiteError('下载新版本超时，请稍后重试');
    } on SocketException {
      throw const SiteError('无法下载新版本，请检查网络');
    } finally {
      client.close(force: true);
    }
  }
}
