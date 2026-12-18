import { readFile } from 'node:fs/promises';
import { newEntry } from '../dist/catalog.js';
import { sortedHandouts, sortedVideos, parseShareUrl } from '../dist/adapters/share.js';
import { initialDatabase } from '../dist/content/seed.js';
import { defaultStorePath, JsonStore } from '../dist/store.js';

const SHARE_URL = process.argv[2] || 'https://pan.baidu.com/s/10faKFxAMIGbGmkZ6-PiHsg?pwd=3ppj';
const EXTRACT_CODE = process.argv[3] || '3ppj';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36';

const parsed = parseShareUrl(SHARE_URL, 'baidu');
const origin = 'https://pan.baidu.com';
const referer = `${origin}/s/${parsed.shareId}`;
const pwd = EXTRACT_CODE || parsed.password;

async function openBaiduPublicSession() {
  const r0 = await fetch(referer, { headers: { 'user-agent': UA }, redirect: 'manual' });
  const set0 = typeof r0.headers.getSetCookie === 'function' ? r0.headers.getSetCookie() : [];
  let cookie = set0.map(c => c.split(';')[0]).filter(Boolean).join('; ');
  await r0.body?.cancel();

  if (pwd) {
    const vp = new URLSearchParams({
      web: '1', clienttype: '0', app_id: '250528', channel: 'chunlei', surl: parsed.shareId.replace(/^1/, ''),
    });
    const r1 = await fetch(`${origin}/share/verify?${vp}`, {
      method: 'POST',
      headers: {
        'user-agent': UA, referer, 'content-type': 'application/x-www-form-urlencoded', cookie,
      },
      body: new URLSearchParams({ pwd, vcode: '', vcode_str: '' }).toString(),
    });
    const vj = await r1.json();
    if (vj.errno !== 0) throw new Error(`百度分享提取码验证失败: ${JSON.stringify(vj)}`);
    const set1 = typeof r1.headers.getSetCookie === 'function' ? r1.headers.getSetCookie() : [];
    for (const c of set1) {
      const pair = c.split(';')[0];
      if (pair) cookie = cookie ? `${cookie}; ${pair}` : pair;
    }
    if (!cookie.includes('BDCLND=')) {
      cookie = cookie ? `${cookie}; BDCLND=${vj.randsk}` : `BDCLND=${vj.randsk}`;
    }
  }

  const r2 = await fetch(referer, { headers: { 'user-agent': UA, referer, cookie } });
  const html = await r2.text();
  const uk = html.match(/['"](?:share_uk|SHARE_UK|shareUk)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1]
    || html.match(/['"]uk['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
  const shareid = html.match(/['"](?:shareid|share_id|SHARE_ID)['"]\s*:\s*['"]?([1-9]\d*)/)?.[1];
  if (!uk || !shareid) throw new Error('未能从百度分享页解析 uk/shareid');
  return { cookie, uk, shareid };
}

async function listDir(session, dir) {
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const q = new URLSearchParams({
      web: '1', clienttype: '0', app_id: '250528', channel: 'chunlei',
      uk: session.uk, shareid: session.shareid, order: 'name', desc: '0', page: String(page), num: '200',
    });
    if (dir === '/') q.set('root', '1');
    else q.set('dir', dir);
    const r = await fetch(`${origin}/share/list?${q}`, {
      headers: { 'user-agent': UA, referer, cookie: session.cookie },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    const json = JSON.parse(text, (_k, v, ctx) => {
      if (typeof v === 'number' && !Number.isSafeInteger(v) && ctx?.source?.match(/^\d+$/)) return ctx.source;
      return v;
    });
    if (json.errno !== 0) throw new Error(`列出目录 ${dir} 失败: ${JSON.stringify(json)}`);
    const list = json.list || [];
    rows.push(...list);
    if (list.length < 200) break;
  }
  return rows;
}

async function mapPool(items, concurrency, worker) {
  const out = new Array(items.length);
  let idx = 0;
  async function runner() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
  return out;
}

function toRemoteFile(item, relativeFolder) {
  const clean = {
    id: String(item.fs_id),
    name: String(item.server_filename),
    size: Number(item.size || 0),
    modifiedAt: String(item.server_mtime || ''),
    fullPath: item.path ? String(item.path) : undefined,
  };
  if (relativeFolder) clean.relativeFolder = relativeFolder;
  return clean;
}

function inferCourseMetadata(dirName) {
  const cleanTitle = dirName.replace(/^\d+_/, '').trim();
  const teacherMatch = dirName.match(/[—–-]{1,2}\s*([^（(\d]+?)$/);
  const teacher = (teacherMatch?.[1] || '360师资团队').replace(/（.*?）/g, '').trim();

  if (/综合应用能力A类/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '事业编', subject: 'shenlun', subjectLabel: '综应', module: '综合应用A类', teacher };
  }
  if (/综合应用能力B类/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '事业编', subject: 'shenlun', subjectLabel: '综应', module: '综合应用B类', teacher };
  }
  if (/广东特色申论/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '省考', subject: 'shenlun', subjectLabel: '申论', module: '综合分析', teacher };
  }
  if (/申论/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'shenlun', subjectLabel: '申论', module: '归纳概括', teacher };
  }
  if (/资料/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '资料分析', teacher };
  }
  if (/数字推理/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '省考', subject: 'xingce', subjectLabel: '行测', module: '数量关系', teacher };
  }
  if (/数量/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '数量关系', teacher };
  }
  if (/言语/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '言语理解', teacher };
  }
  if (/江苏.*图推|广东判断|科学推理/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '省考', subject: 'xingce', subjectLabel: '行测', module: '判断推理', teacher };
  }
  if (/判断/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '判断推理', teacher };
  }
  if (/政治理论|时政/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '常识判断', teacher: /时政/.test(dirName) ? '马克' : teacher };
  }
  if (/20套行测模拟/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '资料分析', teacher: '李威猛·霍克·郝曜华' };
  }
  if (/38套行测套题/.test(dirName)) {
    return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '资料分析', teacher: '刘文超·霍克·郝曜华·马克' };
  }
  return { title: `【2027全程】${cleanTitle}`, examCategory: '国考', subject: 'xingce', subjectLabel: '行测', module: '常识判断', teacher: '刘文超·小马哥团队' };
}

