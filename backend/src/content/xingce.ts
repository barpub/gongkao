import type { CourseQuestion, QuestionOption } from '../types.js';

interface Exercise {
  stem: string;
  choices: [string, string, string, string];
  answer: QuestionOption['key'];
  solution: string;
  tip: string;
}

function dataAnalysis(variant: number): Exercise[] {
  const start = 80 + variant * 20;
  const end = start * 1.25;
  const viaWeb = end * 0.6;
  const context = `某市政务大厅去年受理${start}万件业务，其中线上办理占50%。今年共受理${end}万件，其中线上办理${viaWeb}万件。`;
  return [
    {
      stem: context + '今年业务受理总量同比增长了多少？', choices: ['15%', '20%', '25%', '30%'], answer: 'C',
      solution: `增长量为${end - start}万件，以去年的${start}万件为基期，增长率为${end - start}÷${start}=25%。`,
      tip: '同比增长率的分母取上年同期的量。',
    },
    {
      stem: context + '今年线上办理占比比去年提高了多少个百分点？', choices: ['5', '10', '15', '20'], answer: 'B',
      solution: `今年线上占比为${viaWeb}÷${end}=60%，与去年的50%相差10个百分点。`,
      tip: '两个百分数直接作差，结果用百分点表示。',
    },
    {
      stem: context + '今年线上办理量同比增长了多少？', choices: ['50%', '40%', '30%', '20%'], answer: 'A',
      solution: `去年线上办理${start / 2}万件，今年为${viaWeb}万件，增长率为${viaWeb}÷${start / 2}−1=50%。`,
      tip: '先从占比还原部分量，再计算增长率。',
    },
    {
      stem: context + '今年线下办理量与去年相比有何变化？', choices: ['增长25%', '增长10%', '减少20%', '持平'], answer: 'D',
      solution: `去年线下量为${start}×50%=${start / 2}万件，今年线下量为${end}−${viaWeb}=${start / 2}万件。`,
      tip: '占比下降时，部分量仍可能持平或上升。',
    },
    {
      stem: `某县图书馆今年借阅量为${end * 12 / 10}万册次，同比增长20%。去年借阅量是多少万册次？`,
      choices: [String(end * 8 / 10), String(end), String(end * 11 / 10), String(end * 14 / 10)], answer: 'B',
      solution: `基期量等于现期量除以一加增长率，即${end * 12 / 10}÷1.2=${end}万册次。`,
      tip: '已知现期量和增速，反推基期量要用除法。',
    },
    {
      stem: '去年某厂总产值增长20%，同期职工人数增长10%。去年该厂人均产值约增长了多少？',
      choices: ['8.3%', '9.1%', '10.0%', '11.1%'], answer: 'B',
      solution: '人均产值的增长率为（1+20%）÷（1+10%）−1≈9.1%。',
      tip: '平均数的增幅要用分母的增长倍数校正。',
    },
  ];
}

const verbal: Exercise[] = [
  {
    stem: '一块旧门牌、一份手写菜单、一段叫卖声，都能让人想起一条老街。城市更新如果只保留建筑的外形，失去这些日常细节，老街即使焕然一新，也很难让人找到熟悉的感觉。这段文字意在说明什么？',
    choices: ['门牌应当统一设计', '城市更新需要留住生活记忆', '旧建筑一律应当原样保存', '老街商业开发应全面暂停'], answer: 'B',
    solution: '首句举例，后句通过假设指出只保留外形的局限。生活细节承载的记忆是作者强调的重点。', tip: '先找评价和对策，再回看例子的作用。',
  },
  {
    stem: '博物馆展品的解说既要忠实于史料，又要让普通观众听得懂。一味追求____，容易把推测说成事实；堆砌术语，又会使公众____。填入画线部分最恰当的一项是：',
    choices: ['严谨性 赞不绝口', '系统性 流连忘返', '戏剧性 望而却步', '准确性 身临其境'], answer: 'C',
    solution: '“把推测说成事实”对应过度戏剧化，“堆砌术语”带来的阅读障碍对应望而却步。', tip: '从语境判断两个空的感情色彩。',
  },
  {
    stem: '①这种差异为候鸟提供了多样的觅食环境。②水位下降后，湖区逐渐露出大片滩涂。③靠水一侧泥层湿润，远水一侧则较为干燥。④于是，食性不同的鸟类开始在这里聚集。将四句话排列，语序最恰当的是：',
    choices: ['②③①④', '③④①②', '①③②④', '②①④③'], answer: 'A',
    solution: '先交代滩涂形成，再写两侧湿度差异，①以“这种差异”承接③，④说明结果。', tip: '指代词往往能确定必须相邻的句子。',
  },
  {
    stem: '过去，修理一台农机要等师傅赶到田间。如今，农户通过视频就能在指导下完成简单检修。遇到需要专用设备的故障，师傅仍要上门。这段文字接下来最可能介绍的是：',
    choices: ['农机的发明历史', '某地小麦的收成', '视频设备的零件价格', '远程诊断和上门维修如何衔接'], answer: 'D',
    solution: '文段末句给出远程服务的适用边界，接下来讨论两种服务如何配合最为连贯。', tip: '下文推断兼顾尾句和全文话题。',
  },
];

