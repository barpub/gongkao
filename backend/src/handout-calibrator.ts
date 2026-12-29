import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Adapters } from './adapters/index.js';
import { browserAgent } from './adapters/metadata.js';
import { exchangeNetdiskCookie, parseCookieString } from './baidu-qr.js';
import type { RuntimeCloudConfig } from './cloud-config.js';
import { locateNearbyHandouts } from './library.js';
import { ApiError, findEpisode, type CatalogEntry, type Database, type RemoteFile } from './model.js';
import {
  clearCloudQuestionCache,
  loadQuestionBankFromCloud,
  uploadQuestionBankToCloud,
  type CloudQuestionBankFile,
} from './question-bank-cloud.js';
import type { JsonStore } from './store.js';
import type { CloudProvider, CourseQuestion, Episode, EpisodeQuestionBankRef, QuestionOption, ShenlunMaterialPage } from './types.js';

const MAX_HANDOUT_BYTES = 25 * 1024 * 1024; // 25 MB safety cap in memory (zero disk storage)

export interface AutoCalibrateResult {
  episode: Episode;
  questionBankRef: EpisodeQuestionBankRef;
  parsedCount: number;
  materialCount: number;
  sourceFileName: string;
  fetchChannel: 'openlist' | 'baidu_pcs' | 'adapter_stream' | 'cloud_cache';
  uploadStorage: 'openlist' | 'baidu_pcs' | 'local';
  remotePath: string;
  parseMode: 'xingce_mcq' | 'shenlun_paper' | 'topic_cards';
  alreadyCalibrated?: boolean;
}

const netdiskCookieCache = new Map<string, { cookie: string; expiresAt: number }>();

async function getBaiduNetdiskCookie(rawCookie: string): Promise<string> {
  if (!rawCookie) return '';
  const jar = parseCookieString(rawCookie);
  const bduss = jar.get('BDUSS') || jar.get('BDUSS_BFESS') || '';
  if (!bduss || bduss.length < 40) return rawCookie;
  if (jar.has('PANPSC') && jar.has('STOKEN')) return rawCookie;
  const cached = netdiskCookieCache.get(bduss);
  if (cached && cached.expiresAt > Date.now()) return cached.cookie;
  const exchanged = await exchangeNetdiskCookie(rawCookie);
  if (exchanged && exchanged.includes('STOKEN=')) {
    netdiskCookieCache.set(bduss, { cookie: exchanged, expiresAt: Date.now() + 6 * 3600_000 });
    return exchanged;
  }
  return rawCookie;
}

const execFileAsync = promisify(execFile);
let ocrToolsAvailable: boolean | null = null;

async function hasOcrTools(): Promise<boolean> {
  if (ocrToolsAvailable !== null) return ocrToolsAvailable;
  try {
    await Promise.all([
      execFileAsync('pdftoppm', ['-v'], { timeout: 5_000 }),
      execFileAsync('tesseract', ['--version'], { timeout: 5_000 }),
    ]);
    ocrToolsAvailable = true;
  } catch {
    ocrToolsAvailable = false;
  }
  return ocrToolsAvailable;
}

async function ocrScannedPdf(buffer: Buffer): Promise<{ pages: string[]; fullText: string } | null> {
  if (!(await hasOcrTools())) return null;
  const workDir = await mkdtemp(join(tmpdir(), `kg-ocr-${randomUUID().slice(0, 8)}-`));
  try {
    const pdfPath = join(workDir, 'input.pdf');
    await writeFile(pdfPath, buffer);
    // Render up to first 10 pages at 130 DPI (crisp Chinese exam text while staying fast on VPS)
    await execFileAsync('pdftoppm', ['-png', '-r', '130', '-f', '1', '-l', '10', pdfPath, join(workDir, 'page')], {
      timeout: 30_000,
    });
    const pngs = (await readdir(workDir))
      .filter(f => /^page-\d+\.png$/i.test(f))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!pngs.length) return null;

    const results: string[] = new Array(pngs.length).fill('');
    let idx = 0;
    const ocrEnv = { ...process.env, OMP_THREAD_LIMIT: '1' };
    const ocrWorker = async () => {
      while (idx < pngs.length) {
        const i = idx++;
        try {
          const { stdout } = await execFileAsync(
            'tesseract',
            [join(workDir, pngs[i]), 'stdout', '-l', 'chi_sim+eng', '--psm', '6'],
            { timeout: 25_000, maxBuffer: 8 * 1024 * 1024, env: ocrEnv },
          );
          // Tesseract inserts spaces between adjacent Chinese characters — collapse them so regexes match cleanly
          results[i] = stdout
            .replace(/\r/g, '')
            .replace(/([\u4e00-\u9fa5，。、；：？！（）【】《》“”‘’])\s+(?=[\u4e00-\u9fa5，。、；：？！（）【】《》“”‘’])/g, '$1')
            .trim();
        } catch {
          // Skip individual page OCR failure and keep other pages
        }
      }
    };
    await Promise.all([ocrWorker(), ocrWorker()]);

    const pages = results.filter(Boolean);
    const fullText = pages.join('\n\n').trim();
    return fullText.length >= 40 ? { pages, fullText } : null;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function isSupportedHandoutName(name: string): boolean {
  return /\.(pdf|docx|pptx)$/i.test(name) && !/勘误|答题卡|激活链接/.test(name);
}

function pickBestHandoutFile(db: Database, entry: CatalogEntry, episode: Episode): RemoteFile | undefined {
  const catalog = entry.handoutCatalog ?? [];
  if (!catalog.length) return undefined;

  // 1. Prefer explicitly matched episode handout files (non-answer / non-errata first).
  if (episode.handoutFiles?.length) {
    const matchedIds = episode.handoutFiles.map(h => h.id);
    const matchedFiles = matchedIds
      .map(id => catalog.find(f => f.id === id))
      .filter((f): f is RemoteFile => Boolean(f && isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES)));
    const primary = matchedFiles.find(f => !/答案|简版解析/.test(f.name)) ?? matchedFiles[0];
    if (primary) return primary;
  }

  // 2. Fall back to directory-proximity lookup around this episode's video path.
  const nearby = locateNearbyHandouts(db, entry.course.id, episode.id);
  for (const group of nearby.groups) {
    const candidate = group.items
      .map(it => catalog.find(f => f.id === it.id))
      .find((f): f is RemoteFile => Boolean(f && isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES) && !/答案/.test(f.name)));
    if (candidate) return candidate;
    const anyCandidate = group.items
      .map(it => catalog.find(f => f.id === it.id))
      .find((f): f is RemoteFile => Boolean(f && isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES)));
    if (anyCandidate) return anyCandidate;
  }

  // 3. Any PDF/DOCX in the course handout catalog under size cap.
  return catalog.find(f => isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES));
}

