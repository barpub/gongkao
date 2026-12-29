import { buildProviderDeepLink } from './handout-matcher.js';
import { byId, findEpisode, type Database, type RemoteFile } from './model.js';
import type {
  CloudProvider,
  ExamPaperCollection,
  FacetCount,
  HandoutLibraryCourseFacet,
  HandoutLibraryItem,
  HandoutLibraryResponse,
  NearbyHandoutGroup,
  NearbyHandoutItem,
  NearbyHandoutsResponse,
  PaperFileIndexItem,
  PaperFilesResponse,
} from './types.js';

const PROVINCES: Array<{ name: string; re: RegExp }> = [
  { name: '江苏', re: /江苏|苏考/ },
  { name: '广东', re: /广东|粤考|深圳|广州/ },
  { name: '山东', re: /山东|鲁考|济南|青岛/ },
  { name: '浙江', re: /浙江|浙考|杭州/ },
  { name: '四川', re: /四川|川考|成都/ },
  { name: '北京', re: /北京|京考/ },
  { name: '上海', re: /上海|沪考/ },
  { name: '安徽', re: /安徽|皖考/ },
  { name: '河南', re: /河南|豫考/ },
  { name: '湖北', re: /湖北|鄂考|武汉/ },
  { name: '湖南', re: /湖南|湘考|长沙/ },
  { name: '河北', re: /河北|冀考/ },
  { name: '福建', re: /福建|闽考/ },
  { name: '陕西', re: /陕西|陕考|西安/ },
  { name: '辽宁', re: /辽宁|辽考/ },
  { name: '江西', re: /江西|赣考/ },
  { name: '云南', re: /云南|滇考/ },
  { name: '重庆', re: /重庆|渝考/ },
  { name: '天津', re: /天津|津考/ },
  { name: '贵州', re: /贵州|黔考/ },
  { name: '广西', re: /广西|桂考/ },
  { name: '山西', re: /山西|晋考/ },
  { name: '黑龙江', re: /黑龙江/ },
  { name: '吉林', re: /吉林/ },
  { name: '甘肃', re: /甘肃/ },
  { name: '内蒙古', re: /内蒙古/ },
  { name: '新疆', re: /新疆/ },
  { name: '宁夏', re: /宁夏/ },
  { name: '青海', re: /青海/ },
  { name: '海南', re: /海南/ },
  { name: '西藏', re: /西藏/ },
];

const INSTITUTION_RULES: Array<{ label: string; re: RegExp }> = [
  { label: '粉笔', re: /粉笔|\bFB\b|【FB】|F家/i },
  { label: '超格', re: /超格|\bCG\b|【CG】/i },
  { label: '四海', re: /四海|冯泽/ },
  { label: '花生十三', re: /花生|十三/ },
  { label: '高照', re: /高照/ },
  { label: '马克', re: /马克/ },
  { label: '小黑', re: /小黑|上岸村/ },
  { label: '半月谈', re: /半月谈/ },
  { label: '刘文超', re: /刘文超/ },
  { label: '张小龙', re: /张小龙/ },
  { label: '天晓', re: /天晓/ },
  { label: '星光公考', re: /星光/ },
  { label: '小新公考', re: /小新/ },
  { label: '登科七月', re: /登科/ },
  { label: '大懒猫', re: /大懒猫/ },
  { label: '阿里木江', re: /阿里木江/ },
  { label: '白鹭', re: /白鹭/ },
  { label: '站长', re: /站长/ },
  { label: '齐麟', re: /齐麟/ },
  { label: '飞扬', re: /飞扬/ },
  { label: '郭熙', re: /郭熙/ },
  { label: '李梦娇', re: /李梦娇/ },
  { label: '白宁', re: /白宁/ },
  { label: '母志文', re: /母志文/ },
  { label: '警考通', re: /警考通/ },
  { label: '明哥', re: /明哥/ },
  { label: '中公', re: /中公/ },
  { label: '华图', re: /华图/ },
  { label: '高顿', re: /高顿/ },
  { label: '公考通', re: /公考通/ },
  { label: '纵横', re: /纵横/ },
  { label: '欣说', re: /欣说/ },
  { label: '龙飞', re: /龙飞/ },
  { label: '顾斐', re: /顾斐/ },
  { label: '刘有珍', re: /刘有珍/ },
  { label: '袁东', re: /袁东/ },
  { label: '小马哥', re: /小马哥/ },
  { label: '欧阳', re: /欧阳/ },
];

