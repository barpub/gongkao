# 公考智学站 · 系统架构与前后端接口契约 (API_CONTRACT)

## 1. 核心架构原则
1. **不占用本地视频空间（Zero Local Video Storage）**：
   - 后端绝不下载或落盘存储课程视频文件（MP4/MKV/FLV 等）。
   - 所有课程均绑定管理员配置的网盘分享链接（支持 **百度网盘 `baidu`**、**夸克网盘 `quark`**、**UC网盘 `uc`**、**阿里云盘 `aliyun`**、**123云盘 `123pan`**）。
   - 视频播放时，后端通过可插拔网盘适配器（`ShareProviderAdapter`）按需解析临时直链，并以纯内存 HTTP `Range` (`206 Partial Content`) 流式透传给浏览器 `<video>`（或返回可直连的签名流 URL）。
2. **分享链接实时同步（Real-Time Share Link Sync）**：
   - 后端运行轻量级 `ShareLinkWatcher`（仅比对目录元数据指纹：文件 ID、名称、大小、修改时间，零字节下载视频）。
   - 当分享链接地址变更、分享文件夹内新增/删除/重命名视频时：
     1. 后端立即更新对应课程/选集目录与流地址映射；
     2. 通过 **SSE (`GET /api/events/stream`)** 实时向所有在线前端广播 `share_updated` 事件；
     3. 前端首页与播放页收到事件后自动刷新课程列表、横向选集与当前播放器流地址，无需手动刷新页面。
3. **用户端免网盘授权**：
   - 用户仅使用手机号+验证码登录（保存个人资料、观看记录、考公笔记、错题本）。
   - 讲义转存与考公笔记转存均支持用户自选目标网盘（百度 / 夸克 / UC / 阿里 / 123云盘），直接跳转网盘分享/转存链接或下载本地文件，无需站内授权个人网盘。

---

## 2. 目录结构 (`d:\kaogong`)
- `docs/API_CONTRACT.md`：本接口契约文档
- `frontend/`：React 19 + TypeScript + Vite + Tailwind CSS（前端由 Gemini Neon 编写）
- `backend/`：Node.js + Express + TypeScript（后端由 Codex 编写，端口 `3001`，前端 Vite 代理 `/api` 到 `http://localhost:3001`）

---

## 3. 核心数据模型

### 3.1 考试分类与课程
- `ExamCategory`: `'国考' | '省考' | '事业编' | '选调生' | '三支一扶' | '军队文职'`
- `SubjectType`: `'xingce' | 'shenlun'`（前端播放页右侧视图模式；显示标签可为 `行测 | 申论 | 职测 | 综应 | 公基`）
- `CloudProvider`: `'baidu' | 'quark' | 'uc' | 'aliyun' | '123pan'`

