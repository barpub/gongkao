import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import express, { type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { createAdapters } from './adapters/index.js';
import { analyticsRoutes, TrafficTracker } from './analytics.js';
import { authRoutes } from './auth.js';
import { RuntimeCloudConfig } from './cloud-config.js';
import { initialDatabase } from './content/seed.js';
import { courseRoutes } from './courses.js';
import { DeepLinkResolver } from './deep-link.js';
import { EmbeddedOpenlist } from './embedded-openlist.js';
import { ApiError } from './model.js';
import { noteRoutes } from './notes.js';
import { SmartShareImporter } from './smart-import.js';
import { SseHub } from './sse.js';
import { defaultStorePath, JsonStore } from './store.js';
import { StreamProxy } from './stream.js';
import { studyRoutes } from './study.js';
import { Transfers } from './transfers.js';
import { ShareLinkWatcher } from './watcher.js';

const errors: ErrorRequestHandler = (err, _req, res, _next) => {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message });
  } else if (err instanceof z.ZodError) {
    const issue = err.issues[0];
    const field = issue.path.map(String).join('.') || '请求体';
    res.status(400).json({ error: `${field} 参数无效`, message: issue.message });
  } else if (err?.status === 413) {
    res.status(413).json({ error: '请求内容过大' });
  } else if (err?.status === 400 || err instanceof URIError) {
    res.status(400).json({ error: '请求格式错误' });
  } else {
    res.status(500).json({ error: '服务暂时不可用，请稍后重试' });
  }
};

interface Options {
  storeFile?: string;
  env?: NodeJS.ProcessEnv;
  heartbeatMs?: number;
}

export async function createApp(options: Options = {}) {
  const env = options.env ?? process.env;
  const store = await JsonStore.open(options.storeFile ?? defaultStorePath, initialDatabase);
  const cloudConfig = new RuntimeCloudConfig(env, store);
  const embeddedOpenlist = new EmbeddedOpenlist(env, cloudConfig);
  const adapters = createAdapters(env, cloudConfig);
  const hub = new SseHub(options.heartbeatMs);
  const smartImporter = new SmartShareImporter(store, adapters, hub, cloudConfig);
  const watcher = new ShareLinkWatcher(store, adapters, hub, smartImporter, env);
  const deepLinks = new DeepLinkResolver(cloudConfig);
  const traffic = new TrafficTracker(store);
  const transfers = new Transfers(adapters, env, deepLinks);
  const stream = new StreamProxy(store, adapters, env, cloudConfig, deepLinks);
  const app = express();
  if (env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1') {
    app.set('trust proxy', 1);
  }
  app.disable('x-powered-by');
  app.disable('etag');
  app.use(traffic.middleware());
  app.use('/api', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const ae = String(req.headers['accept-encoding'] || '');
    if (
      ae.includes('gzip') &&
      req.path !== '/events/stream' &&
      !req.path.startsWith('/stream/')
    ) {
      const origSend = res.send.bind(res);
      res.send = ((body?: unknown) => {
        if (
          !res.headersSent &&
          !res.getHeader('Content-Encoding') &&
          (typeof body === 'string' || Buffer.isBuffer(body))
        ) {
          const ct = String(res.getHeader('Content-Type') || '');
          const compressible = !ct || /json|text|javascript|svg|xml/i.test(ct);
          const raw = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
          if (compressible && raw.length >= 1024) {
            const gz = gzipSync(raw, { level: 5 });
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Vary', 'Accept-Encoding');
            res.setHeader('Content-Length', String(gz.length));
            return origSend(gz);
          }
        }
        return origSend(body);
      }) as typeof res.send;
    }
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      time: new Date().toISOString(),
      openlistRunning: embeddedOpenlist.running,
    });
  });
  app.get('/api/events/stream', (req, res) => hub.connect(req, res));
  app.get('/api/courses/:courseId/episodes/:episodeId/stream-info', async (req, res) => {
    res.json(await stream.info(req.params.courseId, req.params.episodeId, req));
  });
  app.use('/api/stream', (req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, If-Range',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
      'Access-Control-Max-Age': '86400',
    });
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });
  app.get('/api/stream/proxy/:sourceId/:remoteFileId', async (req, res) => stream.pipe(req, res));
  app.get('/api/stream/hls/:sourceId/:remoteFileId/index.m3u8', async (req, res) => stream.serveM3u8(req, res));
  app.get('/api/stream/hls-seg', async (req, res) => stream.pipeHlsSegment(req, res));
  app.use('/api',
    authRoutes(store, env),
    analyticsRoutes(store, hub, traffic),
    courseRoutes(store, watcher, hub, env, cloudConfig, adapters, stream, embeddedOpenlist, smartImporter, deepLinks, traffic),
    studyRoutes(store),
    noteRoutes(store, transfers),
    transfers.routes(store),
  );
  app.use('/api', (_req, res) => { res.status(404).json({ error: '接口不存在' }); });

  const frontendDistDir = env.FRONTEND_DIST_DIR
    ? resolve(env.FRONTEND_DIST_DIR)
    : resolve(dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
  const indexHtml = join(frontendDistDir, 'index.html');
  if (env.SERVE_FRONTEND !== 'false' && existsSync(indexHtml)) {
    app.use('/assets', express.static(join(frontendDistDir, 'assets'), { maxAge: '30d', immutable: true }));
    app.use(express.static(frontendDistDir, { index: false, maxAge: '7d' }));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        res.set('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }

  app.use((_req, res) => { res.status(404).json({ error: '接口不存在' }); });
  app.use(errors);
  watcher.start();
  if (embeddedOpenlist.enabled) {
    void embeddedOpenlist.start().catch(() => {});
  }
  return {
    app, hub,
    async close() {
      hub.close();
      transfers.close();
      await watcher.stop();
      await embeddedOpenlist.stop();
      await traffic.close();
      await store.drain();
    },
  };
}