async function readResponseBuffer(res: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = Number(res.headers.get('content-length') || '0');
  if (lenHeader > maxBytes) {
    await res.body?.cancel();
    throw new ApiError(413, `讲义文件过大（${Math.round(lenHeader / (1024 * 1024))}MB），跳过自动解析`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, '讲义文件超过 25MB 上限，跳过自动解析');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks);
}

async function fetchHandoutBytes(
  entry: CatalogEntry,
  file: RemoteFile,
  adapters: Adapters,
  cloudConfig?: RuntimeCloudConfig,
): Promise<{ buffer: Buffer; channel: 'openlist' | 'baidu_pcs' | 'adapter_stream' }> {
  const { source } = entry;
  const errors: string[] = [];

  // Channel 1: OpenList direct read (if enabled & mounted for this share)
  if (adapters.openlist?.enabled) {
    try {
      const target = await adapters.openlist.resolve(source, file);
      if (target?.url) {
        const res = await fetch(target.url, {
          headers: {
            'user-agent': target.userAgent || browserAgent,
            ...(target.referer ? { referer: target.referer } : {}),
            ...(target.cookie ? { cookie: target.cookie } : {}),
          },
          signal: AbortSignal.timeout(25_000),
        });
        if (res.ok) {
          const buffer = await readResponseBuffer(res, MAX_HANDOUT_BYTES);
          if (buffer.length > 100) return { buffer, channel: 'openlist' };
        }
      }
      } catch (err) {
        const msg = (err as Error).message || '未挂载';
        errors.push(`OpenList(${msg.length > 80 ? '未挂载该目录' : msg})`);
      }
  }

  // Channel 2: Baidu official /api/filemetas signed dlink + User-Agent: pan.baidu.com
  // Prefer fsids=[file.id] FIRST so files still download even after folders were moved/reorganized in Baidu Netdisk!
  if (source.provider === 'baidu' && cloudConfig?.baiduCookie) {
    try {
      const cookie = await getBaiduNetdiskCookie(cloudConfig.baiduCookie);
      let dlink: string | undefined;
      let resolvedPath = file.fullPath;

      // 2a-1. Query by numeric fs_id first (resilient to folder moves)
      if (/^\d+$/.test(String(file.id || ''))) {
        const fsidUrl = `https://pan.baidu.com/api/filemetas?dlink=1&fsids=${encodeURIComponent(`[${file.id}]`)}&web=1&app_id=250528&clienttype=0`;
        const metaRes = await fetch(fsidUrl, {
          headers: { 'user-agent': browserAgent, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(12_000),
        });
        const metaJson = (await metaRes.json().catch(() => ({}))) as {
          errno?: number;
          info?: Array<{ dlink?: string; path?: string; errno?: number }>;
        };
        if (metaJson.info?.[0]?.dlink) {
          dlink = metaJson.info[0].dlink;
          if (metaJson.info[0].path) resolvedPath = metaJson.info[0].path;
        }
      }

      // 2a-2. Fallback: query by fullPath
      if (!dlink && file.fullPath) {
        const metaUrl = `https://pan.baidu.com/api/filemetas?dlink=1&target=${encodeURIComponent(JSON.stringify([file.fullPath]))}&web=1&app_id=250528&clienttype=0`;
        const metaRes = await fetch(metaUrl, {
          headers: { 'user-agent': browserAgent, Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(12_000),
        });
        const metaJson = (await metaRes.json().catch(() => ({}))) as {
          errno?: number;
          info?: Array<{ dlink?: string; path?: string }>;
        };
        if (metaJson.info?.[0]?.dlink) {
          dlink = metaJson.info[0].dlink;
          if (metaJson.info[0].path) resolvedPath = metaJson.info[0].path;
        }
      }

      if (dlink) {
        const res = await fetch(dlink, {
          headers: { 'user-agent': 'pan.baidu.com', Cookie: cookie, Referer: 'https://pan.baidu.com/disk/main' },
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) {
          const buffer = await readResponseBuffer(res, MAX_HANDOUT_BYTES);
          if (buffer.length > 100) return { buffer, channel: 'baidu_pcs' };
        } else {
          errors.push(`Baidu dlink HTTP ${res.status}`);
        }
      }

      // 2b. Direct PCS download with pan.baidu.com UA fallback
      if (resolvedPath) {
        const dlUrl = `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&app_id=250528&path=${encodeURIComponent(resolvedPath)}`;
        const res = await fetch(dlUrl, {
          headers: { 'user-agent': 'pan.baidu.com', Cookie: cookie },
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) {
          const buffer = await readResponseBuffer(res, MAX_HANDOUT_BYTES);
          if (buffer.length > 100) return { buffer, channel: 'baidu_pcs' };
        } else {
          errors.push(`Baidu PCS HTTP ${res.status}`);
        }
      }
    } catch (err) {
      errors.push(`Baidu PCS: ${(err as Error).message}`);
    }
  }

  // Channel 3: Native provider adapter download URL (Quark / UC / Aliyun / 123Pan when configured)
  const adapter = adapters[source.provider];
  if (adapter?.canStream?.(source)) {
    try {
      const target = await adapter.resolveStreamUrl(source, file);
      if (target?.url) {
        const res = await fetch(target.url, {
          headers: {
            'user-agent': target.userAgent || browserAgent,
            ...(target.referer ? { referer: target.referer } : {}),
            ...(target.cookie ? { cookie: target.cookie } : {}),
          },
          signal: AbortSignal.timeout(25_000),
        });
        if (res.ok) {
          const buffer = await readResponseBuffer(res, MAX_HANDOUT_BYTES);
          if (buffer.length > 100) return { buffer, channel: 'adapter_stream' };
        }
      }
    } catch (err) {
      errors.push(`${source.provider}: ${(err as Error).message}`);
    }
  }

  throw new ApiError(
    502,
    `无法从网盘或 OpenList 读取讲义《${file.name}》${errors.length ? `（${errors[0]}）` : '（请先在后台扫码登录网盘或挂载 OpenList）'}`,
  );
}

async function extractHandoutText(fileName: string, buffer: Buffer): Promise<{ pages: string[]; fullText: string }> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.docx')) {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(buffer);
    const docXml = await zip.file('word/document.xml')?.async('string');
    if (!docXml) throw new ApiError(422, 'DOCX 讲义缺少正文内容');
    const text = docXml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:tab\/>/g, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\r/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { pages: [text], fullText: text };
  }

  if (lower.endsWith('.pptx')) {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = Object.keys(zip.files)
      .filter(k => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (!slideFiles.length) throw new ApiError(422, 'PPTX 讲义缺少幻灯片内容');
    const pages: string[] = [];
    for (const sf of slideFiles) {
      const xml = await zip.file(sf)?.async('string');
      if (!xml) continue;
      const runs = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
        .map(m =>
          m[1]
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .trim(),
        )
        .filter(Boolean);
      const slideText = runs.join('\n').trim();
      if (slideText) pages.push(slideText);
    }
    const fullText = pages.join('\n\n').trim();
    if (fullText.length < 20) throw new ApiError(422, 'PPTX 讲义为纯图片，无法提取文字');
    return { pages, fullText };
  }

  // Verify PDF magic header before handing to PDF.js
  const head = buffer.subarray(0, 1024).toString('latin1');
  if (!head.includes('%PDF-')) {
    throw new ApiError(422, '网盘返回的不是有效 PDF 文件（可能已失效或需更新凭证）');
  }
  const { extractText } = await import('unpdf');
  const result = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = (Array.isArray(result.text) ? result.text : [String(result.text || '')])
    .map(p => p.replace(/\r/g, '').trim())
    .filter(Boolean);
  const fullText = pages.join('\n\n').trim();
  if (fullText.length < 40) {
    // Scanned image-only PDF: automatically run local Chinese+English OCR (pdftoppm + tesseract)
    const ocrResult = await ocrScannedPdf(buffer).catch(() => null);
    if (ocrResult) return ocrResult;
    throw new ApiError(422, '该 PDF 为纯图片扫描版，暂无法直接提取文字（可点击「转存讲义」查看原件）');
  }
  return { pages, fullText };
}

function cleanText(s: string): string {
  return s
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectModule(courseTitle: string, fileName: string, snippet: string): string {
  const text = `${courseTitle} ${fileName} ${snippet.slice(0, 120)}`;
  if (/资料分析/.test(text)) return '资料分析';
  if (/数量关系|数列|工程问题|行程问题/.test(text)) return '数量关系';
  if (/判断推理|图形推理|逻辑判断|类比推理|定义判断/.test(text)) return '判断推理';
  if (/言语理解|选词填空|片段阅读|逻辑填空/.test(text)) return '言语理解';
  if (/申论|给定材料|归纳概括|应用文|大作文/.test(text)) return '申论';
  if (/综应|综合应用/.test(text)) return '综合应用';
  if (/职测/.test(text)) return '职测';
  if (/时政|政治局|全会|政府工作报告|中央一号/.test(text)) return '时政热点';
  if (/政治理论|习近平|马克思主义/.test(text)) return '政治理论';
  if (/公基|公共基础/.test(text)) return '公共基础';
  if (/公安|公专|警务/.test(text)) return '公安专业';
  return '高频考点';
}

function assignTimestamps(questions: CourseQuestion[], durationSec: number): CourseQuestion[] {
  const safeDur = Math.max(durationSec || 2400, questions.length * 60);
  const span = Math.floor(safeDur / Math.max(1, questions.length));
  return questions.map((q, idx) => {
    const startSec = idx * span;
    const endSec = idx === questions.length - 1 ? safeDur : (idx + 1) * span;
    return {
      ...q,
      id: idx + 1,
      startSec,
      endSec,
      anchors: [
        { label: '定位本题', timeSec: startSec },
        { label: '核心讲解', timeSec: Math.min(endSec - 1, startSec + Math.floor(span * 0.45)) },
      ],
    };
  });
}

/**
 * Mode A: Parse real A/B/C/D multiple-choice exam questions from handout text.
 */
function parseMultipleChoiceQuestions(
  fullText: string,
  courseTitle: string,
  fileName: string,
  durationSec: number,
): CourseQuestion[] {
  const normalized = fullText
    .replace(/\r/g, '\n')
    .replace(/([A-D])\s*[.、．]\s*/g, '\n$1. ')
    .replace(/(?:^|\n)\s*(?:【例\s*(\d+)】|例\s*(\d+)\s*[.、:：]|(\d{1,3})\s*[.、．]\s*(?=[（(【\u4e00-\u9fa5]))/g, '\n<<<Q>>>');

  const blocks = normalized.split('<<<Q>>>').slice(1);
  const questions: CourseQuestion[] = [];

  for (const rawBlock of blocks) {
    if (questions.length >= 40) break;
    const block = cleanText(rawBlock);
    if (block.length < 18) continue;

    // Require at least A. and B. options to qualify as a genuine multiple-choice question
    const optA = block.search(/(?:^|\n)A\.\s+/);
    const optB = block.search(/(?:^|\n)B\.\s+/);
    if (optA < 6 || optB <= optA) continue;

    const stem = cleanText(block.slice(0, optA)).slice(0, 480);
    if (stem.length < 6) continue;

    const rest = block.slice(optA);
    // Split off answer/analysis section if present
    const ansIdx = rest.search(/(?:【?(?:参考)?答案】?[:：]?|【?解析】?[:：]?)/);
    const optPart = ansIdx > 0 ? rest.slice(0, ansIdx) : rest;
    const ansPart = ansIdx > 0 ? rest.slice(ansIdx) : '';

    const options: QuestionOption[] = [];
    const optRegex = /(?:^|\n)([A-D])\.\s+([\s\S]*?)(?=(?:\n[A-D]\.\s+)|$)/g;
    let m: RegExpExecArray | null;
    while ((m = optRegex.exec(optPart)) !== null) {
      const key = m[1] as QuestionOption['key'];
      const text = cleanText(m[2]).replace(/\n+/g, ' ').slice(0, 180);
      if (text && !options.some(o => o.key === key)) {
        options.push({ key, text });
      }
    }
    if (options.length < 2) continue;

    const correctMatch = ansPart.match(/(?:答案】?[:：\s]*|选\s*)([A-D])/);
    const analysisClean = cleanText(
      ansPart.replace(/【?(?:参考)?答案】?[:：\s]*[A-D]\s*/i, '').replace(/^【?解析】?[:：\s]*/, ''),
    ).slice(0, 500);

    questions.push({
      id: questions.length + 1,
      type: 'xingce',
      startSec: 0,
      endSec: 0,
      module: detectModule(courseTitle, fileName, stem),
      source: fileName.replace(/\.(pdf|docx)$/i, '').slice(0, 36),
      stem,
      options,
      correct: correctMatch?.[1] || 'A',
      analysis: analysisClean || '请结合左侧视频老师的逐项辨析核对本题思路（可在后台进一步精修答案与时间点）。',
      anchors: [],
    });
  }

  return questions.length >= 2 ? assignTimestamps(questions, durationSec) : [];
}

/**
 * Mode B: Parse Shenlun (申论) materials + essay prompts.
 */
function parseShenlunHandout(
  fullText: string,
  courseTitle: string,
  fileName: string,
  durationSec: number,
): { questions: CourseQuestion[]; materials: ShenlunMaterialPage[] } | null {
  const hasMaterials = /给定(?:材料|资料)\s*[一二三四五六七八九十\d]/.test(fullText);
  if (!hasMaterials) return null;

  const materials: ShenlunMaterialPage[] = [];
  const matRegex = /(给定(?:材料|资料)\s*[一二三四五六七八九十\d]+)([\s\S]*?)(?=(?:给定(?:材料|资料)\s*[一二三四五六七八九十\d]+)|(?:作答要求|申论要求|【题目】)|$)/g;
  let m: RegExpExecArray | null;
  while ((m = matRegex.exec(fullText)) !== null && materials.length < 12) {
    const label = m[1].trim();
    const body = cleanText(m[2]);
    if (body.length < 40) continue;
    const paragraphs = body
      .split(/\n+/)
      .map(p => p.trim())
      .filter(p => p.length > 4)
      .slice(0, 24);
    materials.push({
      id: `m${materials.length + 1}`,
      title: label,
      fullTitle: `${label} · ${fileName.replace(/\.(pdf|docx)$/i, '').slice(0, 24)}（约 ${body.length} 字）`,
      paragraphs,
    });
  }

  const reqIdx = fullText.search(/作答要求|申论要求|【作答要求】/);
  const reqText = reqIdx >= 0 ? fullText.slice(reqIdx) : '';
  const questions: CourseQuestion[] = [];
  const qRegex = /(?:^|\n)\s*(?:[一二三四五六]、|（[一二三四五六]）|第[一二三四五六]题|[1-6]\s*[.、])\s*([^\n]{8,}[\s\S]*?)(?=(?:\n\s*(?:[一二三四五六]、|（[一二三四五六]）|第[一二三四五六]题|[1-6]\s*[.、]))|$)/g;
  let qm: RegExpExecArray | null;
  while ((qm = qRegex.exec(reqText)) !== null && questions.length < 8) {
    const stem = cleanText(qm[1]).slice(0, 420);
    if (stem.length < 10) continue;
    const limitMatch = stem.match(/(?:不超过|不少于|字数在?)\s*\d+\s*[-~至]?\s*\d*\s*字/);
    const scoreMatch = stem.match(/(\d+\s*分)/);
    questions.push({
      id: questions.length + 1,
      type: 'shenlun',
      startSec: 0,
      endSec: 0,
      module: detectModule(courseTitle, fileName, stem),
      source: fileName.replace(/\.(pdf|docx)$/i, '').slice(0, 32),
      stem,
      requirement: limitMatch?.[0] || '按题干要求作答',
      scoreBadge: scoreMatch?.[1] || '申论大题',
      keyPoints: ['结合上方「给定材料」独立分页逐段提炼核心采分点，并对照视频讲解完善作答框架。'],
      analysis: '已从网盘讲义自动提取本题与独立材料页，可切换上方「给定材料」分页对照阅读。',
      anchors: [],
    });
  }

  if (materials.length === 0) return null;
  if (questions.length === 0) {
    questions.push({
      id: 1,
      type: 'shenlun',
      startSec: 0,
      endSec: durationSec,
      module: '申论精讲',
      source: fileName.replace(/\.(pdf|docx)$/i, '').slice(0, 32),
      stem: `请结合本课《${fileName.replace(/\.(pdf|docx)$/i, '')}》中的 ${materials.length} 则给定材料，跟随视频梳理核心论点与规范表达。`,
      requirement: '随堂练习',
      scoreBadge: `${materials.length} 则材料`,
      keyPoints: materials.slice(0, 4).map(mp => mp.fullTitle),
      analysis: '已在右侧「给定材料」标签页完整载入讲义材料，方便边听视频边翻阅。',
      anchors: [],
    });
  }

  return { questions: assignTimestamps(questions, durationSec), materials };
}

/**
 * Mode C: Parse structured lecture/current-affairs handouts (e.g. 马克时政梳理 `专题一 / 一、 / 1.`) into synced study cards!
 */
function parseTopicCards(
  pages: string[],
  fullText: string,
  courseTitle: string,
  fileName: string,
  durationSec: number,
): CourseQuestion[] {
  const headingRe = /(?:^|\n)\s*((?:专题[一二三四五六七八九十\d]+|第[一二三四五六七八九十\d]+[章讲节部分]|[一二三四五六七八九十]+、|【[^】]{2,24}】)[^\n]{0,60})/g;
  const matches = [...fullText.matchAll(headingRe)];

  const sections: Array<{ title: string; body: string }> = [];
  if (matches.length >= 2) {
    for (let i = 0; i < matches.length && sections.length < 30; i++) {
      const start = matches[i].index ?? 0;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? fullText.length) : fullText.length;
      const title = cleanText(matches[i][1]).replace(/\n+/g, ' ').slice(0, 60);
      const body = cleanText(fullText.slice(start + matches[i][0].length, end));
      if (body.length < 25) continue;
      sections.push({ title, body });
    }
  }

  // Fallback to page-by-page breakdown if no explicit Chinese headings were matched.
  if (sections.length < 2) {
    for (let i = 0; i < pages.length && sections.length < 24; i++) {
      const body = cleanText(pages[i]);
      if (body.length < 30) continue;
      const firstLine = body.split('\n').find(l => l.trim().length >= 4)?.trim() || `讲义第 ${i + 1} 页要点`;
      sections.push({
        title: `P${i + 1} · ${firstLine.slice(0, 42)}`,
        body,
      });
    }
  }

  const mod = detectModule(courseTitle, fileName, fullText);
  const srcName = fileName.replace(/\.(pdf|docx)$/i, '').slice(0, 32);

  const cards: CourseQuestion[] = sections.map((sec, idx) => {
    const sentences = sec.body
      .split(/[。\n]+/)
      .map(s => s.trim())
      .filter(s => s.length >= 10 && s.length <= 160);
    const points = sentences.slice(0, 4);
    return {
      id: idx + 1,
      type: 'shenlun',
      startSec: 0,
      endSec: 0,
      module: mod,
      source: srcName,
      stem: `【考点 ${idx + 1}】${sec.title}`,
      scoreBadge: '讲义自动切分',
      requirement: `共 ${sec.body.length} 字 · 随堂核心要点`,
      keyPoints: points.length ? points : [sec.body.slice(0, 140)],
      analysis: sec.body.slice(0, 650),
      anchors: [],
    };
  });

  return assignTimestamps(cards, durationSec);
}

export async function autoCalibrateEpisodeFromHandout(
  db: Database,
  courseId: string,
  episodeId: string,
  adapters: Adapters,
  cloudConfig?: RuntimeCloudConfig,
  options?: { force?: boolean; durationSec?: number },
): Promise<AutoCalibrateResult> {
  const entry = findEpisode(db, courseId, episodeId);
  const { course, episode } = entry;

  if (options?.durationSec && Number.isFinite(options.durationSec) && options.durationSec > 30) {
    episode.durationSec = Math.floor(options.durationSec);
  }

  if (!options?.force && episode.questionBankRef && episode.questionBankRef.storage !== 'local') {
    try {
      const cloudDoc = await loadQuestionBankFromCloud(episode.questionBankRef, cloudConfig);
      const hydrated: Episode = {
        ...episode,
        questions: cloudDoc.questions,
        ...(cloudDoc.materials?.length ? { materials: cloudDoc.materials } : {}),
        parseStatus: 'done',
        parseProgress: 100,
      };
      return {
        episode: hydrated,
        questionBankRef: episode.questionBankRef,
        parsedCount: cloudDoc.questions.length,
        materialCount: cloudDoc.materials?.length ?? 0,
        sourceFileName: episode.questionBankRef.sourceHandoutName,
        fetchChannel: 'cloud_cache',
        uploadStorage: episode.questionBankRef.storage,
        remotePath: episode.questionBankRef.remotePath,
        parseMode: episode.questionBankRef.parseMode,
        alreadyCalibrated: true,
      };
    } catch {
      // Cloud file missing/stale -> fall through to re-extract & re-upload automatically!
      clearCloudQuestionCache(episode.questionBankRef.remotePath);
    }
  }

  if (!options?.force && episode.parseStatus === 'done' && episode.questions.length > 0 && !episode.questionBankRef) {
    // Existing inline questions -> upgrade by uploading to cloud drive and auto-binding questionBankRef!
    const parseMode: AutoCalibrateResult['parseMode'] = episode.materials?.length
      ? 'shenlun_paper'
      : episode.questions[0]?.options?.length
        ? 'xingce_mcq'
        : 'topic_cards';
    const now = new Date().toISOString();
    const cloudPayload: CloudQuestionBankFile = {
      schema: 'kaogong-questions/v1',
      courseId: course.id,
      episodeId: episode.id,
      episodeTitle: episode.title,
      remoteFileId: episode.remoteFileId,
      remoteFileName: episode.remoteFileName,
      durationSec: episode.durationSec || 2400,
      sourceHandoutName: episode.handoutFileName,
      parseMode,
      generatedAt: now,
      questions: episode.questions,
      ...(episode.materials?.length ? { materials: episode.materials } : {}),
    };
    const questionBankRef = await uploadQuestionBankToCloud(cloudPayload, adapters, cloudConfig);
    episode.questionBankRef = questionBankRef;
    return {
      episode,
      questionBankRef,
      parsedCount: episode.questions.length,
      materialCount: episode.materials?.length ?? 0,
      sourceFileName: episode.handoutFileName,
      fetchChannel: 'cloud_cache',
      uploadStorage: questionBankRef.storage,
      remotePath: questionBankRef.remotePath,
      parseMode,
      alreadyCalibrated: false,
    };
  }

  const handoutFile = pickBestHandoutFile(db, entry, episode);
  if (!handoutFile) {
    throw new ApiError(404, '本课程未找到可读取的 PDF/DOCX 配套讲义，无法自动解析题目');
  }

  const { buffer, channel } = await fetchHandoutBytes(entry, handoutFile, adapters, cloudConfig);
  const { pages, fullText } = await extractHandoutText(handoutFile.name, buffer);
  const durationSec = episode.durationSec || 2400;

  let questions: CourseQuestion[] = [];
  let materials: ShenlunMaterialPage[] | undefined;
  let parseMode: AutoCalibrateResult['parseMode'] = 'topic_cards';

  // 1. Try Shenlun parser first if course is shenlun or handout has 给定材料
  const shenlunParsed = parseShenlunHandout(fullText, course.title, handoutFile.name, durationSec);
  if (shenlunParsed && (episode.subject === 'shenlun' || shenlunParsed.materials.length >= 2)) {
    questions = shenlunParsed.questions;
    materials = shenlunParsed.materials;
    parseMode = 'shenlun_paper';
  } else {
    // 2. Try multiple-choice question parser (A/B/C/D)
    const mcqs = parseMultipleChoiceQuestions(fullText, course.title, handoutFile.name, durationSec);
    if (mcqs.length >= 2) {
      questions = mcqs;
      parseMode = 'xingce_mcq';
    } else {
      // 3. Fall back to structured topic/keypoint cards (great for 时政 / 理论精讲讲义!)
      questions = parseTopicCards(pages, fullText, course.title, handoutFile.name, durationSec);
      parseMode = 'topic_cards';
    }
  }

  if (questions.length === 0) {
    throw new ApiError(422, `已读取讲义《${handoutFile.name}》，但未能识别到可切分的题目或专题段落`);
  }

  const now = new Date().toISOString();
  const cloudPayload: CloudQuestionBankFile = {
    schema: 'kaogong-questions/v1',
    courseId: course.id,
    episodeId: episode.id,
    episodeTitle: episode.title,
    remoteFileId: episode.remoteFileId,
    remoteFileName: episode.remoteFileName,
    durationSec,
    sourceHandoutName: handoutFile.name,
    parseMode,
    generatedAt: now,
    questions,
    ...(materials?.length ? { materials } : {}),
  };

  if (episode.questionBankRef?.remotePath) {
    clearCloudQuestionCache(episode.questionBankRef.remotePath);
  }
  const questionBankRef = await uploadQuestionBankToCloud(cloudPayload, adapters, cloudConfig);

  episode.questions = questions;
  if (materials?.length) {
    episode.materials = materials;
  }
  episode.questionBankRef = questionBankRef;
  episode.parseStatus = 'done';
  episode.parseProgress = 100;
  episode.handoutFileName = handoutFile.name;
  course.updatedAt = now;

  return {
    episode,
    questionBankRef,
    parsedCount: questions.length,
    materialCount: materials?.length ?? 0,
    sourceFileName: handoutFile.name,
    fetchChannel: channel,
    uploadStorage: questionBankRef.storage,
    remotePath: questionBankRef.remotePath,
    parseMode,
  };
}

export interface WholeSiteCalibrationLog {
  time: string;
  message: string;
  ok: boolean;
}

export interface WholeSiteCalibrationStatus {
  running: boolean;
  stopRequested: boolean;
  startedAt?: string;
  finishedAt?: string;
  totalEpisodes: number;
  alreadyCalibratedEpisodes: number;
  pendingEpisodes: number;
  uniqueHandoutsTotal: number;
  uniqueHandoutsProcessed: number;
  uniqueHandoutsSucceeded: number;
  uniqueHandoutsFailed: number;
  episodesNewlyBound: number;
  currentCourseTitle?: string;
  currentHandoutName?: string;
  recentLogs: WholeSiteCalibrationLog[];
}

interface PendingHandoutTask {
  groupKey: string;
  courseId: string;
  courseTitle: string;
  subject: Episode['subject'];
  source: CatalogEntry['source'];
  handoutFile: RemoteFile;
  fallbackFiles: RemoteFile[];
  episodes: Array<{ episodeId: string; title: string; durationSec: number; remoteFileId: string; remoteFileName: string }>;
}

/**
 * Background deduplicated whole-site calibrator:
 * - Groups uncalibrated episodes by unique handout file ID (8x+ fewer downloads!)
 * - Downloads & parses each unique PDF/DOCX ONCE, uploads ONE shared `.kgq.json` via OpenList / Baidu PCS
 * - Auto-binds `questionBankRef` to every episode sharing that handout & flushes `store.json` in batches (zero local question bloat)
 * - Supports automatic dynamic enqueue after pasting a new share link (`enqueueCourses`)
 * - Resumable & stoppable cleanly with live status polling.
 */
export class WholeSiteCalibrator {
  private running = false;
  private stopRequested = false;
  private startedAt?: string;
  private finishedAt?: string;
  private uniqueHandoutsTotal = 0;
  private uniqueHandoutsProcessed = 0;
  private uniqueHandoutsSucceeded = 0;
  private uniqueHandoutsFailed = 0;
  private episodesNewlyBound = 0;
  private currentCourseTitle?: string;
  private currentHandoutName?: string;
  private recentLogs: WholeSiteCalibrationLog[] = [];
  private activeTasks: PendingHandoutTask[] = [];
  private activeKeys = new Set<string>();

  constructor(
    private readonly store: JsonStore,
    private readonly adapters?: Adapters,
    private readonly cloudConfig?: RuntimeCloudConfig,
  ) {}

  private log(message: string, ok: boolean) {
    this.recentLogs.unshift({ time: new Date().toISOString(), message, ok });
    if (this.recentLogs.length > 40) this.recentLogs.length = 40;
  }

  private computeCatalogCounts() {
    let totalEpisodes = 0;
    let alreadyCalibratedEpisodes = 0;
    for (const entry of this.store.data.catalog) {
      if (entry.course.published === false) continue;
      for (const ep of entry.course.episodes) {
        totalEpisodes++;
        if ((ep.questionBankRef && ep.questionBankRef.storage !== 'local') || ep.questions.length > 0) {
          alreadyCalibratedEpisodes++;
        }
      }
    }
    return {
      totalEpisodes,
      alreadyCalibratedEpisodes,
      pendingEpisodes: Math.max(0, totalEpisodes - alreadyCalibratedEpisodes),
    };
  }

  getStatus(): WholeSiteCalibrationStatus {
    const counts = this.computeCatalogCounts();
    return {
      running: this.running,
      stopRequested: this.stopRequested,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      ...counts,
      uniqueHandoutsTotal: this.uniqueHandoutsTotal,
      uniqueHandoutsProcessed: this.uniqueHandoutsProcessed,
      uniqueHandoutsSucceeded: this.uniqueHandoutsSucceeded,
      uniqueHandoutsFailed: this.uniqueHandoutsFailed,
      episodesNewlyBound: this.episodesNewlyBound,
      currentCourseTitle: this.currentCourseTitle,
      currentHandoutName: this.currentHandoutName,
      recentLogs: this.recentLogs.slice(0, 20),
    };
  }

  stop(): WholeSiteCalibrationStatus {
    if (this.running) {
      this.stopRequested = true;
      this.log('管理员已请求暂停全站批量校准，正在保存已完成进度...', true);
    }
    return this.getStatus();
  }

  private buildTasks(options?: { force?: boolean; provider?: CloudProvider | 'all'; courseIds?: string[] }): PendingHandoutTask[] {
    const force = Boolean(options?.force);
    const providerFilter = options?.provider && options.provider !== 'all' ? options.provider : undefined;
    const courseIdSet = options?.courseIds?.length ? new Set(options.courseIds) : undefined;
    const byKey = new Map<string, PendingHandoutTask>();

    // Prioritize pinned & visible top courses first so homepage courses finish in the first minute!
    const entries = [...this.store.data.catalog]
      .filter(e =>
        e.course.published !== false &&
        (!providerFilter || e.source.provider === providerFilter) &&
        (!courseIdSet || courseIdSet.has(e.course.id)),
      )
      .sort((a, b) => Number(Boolean(b.course.pinned)) - Number(Boolean(a.course.pinned)));

    const openlistEnabled = Boolean(this.adapters?.openlist?.enabled);
    for (const entry of entries) {
      const { course, source } = entry;
      const catalog = entry.handoutCatalog ?? [];
      if (!catalog.length) continue;

      // Skip providers without any download credentials configured (e.g. Quark without Cookie or OpenList mount)
      const adapter = this.adapters?.[source.provider];
      const hasBaiduCred = source.provider === 'baidu' && Boolean(this.cloudConfig?.baiduCookie);
      const hasAdapterCred = Boolean(adapter?.canStream?.(source));
      if (!hasBaiduCred && !hasAdapterCred && !openlistEnabled) continue;

      const supportedPdfs = catalog.filter(
        f => isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES),
      );
      if (!supportedPdfs.length) continue;
      // Prefer DOCX or non-answer PDFs as fallback candidates
      const orderedFallbacks = [...supportedPdfs].sort((a, b) => {
        const aDocx = a.name.toLowerCase().endsWith('.docx') ? 0 : 1;
        const bDocx = b.name.toLowerCase().endsWith('.docx') ? 0 : 1;
        if (aDocx !== bDocx) return aDocx - bDocx;
        const aAns = /答案|简版解析/.test(a.name) ? 1 : 0;
        const bAns = /答案|简版解析/.test(b.name) ? 1 : 0;
        return aAns - bAns;
      });
      const fallbackPdf = orderedFallbacks[0];
      const byFileId = new Map(catalog.map(file => [file.id, file]));

      for (const ep of course.episodes) {
        if (!force && ((ep.questionBankRef && ep.questionBankRef.storage !== 'local') || ep.questions.length > 0)) {
          continue;
        }
        let matched: RemoteFile[] = [];
        if (ep.handoutFiles?.length) {
          matched = ep.handoutFiles
            .map(h => byFileId.get(h.id))
            .filter((f): f is RemoteFile => Boolean(f && isSupportedHandoutName(f.name) && (!f.size || f.size <= MAX_HANDOUT_BYTES)));
        }
        const chosen = matched.find(f => !/答案|简版解析/.test(f.name)) ?? matched[0] ?? fallbackPdf;
        if (!chosen) continue;

        const groupKey = `${course.id}:${chosen.id}`;
        let task = byKey.get(groupKey);
        if (!task) {
          const alternates = matched.filter(file => file.id !== chosen.id).slice(0, 2);
          for (const file of orderedFallbacks) {
            if (alternates.length === 2) break;
            if (file.id !== chosen.id && !matched.some(item => item.id === file.id)) alternates.push(file);
          }
          task = {
            groupKey,
            courseId: course.id,
            courseTitle: course.title,
            subject: ep.subject,
            source: structuredClone(source),
            handoutFile: structuredClone(chosen),
            fallbackFiles: alternates.map(f => structuredClone(f)),
            episodes: [],
          };
          byKey.set(groupKey, task);
        }
        task.episodes.push({
          episodeId: ep.id,
          title: ep.title,
          durationSec: ep.durationSec || 2400,
          remoteFileId: ep.remoteFileId,
          remoteFileName: ep.remoteFileName,
        });
      }
    }

    return [...byKey.values()];
  }

  /**
   * Automatically enqueue newly imported or updated courses right after pasting a share link.
   * Safe to call whether the calibrator is idle or already running.
   */
  enqueueCourses(courseIds: string[], reason = '新分享链接导入'): { queuedHandouts: number; queuedEpisodes: number } {
    if (!courseIds.length || !this.adapters) return { queuedHandouts: 0, queuedEpisodes: 0 };
    const tasks = this.buildTasks({ courseIds });
    if (!tasks.length) return { queuedHandouts: 0, queuedEpisodes: 0 };

    if (this.running && !this.stopRequested) {
      const fresh = tasks.filter(t => !this.activeKeys.has(t.groupKey));
      if (!fresh.length) return { queuedHandouts: 0, queuedEpisodes: 0 };
      for (const t of fresh) {
        this.activeKeys.add(t.groupKey);
        this.activeTasks.push(t);
      }
      this.uniqueHandoutsTotal += fresh.length;
      const eps = fresh.reduce((s, t) => s + t.episodes.length, 0);
      this.log(`📌 ${reason}：已自动追加 ${fresh.length} 份讲义（覆盖 ${eps} 集）到后台校准队列`, true);
      return { queuedHandouts: fresh.length, queuedEpisodes: eps };
    }

    this.launchQueue(tasks, `📌 ${reason}：自动启动后台校准，共 ${tasks.length} 份唯一讲义`);
    return {
      queuedHandouts: tasks.length,
      queuedEpisodes: tasks.reduce((s, t) => s + t.episodes.length, 0),
    };
  }

  start(options?: { force?: boolean; provider?: CloudProvider | 'all' }): WholeSiteCalibrationStatus {
    if (this.running) return this.getStatus();
    if (!this.adapters) throw new ApiError(500, '网盘适配器未初始化');

    const tasks = this.buildTasks(options);
    const totalTargetedEps = tasks.reduce((sum, t) => sum + t.episodes.length, 0);
    this.launchQueue(tasks, `启动全站去重批量校准：共 ${tasks.length} 份唯一讲义，覆盖 ${totalTargetedEps} 集视频`);
    return this.getStatus();
  }

  private launchQueue(tasks: PendingHandoutTask[], startMessage: string) {
    this.running = true;
    this.stopRequested = false;
    this.startedAt = new Date().toISOString();
    this.finishedAt = undefined;
    this.activeTasks = [...tasks];
    this.activeKeys = new Set(tasks.map(t => t.groupKey));
    this.uniqueHandoutsTotal = tasks.length;
    this.uniqueHandoutsProcessed = 0;
    this.uniqueHandoutsSucceeded = 0;
    this.uniqueHandoutsFailed = 0;
    this.episodesNewlyBound = 0;
    this.currentCourseTitle = undefined;
    this.currentHandoutName = undefined;
    this.recentLogs = [];

    this.log(startMessage, true);

    void this.runQueue().catch(err => {
      this.log(`全站批量校准异常终止：${(err as Error).message}`, false);
      this.running = false;
      this.finishedAt = new Date().toISOString();
    });
  }

  private async runQueue() {
    type PendingBind = {
      courseId: string;
      episodeIds: string[];
      ref: EpisodeQuestionBankRef;
      handoutFileName: string;
    };
    const pendingBinds: PendingBind[] = [];

    const flushBinds = async () => {
      if (!pendingBinds.length) return;
      const batch = pendingBinds.splice(0, pendingBinds.length);
      const now = new Date().toISOString();
      await this.store.update(db => {
        for (const item of batch) {
          const entry = db.catalog.find(e => e.course.id === item.courseId);
          if (!entry) continue;
          const idSet = new Set(item.episodeIds);
          for (const ep of entry.course.episodes) {
            if (!idSet.has(ep.id)) continue;
            ep.questionBankRef = item.ref;
            ep.parseStatus = 'done';
            ep.parseProgress = 100;
            ep.handoutFileName = item.handoutFileName;
            // 云端已保存 .kgq.json，不在本地 store.json 重复存题干
            ep.questions = [];
            delete ep.materials;
          }
          entry.course.updatedAt = now;
        }
      });
    };

    const concurrency = 3;
    let cursor = 0;
    const uploadedByFileKey = new Map<string, { ref: EpisodeQuestionBankRef; fileName: string; count: number }>();
    const uploadLocks = new Map<string, Promise<{ ref: EpisodeQuestionBankRef; fileName: string; count: number }>>();

    const worker = async () => {
      while (!this.stopRequested) {
        const idx = cursor++;
        if (idx >= this.activeTasks.length) break;
        const task = this.activeTasks[idx];
        this.currentCourseTitle = task.courseTitle;
        this.currentHandoutName = task.handoutFile.name;

        try {
          const fakeEntry = { source: task.source } as CatalogEntry;
          const candidates = [task.handoutFile, ...task.fallbackFiles];
          let chosenFile = task.handoutFile;
          let reused: { ref: EpisodeQuestionBankRef; fileName: string; count: number } | undefined;
          let pages: string[] = [];
          let fullText = '';
          let lastErr: Error | undefined;

          for (const cand of candidates) {
            const fKey = `${task.courseId}:${cand.id}`;
            if (uploadedByFileKey.has(fKey)) {
              reused = uploadedByFileKey.get(fKey);
              chosenFile = cand;
              lastErr = undefined;
              break;
            }
            if (uploadLocks.has(fKey)) {
              try {
                reused = await uploadLocks.get(fKey)!;
                chosenFile = cand;
                lastErr = undefined;
                break;
              } catch {
                // ignore failed sibling and continue
              }
            }
            try {
              const { buffer } = await fetchHandoutBytes(fakeEntry, cand, this.adapters!, this.cloudConfig);
              const extracted = await extractHandoutText(cand.name, buffer);
              chosenFile = cand;
              pages = extracted.pages;
              fullText = extracted.fullText;
              lastErr = undefined;
              break;
            } catch (err) {
              lastErr = err as Error;
              // Only try alternates when PDF is pure-image scan or unreadable
              if (!(err instanceof ApiError && (err.status === 422 || err.status === 502))) break;
            }
          }
          if (lastErr) throw lastErr;

          let ref: EpisodeQuestionBankRef;
          let qCount = 0;
          if (reused) {
            ref = reused.ref;
            qCount = reused.count;
            chosenFile = { ...chosenFile, name: reused.fileName };
          } else {
            const fKey = `${task.courseId}:${chosenFile.id}`;
            const uploadWork = (async () => {
              const avgDur = Math.round(
                task.episodes.reduce((s, e) => s + e.durationSec, 0) / Math.max(1, task.episodes.length),
              );
              let questions: CourseQuestion[] = [];
              let materials: ShenlunMaterialPage[] | undefined;
              let parseMode: AutoCalibrateResult['parseMode'] = 'topic_cards';

              const shenlunParsed = parseShenlunHandout(fullText, task.courseTitle, chosenFile.name, avgDur);
              if (shenlunParsed && (task.subject === 'shenlun' || shenlunParsed.materials.length >= 2)) {
                questions = shenlunParsed.questions;
                materials = shenlunParsed.materials;
                parseMode = 'shenlun_paper';
              } else {
                const mcqs = parseMultipleChoiceQuestions(fullText, task.courseTitle, chosenFile.name, avgDur);
                if (mcqs.length >= 2) {
                  questions = mcqs;
                  parseMode = 'xingce_mcq';
                } else {
                  questions = parseTopicCards(pages, fullText, task.courseTitle, chosenFile.name, avgDur);
                  parseMode = 'topic_cards';
                }
              }

              if (!questions.length) {
                throw new Error('未能从讲义提取到题目或专题段落');
              }

              const now = new Date().toISOString();
              const firstEp = task.episodes[0];
              const cloudPayload: CloudQuestionBankFile = {
                schema: 'kaogong-questions/v1',
                courseId: task.courseId,
                episodeId: `handout-${chosenFile.id}`,
                episodeTitle: `${task.courseTitle} · ${chosenFile.name}`,
                remoteFileId: firstEp.remoteFileId,
                remoteFileName: firstEp.remoteFileName,
                durationSec: avgDur,
                sourceHandoutName: chosenFile.name,
                parseMode,
                generatedAt: now,
                questions,
                ...(materials?.length ? { materials } : {}),
              };

              const uploadedRef = await uploadQuestionBankToCloud(cloudPayload, this.adapters, this.cloudConfig);
              if (uploadedRef.storage === 'local') {
                throw new Error('未检测到可写云端存储（OpenList 或百度网盘）');
              }
              const entry = { ref: uploadedRef, fileName: chosenFile.name, count: questions.length };
              uploadedByFileKey.set(fKey, entry);
              return entry;
            })();
            uploadLocks.set(fKey, uploadWork);
            try {
              const done = await uploadWork;
              ref = done.ref;
              qCount = done.count;
            } finally {
              uploadLocks.delete(fKey);
            }
          }

          pendingBinds.push({
            courseId: task.courseId,
            episodeIds: task.episodes.map(e => e.episodeId),
            ref,
            handoutFileName: chosenFile.name,
          });
          this.uniqueHandoutsSucceeded++;
          this.episodesNewlyBound += task.episodes.length;
          this.log(
            `✅ ${task.courseTitle}：《${chosenFile.name}》→ ${qCount} 题已上传至 ${ref.storage === 'openlist' ? 'OpenList' : '百度网盘'}，自动绑定 ${task.episodes.length} 集`,
            true,
          );

          if (pendingBinds.length >= 5) {
            await flushBinds();
          }
        } catch (err) {
          this.uniqueHandoutsFailed++;
          this.log(`⚠️ ${task.courseTitle}：《${task.handoutFile.name}》跳过：${(err as Error).message}`, false);
        } finally {
          this.uniqueHandoutsProcessed++;
        }

        // Gentle pacing to respect cloud API rate limits & keep live video streaming smooth
        await new Promise(r => setTimeout(r, 200));
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, this.activeTasks.length)) }, () => worker()));
      await flushBinds();
      this.log(
        this.stopRequested
          ? `已暂停：本轮完成 ${this.uniqueHandoutsSucceeded} 份讲义，新绑定 ${this.episodesNewlyBound} 集云端题库`
          : `🎉 全站批量校准完成：成功 ${this.uniqueHandoutsSucceeded} 份讲义，跳过/失败 ${this.uniqueHandoutsFailed} 份，累计新绑定 ${this.episodesNewlyBound} 集！`,
        true,
      );
    } finally {
      this.running = false;
      this.stopRequested = false;
      this.currentCourseTitle = undefined;
      this.currentHandoutName = undefined;
      this.activeTasks = [];
      this.activeKeys.clear();
      this.finishedAt = new Date().toISOString();
    }
  }
}
