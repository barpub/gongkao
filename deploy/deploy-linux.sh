#!/usr/bin/env bash
set -euo pipefail

# 公考智学站 Linux 一键部署脚本（Ubuntu / Debian / CentOS / Rocky / Alma / 龙蜥 / 腾讯OS）
# 用法：
#   sudo bash deploy/deploy-linux.sh
# 可选自定义参数：
#   sudo PORT=3001 ADMIN_PHONES=13800138920 ADMIN_PASSWORD='YourStrongPassword!' GITHUB_MIRROR='' bash deploy/deploy-linux.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SERVICE_NAME="${SERVICE_NAME:-kaogong}"
APP_PORT="${PORT:-3001}"
ADMIN_PHONES_VAL="${ADMIN_PHONES:-}"
ADMIN_PASSWORD_VAL="${ADMIN_PASSWORD:-}"
PUBLIC_BASE_URL_VAL="${PUBLIC_BASE_URL:-}"
GITHUB_MIRROR_VAL="${GITHUB_MIRROR:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "❌ 请使用 root 或 sudo 运行：sudo bash deploy/deploy-linux.sh"
  exit 1
fi

echo "=========================================="
echo "  公考智学站 · Linux 一键部署"
echo "  项目目录: ${PROJECT_DIR}"
echo "  监听端口: ${APP_PORT}"
echo "=========================================="

install_base_deps() {
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y
    apt-get install -y curl ca-certificates tar fonts-wqy-zenhei
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y curl ca-certificates tar || true
    dnf install -y wqy-zenhei-fonts || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y curl ca-certificates tar || true
    yum install -y wqy-zenhei-fonts || true
  fi
}

install_node22() {
  local need_node=1
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
    if [ "${major:-0}" -ge 22 ]; then
      echo "✅ 已检测到 Node.js $(node -v)"
      need_node=0
    fi
  fi

  if [ "${need_node}" -eq 1 ]; then
    echo "📦 正在安装 Node.js 22 ..."
    if command -v apt-get >/dev/null 2>&1; then
      curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
      apt-get install -y nodejs
    elif command -v dnf >/dev/null 2>&1; then
      curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
      dnf install -y nodejs
    elif command -v yum >/dev/null 2>&1; then
      curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
      yum install -y nodejs
    else
      echo "❌ 无法识别包管理器，请先手动安装 Node.js >= 22 后重试。"
      exit 1
    fi
    echo "✅ Node.js $(node -v) 安装完成"
  fi
}

echo "[1/6] 安装基础依赖与中文字体..."
install_base_deps
install_node22

echo "[2/6] 构建前端静态资源..."
cd "${PROJECT_DIR}/frontend"
npm ci
npm run build

echo "[3/6] 编译后端服务..."
cd "${PROJECT_DIR}/backend"
npm ci
npm run build

echo "[4/6] 安装项目内嵌 Linux 版 OpenList..."
GITHUB_MIRROR="${GITHUB_MIRROR_VAL}" npm run setup:openlist

echo "[5/6] 检查并生成 backend/.env ..."
ENV_FILE="${PROJECT_DIR}/backend/.env"
if [ ! -f "${ENV_FILE}" ]; then
  cp "${PROJECT_DIR}/backend/.env.example" "${ENV_FILE}"
  chmod 600 "${ENV_FILE}"
  echo "✅ 已从 .env.example 创建 ${ENV_FILE}"
fi

set_env_key() {
  local key="$1"
  local val="$2"
  if [ -z "${val}" ]; then return; fi
  if grep -q "^${key}=" "${ENV_FILE}"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "${ENV_FILE}"
  else
    printf '\n%s=%s\n' "${key}" "${val}" >> "${ENV_FILE}"
  fi
}

set_env_key "PORT" "${APP_PORT}"
set_env_key "TRUST_PROXY" "true"
set_env_key "AUTH_DEMO_MODE" "false"
set_env_key "ALLOW_OPEN_ADMIN" "false"
set_env_key "EMBEDDED_OPENLIST" "true"
set_env_key "ADMIN_PHONES" "${ADMIN_PHONES_VAL}"
set_env_key "ADMIN_PASSWORD" "${ADMIN_PASSWORD_VAL}"
set_env_key "PUBLIC_BASE_URL" "${PUBLIC_BASE_URL_VAL}"

echo "[6/6] 配置并启动 systemd 服务 (${SERVICE_NAME}.service)..."
NODE_BIN="$(command -v node)"
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=Kaogong Exam Video Platform (SPA + API + Embedded OpenList)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${PROJECT_DIR}/backend
ExecStart=${NODE_BIN} ${PROJECT_DIR}/backend/dist/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"

echo "⏳ 等待服务启动并通过健康检查..."
HEALTH_OK=0
for i in $(seq 1 25); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "${HEALTH_OK}" -ne 1 ]; then
  echo "❌ 服务启动超时，请查看日志：journalctl -u ${SERVICE_NAME} -n 60 --no-pager"
  exit 1
fi

HEALTH_JSON="$(curl -fsS "http://127.0.0.1:${APP_PORT}/api/health")"
SERVER_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo ""
echo "=========================================="
echo "  ✅ 部署成功！"
echo "  健康检查: ${HEALTH_JSON}"
echo "  前台地址: http://${SERVER_IP:-你的服务器IP}:${APP_PORT}/"
echo "  管理后台: http://${SERVER_IP:-你的服务器IP}:${APP_PORT}/admin"
echo "  配置文件: ${ENV_FILE}"
echo "------------------------------------------"
echo "  常用运维命令："
echo "    查看状态: systemctl status ${SERVICE_NAME}"
echo "    实时日志: journalctl -u ${SERVICE_NAME} -f"
echo "    重启服务: systemctl restart ${SERVICE_NAME}"
echo "=========================================="