const PAPER_DOC_EXTS = new Set(['pdf', 'doc', 'docx']);
const HANDOUT_DOC_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx']);

function extOf(name: string, fallback?: string): string {
  const m = name.match(/\.([a-zA-Z0-9]{1,8})$/);
  return (m?.[1] || fallback || 'pdf').toLowerCase();
}

export function detectRegion(fileName: string, collectionTitle: string, folderPath: string): string {
  // Prioritize the individual file name first so national collections classify each province file accurately.
  for (const text of [fileName, `${collectionTitle} ${folderPath}`]) {
    for (const item of PROVINCES) {
      if (item.re.test(text)) return item.name;
    }
    if (/多省|联考/.test(text)) return '多省联考';
    if (/国考|国家公务员|国家公考|中央机关|国税|海关|海事|边检|副省|地市级|部委/.test(text)) {
      return '全国/国考';
    }
  }
  return '其他';
}

export function detectYear(fileName: string, collectionTitle: string, folderPath: string): string {
  const check = (text: string): string | null => {
    const full = text.match(/(?:^|[^\d])(20(?:0[3-9]|1\d|2[0-8]))(?:[^\d]|$)/);
    if (full) return full[1];
    const short = text.match(/(?:^|[^\d])(1[5-9]|2[0-7])(?:年|国考|省考|联考|事业|考季|公安|白宁|母志文)/);
    if (short) return `20${short[1]}`;
    return null;
  };
  const found = check(fileName) || check(collectionTitle) || check(folderPath);
  if (!found) return '其他';
  const num = Number(found);
  if (num < 2018) return '2017及更早';
  return found;
}

export function detectPaperExamType(
  fileName: string,
  collectionTitle: string,
  folderPath: string,
  fallbackCategory: string,
): string {
  const fileAndTitle = `${fileName} ${collectionTitle}`;
  if (/面试/.test(fileAndTitle)) return '面试';
  if (/公安|招警|警考|公专|行政执法/.test(fileAndTitle)) return '公安/执法';
  if (/事业|职测|综应|公基/.test(`${fileAndTitle} ${folderPath}`) || fallbackCategory === '事业编') return '事业编';
  if (/国考|国家公务员|国家公考|副省|地市级|中央机关/.test(fileName)) return '国考';
  if (/省考|联考/.test(fileName)) return '省考';
  for (const item of PROVINCES) {
    if (item.re.test(fileName)) return '省考';
  }
  if (/国考/.test(collectionTitle) && !/省考/.test(collectionTitle)) return '国考';
  if (/省考/.test(collectionTitle)) return '省考';
  if (fallbackCategory === '国考' || fallbackCategory === '省考' || fallbackCategory === '事业编') {
    return fallbackCategory;
  }
  return '国考';
}

function isPureExamPaperCollection(paper: ExamPaperCollection): boolean {
  const text = `${paper.title} ${paper.folderPath}`;
  if (/真题|试题|套卷|模考|押题|答题卡|对比答案/.test(text)) return true;
  // Check sample filenames
  return paper.files.slice(0, 8).some(f => /真题|试题|套卷|模考|押题|卷[一二三四五ABC]/.test(f.name));
}

export function detectInstitution(
  courseTitle: string,
  folderPath: string,
  teacher?: string,
  fileName?: string,
): string {
  const text = `${courseTitle} ${folderPath} ${teacher || ''} ${fileName || ''}`;
  for (const rule of INSTITUTION_RULES) {
    if (rule.re.test(text)) return rule.label;
  }
  // Fallback: extract clean teacher/org name from `【XXX·2027】` or `【012】名称`
  const afterTitle = courseTitle.replace(/^【[^】]+】/, '').trim();
  const cleanAfter = afterTitle.replace(/^【[^】]+】/, '').trim();
  if (cleanAfter && cleanAfter.length <= 8 && !/\d{4}/.test(cleanAfter)) {
    return cleanAfter;
  }
  const bracket = courseTitle.match(/^【([^·】]{2,8})·/);
  if (bracket && !/^(时政|名师|公安|历年真题|事业编课程|国考|省考)$/.test(bracket[1])) {
    return bracket[1];
  }
  return '其他机构';
}

