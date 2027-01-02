import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'api.dart';
import 'home.dart';
import 'library.dart';
import 'login.dart';
import 'models.dart';
import 'player.dart';
import 'records.dart';
import 'update.dart';
import 'widgets.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache
    ..maximumSize = 60
    ..maximumSizeBytes = 12 * 1024 * 1024;
  runApp(const KaogongApp());
}

class KaogongApp extends StatefulWidget {
  const KaogongApp({super.key});

  @override
  State<KaogongApp> createState() => _KaogongAppState();
}

class _KaogongAppState extends State<KaogongApp> {
  static const site = String.fromEnvironment(
    'KAOGONG_SITE',
    defaultValue: 'https://gongkao.tangarcin.com',
  );
  final api = SiteApi(Uri.parse(site));
  late final Future<void> session = api.restore();

  @override
  void dispose() {
    api.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: '公考智学站',
    debugShowCheckedModeBanner: false,
    locale: const Locale('zh', 'CN'),
    supportedLocales: const [Locale('zh', 'CN')],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    theme: ThemeData(
      colorScheme: ColorScheme.fromSeed(
        seedColor: ocean,
        primary: ocean,
        secondary: coral,
        surface: Colors.white,
      ),
      useMaterial3: true,
      scaffoldBackgroundColor: canvas,
      appBarTheme: const AppBarTheme(
        backgroundColor: Colors.white,
        foregroundColor: ink,
        scrolledUnderElevation: 0,
      ),
      navigationBarTheme: const NavigationBarThemeData(
        height: 66,
        backgroundColor: Colors.white,
        indicatorColor: Color(0xffd9f1fc),
      ),
      navigationRailTheme: const NavigationRailThemeData(
        backgroundColor: Colors.white,
        indicatorColor: Color(0xffd9f1fc),
      ),
      cardTheme: CardThemeData(
        elevation: 0,
        margin: EdgeInsets.zero,
        color: Colors.white,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
          side: const BorderSide(color: line),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: canvas,
        isDense: true,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide.none,
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: const BorderSide(color: ocean),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          minimumSize: const Size(70, 44),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
        ),
      ),
    ),
    home: FutureBuilder<void>(
      future: session,
      builder: (context, state) {
        if (state.connectionState == ConnectionState.done) {
          return StudyHome(api: api);
        }
        return const Scaffold(body: Center(child: CircularProgressIndicator()));
      },
    ),
  );
}

class StudyHome extends StatefulWidget {
  const StudyHome({super.key, required this.api});
  final SiteApi api;
  @override
  State<StudyHome> createState() => _StudyHomeState();
}