const reasoning: Exercise[] = [
  {
    stem: '所有进入决赛的项目都通过了初审。部分农业项目进入了决赛。由此可以推出哪一项？',
    choices: ['所有农业项目均通过初审', '部分农业项目通过了初审', '通过初审的项目均进入决赛', '未进决赛的项目均未通过初审'], answer: 'B',
    solution: '取一个进入决赛的农业项目，依据第一句，它一定通过了初审。前提只保证部分农业项目具备该条件。', tip: '从存在性命题出发，沿充分条件的方向推理。',
  },
  {
    stem: '某园区增设共享单车后，园区内汽车的月均通行量减少了两成。管理方据此认为共享单车有效减少了汽车出行。哪项事实最能削弱这一推断？',
    choices: ['园区周边增设了自行车停车区', '大部分单车在早高峰被使用', '同期园区主干道施工，汽车长期限行', '园区里有些人仍在步行'], answer: 'C',
    solution: '汽车限行可以独立解释通行量下降，因而削弱共享单车与通行量变化之间的因果联系。', tip: '对前后变化的因果解释，优先排查同期发生的其他变化。',
  },
  {
    stem: '“温度计”之于“温度”，相当于“里程表”之于什么？',
    choices: ['车辆', '道路', '速度', '行驶距离'], answer: 'D',
    solution: '前者是测量工具，后者是其测量的物理量。里程表记录行驶距离。', tip: '用简短句子明确题干中的关系及方向。',
  },
  {
    stem: '甲、乙、丙三人依次在周一至周三各值班一天。甲不在周一，乙的值班日期比丙早，丙不在周三。谁在周二值班？',
    choices: ['丙', '甲', '乙', '无法确定'], answer: 'A',
    solution: '乙早于丙，所以丙不能在周一。结合丙不在周三可知丙在周二，乙周一，甲周三。', tip: '从限制最多的对象入手排除。',
  },
];

const quantitative: Exercise[] = [
  {
    stem: '一项调查由甲组单独开展需要12天，乙组单独开展需要18天。两组合作4天后，剩下的工作由乙组独立完成，还需多少天？',
    choices: ['6', '7', '8', '9'], answer: 'C',
    solution: '取总量36份，甲每天3份、乙每天2份。合作4天完成20份，剩余16份由乙完成需8天。', tip: '以工作天数的最小公倍数为总量。',
  },
  {
    stem: '从4名男生和3名女生中随机选出2人，二人性别不同的概率为多少？',
    choices: ['2/7', '3/7', '1/2', '4/7'], answer: 'D',
    solution: '从7人中选2人有21种组合，一男一女有4×3=12种，概率为12/21=4/7。', tip: '有利情况与总情况使用相同的计数口径。',
  },
  {
    stem: '甲乙两地相距180千米，一辆车去程时速60千米，返程时速90千米。往返全程的平均时速为多少千米？',
    choices: ['70', '72', '75', '78'], answer: 'B',
    solution: '去程耗时3小时，返程耗时2小时。总路程360千米，平均时速为360÷5=72千米。', tip: '平均速度等于总路程除以总时间。',
  },
  {
    stem: '长方形花坛的周长是48米，长比宽多4米，花坛面积是多少平方米？',
    choices: ['140', '144', '160', '180'], answer: 'A',
    solution: '长与宽之和为24米，差为4米，解得长14米、宽10米，面积140平方米。', tip: '由和与差分别求出两个量。',
  },
];