function buildFolderTransferUrl(
  provider: CloudProvider,
  shareUrl: string,
  extractCode: string | undefined,
  dirPath: string | undefined,
): string {
  if (provider !== 'baidu') return shareUrl;
  const base = URL.parse(shareUrl);
  if (!base) return shareUrl;
  if (extractCode && !base.searchParams.has('pwd')) {
    base.searchParams.set('pwd', extractCode);
  }
  base.hash = '';
  if (dirPath && dirPath !== '/') {
    return `${base.href}#list/path=${encodeURIComponent(dirPath)}`;
  }
  return base.href;
}

type LibrarySource = Pick<Database, 'catalog' | 'papers'>;
type Counts = Map<string, number>;
const collator = new Intl.Collator('zh-CN');

function increment(counts: Counts, label: string) {
  if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
}

function facets(counts: Counts, order: string[] = []): FacetCount[] {
  const rank = new Map(order.map((label, i) => [label, i]));
  return Array.from(counts, ([label, count]) => ({ label, count })).sort((a, b) =>
    (rank.get(a.label) ?? order.length) - (rank.get(b.label) ?? order.length) || b.count - a.count,
  );
}

function yearRank(year: string) {
  return year === '2017及更早' ? 2017 : Number(year) || 0;
}

function filterValue(value?: string) {
  return value === 'all' ? undefined : value;
}

// Keep source order for facet ties, and sort only once for all result pages.
function indexRows<T>(rows: T[], compare: (a: T, b: T) => number) {
  const order = Uint32Array.from(rows.keys()).sort((a, b) => compare(rows[a], rows[b]));
  return { rows, order };
}

function pageOf<T, Item>(
  index: { rows: T[]; order: Uint32Array },
  params: { page?: number; pageSize?: number },
  matches: (row: T) => boolean,
  present: (row: T) => Item,
) {
  const pageSize = Math.min(Math.max(Math.trunc(params.pageSize || 40), 10), 100);
  const page = Math.max(Math.trunc(params.page || 1), 1);
  const start = (page - 1) * pageSize;
  const selected = new Uint8Array(index.rows.length);
  let total = 0;
  for (let i = 0; i < index.rows.length; i++) {
    if (matches(index.rows[i])) {
      selected[i] = 1;
      total++;
    }
  }
  const items: Item[] = [];
  let offset = 0;
  for (const i of index.order) {
    if (!selected[i] || offset++ < start) continue;
    items.push(present(index.rows[i]));
    if (items.length === pageSize) break;
  }
  return { items, total, page, pageSize };
}

interface PaperRow {
  paper: ExamPaperCollection;
  file: ExamPaperCollection['files'][number];
  ext: string;
  region: string;
  year: string;
  examType: string;
  search: string;
}

const paperIndexes = new WeakMap<LibrarySource, ReturnType<typeof indexRows<PaperRow>>>();

function paperIndex(db: LibrarySource) {
  const cached = paperIndexes.get(db);
  if (cached) return cached;
  const rows: PaperRow[] = [];
  for (const paper of db.papers ?? []) {
    if (paper.published === false || !isPureExamPaperCollection(paper)) continue;
    for (const file of paper.files) {
      const ext = extOf(file.name, file.ext);
      if (!PAPER_DOC_EXTS.has(ext) || /更新情况|激活链接|免责声明|目录说明/.test(file.name)) continue;
      const region = detectRegion(file.name, paper.title, paper.folderPath);
      const year = detectYear(file.name, paper.title, paper.folderPath);
      const examType = detectPaperExamType(file.name, paper.title, paper.folderPath, paper.examCategory);
      const search = [file.name, paper.title, region, year, examType].join(' ').toLowerCase();
      rows.push({ paper, file, ext, region, year, examType, search });
    }
  }
  const index = indexRows(rows, (a, b) => yearRank(b.year) - yearRank(a.year) ||
    Number(b.ext === 'pdf') - Number(a.ext === 'pdf') || collator.compare(a.file.name, b.file.name));
  paperIndexes.set(db, index);
  return index;
}