```ts
export interface HandoutLink {
  provider: CloudProvider | 'local';
  label: string;
  url: string;
  extractCode?: string;
}

export interface ShareSource {
  id: string;
  provider: CloudProvider;
  shareUrl: string;
  extractCode?: string;
  folderPath: string;
  fingerprint: string;          // 目录元数据哈希，用于检测分享内容变化
  lastSyncedAt: string;
  syncStatus: 'synced' | 'syncing' | 'changed' | 'error';
  fileCount: number;
  autoPollSeconds: number;      // 默认 30s
  liveMode: 'live_share' | 'demo_fallback';
  errorMessage?: string;
}

export interface QuestionAnchor {
  label: string;
  timeSec: number;
}

export interface QuestionOption {
  key: 'A' | 'B' | 'C' | 'D';
  text: string;
}

export interface CourseQuestion {
  id: number;
  type: 'xingce' | 'shenlun';
  module: string;
  source: string;
  startSec: number;
  endSec: number;
  stem: string;
  options?: QuestionOption[];   // 行测有 A/B/C/D
  correct?: string;             // 行测答案
  analysis?: string;            // 行测解析
  scoreBadge?: string;          // 申论分值字数，如 "15分 · ≤250字"
  requirement?: string;         // 申论作答要求
  keyPoints?: string[];         // 申论参考采分点
  anchors: QuestionAnchor[];
  slideTitle?: string;
  slideBoard?: string[];
  slideTip?: string;
  subtitle?: string;
}

export interface ShenlunMaterialPage {
  id: string;
  title: string;                // "资料 1"
  fullTitle: string;            // "给定资料 1"
  paragraphs: string[];         // 纯文本段落，不做采分句高亮
}

export interface Episode {
  id: string;
  code: string;                 // "P1", "P2"...
  title: string;
  subject: 'xingce' | 'shenlun';
  subjectLabel: string;         // "行测" | "申论" | "职测" | "综应" | "公基"
  durationSec: number;
  remoteFileId: string;
  remoteFileName: string;
  parseStatus: 'done' | 'parsing' | 'idle';
  parseProgress: number;
  handoutFileName: string;
  handoutMeta: string;
  handoutLinks: HandoutLink[];
  questions: CourseQuestion[];
  materials?: ShenlunMaterialPage[]; // 申论整卷完整材料（不按题目拆分）
}

export interface Course {
  id: string;
  title: string;
  examCategory: ExamCategory;
  subject: 'xingce' | 'shenlun';
  subjectLabel: string;
  module: string;
  isSeries: boolean;
  teacher: string;
  views: number;
  updatedAt: string;
  coverGradient: string;
  shareSourceId: string;
  shareSource?: ShareSource;
  episodes: Episode[];
}
```

### 3.2 用户、观看记录、考公笔记 (`kaogong-notes/v1`)、错题本
```ts
export interface UserProfile {
  id: string;
  phone: string;
  nickname: string;
  examGoal: string;
  studyDays: number;
  studyHours: number;
  wechatBound: boolean;
  wechatName?: string;
  autoSync: boolean;
}

export interface WatchHistoryItem {
  id: string;
  courseId: string;
  episodeId: string;
  episodeCode: string;
  episodeTitle: string;
  courseTitle: string;
  subject: 'xingce' | 'shenlun';
  subjectLabel: string;
  providerLabel: string;
  currentSec: number;
  durationSec: number;
  lastQuestionLabel: string;
  handoutSaved: boolean;
  watchedAt: string;
}

export interface ExamNote {
  id: string;
  courseId: string;
  episodeId: string;
  episodeCode: string;
  episodeTitle: string;
  subject: 'xingce' | 'shenlun';
  shareUrl: string;
  timestampSec: number;
  questionId: number;
  tag: '个人讲解' | '答题思路' | '高频坑点' | '速记口诀';
  content: string;
  updatedAt: string;
}

export interface WrongQuestionItem {
  id: string;
  courseId: string;
  episodeId: string;
  courseTitle: string;
  episodeCode: string;
  subject: 'xingce' | 'shenlun';
  subjectLabel: string;
  module: string;
  source: string;
  videoTimeSec: number;
  stem: string;
  options?: QuestionOption[];
  wrongPick?: string;
  correct: string;
  analysis: string;
  note?: string;
  mastered: boolean;
  createdAt: string;
}
```

---

## 4. REST API & SSE 契约

### 4.1 实时同步事件流 (SSE)
- `GET /api/events/stream`
  - `Content-Type: text/event-stream`
  - 推送事件：
    - `connected`: `{ clientId, serverTime }`
    - `share_updated`: `{ sourceId, courseId, provider, shareUrl, changeSummary, updatedAt, course }`
    - `parse_progress`: `{ taskId, courseId, episodeId, progress, status, detail }`

### 4.2 认证与个人中心（无网盘授权）
- `POST /api/auth/send-code` -> `{ phone }` => `{ ok: true, demoCode: "668826" }`
- `POST /api/auth/login` -> `{ phone, code }` => `{ token, user: UserProfile }`
- `GET /api/user/me` -> `{ user: UserProfile }`
- `PUT /api/user/profile` -> `{ nickname?, examGoal?, autoSync? }` => `{ user: UserProfile }`
- `GET /api/user/backup` -> 返回完整个人 JSON 备份（`kaogong-user-backup/v1`）

