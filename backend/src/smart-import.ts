import { createHash, randomUUID } from 'node:crypto';
import type { Adapters } from './adapters/index.js';
import { browserAgent } from './adapters/metadata.js';
import { parseShareUrl, providerInfo, sortedHandouts, sortedVideos, type SourceConfig } from './adapters/share.js';
import { handoutMeta, newEntry } from './catalog.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { buildProviderDeepLink, matchHandoutsToEpisodes } from './handout-matcher.js';
import { ApiError, type CatalogEntry, type RemoteFile } from './model.js';
import type { SseHub } from './sse.js';
import type { JsonStore } from './store.js';
import type { CloudProvider, ExamCategory, ExamPaperCollection, ExamPaperFile, PlaybackMode, SubjectMode } from './types.js';

export interface ParsedShareInput {
  provider: CloudProvider;
  shareId: string;
  shareUrl: string;
  extractCode?: string;
}

export interface SmartImportBranchPreview {
  title: string;
  institution: string;
  year: string;
  examCategory: ExamCategory;
  subjectLabel: string;
  folderPath: string;
  episodeCount: number;
  handoutCount: number;
  matchedEpisodes: number;
}

export interface SmartImportJob {
  jobId: string;
  status: 'running' | 'done' | 'error';
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  phase: string;
  scannedFolders: number;
  discoveredBranches: number;
  importedCourses: number;
  updatedCourses: number;
  importedEpisodes: number;
  importedPapers: number;
  totalPaperFiles: number;
  totalHandouts: number;
  matchedEpisodes: number;
  branches: SmartImportBranchPreview[];
  startedAt: string;
  finishedAt?: string;
  error?: string;
}

interface RawNode {
  id: string;
  name: string;
  path: string;
  isdir: boolean;
  size: number;
  mtime: number;
}

interface BranchSpec {
  institution: string;
  year: string;
  rawTitle: string;
  folderPath: string;
  dirNode?: RawNode;
  sharedHandouts: RemoteFile[];
}

interface ShareTreeScanner {
  init(): Promise<void>;
  listDir(dirNode?: RawNode): Promise<RawNode[]>;
}

const SHARE_URL_RE = /https?:\/\/(?:pan\.baidu\.com|pan\.quark\.cn|drive\.uc\.cn|(?:www\.)?(?:alipan|aliyundrive)\.com|(?:www\.)?123pan\.(?:com|cn))\/s\/[A-Za-z0-9_-]+(?:\?[^\s\u4e00-\u9fa5，。！？；）】》"']*)?/i;
const EXTRACT_CODE_RE = /(?:提取码|密码|访问码|口令|pwd|passcode)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i;
const VIDEO_RE = /\.(mp4|m4v|webm|mov|mkv|flv|ts|avi|wmv)$/i;
const HANDOUT_RE = /\.(pdf|docx?|pptx?|xlsx?|txt|md|zip|rar|7z)$/i;

export function extractShareFromText(rawText: string): ParsedShareInput {
  const cleaned = rawText.replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ').trim();
  if (!cleaned) throw new ApiError(400, '请粘贴网盘分享链接或完整分享文案');
  const urlMatch = cleaned.match(SHARE_URL_RE);
  if (!urlMatch) {
    throw new ApiError(400, '未在文案中识别到支持的网盘分享链接（支持百度、夸克、UC、阿里云盘、123云盘）');
  }
  const rawUrl = urlMatch[0].replace(/[.,;，。；)）\]】>》]+$/, '');
  const parsed = parseShareUrl(rawUrl);
  let extractCode = parsed.password || undefined;
  if (!extractCode) {
    const codeMatch = cleaned.match(EXTRACT_CODE_RE);
    if (codeMatch?.[1]) extractCode = codeMatch[1].trim();
  }
  const normalizedUrl = URL.parse(parsed.shareUrl);
  if (normalizedUrl && extractCode && !normalizedUrl.searchParams.has('pwd') && parsed.provider === 'baidu') {
    normalizedUrl.searchParams.set('pwd', extractCode);
  }
  return {
    provider: parsed.provider,
    shareId: parsed.shareId,
    shareUrl: normalizedUrl ? normalizedUrl.href : parsed.shareUrl,
    extractCode,
  };
}

function cleanLabel(name: string): string {
  return name
    .replace(/^【\d+】/, '')
    .replace(/^[【\[]([^】\]]+)[】\]]$/, '$1')
    .replace(/^\d{1,3}[.、_\-\s]+/, '')
    .replace(/（[^）]*持续更[^）]*）/g, '')
    .replace(/\([^)]*持续更[^)]*\)/g, '')
    .trim();
}

function cleanInstitution(name: string): string {
  let s = name.replace(/^【\d+】/, '').replace(/^【|】$/g, '').trim();
  // Shorten verbose teacher rosters inside parentheses, e.g. 超格（高照 刘义恒 ...） -> 超格
  s = s.replace(/[（(][^）)]{8,}[）)]/g, '').trim();
  if (/^FB系列/i.test(s) || /^粉笔/i.test(s)) return '粉笔';
  return s || name.trim();
}

