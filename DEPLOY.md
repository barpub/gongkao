# Linux 服务器一键部署指南

本项目已支持 **单进程 / 单容器全栈运行**：后端在 `3001` 端口同时托管编译后的前端 SPA、业务 API、SSE 实时推送与 HLS 流代理，并自动启停项目内嵌的 Linux 版 **OpenList**（无需单独部署 OpenList，也无需下载视频到本地）。

---

## 方式一：Docker Compose 一键部署（推荐）

适用条件：Linux 服务器已安装 Docker 与 Docker Compose（支持 `amd64` 和 `arm64`）。

```bash
# 1. 上传或克隆项目到服务器，例如 /opt/kaogong
cd /opt/kaogong

# 2. 一键构建并后台启动（强烈建议替换 ADMIN_PASSWORD 为你自己的强密码）
ADMIN_PASSWORD='你的强密码' docker compose up -d --build

# 3. 查看健康状态与日志
docker compose ps
docker compose logs -f
```

> **国内云服务器如果构建时下载 OpenList 较慢**，可加上 GitHub 加速前缀：
> ```bash
> GITHUB_MIRROR='https://gh-proxy.com' ADMIN_PASSWORD='你的强密码' docker compose up -d --build
> ```

- **持久化数据卷**（升级重建容器不丢失数据）：
  - `./backend/data`：课程库、分享源、账号、播放统计、用户作答与笔记。迁移已有网站时，停服后将此目录复制到服务器再启动。空目录首次启动会生成演示课程。
  - `./openlist/data`：内嵌 OpenList 的 OAuth 挂载与配置数据。
  - `./downloads`：可选的客户端发行包目录。存在 Android APK 或 Linux DEB 时，网站公告会显示客户端下载入口。

---

## 方式二：Linux 原生一键脚本部署（免 Docker，自动配置 systemd）

适用系统：Ubuntu 20.04+/22.04+/24.04+、Debian 11+/12+、CentOS / Rocky / Alma / 龙蜥 / 腾讯OS。

```bash
cd /opt/kaogong

# 一键安装 Node 22 + 中文字体 + 编译前后端 + 安装内嵌 OpenList + 注册开机自启
sudo ADMIN_PASSWORD='你的强密码' bash deploy/deploy-linux.sh
```

脚本会自动完成：
1. 安装 Node.js 22 与文泉驿中文字体（用于 PDF 讲义导出中文渲染）；
2. 编译 `frontend/dist` 与 `backend/dist`；
3. 自动按 CPU 架构下载 Linux 版 OpenList 到 `openlist/openlist`；
4. 生成 `backend/.env` 并注册启动 `kaogong.service`（崩溃自启 + 开机自启）；
5. 自动请求 `/api/health` 验证服务与内嵌 OpenList 健康运行。

常用管理命令：
```bash
systemctl status kaogong      # 查看运行状态
journalctl -u kaogong -f      # 查看实时日志
systemctl restart kaogong     # 修改 backend/.env 后重启生效
```

---

## 部署后检查清单

1. **访问地址**：
   - 前台学习站：`http://你的服务器IP:3001/`（普通学员免登录直接使用）
   - 管理员后台：`http://你的服务器IP:3001/admin`
   - 默认管理员手机号：`13800138920`（密码为你设置的 `ADMIN_PASSWORD`，默认 `Kaogong@2027`）
   - 健康检查：`http://你的服务器IP:3001/api/health`
2. **防火墙放行**：云服务器安全组放行 `3001` 端口（或配置 Nginx 反代后仅放行 `80/443`）。`5244`（内嵌 OpenList）默认仅本机可访问，由后台自动调用，无需对公网开放。
3. **配置 HTTPS 域名（推荐）**：参考 [deploy/nginx.conf.example](deploy/nginx.conf.example)，配置好域名后建议在环境变量中填写 `PUBLIC_BASE_URL=https://你的域名`。
4. **开启平台内直接播放**：登录 `/admin` → 切到 **「③ 网盘播放引擎」** → 一键挂载百度网盘 OAuth `refresh_token`（长期自动续期）或填写 `BAIDU_COOKIE`，实时生效无需重启。
5. **数据备份**：保留 `backend/data/store.json` 和其活动快照 `backend/data/store.json.activity.json` 的同一版本，并备份 `openlist/data/`。重建 Android 应用时必须备份并继续使用首次发行的 `client/android/app/kaogong-release.jks` 和 `client/android/key.properties`。
6. **发布客户端**：把 Android ARM64/ARMv7 APK 和 Linux x64 DEB 放入 `downloads/` 后，公告会自动显示安装入口。客户端启动时自动连接 `https://gongkao.tangarcin.com` 并进入课程首页。
