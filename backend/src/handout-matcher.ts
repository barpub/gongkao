import type { SourceConfig } from './adapters/share.js';
import type { RemoteFile } from './model.js';
import type { EpisodeHandoutFile } from './types.js';

export interface EpisodeHandoutMatch {
  primaryName: string;
  meta: string;
  files: EpisodeHandoutFile[];
  primaryTransferUrl?: string;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '云端原件';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

export function extractPageRange(title: string): string | undefined {
  const m = title.match(/\bP\s*(\d+)\s*[-~—–至]\s*P?\s*(\d+)/i);
  if (m) return `P${m[1]}-P${m[2]}`;
  const single = title.match(/\bP\s*(\d+)\b/i);
  return single ? `P${single[1]}` : undefined;
}

function isAuxiliaryDoc(name: string): boolean {
  return /(勘误|简版答案|答案及?简?版?解析|思维导图|成语汇总|复盘笔记|手写笔记|笔记)/.test(name);
}

function isMindMap(name: string): boolean {
  return /思维导图/.test(name);
}

function docPriority(name: string): number {
  if (/勘误/.test(name)) return 35;
  if (/答案|解析/.test(name)) return 22;
  if (/思维导图/.test(name)) return 26;
  if (/笔记/.test(name)) return 18;
  if (/成语汇总/.test(name)) return 15;
  return 0;
}

function extractMockSetNumber(text: string): number | undefined {
  const m = text.match(/(?:模考|模拟题考|第)\s*(\d+)\s*(?:套|季|—|-|$|（|\()/);
  if (m) return Number(m[1]);
  const m2 = text.match(/模考\s*(\d+)/);
  return m2 ? Number(m2[1]) : undefined;
}

function extractYearMonth(text: string): string | undefined {
  const m = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月/);
  return m ? `${m[1]}年${Number(m[2])}月` : undefined;
}

function folderOfPath(fullPath?: string): string | undefined {
  if (!fullPath) return undefined;
  const idx = fullPath.lastIndexOf('/');
  return idx > 0 ? fullPath.slice(0, idx) : '/';
}

export function buildProviderDeepLink(source: SourceConfig, file: RemoteFile): string | undefined {
  if (source.provider !== 'baidu') return source.shareUrl;
  const base = URL.parse(source.shareUrl);
  if (!base) return source.shareUrl;
  if (source.extractCode && !base.searchParams.has('pwd')) {
    base.searchParams.set('pwd', source.extractCode);
  }
  base.hash = '';
  const dir = folderOfPath(file.fullPath);
  if (dir && dir !== '/') {
    return `${base.href}#list/path=${encodeURIComponent(dir)}`;
  }
  return base.href;
}

function toHandoutItem(source: SourceConfig, file: RemoteFile, matchReason: string): EpisodeHandoutFile {
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    folderPath: folderOfPath(file.fullPath) || file.relativeFolder,
    matchReason,
    transferUrl: buildProviderDeepLink(source, file),
  };
}

function dedupeByName(files: RemoteFile[]): RemoteFile[] {
  const seen = new Set<string>();
  const out: RemoteFile[] = [];
  for (const f of files) {
    const key = `${(f.relativeFolder || '').toLowerCase()}::${f.name.trim().toLowerCase()}`;
    const nameKey = f.name.trim().toLowerCase();
    if (seen.has(key) || seen.has(nameKey)) continue;
    seen.add(key);
    seen.add(nameKey);
    out.push(f);
  }
  return out;
}

function sortByRole(files: RemoteFile[], preferPractice: boolean): RemoteFile[] {
  return [...files].sort((a, b) => {
    const pa = docPriority(a.name);
    const pb = docPriority(b.name);
    if (pa !== pb) return pa - pb;
    const aPrac = /(强化|提高|套题|刷题|题本)/.test(a.name);
    const bPrac = /(强化|提高|套题|刷题|题本)/.test(b.name);
    const aTheo = /(基础理论|系统理论|理论讲义|精讲)/.test(a.name);
    const bTheo = /(基础理论|系统理论|理论讲义|精讲)/.test(b.name);
    if (preferPractice) {
      if (aPrac !== bPrac) return aPrac ? -1 : 1;
    } else {
      if (aTheo !== bTheo) return aTheo ? -1 : 1;
    }
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });
}