function resolveInstitution(folderInst: string, rawTitle: string): string {
  const generic = /^(?:事业编|事业单位|公考|国考|省考|综合|全部|课程|资料|我的资源).*(?:课程|合集|集合|资料|资源)?$/;
  if (!generic.test(folderInst)) return folderInst;
  const knownInsts: Array<[RegExp, string]> = [
    [/超格|CG/i, '超格'],
    [/粉笔|\bFB\b|202\dFB/i, '粉笔'],
    [/上岸村/, '上岸村'],
    [/半月谈/, '半月谈'],
    [/天晓/, '天晓'],
    [/笨鸟/, '笨鸟'],
    [/博约/, '博约'],
    [/白天/, '白天'],
    [/柴玉玲/, '柴玉玲'],
    [/张小龙/, '张小龙'],
    [/刘文超/, '刘文超'],
    [/小马哥/, '小马哥'],
    [/马克/, '马克'],
    [/花生十三|花生/, '花生十三'],
    [/四海/, '四海'],
    [/飞扬/, '飞扬'],
    [/华图/, '华图'],
    [/中公/, '中公'],
    [/高途/, '高途'],
    [/初心/, '初心公考'],
    [/海绵|海棉/, '海绵公考'],
    [/星光/, '星光公考'],
    [/登科/, '广东登科'],
    [/小新/, '小新公考'],
  ];
  for (const [re, label] of knownInsts) {
    if (re.test(rawTitle)) return label;
  }
  return folderInst;
}

function detectYear(text: string): string {
  const m = text.match(/(202[5-9])/);
  if (m) return m[1];
  const m2 = text.match(/(?:^|[^\d])(2[5-9])(?:年|国考|省考|事业|行测|申论|考季|广东|江苏|山东|浙江|名师|上岸村)/);
  if (m2) return `20${m2[1]}`;
  return '2027';
}

function inferExamCategory(text: string): ExamCategory {
  if (/(事业编|事业单位|职测|综应|综[ABC]|公基|综合应用|联考[ABCDE]类)/.test(text)) return '事业编';
  if (/选调生?/.test(text)) return '选调生';
  if (/三支一扶/.test(text)) return '三支一扶';
  if (/军队文职/.test(text)) return '军队文职';
  if (/(省考|联考|广东省考|江苏省考|山东省考|浙江省考|四川省考|北京市考|广东|江苏|山东|浙江|四川|北京)/.test(text) && !/国省考|国考/.test(text)) {
    return '省考';
  }
  if (/省考/.test(text) && !/国考|国省考/.test(text)) return '省考';
  return '国考';
}

function inferSubjectAndModule(text: string, examCategory: ExamCategory): { subject: SubjectMode; subjectLabel: string; module: string } {
  const hasXingce = /(行测|职测|公基|资料分析|数量关系|数字推理|判断推理|图推|图形推理|言语理解|逻辑填空|常识|政治理论|时政|数资|速算|六合一|五合一|全家桶|一卡通|系统班|5000题|2800题|2500题|360全程|千词|模考|套卷|刷题营|合集)/.test(text);
  const hasShenlun = /(申论|大作文|一类文|一类模板|公文|应用文|归纳概括|综应|综[ABC]|综合应用|抄出申论)/.test(text);
  if (hasShenlun && !hasXingce) {
    return {
      subject: 'shenlun',
      subjectLabel: examCategory === '事业编' ? '综应' : '申论',
      module: examCategory === '事业编'
        ? (/综[应]?A|A类/.test(text) ? '综合应用A类' : /综[应]?B|B类/.test(text) ? '综合应用B类' : /综[应]?C|C类/.test(text) ? '综合应用C类' : '综合应用能力')
        : (/大作文|一类文|一类模板|范文|素材/.test(text) ? '申论大作文' : '申论写作'),
    };
  }
  const subjectLabel = examCategory === '事业编' ? (/公基/.test(text) ? '公基' : '职测') : '行测';
  if (/公基|公共基础/.test(text)) return { subject: 'xingce', subjectLabel, module: '公共基础' };
  if (/政治理论|时政/.test(text)) return { subject: 'xingce', subjectLabel, module: '政治理论' };
  if (/资料分析|速算/.test(text)) return { subject: 'xingce', subjectLabel, module: '资料分析' };
  if (/数量关系|数字推理|数资/.test(text)) return { subject: 'xingce', subjectLabel, module: '数量关系' };
  if (/判断推理|图推|图形推理/.test(text)) return { subject: 'xingce', subjectLabel, module: '判断推理' };
  if (/言语|逻辑填空|千词/.test(text)) return { subject: 'xingce', subjectLabel, module: '言语理解' };
  if (/常识/.test(text)) return { subject: 'xingce', subjectLabel, module: '常识判断' };
  if (/模考|套卷|真题/.test(text)) return { subject: 'xingce', subjectLabel, module: '套卷模考' };
  if (hasShenlun && hasXingce) return { subject: 'xingce', subjectLabel, module: examCategory === '事业编' ? '职测综应合集' : '行测申论合集' };
  return { subject: 'xingce', subjectLabel, module: examCategory === '事业编' ? '事业单位系统课' : '行测系统课' };
}

function inferTeacher(institution: string, rawTitle: string): string {
  const known = ['高照', '刘义恒', '牟立志', '超哥', '刘文超', '张小龙', '小马哥', '马克', '李焕', '楚香凝', '韩超', '鹤峰', '文聪', '波哥', '七月', '小新', 'dudu', '陈苏', '天晓', '柴玉玲', '兰亭论道'];
  const found = known.filter(k => rawTitle.includes(k));
  if (found.length > 0) return `${institution} · ${found.slice(0, 2).join('/')}`;
  return `${institution}名师团队`;
}

function isYearFolder(name: string): boolean {
  const t = name.trim();
  return /^20\d{2}(?:年)?(?:\s*[（(].*[）)]|(?:事业单位|事业编|公考|省考|国考|联考)?(?:课程|合集|考季|资料))?$/.test(t);
}

function isHandoutDirName(name: string): boolean {
  return /(讲义|资料汇总|课件|电子版|笔记|手册|pdf|题本)/i.test(name);
}

