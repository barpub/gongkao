import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Adapters } from './adapters/index.js';
import { bearer, readJson } from './adapters/metadata.js';
import { applyAnalyticsEvent } from './analytics.js';
import { type DeepLinkResolver, folderOfFilePath, shortFolderLabel } from './deep-link.js';
import { ApiError, findEpisode } from './model.js';
import type { JsonStore } from './store.js';
import type { CloudProvider, HandoutLink } from './types.js';
import { provider, queryText } from './validation.js';

const targetSchema = z.object({ provider: z.union([provider, z.literal('local')]) });
const transferSchema = z.object({ transferUrl: z.string().max(2048), extractCode: z.string().max(64).optional() });
const tenMinutes = 600_000;

interface Ticket {
  provider: CloudProvider;
  expires: number;
  fileName: string;
  content: string;
}

function absolute(req: Request, env: NodeJS.ProcessEnv, path: string) {
  const base = env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
  const url = URL.parse(base);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ApiError(400, '站点地址无效');
  }
  return url.origin + path;
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function transferPage(res: Response, link: HandoutLink, fileName: string, download: string, temporary = false) {
  res.set({
    'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  });
  const steps = download
    ? `<li><a href="${escapeHtml(download)}" download>下载文件</a>${temporary ? '（链接在生成后 10 分钟内有效）' : ''}</li>
<li><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">打开${link.label}</a>，选择“上传”并选中刚下载的文件。</li>`
    : `<li><a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer">打开${link.label}</a>，直接一键转存本课讲义（不提供本地 PDF 下载）。</li>`;
  res.type('html').send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>转存到${link.label}</title>
<style>body{font:16px/1.7 "PingFang SC","Microsoft YaHei",Roboto,sans-serif;color:#18191c;margin:12vh auto;padding:0 24px;max-width:36rem}
h1{font-size:1.5rem}p{overflow-wrap:anywhere;color:#61666d}a{color:#006e9b;font-weight:600}li{margin:16px 0}</style>
<main><h1>转存到${link.label}</h1><p>${escapeHtml(fileName)}</p><ol>
${steps}
</ol></main></html>`);
}

export class Transfers {
  private readonly tickets = new Map<string, Ticket>();
  private readonly cleanup = setInterval(() => this.expire(), 60_000).unref();

  constructor(
    private readonly adapters: Adapters,
    private readonly env: NodeJS.ProcessEnv,
    private readonly deepLinks?: DeepLinkResolver,
  ) {}

  private expire() {
    for (const [id, ticket] of this.tickets) if (ticket.expires <= Date.now()) this.tickets.delete(id);
  }

  close() {
    clearInterval(this.cleanup);
    this.tickets.clear();
  }

  async notes(req: Request, destination: CloudProvider, fileName: string, payload: object): Promise<string> {
    const { NOTE_SHARE_API_URL, NOTE_SHARE_API_TOKEN } = this.env;
    if (NOTE_SHARE_API_URL) {
      try {
        const { transferUrl, extractCode } = await readJson(NOTE_SHARE_API_URL, transferSchema, {
          headers: bearer(NOTE_SHARE_API_TOKEN), body: { provider: destination, fileName, payload, expiresInSec: 600 },
        });
        const link = this.adapters[destination].transferLink({ url: transferUrl, extractCode });
        const url = new URL(link.url);
        if (link.extractCode && !url.searchParams.has('pwd')) url.searchParams.set('pwd', link.extractCode);
        return url.href;
      } catch {
        throw new ApiError(502, '站端笔记分享服务未能生成有效的网盘链接');
      }
    }
    this.expire();
    const id = randomBytes(32).toString('base64url');
    if (this.tickets.size >= 128) this.tickets.delete(this.tickets.keys().next().value!);
    this.tickets.set(id, {
      provider: destination, expires: Date.now() + tenMinutes, fileName, content: JSON.stringify(payload, null, 2),
    });
    return absolute(req, this.env, `/api/transfers/${destination}/${id}`);
  }

  routes(store: JsonStore) {
    const router = Router();
    // 精准目录直达 302 跳转（仅允许本站已登记的分享源/真题集合，杜绝开放重定向）
    router.get('/transfers/open-folder', async (req, res) => {
      const sourceId = queryText(req.query.sourceId);
      const paperId = queryText(req.query.paperId);
      const dir = queryText(req.query.dir);
      if (sourceId) {
        const entry = store.data.catalog.find(c => c.source.id === sourceId);
        if (!entry) throw new ApiError(404, '找不到该分享源');
        const target = this.deepLinks
          ? await this.deepLinks.resolve(entry.source, dir || entry.source.folderPath)
          : entry.source.shareUrl;
        res.redirect(302, target);
        return;
      }
      if (paperId) {
        const paper = (store.data.papers ?? []).find(p => p.id === paperId);
        if (!paper) throw new ApiError(404, '找不到该真题资料');
        const sourceCfg = {
          provider: paper.provider,
          shareUrl: paper.shareUrl,
          extractCode: paper.extractCode,
          folderPath: paper.folderPath,
        };
        const target = this.deepLinks
          ? await this.deepLinks.resolve(sourceCfg, dir || paper.folderPath)
          : paper.shareUrl;
        res.redirect(302, target);
        return;
      }
      throw new ApiError(400, '缺少分享源标识');
    });
    router.get('/transfers/:provider/:id', (req, res) => {
      const ticket = this.tickets.get(req.params.id);
      if (!ticket || ticket.provider !== req.params.provider || ticket.expires <= Date.now()) throw new ApiError(404, '转存链接已失效');
      if (req.query.download === '1') {
        res.attachment(ticket.fileName).type('application/json').send(ticket.content);
        return;
      }
      transferPage(res, this.adapters[ticket.provider].transferLink(), ticket.fileName, '?download=1', true);
    });
    const path = '/courses/:courseId/episodes/:episodeId/handout';
    router.get(path, async (req, res) => {
      const { episode } = findEpisode(store.data, req.params.courseId, req.params.episodeId);
      const destination = queryText(req.query.provider);
      if (!destination || destination === 'local') {
        throw new ApiError(403, '本平台讲义仅支持网盘一键转存，不提供本地 PDF 直接下载');
      }
      const link = this.adapters[provider.parse(destination)].transferLink();
      transferPage(res, link, episode.handoutFileName, '');
    });
    router.post(`${path}-transfer`, async (req, res) => {
      const { provider: destination } = targetSchema.parse(req.body);
      if (destination === 'local') {
        throw new ApiError(403, '本平台讲义仅支持网盘一键转存，不提供本地 PDF 直接下载');
      }
      const entry = findEpisode(store.data, req.params.courseId, req.params.episodeId);
      const { course, episode, source } = entry;
      const link = episode.handoutLinks.find(item => item.provider === destination);
      if (!link) throw new ApiError(404, '尚未配置此讲义');
      await store.updateActivity('analytics', db => {
        applyAnalyticsEvent(db, {
          type: 'handout_transfer',
          courseId: course.id,
          episodeId: episode.id,
          provider: destination,
        });
      });
      const local = link.url.startsWith('/');
      let transferUrl = local ? absolute(req, this.env, link.url) : link.url;
      let folderHint: string | undefined;
      if (!local && source.liveMode === 'live_share' && destination === source.provider && this.deepLinks) {
        const videoFile = entry.files.find(f => f.id === episode.remoteFileId);
        const targetDir =
          episode.handoutFiles?.[0]?.folderPath ||
          folderOfFilePath(videoFile?.fullPath) ||
          source.folderPath;
        transferUrl = await this.deepLinks.resolve(source, targetDir, videoFile);
        folderHint = shortFolderLabel(targetDir);
      }
      let message = folderHint
        ? `已直达目录「${folderHint}」，请在${link.label}中确认转存`
        : `已打开${link.label}分享，请在网盘中确认转存`;
      if (link.extractCode) message += `（提取码 ${link.extractCode}）`;
      if (local) message = `请打开${link.label}完成讲义转存`;
      res.json({ ok: true, provider: destination, transferUrl, extractCode: link.extractCode, fileName: episode.handoutFileName, message });
    });
    return router;
  }
}
