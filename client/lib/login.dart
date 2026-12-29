import 'dart:convert';

import 'package:flutter/material.dart';

import 'api.dart';
import 'models.dart';

class SiteLogin extends StatefulWidget {
  const SiteLogin({super.key, required this.api});
  final SiteApi api;
  @override
  State<SiteLogin> createState() => _SiteLoginState();
}

class _SiteLoginState extends State<SiteLogin> {
  final username = TextEditingController();
  final password = TextEditingController();
  final captcha = TextEditingController();
  Json? captchaData;
  bool register = false, busy = false, hide = true;
  String? error;

  @override
  void initState() {
    super.initState();
    refresh();
  }

  @override
  void dispose() {
    username.dispose();
    password.dispose();
    captcha.dispose();
    super.dispose();
  }

  int _captchaRequest = 0;

  Future<void> refresh({bool clearError = true}) async {
    final ticket = ++_captchaRequest;
    captcha.clear();
    try {
      final next = await widget.api.request(
        '/auth/captcha',
        query: const {'format': 'png'},
      );
      if (mounted && ticket == _captchaRequest) {
        setState(() {
          captchaData = next;
          if (clearError) error = null;
        });
      }
    } on SiteError catch (failure) {
      if (mounted && ticket == _captchaRequest) {
        setState(() => error = failure.message);
      }
    }
  }

  Future<void> submit() async {
    if (busy) return;
    FocusScope.of(context).unfocus();
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final saved = await widget.api.authenticate(
        register: register,
        username: username.text,
        password: password.text,
        captchaId: captchaData?.text('captchaId') ?? '',
        captchaCode: captcha.text,
      );
      if (!mounted) return;
      if (!saved) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('登录成功。系统凭据存储暂时不可用，重启后需要重新登录。')),
        );
      }
    } on SiteError catch (failure) {
      if (!mounted) return;
      setState(() => error = failure.message);
      await refresh(clearError: false);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Center(
    child: ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 420),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Icon(
                Icons.menu_book_rounded,
                size: 34,
                color: Color(0xff0077a8),
              ),
              const SizedBox(height: 14),
              Text(
                register ? '创建网站账号' : '登录同一网站账号',
                textAlign: TextAlign.center,
                style: Theme.of(
                  context,
                ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 8),
              const Text('同步课程进度、作答、笔记和错题', textAlign: TextAlign.center),
              const SizedBox(height: 20),
              TextField(
                controller: username,
                keyboardType: TextInputType.text,
                textInputAction: TextInputAction.next,
                autofillHints: const [AutofillHints.username],
                decoration: InputDecoration(
                  labelText: register ? '用户名（3～32 位）' : '网站账号',
                  prefixIcon: const Icon(Icons.person_outline),
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: password,
                obscureText: hide,
                textInputAction: TextInputAction.next,
                autofillHints: [
                  register ? AutofillHints.newPassword : AutofillHints.password,
                ],
                decoration: InputDecoration(
                  labelText: register ? '设置密码（至少 6 位）' : '网站密码',
                  prefixIcon: const Icon(Icons.lock_outline),
                  suffixIcon: IconButton(
                    onPressed: () => setState(() => hide = !hide),
                    icon: Icon(
                      hide
                          ? Icons.visibility_outlined
                          : Icons.visibility_off_outlined,
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              if (captchaData?['pngDataUrl'] is String)
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: captcha,
                        textCapitalization: TextCapitalization.characters,
                        textInputAction: TextInputAction.done,
                        onSubmitted: (_) => submit(),
                        decoration: const InputDecoration(labelText: '验证码'),
                      ),
                    ),
                    const SizedBox(width: 12),
                    GestureDetector(
                      onTap: refresh,
                      child: Image.memory(
                        base64Decode(
                          captchaData!.text('pngDataUrl').split(',').last,
                        ),
                        width: 120,
                        height: 56,
                        errorBuilder: (_, _, _) =>
                            const SizedBox(width: 120, child: Text('点此刷新')),
                      ),
                    ),
                  ],
                ),
              if (captchaData == null)
                TextButton.icon(
                  onPressed: refresh,
                  icon: const Icon(Icons.refresh),
                  label: const Text('重新加载验证码'),
                ),
              if (error != null)
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text(
                    error!,
                    style: const TextStyle(color: Color(0xffbd263d)),
                  ),
                ),
              const SizedBox(height: 18),
              FilledButton.icon(
                onPressed: busy || captchaData == null ? null : submit,
                icon: busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Icon(register ? Icons.person_add_alt_1 : Icons.login),
                label: Text(
                  busy
                      ? '请稍候…'
                      : register
                      ? '注册并登录'
                      : '登录',
                ),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: busy
                    ? null
                    : () {
                        setState(() {
                          register = !register;
                          error = null;
                        });
                        refresh();
                      },
                child: Text(register ? '已有账号，返回登录' : '没有账号？创建账号'),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}