function matchRootHandoutsForCourse(dirName, rootDocs) {
  if (/课程介绍/.test(dirName)) return rootDocs;
  if (/002_.*申论/.test(dirName)) return rootDocs.filter(d => /申论/.test(d.name));
  if (/003_.*资料/.test(dirName)) return rootDocs.filter(d => /资料分析/.test(d.name));
  if (/004_.*数量/.test(dirName)) return rootDocs.filter(d => /数量关系/.test(d.name));
  if (/005_.*言语/.test(dirName)) return rootDocs.filter(d => /言语理解/.test(d.name));
  if (/006_.*判断/.test(dirName)) return rootDocs.filter(d => /判断推理/.test(d.name));
  if (/007_.*政治理论/.test(dirName)) return rootDocs.filter(d => /政治理论/.test(d.name));
  if (/011_.*38套/.test(dirName)) return rootDocs.filter(d => /38套/.test(d.name));
  return [];
}

async function scanCourseFolder(session, courseDir) {
  const firstLevel = await listDir(session, courseDir.path);
  const directFiles = [];
  const subDirs = [];
  for (const item of firstLevel) {
    if (item.isdir) subDirs.push(item);
    else directFiles.push(toRemoteFile(item));
  }
  const skippedDirs = [];
  const subResults = await mapPool(subDirs, 6, async sub => {
    let items;
    try {
      items = await listDir(session, sub.path);
    } catch (err) {
      skippedDirs.push(`${sub.server_filename} (${err.message.match(/show_msg":"([^"]+)/)?.[1] || '无法访问'})`);
      return [];
    }
    const out = [];
    for (const f of items) {
      if (!f.isdir) {
        out.push(toRemoteFile(f, sub.server_filename));
      } else {
        try {
          const deep = await listDir(session, f.path);
          for (const df of deep) {
            if (!df.isdir) out.push(toRemoteFile(df, `${sub.server_filename}/${f.server_filename}`));
          }
        } catch (err) {
          skippedDirs.push(`${sub.server_filename}/${f.server_filename}`);
        }
      }
    }
    return out;
  });
  return { files: [...directFiles, ...subResults.flat()], skippedDirs };
}

const session = await openBaiduPublicSession();
const rootEntries = await listDir(session, '/');
const topDir = rootEntries.find(r => r.isdir);
if (!topDir) throw new Error('分享根目录没有文件夹');
const level1 = await listDir(session, topDir.path);

const handoutRootDir = level1.find(r => r.isdir && /讲义|资料/.test(r.server_filename));
const videoRootDir = level1.find(r => r.isdir && /视频|课程/.test(r.server_filename));
if (!videoRootDir) throw new Error('未找到视频课程目录');

