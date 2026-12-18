你现在负责为 `d:\kaogong` 项目编写完整的后端代码（位于 `d:\kaogong\backend`）。

请先仔细阅读以下文件以保证 100% 接口与类型对齐：
1. `d:\kaogong\docs\API_CONTRACT.md`
2. `d:\kaogong\frontend\src\types\index.ts`
3. `d:\kaogong\frontend\src\services\api.ts`

### 技术栈与严格要求
1. 使用 **Node.js (v22+) + TypeScript + Express**（`package.json` 放在 `d:\kaogong\backend\package.json`，监听端口 `process.env.PORT || 3001`）。
2. **禁止引入需要 C++ 原生编译的依赖**（如 `better-sqlite3`），持久化存储请使用干净的、原子写入的 JSON 文件存储（`backend/data/store.json`，或 Node 内置模块），确保在 Windows 上 `npm install && npm run build` 零报错秒装。
3. **严禁占用本地视频空间（Zero Local Video Storage）**：
   - 绝对不要把任何视频文件下载或写入本地磁盘。
   - 设计可扩展的网盘分享链接适配器层 `backend/src/adapters/`，实现以下适配器：
     - `BaiduShareAdapter`（百度网盘 `pan.baidu.com/s/...`）
     - `QuarkShareAdapter`（夸克网盘 `pan.quark.cn/s/...`）
     - `UCShareAdapter`（UC网盘 `drive.uc.cn/s/...`）
     - `AliyunShareAdapter`（阿里云盘 `alipan.com/s/...`）
     - `Pan123ShareAdapter`（123云盘 `123pan.com/s/...`）
   - 每个适配器支持：
     - 解析分享链接元数据与目录列表（支持配置站端环境变量 Cookie / OpenList/Alist 桥接进行真实远端探测；若未配置远端凭证或演示链接，则优雅降级返回逼真的考公目录元数据，并在 `liveMode` 中标明 `'live_share'` 或 `'demo_fallback'`）。
     - 按需解析单集播放直链（`resolveStreamUrl`），以及构造对应网盘的讲义/笔记免授权转存链接。
   - 实现 `GET /api/stream/proxy/:sourceId/:remoteFileId`：
     - 严格校验 SSRF 安全（只允许透传可信网盘域名/白名单主机，禁止内网地址如 `127.0.0.1`、`localhost`、`169.254.*`、`10.*`、`192.168.*`）。
     - 支持透传 HTTP `Range` 请求头，返回 `206 Partial Content` 和流式 `Readable` pipe，全程纯内存流式转发，零磁盘写入。
4. **分享链接实时变更监控与 SSE 实时推送**：
   - 实现 `ShareLinkWatcher`（定期按目录元数据指纹检测变化，不下载视频）和 `SseHub`（`GET /api/events/stream`）。
   - 当调用 `PUT /api/admin/sources/:id`（修改分享链接或传入 `simulateNewEpisodeTitle`）或 `POST /api/admin/sources/:id/sync` 检测到目录指纹变化时：
     - 实时更新 `ShareSource` 与关联 `Course.episodes`；
     - 立即通过 SSE 广播 `share_updated` 事件给所有在线前端客户端；
     - 注意处理 SSE 心跳与客户端断开清理，防止内存泄漏。
5. **完整实现 `docs/API_CONTRACT.md` 中的全部接口**，并内置丰富的种子数据（覆盖 **国考 / 省考 / 事业编 / 选调生 / 三支一扶 / 军队文职** 六大考试分类，覆盖 **百度 / 夸克 / UC / 阿里 / 123云盘** 分享源，含行测多题与申论整卷完整 6 篇纯净材料，含初始观看记录、初始 `kaogong-notes/v1` 考公笔记与初始错题本）。
6. 编写完整的集成测试脚本（使用 Node 内置 `node:test` + `assert` 或 `tsx` 运行），覆盖：
   - 课程筛选（国考/省考/事业编）
   - 登录与个人资料修改
   - 观看记录、错题本、考公笔记 CRUD + `kaogong-notes/v1` 导出/导入/转存
   - 讲义多网盘转存
   - **分享链接变更实时同步 + SSE 推送验证**
   - 代理接口 SSRF 防护验证
7. 完成后请亲自运行 `npm install`、`npm run build` 和 `npm test`，确保全部通过后结束。