// Subject & topic buckets for accurate matching inside multi-subject bundles (六合一 / 全家桶 / 系统班 / 超值7+1)
const TOPIC_BUCKETS: { key: string; label: string; regex: RegExp }[] = [
  { key: 'shenlun', label: '申论', regex: /(申论|大作文|公文|归纳概括|提出对策|综合分析|贯彻执行|综合应用|综应)/ },
  { key: 'yanyu', label: '言语理解', regex: /(言语|逻辑填空|片段阅读|语句表达|选词|成语|千词)/ },
  { key: 'tutui', label: '图形推理', regex: /(图推|图形推理|平面拼合|空间重构)/ },
  { key: 'panduan', label: '判断推理', regex: /(判断推理|(?<!常识)判断|判推|逻辑判断|类比推理|定义判断|加强削弱)/ },
  { key: 'ziliao', label: '资料分析', regex: /(资料分析|资料|速算|数资|比重|增长率|基期)/ },
  { key: 'shutui', label: '数字推理', regex: /(数推|数字推理|数列)/ },
  { key: 'shuliang', label: '数量关系', regex: /(数量|数资|工程问题|行程问题|排列组合|概率)/ },
  { key: 'ketui', label: '科学推理', regex: /(科推|科学推理|物理|化学|生物|地理)/ },
  { key: 'zhengzhi', label: '政治理论', regex: /(政治理论|马原|习新思想|新思想|求是|十五五|五中全会|政治)/ },
  { key: 'shizheng', label: '时政', regex: /(时政|月半|政府工作报告|一号文件|热点)/ },
  { key: 'changshi', label: '常识判断', regex: /(常识|新法|法律|历史|科技|公基|行政执法)/ },
];

const STAGE_BUCKETS: { key: string; regex: RegExp }[] = [
  { key: 'stage1', regex: /(一阶段|第一阶段|理论讲练|理论精讲|精讲精练|精讲讲练|基础理论|导学|试听)/ },
  { key: 'stage2', regex: /(二阶段|第二阶段|专项提升|刷题巩固|强化提高|巩固刷题|母题刷题)/ },
  { key: 'stage3', regex: /(三阶段|第三阶段|拔高突破|模块套卷)/ },
  { key: 'stage4', regex: /(四阶段|第四阶段|套卷实战|套题演练|套卷强化|真题套卷)/ },
  { key: 'stage5', regex: /(五阶段|第五阶段|考前冲刺|密押|点睛|最后一课|考前五套|最后50题|五套卷)/ },
];

const REGION_REGEX = /(国考|广东|江苏|山东|浙江|四川|上海|北京|天津|多省联考|联考|事业编|事业单位|A类|B类|C类)/g;
const YEAR_REGEX = /(202[1-7])(?:年|国考|省考|联考|真题|四川|浙江|上海|山东|广东|江苏)/g;

function normalizeText(s: string): string {
  return s
    .replace(/(\.mp4)+$/i, '')
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{1,3}[\s._—–-]+/, '')
    .replace(/[【】\[\]()（）《》「」\s._—–-]+/g, '')
    .toLowerCase();
}

function extractTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const norm = normalizeText(text);
  // 2-gram Chinese chunks + numbers
  const zh = norm.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const seg of zh) {
    for (let i = 0; i <= seg.length - 2; i++) {
      tokens.add(seg.slice(i, i + 2));
    }
  }
  const nums = text.match(/\d+/g) || [];
  for (const n of nums) {
    if (n.length <= 4) tokens.add(`#${Number(n)}`);
  }
  return tokens;
}

