#!/bin/sh
set -e

mkdir -p /app/backend/data /app/openlist/data

if [ ! -f /app/backend/data/store.json ] && [ -f /app/seed/store.json ]; then
  echo "首次启动：初始化课程与配置数据 /app/backend/data/store.json ..."
  cp /app/seed/store.json /app/backend/data/store.json
fi

exec node /app/backend/dist/server.js