function presentPaper({ paper, file, ext, examType, region, year }: PaperRow): PaperFileIndexItem {
  return {
    id: paper.id + ':' + file.id,
    collectionId: paper.id, collectionTitle: paper.title,
    name: file.name, ext, size: file.size, examType, region, year,
    provider: paper.provider, shareUrl: paper.shareUrl, extractCode: paper.extractCode,
    transferUrl: file.transferUrl || paper.shareUrl, folderPath: paper.folderPath,
  };
}

export function queryPaperFiles(
  db: LibrarySource,
  params: { examType?: string; region?: string; year?: string; q?: string; page?: number; pageSize?: number },
): PaperFilesResponse {
  const exam = filterValue(params.examType);
  const region = filterValue(params.region);
  const year = filterValue(params.year);
  const keyword = params.q?.trim().toLowerCase();
  const exams: Counts = new Map();
  const regions: Counts = new Map();
  const years: Counts = new Map();
  const result = pageOf(paperIndex(db), params, row => {
    if (keyword && !row.search.includes(keyword)) return false;
    const matchesExam = !exam || row.examType === exam;
    const matchesRegion = !region || row.region === region;
    const matchesYear = !year || row.year === year;
    if (matchesRegion && matchesYear) increment(exams, row.examType);
    if (matchesExam && matchesYear) increment(regions, row.region);
    if (matchesExam && matchesRegion) increment(years, row.year);
    return matchesExam && matchesRegion && matchesYear;
  }, presentPaper);
  return {
    ...result,
    facets: {
      examTypes: facets(exams, ['国考', '省考', '事业编', '公安/执法', '面试', '其他']),
      regions: facets(regions, ['全国/国考', '多省联考']),
      years: facets(years).sort((a, b) => yearRank(b.label) - yearRank(a.label)),
    },
  };
}

interface HandoutRow {
  file: RemoteFile | ExamPaperCollection['files'][number];
  source: Database['catalog'][number]['source'] | ExamPaperCollection;
  ext: string;
  institution: string;
  examCategory: string;
  subjectLabel: string;
  courseId?: string;
  courseTitle: string;
  relativeFolder: string;
  fullPath: string;
  search: string;
}

const handoutIndexes = new WeakMap<LibrarySource, ReturnType<typeof indexRows<HandoutRow>>>();

function handoutIndex(db: LibrarySource) {
  const cached = handoutIndexes.get(db);
  if (cached) return cached;
  const rows: HandoutRow[] = [];
  function add(row: Omit<HandoutRow, 'search'>) {
    const search = [row.file.name, row.courseTitle, row.institution, row.relativeFolder, row.examCategory, row.subjectLabel]
      .join(' ').toLowerCase();
    rows.push({ ...row, search });
  }
  for (const { course, source, handoutCatalog } of db.catalog) {
    if (course.published === false || !handoutCatalog?.length) continue;
    const institution = detectInstitution(course.title, source.folderPath, course.teacher);
    const subjectLabel = course.subjectLabel || (course.subject === 'shenlun' ? '申论' : '行测');
    for (const file of handoutCatalog) {
      const ext = extOf(file.name);
      if (!HANDOUT_DOC_EXTS.has(ext) || /更新情况|激活链接/.test(file.name)) continue;
      add({
        file, source, ext, institution, examCategory: course.examCategory, subjectLabel,
        courseId: course.id, courseTitle: course.title,
        relativeFolder: file.relativeFolder || '', fullPath: file.fullPath || '',
      });
    }
  }
  for (const paper of db.papers ?? []) {
    if (paper.published === false || isPureExamPaperCollection(paper)) continue;
    const institution = detectInstitution(paper.title, paper.folderPath, paper.institution);
    for (const file of paper.files) {
      const ext = extOf(file.name, file.ext);
      if (!HANDOUT_DOC_EXTS.has(ext)) continue;
      add({
        file, source: paper, ext, institution, examCategory: paper.examCategory,
        subjectLabel: paper.subjectLabel || '资料讲义', courseTitle: paper.title,
        relativeFolder: paper.folderPath, fullPath: paper.folderPath,
      });
    }
  }
  const index = indexRows(rows, (a, b) => collator.compare(a.courseTitle, b.courseTitle) || collator.compare(a.file.name, b.file.name));
  handoutIndexes.set(db, index);
  return index;
}