class _StudyHomeState extends State<StudyHome> {
  static const pages = [
    ('课程', Icons.video_library_outlined),
    ('资料', Icons.folder_open_rounded),
    ('学习记录', Icons.history_rounded),
    ('错题本', Icons.bookmark_outline_rounded),
    ('我的', Icons.person_outline_rounded),
  ];
  int tab = 0;
  int refresh = 0;
  AppUpdate? update;
  bool checkingUpdate = false;
  bool installingUpdate = false;
  bool updatePromptShown = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => checkUpdate());
  }

  Future<void> checkUpdate({bool manual = false}) async {
    if (checkingUpdate) return;
    setState(() => checkingUpdate = true);
    try {
      final next = await UpdateService.check(widget.api);
      if (!mounted) return;
      setState(() => update = next);
      if (next != null && (manual || !updatePromptShown)) {
        updatePromptShown = true;
        await showUpdateDialog(next);
      } else if (manual) {
        notice(context, '当前已经是最新版本');
      }
    } on SiteError catch (error) {
      if (manual && mounted) notice(context, error.message);
    } catch (_) {
      if (manual && mounted) notice(context, '版本检查暂时不可用');
    } finally {
      if (mounted) setState(() => checkingUpdate = false);
    }
  }

  String _formatSize(int bytes) {
    if (bytes >= 1024 * 1024) {
      return '${(bytes / 1024 / 1024).toStringAsFixed(1)} MB';
    }
    if (bytes >= 1024) {
      return '${(bytes / 1024).toStringAsFixed(0)} KB';
    }
    return '$bytes B';
  }

  String _formatSpeed(double bytesPerSec) {
    if (bytesPerSec >= 1024 * 1024) {
      return '${(bytesPerSec / 1024 / 1024).toStringAsFixed(1)} MB/s';
    }
    if (bytesPerSec >= 1024) {
      return '${(bytesPerSec / 1024).toStringAsFixed(0)} KB/s';
    }
    return '';
  }

  Future<void> showUpdateDialog(AppUpdate next) async {
    if (!mounted) return;
    UpdateProgress? progress;
    var cancelled = false;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) {
          final pct = progress?.percent ?? 0;
          final speedText = progress == null
              ? ''
              : _formatSpeed(progress!.bytesPerSecond);
          return PopScope(
            canPop: !installingUpdate,
            child: AlertDialog(
              title: const Text('发现新版本'),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '公考智学站 ${next.version} 已发布，下载大小约 ${_formatSize(next.size)}。',
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    '支持全屏分栏刷题、夸克高清原画切换与下载进度显示。',
                    style: TextStyle(color: muted, fontSize: 13),
                  ),
                  if (installingUpdate) ...[
                    const SizedBox(height: 16),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(6),
                      child: LinearProgressIndicator(
                        minHeight: 8,
                        value: progress == null || progress!.verifying
                            ? null
                            : progress!.fraction,
                        backgroundColor: const Color(0xffe6eef3),
                        color: ocean,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            progress == null
                                ? '正在连接下载服务器…'
                                : progress!.verifying
                                ? '下载完成，正在校验安装包完整性…'
                                : progress!.receivedBytes <= 0
                                ? '正在连接下载服务器…'
                                : [
                                    '${_formatSize(progress!.receivedBytes)} / ${_formatSize(progress!.totalBytes)}',
                                    if (speedText.isNotEmpty) speedText,
                                  ].join(' · '),
                            style: const TextStyle(color: ocean, fontSize: 12),
                          ),
                        ),
                        if (progress != null && !progress!.verifying)
                          Text(
                            '$pct%',
                            style: const TextStyle(
                              color: ink,
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                      ],
                    ),
                  ],
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () {
                    if (installingUpdate) {
                      cancelled = true;
                    } else {
                      Navigator.pop(dialogContext);
                    }
                  },
                  child: Text(installingUpdate ? '取消下载' : '稍后更新'),
                ),
                FilledButton(
                  onPressed: installingUpdate
                      ? null
                      : () async {
                          cancelled = false;
                          progress = UpdateProgress(
                            receivedBytes: 0,
                            totalBytes: next.size,
                            bytesPerSecond: 0,
                          );
                          setState(() => installingUpdate = true);
                          setDialogState(() {});
                          try {
                            await UpdateService.install(
                              next,
                              isCancelled: () => cancelled,
                              onProgress: (p) {
                                progress = p;
                                if (dialogContext.mounted) setDialogState(() {});
                              },
                            );
                            if (mounted) {
                              notice(
                                context,
                                Platform.isAndroid ? '安装确认窗口已打开' : '系统安装器已打开',
                              );
                            }
                            if (dialogContext.mounted) {
                              Navigator.pop(dialogContext);
                            }
                          } on UpdateCancelled {
                            if (mounted) notice(context, '已取消更新下载');
                            if (dialogContext.mounted) {
                              Navigator.pop(dialogContext);
                            }
                          } on SiteError catch (error) {
                            if (mounted) notice(context, error.message);
                          } finally {
                            progress = null;
                            if (mounted) {
                              setState(() => installingUpdate = false);
                            }
                            if (dialogContext.mounted) setDialogState(() {});
                          }
                        },
                  child: Text(
                    !installingUpdate
                        ? '立即更新'
                        : progress?.verifying == true
                        ? '校验中…'
                        : '下载中 $pct%',
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  Future<void> openLesson(String id, {String? episodeId, int? at}) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (context) => CoursePlayer(
          api: widget.api,
          courseId: id,
          initialEpisode: episodeId,
          resumeAt: at,
        ),
      ),
    );
    if (mounted) setState(() => refresh++);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.api,
    builder: (context, _) {
      final wide = MediaQuery.sizeOf(context).width >= 800;
      final api = widget.api;
      final screen = switch (tab) {
        0 => CourseBrowser(api: api, onPlay: openLesson, refresh: refresh),
        1 => ResourceLibrary(api: api, onPlay: openLesson),
        2 || 3 => StudyRecords(
          key: ValueKey((tab, api.user?.text('id'))),
          api: api,
          wrongbook: tab == 3,
          onPlay: openLesson,
          login: () => setState(() => tab = 4),
          refresh: refresh,
        ),
        _ => _Account(
          api: api,
          update: update,
          checkingUpdate: checkingUpdate,
          onCheckUpdate: () => checkUpdate(manual: true),
        ),
      };
      return Scaffold(
        appBar: AppBar(
          titleSpacing: 16,
          title: Row(
            children: [
              const Brand(size: 32),
              const SizedBox(width: 10),
              Text(
                tab == 0 ? '公考智学站' : pages[tab].$1,
                style: const TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 19,
                ),
              ),
            ],
          ),
          actions: [
            if (api.loggedIn && tab != 4)
              TextButton.icon(
                onPressed: () => setState(() => tab = 4),
                icon: const Icon(Icons.account_circle_outlined),
                label: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 94),
                  child: Text(
                    api.user!.text('nickname', '我的'),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            if (!api.loggedIn && tab != 4)
              TextButton.icon(
                onPressed: () => setState(() => tab = 4),
                icon: const Icon(Icons.login),
                label: const Text('登录'),
              ),
            const SizedBox(width: 8),
          ],
        ),
        body: SafeArea(
          top: false,
          child: Row(
            children: [
              if (wide)
                NavigationRail(
                  selectedIndex: tab,
                  onDestinationSelected: (index) => setState(() => tab = index),
                  labelType: NavigationRailLabelType.all,
                  scrollable: true,
                  destinations: [
                    for (var i = 0; i < pages.length; i++)
                      NavigationRailDestination(
                        icon: i == 4 && update != null
                            ? Badge(child: Icon(pages[i].$2))
                            : Icon(pages[i].$2),
                        label: Text(pages[i].$1),
                      ),
                  ],
                ),
              Expanded(child: screen),
            ],
          ),
        ),
        bottomNavigationBar: wide || MediaQuery.viewInsetsOf(context).bottom > 0
            ? null
            : NavigationBar(
                selectedIndex: tab,
                onDestinationSelected: (index) => setState(() => tab = index),
                destinations: [
                  for (var i = 0; i < pages.length; i++)
                    NavigationDestination(
                      icon: i == 4 && update != null
                          ? Badge(child: Icon(pages[i].$2))
                          : Icon(pages[i].$2),
                      label: pages[i].$1,
                    ),
                ],
              ),
      );
    },
  );
}

