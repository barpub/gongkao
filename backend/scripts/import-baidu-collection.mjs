import { createHash } from 'node:crypto';
import { newEntry } from '../dist/catalog.js';
import { parseShareUrl, sortedHandouts, sortedVideos } from '../dist/adapters/share.js';
import { initialDatabase } from '../dist/content/seed.js';
import { defaultStorePath, JsonStore } from '../dist/store.js';

const SHARE_URL = process.argv[2] || 'https://pan.baidu.com/s/1rKMsMUjM9XHahmZyVtYX9Q?pwd=d8t8';
const EXTRACT_CODE = process.argv[3] || 'd8t8';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0.0.0 Safari/537.36';
const MAX_DEPTH = 6;
const MAX_DIRS_PER_COURSE = 800;

const parsed = parseShareUrl(SHARE_URL, 'baidu');
const origin = 'https://pan.baidu.com';
const referer = `${origin}/s/${parsed.shareId}`;
const pwd = EXTRACT_CODE || parsed.password;

const sha8 = s => createHash('sha256').update(s).digest('hex').slice(0, 10);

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
      headers: { 'user-agent': UA, referer, 'content-type': 'application/x-www-form-urlencoded', cookie },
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

async function listDir(session, dir, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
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
        if (json.errno !== 0) {
          const err = new Error(`errno=${json.errno} ${json.show_msg || ''}`);
          err.errno = json.errno;
          throw err;
        }
        const list = json.list || [];
        rows.push(...list);
        if (list.length < 200) break;
      }
      return rows;
    } catch (err) {
      if (err.errno === 115 || err.errno === -7 || attempt === retries) throw err;
      await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return [];
}