function presentHandout(row: HandoutRow): HandoutLibraryItem {
  const { file, source, ext, institution, examCategory, subjectLabel, courseId, courseTitle, relativeFolder, fullPath } = row;
  const transferUrl = 'transferUrl' in file ? file.transferUrl : buildProviderDeepLink(source, file);
  return {
    id: (courseId || 'doc:' + source.id) + ':' + file.id,
    name: file.name, ext, size: file.size, institution, examCategory, subjectLabel,
    ...(courseId ? { courseId } : {}), courseTitle, relativeFolder, fullPath,
    provider: source.provider, shareUrl: source.shareUrl, extractCode: source.extractCode,
    transferUrl: transferUrl || source.shareUrl,
  };
}

export function queryHandoutLibrary(
  db: LibrarySource,
  params: {
    institution?: string;
    examCategory?: string;
    subject?: string;
    courseId?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  },
): HandoutLibraryResponse {
  const institution = filterValue(params.institution);
  const exam = filterValue(params.examCategory);
  const subject = filterValue(params.subject);
  const courseId = filterValue(params.courseId);
  const keyword = params.q?.trim().toLowerCase();
  const institutions: Counts = new Map();
  const exams: Counts = new Map();
  const subjects: Counts = new Map();
  const courses = new Map<string, HandoutLibraryCourseFacet>();
  const result = pageOf(handoutIndex(db), params, row => {
    if (keyword && !row.search.includes(keyword)) return false;
    const matchesInstitution = !institution || row.institution === institution;
    const matchesExam = !exam || row.examCategory === exam;
    const matchesSubject = !subject || row.subjectLabel === subject;
    if (matchesExam && matchesSubject) increment(institutions, row.institution);
    if (matchesInstitution && matchesSubject) increment(exams, row.examCategory);
    if (matchesInstitution && matchesExam) increment(subjects, row.subjectLabel);
    if (!matchesInstitution || !matchesExam || !matchesSubject) return false;
    const id = row.courseId || 'doc:' + row.courseTitle;
    const existing = courses.get(id);
    if (existing) existing.count++;
    else courses.set(id, {
      id, title: row.courseTitle, institution: row.institution, examCategory: row.examCategory,
      hasVideo: Boolean(row.courseId), count: 1,
    });
    return !courseId || row.courseId === courseId || 'doc:' + row.courseTitle === courseId;
  }, presentHandout);
  return {
    ...result,
    facets: {
      institutions: facets(institutions),
      examCategories: facets(exams, ['国考', '省考', '事业编', '选调生', '三支一扶', '军队文职']),
      subjects: facets(subjects),
      courses: [...courses.values()].sort((a, b) => b.count - a.count).slice(0, 60),
    },
  };
}

function dirOf(fullPath?: string): string {
  if (!fullPath) return '';
  const clean = fullPath.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx > 0 ? clean.slice(0, idx) : '/';
}

function parentDirOf(dir: string): string {
  if (!dir || dir === '/') return '';
  const idx = dir.lastIndexOf('/');
  return idx > 0 ? dir.slice(0, idx) : '/';
}

function tokenizeName(text: string): Set<string> {
  const cleaned = text.replace(/\.[a-z0-9]{1,8}$/i, '').toLowerCase();
  const tokens = cleaned.match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]+/g) ?? [];
  return new Set(tokens.filter(t => !/^(mp4|pdf|docx?|讲义|课件|视频|第|课|版|年)$/.test(t)));
}

function overlapScore(a: Set<string>, b: Set<string>): number {
  let score = 0;
  for (const t of a) {
    if (b.has(t)) score += 10;
  }
  return score;
}