### 4.3 课程、选集与零本地存储视频流
- `GET /api/courses?exam=&subject=&module=&q=&seriesOnly=&sort=` => `{ items: Course[], total: number }`
- `GET /api/courses/:courseId` => `{ course: Course }`
- `GET /api/courses/:courseId/episodes/:episodeId/stream-info`
  - 按需向对应网盘分享链接解析播放元数据（不下载到本地）：
  - 返回 `{ mode: 'proxy_stream' | 'direct_url' | 'demo_canvas', streamUrl: string, provider: CloudProvider, shareUrl: string, resolvedAt: string, expiresInSec: number, remoteFileName: string, note: string }`
- `GET /api/stream/proxy/:sourceId/:remoteFileId`
  - 支持 `Range` 请求头，流式透传上游网盘视频字节（`206 Partial Content`），零磁盘落盘。
- `POST /api/courses/:courseId/episodes/:episodeId/handout-transfer`
  - Body: `{ provider: CloudProvider | 'local' }`
  - 返回 `{ ok: true, provider, transferUrl, extractCode?, fileName, message }`

### 4.4 观看记录
- `GET /api/history` => `{ items: WatchHistoryItem[] }`
- `POST /api/history` -> `{ courseId, episodeId, currentSec, durationSec, lastQuestionLabel, handoutSaved? }` => `{ item: WatchHistoryItem }`
- `DELETE /api/history/:id` => `{ ok: true }`
- `DELETE /api/history` => `{ ok: true }`

### 4.5 考公笔记 (`kaogong-notes/v1`)
- `GET /api/notes?courseId=&episodeId=&tag=&q=` => `{ items: ExamNote[] }`
- `POST /api/notes` -> `{ courseId, episodeId, timestampSec, questionId, tag, content }` => `{ item: ExamNote }`
- `DELETE /api/notes/:id` => `{ ok: true }`
- `GET /api/notes/export?format=json|md&courseId=&episodeId=` => 返回标准 `.kgnotes.json` 或 `.md` 下载流
- `POST /api/notes/import` -> 接收 `kaogong-notes/v1` JSON payload => `{ importedCount: number, items: ExamNote[] }`
- `POST /api/notes/transfer` -> `{ provider: CloudProvider, courseId?, episodeId? }` => 生成临时标准可读笔记分享转存链接 `{ ok: true, provider, transferUrl, fileName, noteCount, payload }`

### 4.6 智能错题本
- `GET /api/wrongbook?subject=&onlyUnmastered=&q=` => `{ items: WrongQuestionItem[], stats: { total, mastered, byModule: Record<string, number> } }`
- `POST /api/wrongbook` -> 添加错题 => `{ item: WrongQuestionItem }`
- `PATCH /api/wrongbook/:id` -> `{ mastered?, note? }` => `{ item: WrongQuestionItem }`
- `DELETE /api/wrongbook/:id` => `{ ok: true }`

### 4.7 站端管理：分享链接管理、实时变更检测与 AI 题目校准
- `GET /api/admin/sources` => `{ items: ShareSource[] }`
- `POST /api/admin/sources` -> 新增网盘分享链接（百度/夸克/UC/阿里/123）并创建课程 + 解析任务 => `{ source, course, task }`
- `PUT /api/admin/sources/:id` -> **更新分享链接或模拟远端文件变更**，立即重算目录指纹并触发 SSE `share_updated` 实时推送 => `{ source, course, changed: boolean, changeSummary: string }`
- `POST /api/admin/sources/:id/sync` -> 手动立即同步检查分享链接内容是否发生变化，若变化则实时更新课程并 SSE 广播 => `{ source, course, changed: boolean, changeSummary: string }`
- `GET /api/admin/tasks` => `{ items: ParseTask[] }`
- `PUT /api/admin/courses/:courseId/episodes/:episodeId/questions` -> 保存校准后的题目与申论整卷材料 => `{ episode: Episode }`
