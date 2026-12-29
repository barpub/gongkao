# Stage 1: 构建前端静态资源
FROM node:22-bookworm-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src ./src
RUN npm run build

# Stage 2: 编译后端 TypeScript
FROM node:22-bookworm-slim AS backend-builder
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build

# Stage 3: 生产运行镜像（单容器包含：前端 SPA + 后端 API/SSE + 内嵌 Linux OpenList + 中文字体）
FROM node:22-bookworm-slim AS runtime
WORKDIR /app

ARG GITHUB_MIRROR=""

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl fonts-wqy-zenhei poppler-utils tesseract-ocr tesseract-ocr-chi-sim \
  && rm -rf /var/lib/apt/lists/*

# 预装对应架构（amd64/arm64）的 Linux 版 OpenList 到 /app/openlist/openlist
COPY backend/scripts/install-openlist.mjs /app/backend/scripts/
RUN GITHUB_MIRROR="${GITHUB_MIRROR}" node /app/backend/scripts/install-openlist.mjs

COPY backend/package*.json /app/backend/
RUN cd /app/backend && npm ci --omit=dev --no-fund --no-audit && npm cache clean --force

COPY --from=backend-builder /app/backend/dist /app/backend/dist
COPY backend/scripts /app/backend/scripts
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh && chmod +x /app/docker-entrypoint.sh

ENV NODE_ENV=production \
    PORT=3001 \
    TRUST_PROXY=true \
    AUTH_DEMO_MODE=false \
    ALLOW_OPEN_ADMIN=false \
    EMBEDDED_OPENLIST=true \
    EMBEDDED_OPENLIST_PORT=5244 \
    OPENLIST_USE_302=true

EXPOSE 3001 5244

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/health || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]
