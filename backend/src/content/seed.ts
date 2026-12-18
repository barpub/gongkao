import { providerInfo } from '../adapters/share.js';
import { demoFiles, newEntry, type CourseFields } from '../catalog.js';
import type { Account, CatalogEntry, Database, StudyData } from '../model.js';
import type { CloudProvider, ExamCategory, ExamNote, WatchHistoryItem, WrongQuestionItem } from '../types.js';

type Seed = [ExamCategory, '行测' | '申论' | '职测' | '综应' | '公基', string, string, CloudProvider, string, ...string[]];
const courses: Seed[] = [
  ['国考', '行测', '资料分析', '林老师', 'baidu', '资料分析高频考法精讲', '增长率与基期量', '比重与百分点', '平均数与综合判断', '限时套题复盘'],
  ['国考', '申论', '归纳概括', '周老师', 'quark', '县域公共服务与基层治理', '青石县整卷精讲', '从材料归纳到分条作答'],
  ['省考', '行测', '判断推理', '许老师', 'uc', '判断推理必修课', '集合推理与论证', '类比与条件排列'],
  ['事业编', '职测', '策略制定', '陈老师', 'aliyun', '联考职测策略制定', '大厅突发情况处置', '调查方案与工作统筹'],
  ['事业编', '综应', '综合应用A类', '方老师', '123pan', '联考 A 类综合管理实务', '社区应急整卷训练', '通知写作与调研建议'],
  ['选调生', '申论', '申论大作文', '周老师', 'baidu', '选调写作与基层实践', '小切口写活大主题', '文章结构与论据'],
  ['三支一扶', '公基', '公共基础', '沈老师', 'quark', '支农支教公基速记', '法律与自然常识'],
  ['军队文职', '职测', '岗位能力', '许老师', 'uc', '岗位能力核心题型', '推理与数字运算', '岗位能力限时练习'],
  ['国考', '行测', '言语理解', '顾老师', 'aliyun', '言语理解考前强化', '主旨与逻辑填空', '语句排序和下文推断'],
  ['国考', '行测', '数量关系', '林老师', '123pan', '数量关系题型突破', '工程与行程问题', '概率和几何计算'],
  ['国考', '行测', '常识判断', '沈老师', 'baidu', '常识判断晨练', '宪法民法与科技地理'],
  ['国考', '行测', '判断推理', '许老师', 'quark', '判断推理考场实战', '从条件定位唯一结论'],
  ['国考', '申论', '应用文写作', '方老师', 'uc', '应用文写作实训', '服务优化建议提纲'],
  ['省考', '行测', '数量关系', '夏老师', 'aliyun', '省考联考数量速解', '赋值法与方程法'],
  ['省考', '申论', '综合分析', '周老师', '123pan', '基层治理综合分析', '街巷治理整卷联练', '分析启示类题目'],
  ['省考', '行测', '言语理解', '顾老师', 'baidu', '言语理解周末模考', '语境与篇章结构'],
  ['省考', '行测', '资料分析', '夏老师', 'quark', '资料分析计算训练', '两期比重', '基期量和平均数'],
  ['事业编', '公基', '公共基础', '沈老师', 'uc', '公共基础知识精讲', '法律基础', '科技地理常识'],
  ['事业编', '综应', '综合应用C类', '方老师', 'aliyun', '联考 C 类科技服务案例', '科学传播与数据解读'],
  ['选调生', '行测', '言语理解', '顾老师', '123pan', '选调言语阅读进阶', '片段阅读与衔接'],
  ['选调生', '行测', '资料分析', '林老师', 'quark', '选调资料分析专项', '增长与比重综合应用'],
  ['三支一扶', '综应', '基层实务', '方老师', 'aliyun', '一线社区工作案例', '应急演练与志愿服务', '公共服务调研建议'],
  ['军队文职', '公基', '公共基础', '沈老师', 'baidu', '文职公共科目常识课', '宪法与民事权利能力'],
];

export const demoPhone = '13800138920';