function isAdFolder(name) {
  return /(夹微|加微|交流裙|微信扫|顺丰|首单免费)/.test(name);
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

async function scanCourseTree(session, rootPath) {
  const files = [];
  const skipped = [];
  let visited = 0;

  // BFS queue with concurrency 8
  let queue = [{ path: rootPath, rel: '', depth: 0 }];
  while (queue.length > 0 && visited < MAX_DIRS_PER_COURSE) {
    const batch = queue.splice(0, 8);
    const nextLevel = [];
    await Promise.all(
      batch.map(async node => {
        if (visited >= MAX_DIRS_PER_COURSE) return;
        visited++;
        let items;
        try {
          items = await listDir(session, node.path);
        } catch (err) {
          skipped.push(`${node.rel || node.path} (${err.message})`);
          return;
        }
        for (const item of items) {
          if (isAdFolder(item.server_filename)) continue;
          if (!item.isdir) {
            files.push(toRemoteFile(item, node.rel || undefined));
          } else if (node.depth < MAX_DEPTH && visited + nextLevel.length < MAX_DIRS_PER_COURSE) {
            const nextRel = node.rel ? `${node.rel}/${item.server_filename}` : item.server_filename;
            nextLevel.push({ path: item.path, rel: nextRel, depth: node.depth + 1 });
          }
        }
      }),
    );
    queue.push(...nextLevel);
  }
  return { files, skipped };
}

function cleanInstLabel(raw) {
  return raw.replace(/^【\d+】/, '').trim();
}

function cleanYearLabel(raw) {
  const m = raw.match(/(202\d)/);
  return m ? m[1] : raw.trim();
}

function cleanCourseName(raw) {
  return raw
    .replace(/^(?:【\d+】|\d{1,3}[._、\s-]+)+/, '')
    .replace(/^00-/, '')
    .trim();
}

function inferMetadata(instLabel, yearLabel, dirName) {
  const cleanName = cleanCourseName(dirName);
  const title = `【${instLabel}·${yearLabel}】${cleanName}`;

  let examCategory = '国考';
  if (/事业编|事业单位|事考|公基|综应/.test(dirName) && !/国省/.test(dirName)) {
    examCategory = '事业编';
  } else if (/省考|广东|江苏|山东|浙江|联考|科推|科学推理|数推|数字推理|126省考/.test(dirName) && !/国考|国省/.test(dirName)) {
    examCategory = '省考';
  }

  const pureShenlun = /(申论|大作文|抄出申论)/.test(dirName) && !/(行测|六合一|五合一|全家桶|一卡通|系统班|超值7\+1|名师课堂|刷题营|密押冲刺|36技)/.test(dirName);
  const subject = pureShenlun ? 'shenlun' : 'xingce';
  const subjectLabel = pureShenlun ? '申论' : '行测';

  let module = '资料分析';
  if (pureShenlun) {
    module = /大作文/.test(dirName) ? '申论大作文' : '归纳概括';
  } else if (/(政治理论|常识|时政|求是|马原|五中全会|新法|行政执法|十五五)/.test(dirName)) {
    module = '常识判断';
  } else if (/(言语|千词|逻辑填空|四诗风雅颂|老于)/.test(dirName)) {
    module = '言语理解';
  } else if (/(判断|图推|图形推理|逻辑|科推|科学推理|程日升|刘义恒|何炜健)/.test(dirName)) {
    module = '判断推理';
  } else if (/(数量|数推|数字推理|仲春之阳)/.test(dirName)) {
    module = '数量关系';
  } else if (/(资料|速算|数资|固若金汤|牟立志|高照)/.test(dirName)) {
    module = '资料分析';
  } else {
    module = '资料分析';
  }

  let teacher = `${instLabel}师资团队`;
  const knownTeachers = ['小黑', '高照', '牟立志', '刘义恒', '程日升', '何炜健', '吴越', '老于', '鹤峰', '文聪', '璐璐', '阿萌', '伯洁', '仲春之阳', '冰哥', '四诗风雅颂', '超哥'];
  const matchedTeacher = knownTeachers.find(t => dirName.includes(t) || instLabel.includes(t));
  if (matchedTeacher) teacher = `${matchedTeacher}（${instLabel}）`;

  return { title, examCategory, subject, subjectLabel, module, teacher };
}

const session = await openBaiduPublicSession();
const rootItems = await listDir(session, '/');
const topDir = rootItems.find(x => x.isdir);
if (!topDir) throw new Error('分享根目录没有文件夹');
console.log(`根目录：${topDir.server_filename}`);

const institutions = (await listDir(session, topDir.path)).filter(x => x.isdir && !isAdFolder(x.server_filename));
const targets = [];

for (const inst of institutions) {
  const instLabel = cleanInstLabel(inst.server_filename);
  const yearDirs = (await listDir(session, inst.path)).filter(x => x.isdir && !isAdFolder(x.server_filename));
  // Prefer 2027 first, then 2026
  yearDirs.sort((a, b) => b.server_filename.localeCompare(a.server_filename, 'zh-CN', { numeric: true }));
  for (const yr of yearDirs) {
    const yearLabel = cleanYearLabel(yr.server_filename);
    const courseDirs = (await listDir(session, yr.path)).filter(x => x.isdir && !isAdFolder(x.server_filename));
    courseDirs.sort((a, b) => a.server_filename.localeCompare(b.server_filename, 'zh-CN', { numeric: true }));
    for (const cDir of courseDirs) {
      targets.push({
        instDir: inst.server_filename,
        instLabel,
        yearDir: yr.server_filename,
        yearLabel,
        courseDir: cDir.server_filename,
        remotePath: cDir.path,
        folderPath: `/${topDir.server_filename}/${inst.server_filename}/${yr.server_filename}/${cDir.server_filename}`,
      });
    }
  }
}

console.log(`共发现 ${targets.length} 个候选课程目录，开始并行扫描视频与讲义...`);

const now = new Date().toISOString();
const importedEntries = [];
const docOnlyDirs = [];
const skippedNotes = [];
let totalVideos = 0;
let totalHandouts = 0;
let totalMatchedEpisodes = 0;

for (let i = 0; i < targets.length; i++) {
  const t = targets[i];
  const { files: rawFiles, skipped } = await scanCourseTree(session, t.remotePath);
  if (skipped.length > 0) skippedNotes.push(`${t.instLabel}/${t.yearLabel}/${t.courseDir}: 跳过 ${skipped.length} 个受限目录`);
  const videos = sortedVideos(rawFiles);
  const handouts = sortedHandouts(rawFiles);

  if (videos.length === 0) {
    docOnlyDirs.push(`${t.instLabel}/${t.yearLabel}/${t.courseDir} (${handouts.length} 份资料)`);
    continue;
  }

  const meta = inferMetadata(t.instLabel, t.yearLabel, t.courseDir);
  const key = sha8(t.folderPath);
  const courseId = `bd-jh-${key}`;
  const sourceId = `src-bd-jh-${key}`;
  const sourceConfig = {
    provider: 'baidu',
    shareUrl: parsed.shareUrl,
    extractCode: pwd || undefined,
    folderPath: t.folderPath,
  };
  const directory = { files: videos, handoutFiles: handouts, liveMode: 'live_share' };
  const yearBonus = t.yearLabel === '2027' ? 4000 : 1500;
  const entry = newEntry(meta, sourceConfig, directory, [
    { provider: 'baidu', label: '百度网盘', url: parsed.shareUrl, extractCode: pwd || undefined },
  ], {
    id: courseId,
    sourceId,
    updatedAt: now,
    views: yearBonus + Math.min(2500, videos.length * 18),
    pollSeconds: 600,
  });

  const matched = entry.course.episodes.filter(ep => (ep.handoutFiles?.length ?? 0) > 0).length;
  totalVideos += videos.length;
  totalHandouts += handouts.length;
  totalMatchedEpisodes += matched;
  importedEntries.push(entry);
  console.log(
    `[${String(importedEntries.length).padStart(2, '0')}] ${meta.title} (${meta.examCategory}/${meta.subjectLabel}/${meta.module}) -> ${videos.length} 集视频, ${handouts.length} 份讲义, 已配对 ${matched}/${videos.length} 集`,
  );
}

const store = await JsonStore.open(defaultStorePath, initialDatabase);
await store.update(db => {
  const importedIds = new Set(importedEntries.map(e => e.course.id));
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
  // Keep 360 courses + new 公考集合 courses ahead of built-in demo courses
  const existingReal = rest.filter(e => e.course.id.startsWith('bd-'));
  const demos = rest.filter(e => !e.course.id.startsWith('bd-'));
  db.catalog = [...existingReal, ...merged, ...demos];
});

console.log(`\n导入完成！`);
console.log(`- 接入视频课程：${importedEntries.length} 门`);
console.log(`- 接入真实视频：${totalVideos} 集`);
console.log(`- 扫描讲义文件：${totalHandouts} 份`);
console.log(`- 已配对讲义视频：${totalMatchedEpisodes} / ${totalVideos} 集`);
console.log(`- 纯讲义/无视频目录（未建视频课）：${docOnlyDirs.length} 个`);
if (docOnlyDirs.length > 0) {
  for (const d of docOnlyDirs) console.log(`  · ${d}`);
}
if (skippedNotes.length > 0) {
  console.log(`- 百度受限跳过目录：${skippedNotes.length} 处`);
  for (const s of skippedNotes.slice(0, 15)) console.log(`  · ${s}`);
}
