import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

import 'api.dart';
import 'home.dart';
import 'library.dart';
import 'login.dart';
import 'models.dart';
import 'player.dart';
import 'records.dart';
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
        _ => _Account(api: api),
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
                    for (final page in pages)
                      NavigationRailDestination(
                        icon: Icon(page.$2),
                        label: Text(page.$1),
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
                  for (final page in pages)
                    NavigationDestination(icon: Icon(page.$2), label: page.$1),
                ],
              ),
      );
    },
  );
}

class _Account extends StatelessWidget {
  const _Account({required this.api});
  final SiteApi api;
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
          ],
        ),
      ),
    ),
  );
}