function seedCourse([examCategory, subjectLabel, module, teacher, provider, name, ...topics]: Seed, index: number): CatalogEntry {
  const id = `c${index + 1}`;
  const sourceId = `s${index + 1}`;
  const title = `2026${examCategory} · ${subjectLabel}｜${name}`;
  const fields: CourseFields = {
    examCategory, title, module, subjectLabel, teacher, subject: ['申论', '综应'].includes(subjectLabel) ? 'shenlun' : 'xingce',
  };
  const { hosts } = providerInfo[provider];
  const source = {
    provider, shareUrl: `https://${hosts[0]}/s/${provider === 'baidu' ? '1' : ''}kg_demo_${id}`,
    folderPath: `/2026${examCategory}/${subjectLabel}/${module}`, extractCode: provider === 'baidu' ? 'kg26' : undefined,
  };
  const files = demoFiles(fields, sourceId, topics);
  const updatedAt = new Date(Date.now() - (index + 1) * 3600_000).toISOString();
  return newEntry(fields, source, { files, liveMode: 'demo_fallback' }, [], {
    id, sourceId, updatedAt, views: 138650 - 5100 * index, pollSeconds: 30,
  });
}

export function sampleStudy(catalog: CatalogEntry[]): StudyData {
  const history: WatchHistoryItem[] = [];
  const notes: ExamNote[] = [];
  const wrongbook: WrongQuestionItem[] = [];
  const examples: [string, number, ExamNote['tag'], string][] = [
    ['c2', 1, '答题思路', '冷库利用率低，按产前、运输、仓储和销售四个环节列出问题，再写对应措施。'],
    ['c1', 0, '高频坑点', '增长量除以基期量。题目给的是现期量时，先还原基期。'],
    ['c3', 1, '个人讲解', '削弱因果推断时，重点检查同期是否存在别的变化。'],
    ['c4', 2, '速记口诀', '先定口径，再给示例，填报时校验，汇总后复核。'],
  ];
  for (const [courseId, questionIndex, tag, content] of examples) {
    const entry = catalog.find(item => item.course.id === courseId);
    const ep = entry?.course.episodes[0];
    const q = ep?.questions[questionIndex];
    if (!entry || !ep || !q) continue;
    const { course, source } = entry;
    const timestamp = new Date(Date.now() - (history.length + 1) * 7200_000).toISOString();
    const ref = { courseId, episodeId: ep.id, episodeCode: ep.code, subject: ep.subject };
    const currentSec = q.startSec + 96;
    history.push({
      ...ref, id: `history-${courseId}`, episodeTitle: ep.title, courseTitle: course.title, subjectLabel: ep.subjectLabel,
      providerLabel: providerInfo[source.provider].label, currentSec, durationSec: ep.durationSec,
      lastQuestionLabel: `第${q.id}题 · ${q.module}`, handoutSaved: history.length < 2, watchedAt: timestamp,
    });
    notes.push({
      ...ref, id: `note-${courseId}`, episodeTitle: ep.title, shareUrl: source.shareUrl, timestampSec: currentSec,
      questionId: q.id, tag, content, updatedAt: timestamp,
    });
    wrongbook.push({
      ...ref, id: `wrong-${courseId}`, courseTitle: course.title, subjectLabel: ep.subjectLabel, module: q.module,
      source: q.source, videoTimeSec: q.startSec, stem: q.stem, options: q.options,
      wrongPick: q.options?.find(option => option.key !== q.correct)?.key, correct: q.correct ?? '参考采分点',
      analysis: q.analysis ?? q.keyPoints?.join('\n') ?? '', note: content, mastered: wrongbook.length === 3, createdAt: timestamp,
    });
  }
  return { history, notes, wrongbook };
}

export function initialDatabase(): Database {
  const catalog = courses.map(seedCourse);
  const account: Account = {
    user: {
      id: 'u1', phone: demoPhone, nickname: '上岸冲刺生', examGoal: '2026国考 · 行测+申论',
      studyDays: 42, studyHours: 86.5, wechatBound: false, autoSync: true,
    },
    sessions: [], ...sampleStudy(catalog),
  };
  return { schema: 'kaogong-store/v1', catalog, accounts: [account] };
}
