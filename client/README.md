# 公考智学站 Android 与 Linux 客户端

Android 与 Linux 客户端连接现有公考智学站后端。使用同一网站账号即可读取观看历史、云端题目、题目作答、笔记与错题。

## 使用方式

1. 在网站顶部公告选择「客户端下载」。
2. Android 7.0 及以上按系统架构选择 ARM64 或 ARMv7 APK。Debian 12、Ubuntu 24.04 等提供 libmpv2 的 x86_64 桌面系统可以在下载目录执行 `sudo apt install ./kaogong-linux-amd64.deb`。
3. 安装后打开客户端即可浏览课程、听课和随堂答题。在「我的」使用网页端账号登录后，学习记录会自动同步。新用户可以在同一页面注册。

发行版自动连接 `https://gongkao.tangarcin.com`。登录令牌按站点保存在系统凭据存储中，升级后可继续使用该站点的有效登录状态。

## 客户端功能

- 首页按考试、科目、课程和关键词分页加载，选集和讲义列表按需请求。
- 视频使用系统硬件解码、播放线程和 HLS。默认 360P 和 6 MB 分段读取缓冲。可以在「我的 → 省内存播放」和播放器的清晰度菜单中调整。
- 手机把题目放在视频下方的「答题」标签中，支持题号速跳、选择题、申论作答、参考解析与讲义。
- Android 平板和 Linux 宽屏同时显示视频与题目。学员可切换答题、选集、讲义、笔记。
- 登录后跨设备保存作答、15 秒播放进度和笔记。选择错误时自动加入错题本。
- 安卓用户可以在下载页点击「已安装，打开客户端」直接启动应用。

无题目或云端题库的选集仍可播放视频、转存讲义，并把学习要点保存到网站笔记。

## 安装 Android 构建依赖

Flutter 3.41 或兼容版本与 Java 17。通过 Android Studio SDK 管理器安装 Android 35/36、相应构建工具、平台工具与 ARM64、ARMv7 NDK。

```powershell
cd client
flutter pub get
flutter analyze
powershell -ExecutionPolicy Bypass -File tool/package-android.ps1
```

Windows 首次运行发布脚本会生成本机发行签名。部署服务器只需 APK。更新客户端时必须备份并恢复首次生成的 android/app/kaogong-release.jks 和 android/key.properties，否则 Android 会把重建后的签名视为不同应用。

Windows 可用 client/tool/package-android.ps1 把 ARM APK 复制到 downloads/。

## 构建与发布 Linux DEB

在 Ubuntu 或 Debian x86_64 安装 GTK 3、libsecret、libmpv、libepoxy 开发包与 Flutter Linux 构建工具。示例构建环境为 Debian 12。

```bash
cd client
flutter pub get
flutter analyze
flutter build linux --release
bash tool/package-linux.sh
```

Linux 安装包会复制到项目的 downloads/kaogong-linux-amd64.deb。安装后从应用菜单搜索「公考智学站」，也可以执行 kaogong。

## 网站客户端公告下载

运行中的后端公开项目 downloads/ 目录。公告只显示实际存在的安装文件。

```bash
ls -lh downloads/
```

上传新包后等不超过 15 秒即可看到公告更新。大库安装后，备份 backend/data/store.json 与 backend/data/store.json.activity.json。恢复时请保留这对匹配文件。