const knowledge: Exercise[] = [
  {
    stem: '根据我国宪法，下列哪一机构是中华人民共和国最高国家权力机关？',
    choices: ['国务院', '全国人民代表大会', '最高人民法院', '国家监察委员会'], answer: 'B',
    solution: '宪法第五十七条规定，中华人民共和国全国人民代表大会是最高国家权力机关。其常设机关是全国人民代表大会常务委员会。', tip: '区分国家权力机关、行政机关和审判机关。',
  },
  {
    stem: '根据民法典，自然人的民事权利能力从何时开始？',
    choices: ['出生时', '年满八周岁', '年满十六周岁', '年满十八周岁'], answer: 'A',
    solution: '民法典第十三条规定，自然人从出生时起到死亡时止，具有民事权利能力。', tip: '民事权利能力和民事行为能力对应不同问题。',
  },
  {
    stem: '下列日常现象与其主要科学原理对应正确的是哪项？',
    choices: ['镜中成像与光的折射', '露珠形成与水的凝固', '湿衣晾干与水的蒸发', '冰雪消融与水的升华'], answer: 'C',
    solution: '湿衣中的水由液态变成气态，属于蒸发。镜中成像主要源于反射，结露属于液化，消融通常指熔化。', tip: '先确定初态和终态，再判断物态变化。',
  },
  {
    stem: '下列河流中，主要流经我国境内且最终汇入渤海的是哪条？',
    choices: ['长江', '珠江', '钱塘江', '黄河'], answer: 'D',
    solution: '黄河发源于青藏高原，向东流经多个省区，在山东省东营市注入渤海。', tip: '从河流下游所在省份定位入海口。',
  },
];

const strategy: Exercise[] = [
  {
    stem: '办事大厅系统临时故障，现场已有多位群众排队。你是值班负责人，以下处置最恰当的是：',
    choices: ['请所有人改日再来', '等维修结束后再发布消息', '通报情况、报修并启动应急登记与分流', '把群众证件集中交给热心志愿者'], answer: 'C',
    solution: '及时告知并组织报修，按应急预案分流，在授权范围内登记办理需求，兼顾秩序和信息安全。', tip: '先稳住现场，再安排并行处置和后续反馈。',
  },
  {
    stem: '为了解社区老年人的用餐需求，以下哪一种调查方式最有助于降低样本偏差？',
    choices: ['只在助餐点门口发问卷', '分片抽样，结合入户、电话和现场访谈', '只邀请社区微信群活跃者', '只征求志愿者意见'], answer: 'B',
    solution: '分片抽样与多渠道访问相结合，能覆盖行动不便、不使用智能设备和暂未使用服务的人群。', tip: '检查样本是否覆盖实际服务对象。',
  },
  {
    stem: '某单位每周五下班前汇总报表。最近连续三周出现不同科室对同一指标理解不一的情况，最能从源头减少此类问题的措施是：',
    choices: ['延长汇总人员工作时间', '要求各部门减少报送项目', '每周随机抽取一个科室返工', '明确统一口径，配发示例并设置校验规则'], answer: 'D',
    solution: '问题出在定义和统计口径。统一指标说明、演示边界情况、加入填报校验能减少后续反复核对。', tip: '把处理环节前移到错误最早出现的位置。',
  },
  {
    stem: '接到一则反映井盖破损的工单，发现该位置在辖区交界处、责任单位有待核实。首要措施是：',
    choices: ['联系现场人员设置安全警示，同时协调核实并派单', '退回工单让居民重报', '等责任划分完成再查看现场', '只拍照留档'], answer: 'A',
    solution: '井盖破损具有即时安全风险，应先组织警示和临时防护，同时明确责任，跟踪处置结果。', tip: '紧急公共安全风险优先处置。',
  },
];

const modules: Record<string, Exercise[]> = {
  言语理解: verbal, 判断推理: reasoning, 数量关系: quantitative, 常识判断: knowledge,
  公共基础: knowledge, 策略制定: strategy, 岗位能力: [...reasoning, ...quantitative],
};
const keys = ['A', 'B', 'C', 'D'] as const;

export function multipleChoice(module: string, source: string, duration: number, variant: number): CourseQuestion[] {
  const exercises = Object.hasOwn(modules, module) ? modules[module] : dataAnalysis(variant);
  return exercises.map((_, index) => {
    const item = exercises[(index + variant) % exercises.length];
    const startSec = Math.floor(duration * index / exercises.length);
    const endSec = Math.floor(duration * (index + 1) / exercises.length);
    const step = Math.floor((endSec - startSec) / 5);
    const options = item.choices.map((text, i) => ({ key: keys[i], text }));
    return {
      id: index + 1, type: 'xingce', module, source, startSec, endSec, stem: item.stem, options,
      correct: item.answer, analysis: item.solution,
      anchors: [
        { label: '读题', timeSec: startSec }, { label: '列式与判断', timeSec: startSec + 2 * step },
        { label: '易错复盘', timeSec: startSec + 4 * step },
      ],
      slideTitle: `${module} · 第${index + 1}题`,
      slideBoard: [item.stem, options.map(option => `${option.key}. ${option.text}`).join('    ')],
      slideTip: item.tip, subtitle: item.tip,
    };
  });
}