export function locateNearbyHandouts(
  db: Database,
  courseId: string,
  episodeId: string,
  q?: string,
): NearbyHandoutsResponse {
  const entry = findEpisode(db, courseId, episodeId);
  const { source, course, episode } = entry;
  const videoFile: RemoteFile = byId(entry.files, episode.remoteFileId, '远端文件');
  const videoDir = dirOf(videoFile.fullPath) || source.folderPath || '/';
  const videoParent = parentDirOf(videoDir);
  const videoRelDir = (videoFile.relativeFolder || '').replace(/^\/+|\/+$/g, '');
  const videoTokens = tokenizeName(`${episode.title} ${videoFile.name} ${videoRelDir}`);
  const kw = q?.trim().toLowerCase();

  const buckets: Record<NearbyHandoutGroup['relation'], NearbyHandoutItem[]> = {
    same_dir: [],
    child_dir: [],
    sibling_dir: [],
    ancestor_dir: [],
    course_other: [],
  };

  const catalog = entry.handoutCatalog ?? [];
  for (const h of catalog) {
    if (kw && !`${h.name} ${h.relativeFolder || ''} ${h.fullPath || ''}`.toLowerCase().includes(kw)) {
      continue;
    }
    const hDir = dirOf(h.fullPath) || source.folderPath || '/';
    const hParent = parentDirOf(hDir);
    const hTokens = tokenizeName(`${h.name} ${h.relativeFolder || ''}`);
    const nameScore = overlapScore(videoTokens, hTokens);

    let relation: NearbyHandoutGroup['relation'] = 'course_other';
    let baseScore = 10;
    if (videoDir && hDir === videoDir) {
      relation = 'same_dir';
      baseScore = 100;
    } else if (videoDir && videoDir !== '/' && hDir.startsWith(`${videoDir}/`)) {
      relation = 'child_dir';
      baseScore = 85;
    } else if (videoParent && videoParent !== '/' && (hParent === videoParent || hDir.startsWith(`${videoParent}/`))) {
      relation = 'sibling_dir';
      baseScore = /讲义|课件|资料|PDF|题本/i.test(hDir) ? 78 : 65;
    } else if (hDir && hDir !== '/' && videoDir.startsWith(`${hDir}/`)) {
      relation = 'ancestor_dir';
      baseScore = 50;
    }

    buckets[relation].push({
      id: h.id,
      name: h.name,
      ext: extOf(h.name),
      size: h.size,
      relativeFolder: h.relativeFolder || '',
      fullPath: h.fullPath || '',
      transferUrl: buildProviderDeepLink(source, h) || source.shareUrl,
      score: baseScore + nameScore,
    });
  }

  const labels: Record<NearbyHandoutGroup['relation'], string> = {
    same_dir: '同目录讲义（与当前视频在同一文件夹）',
    child_dir: '当前视频子目录讲义（如 ./讲义、./课件）',
    sibling_dir: '同级目录讲义（如 ../讲义、同模块资料夹）',
    ancestor_dir: '上级总目录讲义（该系列通用讲义）',
    course_other: '本课程其余全部讲义',
  };

  const order: NearbyHandoutGroup['relation'][] = ['same_dir', 'child_dir', 'sibling_dir', 'ancestor_dir', 'course_other'];
  const groups: NearbyHandoutGroup[] = [];
  for (const relation of order) {
    const list = buckets[relation];
    if (list.length === 0) continue;
    list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'));
    groups.push({ relation, label: labels[relation], items: list });
  }

  const videoTransferUrl = buildProviderDeepLink(source, videoFile) || source.shareUrl;
  const courseTransferUrl = buildFolderTransferUrl(source.provider, source.shareUrl, source.extractCode, source.folderPath);

  return {
    courseId: course.id,
    episodeId: episode.id,
    episodeTitle: episode.title,
    videoFileName: videoFile.name,
    videoDir,
    videoRelativeDir: videoRelDir || source.folderPath,
    provider: source.provider,
    shareUrl: source.shareUrl,
    extractCode: source.extractCode,
    videoTransferUrl,
    courseTransferUrl,
    groups,
    totalHandouts: catalog.length,
  };
}