function toRemoteFile(node: RawNode, branchRoot: string): RemoteFile {
  const relFull = node.path.startsWith(branchRoot + '/') ? node.path.slice(branchRoot.length + 1) : node.name;
  const slash = relFull.lastIndexOf('/');
  const relativeFolder = slash > 0 ? relFull.slice(0, slash) : undefined;
  return {
    id: node.id,
    name: node.name,
    size: node.size,
    modifiedAt: new Date((node.mtime || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    fullPath: node.path,
    ...(relativeFolder ? { relativeFolder } : {}),
  };
}

class BaiduPublicScanner implements ShareTreeScanner {
  private cookie = '';
  private uk = '';
  private shareid = '';
  private readonly referer: string;

  constructor(private readonly shareId: string, private readonly pwd: string, private readonly extraCookie = '') {
    this.referer = `https://pan.baidu.com/s/${shareId}`;
  }

  async init(): Promise<void> {
    const initRes = await fetch(this.referer, {
      headers: { 'User-Agent': browserAgent, ...(this.extraCookie ? { Cookie: this.extraCookie } : {}) },
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
    });
    const initHtml = await initRes.text();
    if (/<title[^>]*>[^<]*链接不存在[^<]*<\/title>|分享的文件已经被取消|啊哦，你来晚了/.test(initHtml)) {
      throw new ApiError(410, '百度网盘分享链接已失效或已被取消（链接不存在）');
    }
    const setCookies = typeof initRes.headers.getSetCookie === 'function'
      ? initRes.headers.getSetCookie().map(c => c.split(';')[0]).filter(Boolean)
      : [];
    const baseCookie = [this.extraCookie, ...setCookies].filter(Boolean).join('; ');

    let sekey = '';
    if (this.pwd) {
      const vRes = await fetch(
        `https://pan.baidu.com/share/verify?surl=${encodeURIComponent(this.shareId.replace(/^1/, ''))}&t=${Date.now()}&channel=chunlei&web=1&app_id=250528&clienttype=0`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `https://pan.baidu.com/share/init?surl=${encodeURIComponent(this.shareId.replace(/^1/, ''))}`,
            'User-Agent': browserAgent,
            ...(baseCookie ? { Cookie: baseCookie } : {}),
          },
          body: `pwd=${encodeURIComponent(this.pwd)}&vcode=&vcode_str=`,
          signal: AbortSignal.timeout(15_000),
        },
      );
      const vj = (await vRes.json()) as { errno?: number; randsk?: string };
      if (vj.errno !== 0 || !vj.randsk) {
        throw new ApiError(400, `百度网盘提取码校验失败（errno=${vj.errno ?? 'unknown'}），请确认提取码是否正确`);
      }
      sekey = decodeURIComponent(vj.randsk);
    }

    this.cookie = [baseCookie, sekey ? `BDCLND=${encodeURIComponent(sekey)}` : ''].filter(Boolean).join('; ');
    const pageRes = await fetch(this.referer, {
      headers: { 'User-Agent': browserAgent, Cookie: this.cookie },
      signal: AbortSignal.timeout(15_000),
    });
    const html = await pageRes.text();
    if (/<title[^>]*>[^<]*链接不存在[^<]*<\/title>|分享的文件已经被取消|啊哦，你来晚了/.test(html)) {
      throw new ApiError(410, '百度网盘分享链接已失效或已被取消');
    }
    this.uk = html.match(/['"](?:share_uk|SHARE_UK|shareUk)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1]
      || html.match(/['"]uk['"]\s*:\s*['"]?([1-9]\d*)/)?.[1]
      || '';
    this.shareid = html.match(/['"](?:shareid|share_id|SHARE_ID)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1] || '';
    if (!this.uk || !this.shareid) {
      throw new ApiError(502, '无法读取百度分享根目录标识，请确认分享链接与提取码有效');
    }
  }

  async listDir(dirNode?: RawNode): Promise<RawNode[]> {
    const dir = dirNode?.path;
    const out: RawNode[] = [];
    for (let page = 1; page <= 20; page++) {
      const q = dir ? `dir=${encodeURIComponent(dir)}` : 'root=1';
      const url = `https://pan.baidu.com/share/list?web=1&clienttype=0&app_id=250528&channel=chunlei&order=name&desc=0&page=${page}&num=200&uk=${this.uk}&shareid=${this.shareid}&${q}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': browserAgent, Cookie: this.cookie, Referer: this.referer },
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json()) as {
        errno?: number;
        list?: Array<{ fs_id: string | number; server_filename: string; path: string; isdir: number; size: number; server_mtime: number }>;
      };
      if (json.errno && json.errno !== 0) {
        if (json.errno === 115 || json.errno === -7 || json.errno === -9) return out;
        if (page === 1) throw new ApiError(502, `读取目录失败 (errno=${json.errno})`);
        break;
      }
      const list = json.list || [];
      for (const item of list) {
        out.push({
          id: String(item.fs_id),
          name: item.server_filename,
          path: item.path,
          isdir: Number(item.isdir) === 1,
          size: Number(item.size) || 0,
          mtime: Number(item.server_mtime) || 0,
        });
      }
      if (list.length < 200) break;
    }
    return out;
  }
}

class QuarkUcPublicScanner implements ShareTreeScanner {
  private stoken = '';
  private readonly host: string;
  private readonly client: string;
  private readonly referer: string;
  private readonly label: string;

  constructor(
    provider: 'quark' | 'uc',
    private readonly shareId: string,
    private readonly pwd: string,
    private readonly extraCookie = '',
  ) {
    if (provider === 'quark') {
      this.host = 'https://drive-h.quark.cn';
      this.client = 'ucpro';
      this.referer = 'https://pan.quark.cn/';
      this.label = '夸克网盘';
    } else {
      this.host = 'https://pc-api.uc.cn';
      this.client = 'UCBrowser';
      this.referer = 'https://drive.uc.cn/';
      this.label = 'UC网盘';
    }
  }

  async init(): Promise<void> {
    const res = await fetch(
      `${this.host}/1/clouddrive/share/sharepage/token?pr=${this.client}&fr=pc&uc_param_str=`,
      {
        method: 'POST',
        headers: {
          'User-Agent': browserAgent,
          'Content-Type': 'application/json',
          Referer: this.referer,
          Origin: this.referer.replace(/\/$/, ''),
          ...(this.extraCookie ? { Cookie: this.extraCookie } : {}),
        },
        body: JSON.stringify({ pwd_id: this.shareId, passcode: this.pwd || '' }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    const json = (await res.json()) as { code?: number; message?: string; data?: { stoken?: string } };
    if (json.code !== 0 || !json.data?.stoken) {
      if (json.code && [41004, 41008, 41010, 41011, 41003].includes(json.code)) {
        throw new ApiError(410, `${this.label}分享链接已失效或已取消（${json.message || `code=${json.code}`}）`);
      }
      throw new ApiError(400, `${this.label}分享校验失败：${json.message || `code=${json.code ?? res.status}`}`);
    }
    this.stoken = json.data.stoken;
  }

  async listDir(dirNode?: RawNode): Promise<RawNode[]> {
    const pdirFid = dirNode?.id || '0';
    const parentPath = dirNode?.path && dirNode.path !== '/' ? dirNode.path.replace(/\/+$/, '') : '';
    const out: RawNode[] = [];
    for (let page = 1; page <= 25; page++) {
      const url = `${this.host}/1/clouddrive/share/sharepage/detail?pr=${this.client}&fr=pc&uc_param_str=&pwd_id=${encodeURIComponent(this.shareId)}&stoken=${encodeURIComponent(this.stoken)}&pdir_fid=${encodeURIComponent(pdirFid)}&force=0&_page=${page}&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': browserAgent,
          Referer: this.referer,
          ...(this.extraCookie ? { Cookie: this.extraCookie } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json()) as {
        code?: number;
        message?: string;
        data?: {
          list?: Array<{
            fid: string;
            file_name: string;
            dir?: boolean;
            file_type?: number;
            size?: number;
            updated_at?: number;
          }>;
        };
        metadata?: { _total?: number };
      };
      if (json.code && json.code !== 0) {
        if (page === 1) return out;
        break;
      }
      const list = json.data?.list || [];
      for (const item of list) {
        const ts = Number(item.updated_at) || 0;
        out.push({
          id: String(item.fid),
          name: item.file_name,
          path: `${parentPath}/${item.file_name}`,
          isdir: Boolean(item.dir ?? item.file_type === 0),
          size: Number(item.size) || 0,
          mtime: ts > 1e12 ? Math.floor(ts / 1000) : ts,
        });
      }
      const total = Number(json.metadata?._total);
      if (Number.isFinite(total) && total >= 0 ? out.length >= total : list.length < 100) break;
      if (list.length === 0) break;
    }
    return out;
  }
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await worker(cur);
    }
  });
  await Promise.all(runners);
}

export class SmartShareImporter {
  private readonly jobs = new Map<string, SmartImportJob>();
  private onCoursesReady?: (
    courseIds: string[],
    reason: string,
  ) => { queuedHandouts: number; queuedEpisodes: number } | void;

  constructor(
    private readonly store: JsonStore,
    private readonly adapters: Adapters,
    private readonly hub: SseHub,
    private readonly cloudConfig?: RuntimeCloudConfig,
  ) {}

  setOnCoursesReady(
    handler: (
      courseIds: string[],
      reason: string,
    ) => { queuedHandouts: number; queuedEpisodes: number } | void,
  ) {
    this.onCoursesReady = handler;
  }

  getJob(jobId: string): SmartImportJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new ApiError(404, '导入任务不存在或已过期');
    return job;
  }

  listJobs(): SmartImportJob[] {
    return [...this.jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 15);
  }

  start(rawText: string, playbackMode?: PlaybackMode): SmartImportJob {
    const { job, parsed } = this.createJob(rawText);
    void this.execute(job, parsed, playbackMode).catch(err => {
      job.status = 'error';
      job.error = err instanceof ApiError ? err.message : (err as Error).message || '智能扫描导入失败';
      job.phase = `导入失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
    });
    return job;
  }

  async runSync(rawText: string, playbackMode?: PlaybackMode): Promise<SmartImportJob> {
    const { job, parsed } = this.createJob(rawText);
    try {
      await this.execute(job, parsed, playbackMode);
      return job;
    } catch (err) {
      job.status = 'error';
      job.error = err instanceof ApiError ? err.message : (err as Error).message || '智能扫描更新失败';
      job.phase = `更新失败：${job.error}`;
      job.finishedAt = new Date().toISOString();
      throw err;
    }
  }

  private createJob(rawText: string): { job: SmartImportJob; parsed: ParsedShareInput } {
    const parsed = extractShareFromText(rawText);
    const jobId = randomUUID();
    const job: SmartImportJob = {
      jobId,
      status: 'running',
      provider: parsed.provider,
      shareUrl: parsed.shareUrl,
      extractCode: parsed.extractCode,
      phase: '正在校验分享链接并读取根目录分支...',
      scannedFolders: 0,
      discoveredBranches: 0,
      importedCourses: 0,
      updatedCourses: 0,
      importedEpisodes: 0,
      importedPapers: 0,
      totalPaperFiles: 0,
      totalHandouts: 0,
      matchedEpisodes: 0,
      branches: [],
      startedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, job);
    if (this.jobs.size > 30) {
      const oldest = [...this.jobs.keys()][0];
      if (oldest) this.jobs.delete(oldest);
    }
    return { job, parsed };
  }

  private async execute(job: SmartImportJob, parsed: ParsedShareInput, playbackMode?: PlaybackMode): Promise<void> {
    if (parsed.provider === 'baidu') {
      const scanner = new BaiduPublicScanner(parsed.shareId, parsed.extractCode || '', this.cloudConfig?.baiduCookie || '');
      await this.executeTreeScan(job, parsed, scanner, playbackMode);
      return;
    }
    if (parsed.provider === 'quark' || parsed.provider === 'uc') {
      const cookie = parsed.provider === 'quark' ? this.cloudConfig?.quarkCookie || '' : this.cloudConfig?.ucCookie || '';
      const scanner = new QuarkUcPublicScanner(parsed.provider, parsed.shareId, parsed.extractCode || '', cookie);
      await this.executeTreeScan(job, parsed, scanner, playbackMode);
      return;
    }
    // Other cloud drives (Aliyun / 123Pan): use existing provider adapter to list and import
    job.phase = `正在读取 ${parsed.provider} 分享目录与讲义...`;
    const config: SourceConfig = {
      provider: parsed.provider,
      shareUrl: parsed.shareUrl,
      extractCode: parsed.extractCode,
      folderPath: '/',
    };
    const dir = await this.adapters[parsed.provider].listFiles(config, []);
    if (dir.liveMode !== 'live_share' || dir.files.length === 0) {
      throw new ApiError(400, `暂未读取到 ${parsed.provider} 的真实视频目录，请先在「③ 一键网盘配置与切换」配置该网盘凭证后重试`);
    }
    await this.commitBranches(job, parsed, [
      {
        spec: {
          institution: parsed.provider.toUpperCase(),
          year: '2027',
          rawTitle: `${parsed.provider.toUpperCase()} 分享课程合集`,
          folderPath: '/',
          sharedHandouts: [],
        },
        videos: dir.files,
        handouts: dir.handoutFiles ?? [],
      },
    ], playbackMode);
  }

  private async executeTreeScan(
    job: SmartImportJob,
    parsed: ParsedShareInput,
    scanner: ShareTreeScanner,
    playbackMode?: PlaybackMode,
  ): Promise<void> {
    await scanner.init();

    let rootItems = await scanner.listDir();
    let rootNode: RawNode | undefined;
    job.scannedFolders += 1;

    // Unwrap single container folder (e.g. /我的资源 or /事业编) if no videos sit directly at root
    let rootSharedHandouts: RemoteFile[] = [];
    for (let unwrap = 0; unwrap < 2; unwrap++) {
      const rootDirs = rootItems.filter(i => i.isdir);
      const rootFiles = rootItems.filter(i => !i.isdir);
      const rootVideos = rootFiles.filter(f => VIDEO_RE.test(f.name));
      rootSharedHandouts.push(...rootFiles.filter(f => HANDOUT_RE.test(f.name)).map(f => toRemoteFile(f, '')));
      if (rootVideos.length === 0 && rootDirs.length === 1 && !isHandoutDirName(rootDirs[0].name) && !/^【/.test(rootDirs[0].name)) {
        rootNode = rootDirs[0];
        rootItems = await scanner.listDir(rootNode);
        job.scannedFolders += 1;
      } else {
        break;
      }
    }

    const topDirs = rootItems.filter(i => i.isdir);
    const topFiles = rootItems.filter(i => !i.isdir);
    const topVideos = topFiles.filter(f => VIDEO_RE.test(f.name));
    rootSharedHandouts.push(...topFiles.filter(f => HANDOUT_RE.test(f.name)).map(f => toRemoteFile(f, '')));

    const specs: BranchSpec[] = [];

    if (topVideos.length > 0 && topDirs.every(d => isHandoutDirName(d.name))) {
      // Single flat course at root
      const baseFolder = topVideos[0].path.slice(0, topVideos[0].path.lastIndexOf('/')) || '/';
      specs.push({
        institution: '公考名师',
        year: detectYear(baseFolder),
        rawTitle: cleanLabel(baseFolder.split('/').pop() || `${providerInfo[parsed.provider].label}考公课程`),
        folderPath: baseFolder,
        dirNode: rootNode,
        sharedHandouts: rootSharedHandouts,
      });
    } else if (topDirs.length === 0 && topVideos.length === 0 && rootSharedHandouts.length > 0) {
      // Pure flat exam-paper/document share at root
      const baseFolder = rootNode?.path || '/';
      const rawTitle = cleanLabel(rootNode?.name || `${providerInfo[parsed.provider].label}真题资料合集`);
      specs.push({
        institution: resolveInstitution('真题资料', rawTitle),
        year: detectYear(rawTitle),
        rawTitle,
        folderPath: baseFolder,
        dirNode: rootNode,
        sharedHandouts: [],
      });
    } else {
      // Discover multi-branch structure: Institution -> (Year -> Course | Course | Pure-Document Papers)
      job.phase = `发现 ${topDirs.length} 个顶层分支，正在展开机构、考季与真题子目录...`;
      await runPool(topDirs, 4, async topDir => {
        if (isHandoutDirName(topDir.name)) {
          const docs = await scanner.listDir(topDir);
          job.scannedFolders += 1;
          rootSharedHandouts.push(...docs.filter(f => !f.isdir && HANDOUT_RE.test(f.name)).map(f => toRemoteFile(f, '')));
          const rawTitle = cleanLabel(topDir.name);
          specs.push({
            institution: resolveInstitution('真题资料', rawTitle),
            year: detectYear(topDir.name),
            rawTitle,
            folderPath: topDir.path,
            dirNode: topDir,
            sharedHandouts: [],
          });
          return;
        }
        const subItems = await scanner.listDir(topDir);
        job.scannedFolders += 1;
        const subDirs = subItems.filter(i => i.isdir);
        const subFiles = subItems.filter(i => !i.isdir);
        const subVideos = subFiles.filter(f => VIDEO_RE.test(f.name));
        const subDocs = subFiles.filter(f => HANDOUT_RE.test(f.name));
        const instShared = [
          ...rootSharedHandouts,
          ...subDocs.map(f => toRemoteFile(f, topDir.path)),
        ];
        const folderInst = cleanInstitution(topDir.name);

        if ((subVideos.length > 0 && subDirs.every(d => isHandoutDirName(d.name))) || (subDirs.length === 0 && subDocs.length > 0)) {
          const rawTitle = cleanLabel(topDir.name);
          specs.push({
            institution: resolveInstitution(folderInst, rawTitle),
            year: detectYear(topDir.name),
            rawTitle,
            folderPath: topDir.path,
            dirNode: topDir,
            sharedHandouts: instShared,
          });
          return;
        }

        const yearDirs = subDirs.filter(d => isYearFolder(d.name));
        if (yearDirs.length > 0) {
          for (const yd of yearDirs) {
            const yearItems = await scanner.listDir(yd);
            job.scannedFolders += 1;
            const year = detectYear(yd.name);
            const yearShared = [
              ...instShared,
              ...yearItems.filter(f => !f.isdir && HANDOUT_RE.test(f.name)).map(f => toRemoteFile(f, yd.path)),
            ];
            for (const cDir of yearItems.filter(i => i.isdir)) {
              const rawTitle = cleanLabel(cDir.name);
              specs.push({
                institution: resolveInstitution(folderInst, rawTitle),
                year: detectYear(cDir.name) || year,
                rawTitle,
                folderPath: cDir.path,
                dirNode: cDir,
                sharedHandouts: yearShared,
              });
            }
          }
          for (const nonYear of subDirs.filter(d => !isYearFolder(d.name))) {
            const rawTitle = cleanLabel(nonYear.name);
            specs.push({
              institution: resolveInstitution(folderInst, rawTitle),
              year: detectYear(nonYear.name),
              rawTitle,
              folderPath: nonYear.path,
              dirNode: nonYear,
              sharedHandouts: instShared,
            });
          }
        } else if (subDirs.length > 0) {
          // Check if subDirs look like course folders or chapter folders
          const looksLikeChapters = subDirs.every(d => /^(?:第[一二三四五六七八九十\d]+[章讲节]|0?\d[.、_\-\s]|讲义|资料)/i.test(d.name) && !/202[5-9]|班|课|桶|营|套|模板|模版|预测|冲刺|刷题|真题/.test(d.name));
          if (looksLikeChapters) {
            const rawTitle = cleanLabel(topDir.name);
            specs.push({
              institution: resolveInstitution(folderInst, rawTitle),
              year: detectYear(topDir.name),
              rawTitle,
              folderPath: topDir.path,
              dirNode: topDir,
              sharedHandouts: instShared,
            });
          } else {
            for (const cDir of subDirs) {
              const rawTitle = cleanLabel(cDir.name);
              specs.push({
                institution: resolveInstitution(folderInst, rawTitle),
                year: detectYear(cDir.name),
                rawTitle,
                folderPath: cDir.path,
                dirNode: cDir,
                sharedHandouts: instShared,
              });
            }
          }
        }
      });
    }

    job.discoveredBranches = specs.length;
    job.phase = `已识别 ${specs.length} 个分支，正在并发扫描视频课程与无视频真题资料...`;

    const scannedResults: Array<{ spec: BranchSpec; videos: RemoteFile[]; handouts: RemoteFile[] }> = [];
    const paperResults: Array<{ spec: BranchSpec; files: RemoteFile[] }> = [];
    let completedBranches = 0;

    await runPool(specs, 5, async spec => {
      const videos: RemoteFile[] = [];
      const handouts: RemoteFile[] = [];
      let visited = 0;

      const walk = async (node: RawNode | undefined, depth: number) => {
        if (depth > 5 || visited > 120) return;
        visited += 1;
        job.scannedFolders += 1;
        let nodes: RawNode[];
        try {
          nodes = await scanner.listDir(node);
        } catch {
          return;
        }
        for (const child of nodes) {
          if (child.isdir) {
            await walk(child, depth + 1);
          } else if (VIDEO_RE.test(child.name)) {
            videos.push(toRemoteFile(child, spec.folderPath));
          } else if (HANDOUT_RE.test(child.name)) {
            handouts.push(toRemoteFile(child, spec.folderPath));
          }
        }
      };

      await walk(spec.dirNode, 0);
      completedBranches += 1;
      if (videos.length > 0) {
        scannedResults.push({
          spec,
          videos: sortedVideos(videos),
          handouts: sortedHandouts(handouts),
        });
      } else if (handouts.length > 0) {
        paperResults.push({
          spec,
          files: sortedHandouts(handouts),
        });
      }
      job.phase = `正在扫描分支 (${completedBranches}/${specs.length}) · 视频课 ${scannedResults.length} 门 · 无视频真题/资料 ${paperResults.length} 组`;
    });

    if (scannedResults.length === 0 && paperResults.length === 0) {
      throw new ApiError(400, '扫描完成，但该分享链接下未发现视频或真题文档文件');
    }

    await this.commitBranches(job, parsed, scannedResults, playbackMode, paperResults);
  }

  private async commitBranches(
    job: SmartImportJob,
    parsed: ParsedShareInput,
    results: Array<{ spec: BranchSpec; videos: RemoteFile[]; handouts: RemoteFile[] }>,
    playbackMode?: PlaybackMode,
    paperResults: Array<{ spec: BranchSpec; files: RemoteFile[] }> = [],
  ): Promise<void> {
    job.phase = `正在写入 ${results.length} 门视频课与 ${paperResults.length} 组无视频真题资料...`;
    const now = new Date().toISOString();
    const resolvedPlaybackMode: PlaybackMode = playbackMode ?? this.cloudConfig?.defaultPlaybackMode ?? 'baidu_m3u8';
    const previews: SmartImportBranchPreview[] = [];

    let newCount = 0;
    let updatedCount = 0;
    let totalEpisodes = 0;
    let totalHandouts = 0;
    let totalMatchedEpisodes = 0;

    // Sort results deterministically by institution -> year desc -> title
    results.sort((a, b) => {
      const y = b.spec.year.localeCompare(a.spec.year);
      if (y !== 0) return y;
      return a.spec.folderPath.localeCompare(b.spec.folderPath, 'zh-CN', { numeric: true });
    });

    const builtEntries: Array<{ courseId: string; entry: CatalogEntry }> = [];

    for (const { spec, videos, handouts } of results) {
      const hash = createHash('sha1').update(`${parsed.shareId}|${spec.folderPath}`).digest('hex').slice(0, 10);
      const courseId = `${parsed.provider}-auto-${hash}`;
      const sourceId = `src-${courseId}`;
      const prefix = `【${spec.institution}·${spec.year}】`;
      const title = /^【[^·】]+·20\d{2}】/.test(spec.rawTitle) ? spec.rawTitle : `${prefix}${spec.rawTitle}`;
      const fullHint = `${spec.institution} ${spec.rawTitle} ${spec.folderPath}`;
      const examCategory = inferExamCategory(fullHint);
      const { subject, subjectLabel, module } = inferSubjectAndModule(fullHint, examCategory);
      const teacher = inferTeacher(spec.institution, spec.rawTitle);

      const sourceConfig: SourceConfig = {
        provider: parsed.provider,
        shareUrl: parsed.shareUrl,
        extractCode: parsed.extractCode,
        folderPath: spec.folderPath,
      };

      const allHandouts = [...handouts, ...spec.sharedHandouts];
      const topHandoutUrl = allHandouts[0]
        ? buildProviderDeepLink(sourceConfig, allHandouts[0]) || parsed.shareUrl
        : parsed.shareUrl;
      const providerLabel = providerInfo[parsed.provider].label;
      const defaultHandouts = [{
        provider: parsed.provider,
        label: providerLabel,
        url: topHandoutUrl,
        extractCode: parsed.extractCode,
      }];

      const entry = newEntry(
        { title, examCategory, module, teacher, subject, subjectLabel },
        sourceConfig,
        { files: videos, handoutFiles: handouts, liveMode: 'live_share' },
        defaultHandouts,
        { id: courseId, sourceId, updatedAt: now, pollSeconds: 600, views: 0 },
      );
      entry.handoutCatalog = allHandouts;
      entry.course.playbackMode = resolvedPlaybackMode;
      entry.course.published = true;

      const matchMap = matchHandoutsToEpisodes(videos, handouts, spec.sharedHandouts, sourceConfig);
      let matchedCount = 0;
      for (const ep of entry.course.episodes) {
        const match = matchMap.get(ep.remoteFileId);
        if (match && match.files.length > 0) {
          matchedCount += 1;
          ep.handoutFileName = match.primaryName;
          ep.handoutMeta = match.meta;
          ep.handoutFiles = match.files;
          if (match.primaryTransferUrl) {
            ep.handoutLinks = [{
              provider: parsed.provider,
              label: providerLabel,
              url: match.primaryTransferUrl,
              extractCode: parsed.extractCode,
            }];
          }
        } else {
          ep.handoutMeta = handoutMeta(ep);
        }
      }

      totalEpisodes += entry.course.episodes.length;
      totalHandouts += handouts.length;
      totalMatchedEpisodes += matchedCount;
      previews.push({
        title,
        institution: spec.institution,
        year: spec.year,
        examCategory,
        subjectLabel,
        folderPath: spec.folderPath,
        episodeCount: entry.course.episodes.length,
        handoutCount: handouts.length,
        matchedEpisodes: matchedCount,
      });
      builtEntries.push({ courseId, entry });
    }

    // Build ExamPaperCollection records for pure-document / 真题 branches (no videos)
    const builtPapers: ExamPaperCollection[] = [];
    let totalPaperFiles = 0;
    for (const { spec, files } of paperResults) {
      const hash = createHash('sha1').update(`paper|${parsed.shareId}|${spec.folderPath}`).digest('hex').slice(0, 10);
      const paperId = `paper-${parsed.provider}-${hash}`;
      const prefix = `【${spec.institution}·${spec.year}】`;
      const title = /^【[^·】]+·20\d{2}】/.test(spec.rawTitle) ? spec.rawTitle : `${prefix}${spec.rawTitle}`;
      const fullHint = `${spec.institution} ${spec.rawTitle} ${spec.folderPath}`;
      const examCategory = inferExamCategory(fullHint);
      const { subjectLabel } = inferSubjectAndModule(fullHint, examCategory);
      const sourceConfig: SourceConfig = {
        provider: parsed.provider,
        shareUrl: parsed.shareUrl,
        extractCode: parsed.extractCode,
        folderPath: spec.folderPath,
      };
      const paperFiles: ExamPaperFile[] = files.map(f => ({
        id: f.id,
        name: f.name,
        size: f.size,
        folderPath: f.relativeFolder,
        ext: (f.name.split('.').pop() || 'PDF').toUpperCase(),
        transferUrl: buildProviderDeepLink(sourceConfig, f) || parsed.shareUrl,
        modifiedAt: f.modifiedAt,
      }));
      totalPaperFiles += paperFiles.length;
      builtPapers.push({
        id: paperId,
        title,
        institution: spec.institution,
        year: spec.year,
        examCategory,
        subjectLabel,
        provider: parsed.provider,
        shareUrl: parsed.shareUrl,
        extractCode: parsed.extractCode,
        folderPath: spec.folderPath,
        fileCount: paperFiles.length,
        files: paperFiles,
        published: true,
        updatedAt: now,
      });
    }

    let changedCount = 0;
    let newPapersCount = 0;
    let updatedPapersCount = 0;
    const affectedCourseIds = new Set<string>();
    await this.store.update(db => {
      const existingById = new Map(db.catalog.map((e, idx) => [e.course.id, idx]));
      const existingByPath = new Map(
        db.catalog.map((e, idx) => [`${e.source.provider}|${e.source.shareUrl}|${e.source.folderPath}`, idx]),
      );
      for (const { courseId, entry } of builtEntries) {
        const pathKey = `${entry.source.provider}|${entry.source.shareUrl}|${entry.source.folderPath}`;
        const idx = existingById.get(courseId) ?? existingByPath.get(pathKey);
        if (idx !== undefined) {
          const prev = db.catalog[idx];
          affectedCourseIds.add(prev.course.id);
          const isChanged = prev.source.fingerprint !== entry.source.fingerprint
            || prev.course.episodes.length !== entry.course.episodes.length
            || (prev.handoutCatalog?.length ?? 0) !== (entry.handoutCatalog?.length ?? 0);
          if (!isChanged) {
            prev.source.lastSyncedAt = now;
            prev.source.syncStatus = 'synced';
            delete prev.source.errorMessage;
            continue;
          }
          const prevByFile = new Map(prev.course.episodes.map(ep => [ep.remoteFileId, ep]));
          for (const ep of entry.course.episodes) {
            const old = prevByFile.get(ep.remoteFileId);
            if (old) {
              ep.id = old.id;
              if (old.questionBankRef) ep.questionBankRef = old.questionBankRef;
              if (old.questions.length > 0) ep.questions = old.questions;
              if (old.materials) ep.materials = old.materials;
              if (old.parseStatus === 'done') {
                ep.parseStatus = 'done';
                ep.parseProgress = 100;
              }
            }
          }
          prev.source = { ...entry.source, id: prev.source.id, syncStatus: 'changed', lastSyncedAt: now };
          prev.files = entry.files;
          prev.handouts = entry.handouts;
          prev.handoutCatalog = entry.handoutCatalog;
          prev.course.episodes = entry.course.episodes;
          prev.course.published = true;
          prev.course.updatedAt = now;
          updatedCount += 1;
          changedCount += 1;
        } else {
          db.catalog.unshift(entry);
          affectedCourseIds.add(entry.course.id);
          newCount += 1;
          changedCount += 1;
        }
      }

      if (builtPapers.length > 0) {
        db.papers ??= [];
        const paperByKey = new Map(
          db.papers.map((p, idx) => [`${p.provider}|${p.shareUrl}|${p.folderPath}`, idx]),
        );
        for (const paper of builtPapers) {
          const pKey = `${paper.provider}|${paper.shareUrl}|${paper.folderPath}`;
          const existingIdx = paperByKey.get(pKey);
          if (existingIdx !== undefined) {
            const prev = db.papers[existingIdx];
            const prevSig = `${prev.fileCount}:${prev.files.map(f => f.id).join(',')}`;
            const nextSig = `${paper.fileCount}:${paper.files.map(f => f.id).join(',')}`;
            if (prevSig !== nextSig) {
              db.papers[existingIdx] = {
                ...paper,
                id: prev.id,
                published: prev.published,
                pinned: prev.pinned,
              };
              updatedPapersCount += 1;
              changedCount += 1;
            }
          } else {
            db.papers.unshift(paper);
            newPapersCount += 1;
            changedCount += 1;
          }
        }
      }
    });

    const autoCal =
      affectedCourseIds.size > 0
        ? this.onCoursesReady?.([...affectedCourseIds], `分享链接自动导入（${parsed.provider}）`)
        : undefined;
    const calSuffix =
      autoCal && autoCal.queuedHandouts > 0
        ? `；已自动启动后台题库校准（${autoCal.queuedHandouts} 份讲义 / ${autoCal.queuedEpisodes} 集）`
        : '';

    job.importedCourses = newCount;
    job.updatedCourses = updatedCount;
    job.importedEpisodes = totalEpisodes;
    job.importedPapers = newPapersCount + updatedPapersCount;
    job.totalPaperFiles = totalPaperFiles;
    job.totalHandouts = totalHandouts;
    job.matchedEpisodes = totalMatchedEpisodes;
    job.branches = previews;
    job.status = 'done';
    const paperSuffix = builtPapers.length > 0
      ? `；另归入真题区 ${builtPapers.length} 组（共 ${totalPaperFiles} 份文档）`
      : '';
    job.phase = changedCount > 0
      ? `同步完成！新增 ${newCount} 门、更新 ${updatedCount} 门视频课（${totalEpisodes} 集，${totalMatchedEpisodes} 集已对应讲义）${paperSuffix}${calSuffix}`
      : `检测完成：全部 ${results.length} 门视频课与 ${builtPapers.length} 组真题资料均已是最新${calSuffix}`;
    job.finishedAt = now;

    const first = builtEntries[0]?.entry;
    if (changedCount > 0) {
      this.hub.broadcast('share_updated', {
        sourceId: first?.source.id ?? 'papers',
        courseId: first?.course.id ?? 'papers',
        provider: parsed.provider,
        shareUrl: parsed.shareUrl,
        changeSummary: `自动同步更新：新增 ${newCount} 门、更新 ${updatedCount} 门视频课${paperSuffix}`,
        updatedAt: now,
      });
    }
  }
}