function scoreDocForVideo(video: RemoteFile, doc: RemoteFile): number {
  const vContext = `${video.relativeFolder || ''} ${video.name}`;
  const dContext = `${doc.relativeFolder || ''} ${doc.name}`;
  let score = 0;

  // 1. Exact same folder (strongest signal)
  if (video.relativeFolder && doc.relativeFolder && video.relativeFolder === doc.relativeFolder) {
    score += 120;
  } else if (video.relativeFolder && doc.relativeFolder) {
    // Shared top-level or parent folder segment (e.g. same stage or same module dir)
    const vParts = video.relativeFolder.split('/');
    const dParts = doc.relativeFolder.split('/');
    let shared = 0;
    while (shared < vParts.length && shared < dParts.length && vParts[shared] === dParts[shared]) shared++;
    if (shared > 0) score += shared * 35;
  }

  // 2. Exact stem match (e.g. "01_逻辑填空.mp4" <-> "01_逻辑填空.pdf")
  const vNorm = normalizeText(video.name);
  const dNorm = normalizeText(doc.name);
  if (vNorm.length >= 4 && dNorm.length >= 4 && (vNorm === dNorm || vNorm.includes(dNorm) || dNorm.includes(vNorm))) {
    score += 75;
  }

  // 3. Topic / subject match (crucial for 六合一 / 全家桶 / 系统班!)
  const vTopics = TOPIC_BUCKETS.filter(b => b.regex.test(vContext)).map(b => b.key);
  const dTopics = TOPIC_BUCKETS.filter(b => b.regex.test(dContext)).map(b => b.key);
  if (vTopics.length > 0 && dTopics.length > 0) {
    const overlap = vTopics.filter(t => dTopics.includes(t));
    if (overlap.length > 0) {
      score += 55 + overlap.length * 10;
    } else {
      // Explicit subject mismatch (e.g. 言语 video vs 申论 handout) -> strongly penalize!
      score -= 80;
    }
  }

  // 4. Stage match (一阶段/精讲 vs 二阶段/刷题 vs 冲刺)
  const vStages = STAGE_BUCKETS.filter(s => s.regex.test(vContext)).map(s => s.key);
  const dStages = STAGE_BUCKETS.filter(s => s.regex.test(dContext)).map(s => s.key);
  if (vStages.length > 0 && dStages.length > 0) {
    const stageOverlap = vStages.filter(s => dStages.includes(s));
    if (stageOverlap.length > 0) score += 28;
    else score -= 18;
  }

  // 5. Year / Region match (e.g. 2025四川真题套卷 vs 2025四川讲义)
  const vYears = [...vContext.matchAll(YEAR_REGEX)].map(m => m[1]);
  const dYears = [...dContext.matchAll(YEAR_REGEX)].map(m => m[1]);
  if (vYears.length > 0 && dYears.length > 0) {
    if (vYears.some(y => dYears.includes(y))) score += 30;
    else score -= 25;
  }
  const vRegions = [...vContext.matchAll(REGION_REGEX)].map(m => m[1]);
  const dRegions = [...dContext.matchAll(REGION_REGEX)].map(m => m[1]);
  if (vRegions.length > 0 && dRegions.length > 0) {
    if (vRegions.some(r => dRegions.includes(r))) score += 25;
    else score -= 20;
  }

  // 6. Lecture / chapter number match (第1讲 / 第3节 / 01.)
  const vLec = vContext.match(/第\s*([一二三四五六七八九十\d]+)\s*[讲节章套季天]/);
  const dLec = dContext.match(/第\s*([一二三四五六七八九十\d]+)\s*[讲节章套季天]/);
  if (vLec && dLec) {
    if (vLec[1] === dLec[1]) score += 35;
    else score -= 15;
  }

  // 7. Bigram overlap bonus (capped)
  const vToks = extractTokens(vContext);
  const dToks = extractTokens(dContext);
  let common = 0;
  for (const t of dToks) if (vToks.has(t)) common++;
  score += Math.min(20, common * 2);

  return score;
}

/**
 * Automatically maps cloud handout files (inside the course directory and optional shared root handout directory)
 * to every video episode in deterministic priority order:
 * 1. Mock/Set/Season number match (e.g. 模考3 -> 第3套模拟卷 + 答案解析 + 勘误)
 * 2. Year-Month match (e.g. 2026年5月时政1..5 -> 2026年5月时政.pdf)
 * 3. Section carry-forward (e.g. 科学推理: 物理 / 地理 / 化学 / 生物 / 历年真题 / 冲刺刷题)
 * 4. Same-folder exact docs + shared root textbook (e.g. 政治理论.pdf + 思维导图)
 * 5. Multi-subject / multi-stage semantic scoring (e.g. 六合一 / 全家桶 / 系统班 / 刷题营)
 * 6. Course-level primary handout + phase split fallback
 */