const rootHandoutItems = handoutRootDir
  ? (await listDir(session, handoutRootDir.path)).filter(f => !f.isdir).map(f => toRemoteFile(f))
  : [];
const rootHandouts = sortedHandouts(rootHandoutItems);
console.log(`已读取根目录讲义 ${rootHandouts.length} 份 (${handoutRootDir?.server_filename || '无'})`);

const courseDirs = (await listDir(session, videoRootDir.path)).filter(f => f.isdir);
courseDirs.sort((a, b) => a.server_filename.localeCompare(b.server_filename, 'zh-CN', { numeric: true }));
console.log(`发现 ${courseDirs.length} 个课程目录，开始并行扫描视频与讲义...`);

const now = new Date().toISOString();
const importedEntries = [];
let totalVideos = 0;
let totalMatchedEpisodes = 0;

const allSkipped = [];
for (let i = 0; i < courseDirs.length; i++) {
  const cDir = courseDirs[i];
  const { files: allFiles, skippedDirs } = await scanCourseFolder(session, cDir);
  if (skippedDirs.length > 0) {
    allSkipped.push({ course: cDir.server_filename, skippedDirs });
  }
  const videos = sortedVideos(allFiles);
  const courseHandouts = sortedHandouts(allFiles);
  const sharedRootHandouts = matchRootHandoutsForCourse(cDir.server_filename, rootHandouts);
  const meta = inferCourseMetadata(cDir.server_filename);
  const codeNum = String(i + 1).padStart(3, '0');
  const courseId = `bd-360-${codeNum}`;
  const sourceId = `src-bd-360-${codeNum}`;
  const folderPath = `/${topDir.server_filename}/${videoRootDir.server_filename}/${cDir.server_filename}`;
  const sourceConfig = {
    provider: 'baidu',
    shareUrl: parsed.shareUrl,
    extractCode: pwd || undefined,
    folderPath,
  };
  const directory = { files: videos, handoutFiles: courseHandouts, liveMode: 'live_share' };
  const entry = newEntry(meta, sourceConfig, directory, [
    { provider: 'baidu', label: '百度网盘', url: parsed.shareUrl, extractCode: pwd || undefined },
  ], {
    id: courseId,
    sourceId,
    updatedAt: now,
    views: 5000 + (courseDirs.length - i) * 320,
    pollSeconds: 300,
    sharedRootHandouts,
  });

  const matchedCount = entry.course.episodes.filter(ep => (ep.handoutFiles?.length ?? 0) > 0).length;
  totalVideos += videos.length;
  totalMatchedEpisodes += matchedCount;
  importedEntries.push(entry);
  console.log(
    `[${codeNum}] ${meta.title} (${meta.examCategory}/${meta.subjectLabel}/${meta.module}) -> ${videos.length} 集视频, ${courseHandouts.length} 份课内讲义 + ${sharedRootHandouts.length} 份总讲义, 已配对 ${matchedCount}/${videos.length} 集`,
  );
}

const store = await JsonStore.open(defaultStorePath, initialDatabase);
await store.update(db => {
  const importedIds = new Set(importedEntries.map(e => e.course.id));
  // Preserve existing non-imported courses and user calibration if re-importing
  const existingById = new Map(db.catalog.map(e => [e.course.id, e]));
  const merged = importedEntries.map(entry => {
    const prev = existingById.get(entry.course.id);
    if (!prev) return entry;
    const prevEpByFile = new Map(prev.course.episodes.map(ep => [ep.remoteFileId, ep]));
    entry.course.episodes = entry.course.episodes.map(ep => {
      const old = prevEpByFile.get(ep.remoteFileId);
      if (!old || old.questions.length === 0) return ep;
      return { ...ep, id: old.id, questions: old.questions, materials: old.materials, parseStatus: old.parseStatus, parseProgress: old.parseProgress };
    });
    return entry;
  });
  const rest = db.catalog.filter(e => !importedIds.has(e.course.id));
  db.catalog = [...merged, ...rest];
});

console.log(`\n导入完成！共接入 ${importedEntries.length} 门课程、${totalVideos} 集真实视频，其中 ${totalMatchedEpisodes}/${totalVideos} 集已自动分配精准配套讲义。`);
if (allSkipped.length > 0) {
  console.log('\n注：以下网盘受限子目录已被百度限制访问（errno=115），已自动跳过：');
  for (const s of allSkipped) {
    console.log(`  - ${s.course}: ${s.skippedDirs.join(', ')}`);
  }
}