class _Account extends StatelessWidget {
  const _Account({
    required this.api,
    required this.update,
    required this.checkingUpdate,
    required this.onCheckUpdate,
  });
  final SiteApi api;
  final AppUpdate? update;
  final bool checkingUpdate;
  final VoidCallback onCheckUpdate;
  @override
  Widget build(BuildContext context) => SingleChildScrollView(
    padding: const EdgeInsets.all(16),
    child: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 540),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (api.loggedIn)
              Card(
                child: ListTile(
                  contentPadding: const EdgeInsets.all(18),
                  leading: const CircleAvatar(
                    child: Icon(Icons.person_outline),
                  ),
                  title: Text(
                    api.user!.text('nickname', '学员'),
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                  subtitle: Text(api.user!.text('examGoal')),
                  trailing: TextButton(
                    onPressed: () async {
                      try {
                        await api.logout();
                      } catch (error) {
                        if (context.mounted) notice(context, error.toString());
                      }
                    },
                    child: const Text('退出'),
                  ),
                ),
              )
            else
              SiteLogin(api: api),
            const SizedBox(height: 16),
            Card(
              child: SwitchListTile(
                value: api.lowMemory,
                onChanged: api.setLowMemory,
                title: const Text('省内存播放'),
                subtitle: const Text('优先 360P，使用 6 MB 视频缓冲。下次进入课程生效。'),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: ListTile(
                leading: const Icon(Icons.system_update_alt_rounded),
                title: const Text('检查新版本'),
                subtitle: Text(
                  update == null ? '启动时自动检查客户端更新' : '发现新版本 ${update!.version}',
                ),
                trailing: checkingUpdate
                    ? const SizedBox(
                        width: 22,
                        height: 22,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.chevron_right),
                onTap: checkingUpdate ? null : onCheckUpdate,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
