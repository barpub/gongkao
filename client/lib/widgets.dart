import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';

const ink = Color(0xff102f46);
const muted = Color(0xff536a7d);
const ocean = Color(0xff0077a8);
const coral = Color(0xffd54371);
const canvas = Color(0xfff4f7fa);
const line = Color(0xffe3eaf0);

typedef OpenLesson =
    Future<void> Function(String courseId, {String? episodeId, int? at});

class Brand extends StatelessWidget {
  const Brand({super.key, this.size = 44});
  final double size;
  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      color: ink,
      borderRadius: BorderRadius.circular(size * .27),
    ),
    child: Stack(
      alignment: Alignment.center,
      children: [
        Icon(Icons.menu_book_rounded, size: size * .69, color: Colors.white),
        Positioned(
          right: 1,
          bottom: 1,
          child: Icon(
            Icons.check_circle,
            color: const Color(0xfffb7299),
            size: size * .4,
          ),
        ),
      ],
    ),
  );
}

String clock(int sec) {
  final value = sec.abs();
  final hours = value ~/ 3600;
  final minutes = (value ~/ 60 % 60).toString().padLeft(2, '0');
  final seconds = (value % 60).toString().padLeft(2, '0');
  return hours > 0 ? '$hours:$minutes:$seconds' : '$minutes:$seconds';
}

void notice(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(content: Text(text), duration: const Duration(seconds: 3)),
    );
}

Future<void> openExternal(
  BuildContext context,
  SiteApi api,
  String url, [
  String code = '',
]) async {
  try {
    final uri = api.link(url);
    if (code.isNotEmpty) {
      await Clipboard.setData(ClipboardData(text: code));
      if (context.mounted) notice(context, '已复制提取码');
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      throw const SiteError('无法打开链接');
    }
  } catch (failure) {
    if (context.mounted) notice(context, '打开失败，请检查浏览器或网盘应用');
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState(
    this.text, {
    super.key,
    this.action,
    this.label = '重试',
    this.icon = Icons.inbox_outlined,
  });
  final String text, label;
  final VoidCallback? action;
  final IconData icon;
  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: ocean, size: 36),
          const SizedBox(height: 12),
          Text(
            text,
            textAlign: TextAlign.center,
            style: const TextStyle(color: muted, height: 1.6),
          ),
          if (action != null) ...[
            const SizedBox(height: 16),
            FilledButton(onPressed: action, child: Text(label)),
          ],
        ],
      ),
    ),
  );
}
