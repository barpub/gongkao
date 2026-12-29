import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'home.dart';
import 'library.dart';
import 'login.dart';
import 'models.dart';
import 'player.dart';
import 'records.dart';
import 'widgets.dart';

void main(List<String> arguments) {
  WidgetsFlutterBinding.ensureInitialized();
  PaintingBinding.instance.imageCache
    ..maximumSize = 60
    ..maximumSizeBytes = 12 * 1024 * 1024;
  final link = arguments.isEmpty ? null : Uri.tryParse(arguments.first);
  final site = link?.scheme == 'kaogong' && link?.host == 'connect'
      ? link?.queryParameters['origin']
      : null;
  runApp(KaogongApp(incomingSite: site));
}

class KaogongApp extends StatelessWidget {
  const KaogongApp({super.key, this.incomingSite});
  final String? incomingSite;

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
    home: SiteRoot(incomingSite: incomingSite),
  );
}

class SiteRoot extends StatefulWidget {
  const SiteRoot({super.key, this.incomingSite});
  final String? incomingSite;
  @override
  State<SiteRoot> createState() => _SiteRootState();
}

class _SiteRootState extends State<SiteRoot> {
  static const siteChannel = MethodChannel('kaogong/site');
  final address = TextEditingController();
  SiteApi? api;
  bool loading = true, editing = true;
  String? error;
  int attempt = 0;

  @override
  void initState() {
    super.initState();
    siteChannel.setMethodCallHandler((call) async {
      if (call.method == 'connect' && call.arguments is String && mounted) {
        final incoming = call.arguments as String;
        if (incoming != api?.origin.origin) editSite(incoming);
      }
    });
    discover();
  }

  Future<void> discover() async {
    const configured = String.fromEnvironment('KAOGONG_SITE');
    String? incoming = widget.incomingSite;
    var saved = configured;
    try {
      if (Platform.isAndroid) {
        incoming =
            await siteChannel.invokeMethod<String>('initialSite') ?? incoming;
      }
      saved = await SharedPreferencesAsync().getString('origin') ?? configured;
    } catch (_) {
      // Site entry remains usable even when the platform settings service is unavailable.
    }
    if (!mounted || attempt != 0) return;
    address.text = incoming ?? saved;
    if (saved.isNotEmpty && address.text == saved) {
      await connect();
    } else {
      setState(() => loading = false);
    }
  }

  void editSite(String value) {
    Navigator.of(context).popUntil((route) => route.isFirst);
    attempt++;
    address.text = value;
    setState(() {
      editing = true;
      loading = false;
      error = null;
    });
  }

  Future<void> connect() async {
    final currentAttempt = ++attempt;
    FocusScope.of(context).unfocus();
    setState(() {
      loading = true;
      error = null;
    });
    SiteApi? next;
    try {
      final origin = siteOrigin(address.text);
      next = SiteApi(origin);
      await next.verify();
      await next.restore();
      if (!mounted || currentAttempt != attempt) return;
      await SharedPreferencesAsync().setString('origin', origin.origin);
      if (!mounted || currentAttempt != attempt) return;
      final old = api;
      setState(() {
        api = next;
        editing = false;
      });
      old?.dispose();
    } catch (failure) {
      if (mounted && currentAttempt == attempt) {
        setState(() => error = failure.toString());
      }
    } finally {
      if (next != api) next?.dispose();
      if (mounted && currentAttempt == attempt) setState(() => loading = false);
    }
  }

  @override
  void dispose() {
    siteChannel.setMethodCallHandler(null);
    api?.dispose();
    address.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final connected = api;
    if (!editing && connected != null) {
      return StudyHome(
        key: ObjectKey(connected),
        api: connected,
        switchSite: () => editSite(connected.origin.origin),
      );
    }
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 446),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Align(
                        alignment: Alignment.centerLeft,
                        child: Brand(size: 58),
                      ),
                      const SizedBox(height: 22),
                      const Text(
                        '连接公考智学站',
                        style: TextStyle(
                          fontSize: 24,
                          color: ink,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        '粘贴网站公告中的地址，登录网站账号即可继续学习。',
                        style: TextStyle(height: 1.6, color: muted),
                      ),
                      const SizedBox(height: 24),
                      TextField(
                        controller: address,
                        enabled: !loading,
                        autocorrect: false,
                        keyboardType: TextInputType.url,
                        textInputAction: TextInputAction.go,
                        onSubmitted: (_) => connect(),
                        decoration: InputDecoration(
                          labelText: '网站地址',
                          prefixIcon: const Icon(Icons.language),
                          suffixIcon: IconButton(
                            tooltip: '粘贴地址',
                            icon: const Icon(Icons.content_paste_rounded),
                            onPressed: () async {
                              final data = await Clipboard.getData(
                                Clipboard.kTextPlain,
                              );
                              if (mounted && data?.text != null) {
                                address.text = data!.text!.trim();
                              }
                            },
                          ),
                        ),
                      ),
                      if (error != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Text(
                            error!,
                            style: const TextStyle(color: Colors.red),
                          ),
                        ),
                      const SizedBox(height: 18),
                      FilledButton(
                        onPressed: loading ? null : connect,
                        child: Text(loading ? '正在连接…' : '连接网站'),
                      ),
                      if (connected != null)
                        TextButton(
                          onPressed: loading
                              ? null
                              : () => setState(() => editing = false),
                          child: const Text('返回原站点'),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class StudyHome extends StatefulWidget {
  const StudyHome({super.key, required this.api, required this.switchSite});
  final SiteApi api;
  final VoidCallback switchSite;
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
        _ => _Account(api: api, switchSite: widget.switchSite),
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
            if (tab == 4)
              IconButton(
                tooltip: '切换站点',
                icon: const Icon(Icons.dns_outlined),
                onPressed: widget.switchSite,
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
  const _Account({required this.api, required this.switchSite});
  final SiteApi api;
  final VoidCallback switchSite;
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
              child: Column(
                children: [
                  SwitchListTile(
                    value: api.lowMemory,
                    onChanged: api.setLowMemory,
                    title: const Text('省内存播放'),
                    subtitle: const Text('优先 360P，使用 6 MB 视频缓冲。下次进入课程生效。'),
                  ),
                  const Divider(height: 1),
                  ListTile(
                    leading: const Icon(Icons.language),
                    title: const Text('当前网站'),
                    subtitle: Text(api.origin.origin),
                    onTap: switchSite,
                    trailing: const Icon(Icons.chevron_right),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