export function matchHandoutsToEpisodes(
  videos: RemoteFile[],
  courseHandouts: RemoteFile[],
  sharedRootHandouts: RemoteFile[],
  source: SourceConfig,
): Map<string, EpisodeHandoutMatch> {
  const results = new Map<string, EpisodeHandoutMatch>();
  if (videos.length === 0 || (courseHandouts.length === 0 && sharedRootHandouts.length === 0)) {
    return results;
  }

  const byFolder = new Map<string, RemoteFile[]>();
  for (const doc of courseHandouts) {
    const key = doc.relativeFolder || '';
    const arr = byFolder.get(key) ?? [];
    arr.push(doc);
    byFolder.set(key, arr);
  }

  const byMockSet = new Map<number, RemoteFile[]>();
  for (const doc of courseHandouts) {
    const setNum = extractMockSetNumber(doc.name);
    if (setNum !== undefined) {
      const arr = byMockSet.get(setNum) ?? [];
      arr.push(doc);
      byMockSet.set(setNum, arr);
    }
  }

  const byYearMonth = new Map<string, RemoteFile[]>();
  for (const doc of courseHandouts) {
    const ym = extractYearMonth(doc.name);
    if (ym) {
      const arr = byYearMonth.get(ym) ?? [];
      arr.push(doc);
      byYearMonth.set(ym, arr);
    }
  }

  // Detect linear sectioned courses (e.g. 科学推理 where PDFs live inside the 1st episode of each chapter)
  const sectionStarts: { epIndex: number; docs: RemoteFile[] }[] = [];
  videos.forEach((v, idx) => {
    const folderDocs = v.relativeFolder ? (byFolder.get(v.relativeFolder) ?? []) : [];
    const primaries = folderDocs.filter(d => !isAuxiliaryDoc(d.name));
    if (primaries.length > 0) {
      sectionStarts.push({ epIndex: idx, docs: folderDocs });
    }
  });
  // Only treat as pure carry-forward sectioned course if almost all course handouts sit in those video folders
  const docsInVideoFolders = sectionStarts.reduce((acc, s) => acc + s.docs.length, 0);
  const isSectionedCourse =
    sectionStarts.length >= 2 &&
    byMockSet.size === 0 &&
    byYearMonth.size === 0 &&
    docsInVideoFolders >= courseHandouts.length * 0.8;

  // Detect multi-handout / multi-subject course (where handouts live in separate 讲义/课件/科目 folders)
  const allPool = dedupeByName([...courseHandouts, ...sharedRootHandouts]);
  const coursePrimaryDocs = courseHandouts.filter(d => !isMindMap(d.name));
  const isMultiHandoutCollection = allPool.length > 3 && !isSectionedCourse;

  videos.forEach((video, idx) => {
    const cleanTitle = video.name.replace(/(\.mp4)+$/i, '').replace(/\.[^.]+$/, '');
    const pageRange = extractPageRange(cleanTitle);
    const preferPractice = /(刷题|强化|提高|套题|真题|冲刺|第[一二三四五六七八九十\d]+套|联考)/.test(
      `${video.relativeFolder || ''} ${cleanTitle}`,
    );
    const sameFolderDocs = video.relativeFolder ? (byFolder.get(video.relativeFolder) ?? []) : [];

    let matched: RemoteFile[] = [];
    let reason = '本课配套讲义';

    // 1. Mock set / season number match (when video explicitly mentions 模考N / 第N套 / 第N季)
    const setNum = extractMockSetNumber(`${video.relativeFolder || ''} ${cleanTitle}`);
    if (setNum !== undefined && byMockSet.has(setNum)) {
      const candidates = byMockSet.get(setNum)!;
      // Verify subject compatibility if multiple sets share numbers across subjects
      const scored = candidates
        .map(doc => ({ doc, score: scoreDocForVideo(video, doc) }))
        .filter(x => x.score > -40);
      if (scored.length > 0) {
        matched = sortByRole(dedupeByName(scored.map(x => x.doc)), preferPractice);
        reason = `第${setNum}套/季专属讲义`;
      }
    }

    // 2. Year-Month match (e.g. 时政)
    if (matched.length === 0) {
      const ym = extractYearMonth(`${video.relativeFolder || ''} ${cleanTitle}`);
      if (ym && byYearMonth.has(ym)) {
        matched = sortByRole(dedupeByName(byYearMonth.get(ym)!), preferPractice);
        reason = `${ym}专属讲义`;
      }
    }

    // 3. Linear section carry-forward (e.g. 科学推理)
    if (matched.length === 0 && isSectionedCourse) {
      let chosen = sectionStarts[0];
      for (const sec of sectionStarts) {
        if (sec.epIndex <= idx) chosen = sec;
        else break;
      }
      matched = sortByRole(dedupeByName(chosen.docs), preferPractice);
      reason = '本专题配套讲义';
    }

    // 4. Shared root textbook + same-folder mindmaps (e.g. 政治理论)
    if (matched.length === 0 && sameFolderDocs.length > 0 && sameFolderDocs.every(d => isMindMap(d.name))) {
      matched = dedupeByName([...sharedRootHandouts, ...sameFolderDocs]);
      reason = '主讲义 + 本节思维导图';
    }

    // 5. Multi-subject / multi-handout semantic matching (e.g. 超格六合一 / 粉笔系统班 / 上岸村全家桶)
    if (matched.length === 0 && isMultiHandoutCollection) {
      const scored = allPool
        .map(doc => ({ doc, score: scoreDocForVideo(video, doc) }))
        .sort((a, b) => b.score - a.score || docPriority(a.doc.name) - docPriority(b.doc.name));
      const bestScore = scored[0]?.score ?? 0;
      if (bestScore >= 35) {
        // Keep top matching handouts close to the best score (up to 6 companion docs)
        const threshold = Math.max(30, bestScore - 35);
        const top = scored
          .filter(x => x.score >= threshold)
          .slice(0, 6)
          .map(x => x.doc);
        matched = sortByRole(dedupeByName(top), preferPractice);
        reason = bestScore >= 110 ? '同节配套讲义' : '按科目/专题智能匹配';
      } else {
        // Pick non-mismatched general course handouts (up to 6)
        const compatible = scored.filter(x => x.score > -20).slice(0, 6).map(x => x.doc);
        if (compatible.length > 0) {
          matched = sortByRole(dedupeByName(compatible), preferPractice);
          reason = '课程配套讲义';
        }
      }
    }

    // 6. Standard single-course fallback + phase split
    if (matched.length === 0) {
      const pool = coursePrimaryDocs.length > 0
        ? dedupeByName([...sameFolderDocs, ...coursePrimaryDocs, ...sharedRootHandouts])
        : dedupeByName([...sameFolderDocs, ...sharedRootHandouts]);
      matched = sortByRole(pool, preferPractice).slice(0, 12);
      if (sameFolderDocs.length > 0 && coursePrimaryDocs.length === sameFolderDocs.length) {
        reason = preferPractice && matched.some(f => /(强化|提高|套题|刷题)/.test(f.name))
          ? '强化/套题阶段讲义'
          : '课程配套讲义';
      } else if (sharedRootHandouts.length > 0 && coursePrimaryDocs.length === 0) {
        reason = '课程主讲义（纸质版电子档）';
      } else {
        reason = preferPractice && matched.some(f => /(强化|提高|套题|刷题)/.test(f.name))
          ? '刷题/套题阶段讲义'
          : '全程配套讲义';
      }
    }

    if (matched.length === 0) return;

    const primary = matched[0];
    const items = matched.map((doc, i) =>
      toHandoutItem(source, doc, i === 0 ? reason : isAuxiliaryDoc(doc.name) ? '配套解析/勘误/导图' : '同课程配套资料'),
    );
    const metaParts = [
      primary.name.split('.').pop()?.toUpperCase() || 'PDF',
      formatFileSize(primary.size),
    ];
    if (pageRange) metaParts.push(`本集对应 ${pageRange}`);
    if (items.length > 1) metaParts.push(`共 ${items.length} 份配套讲义`);
    else metaParts.push(reason);

    results.set(video.id, {
      primaryName: primary.name,
      meta: metaParts.join(' · '),
      files: items,
      primaryTransferUrl: items[0].transferUrl,
    });
  });

  return results;
}
