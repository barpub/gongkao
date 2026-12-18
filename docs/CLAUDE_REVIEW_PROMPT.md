你是高级全栈架构师与安全审阅专家。请对 `d:\kaogong` 下的完整项目（`docs/API_CONTRACT.md`、`frontend/src/`、`backend/src/`、`backend/test/`）进行全面、严格的代码审阅，不要修改任何代码文件，只输出一份详尽、可执行的中文 Markdown 审阅报告。

重点审阅维度：
1. **前后端接口与类型一致性**：前端 `frontend/src/services/api.ts`、`frontend/src/pages/*` 与后端路由、请求/响应字段、查询参数、错误处理是否 100% 匹配，是否存在字段名不一致、默认值遗漏、前端状态同步 bug（如播放页跳转 `?ep=&t=`、切换分集、自动保存观看记录、SSE 事件处理等）。
2. **零本地视频存储与流式代理安全性**：检查 `backend/src/stream.ts` 与 `backend/src/adapters/*` 是否确实零磁盘落盘视频；检查 SSRF 防护（DNS rebinding、IPv6 映射地址 `::ffff:127.0.0.1`、重定向、协议限制）、Range 请求透传、连接泄漏与错误处理。
3. **分享链接实时变更同步机制**：检查 `backend/src/watcher.ts`、`backend/src/sse.ts` 与前端 `AppContext.tsx`/`PlayerPage.tsx`/`HomePage.tsx` 的联动逻辑：分享链接变更时是否真的能实时刷新视频流与选集？是否存在竞态、重复触发、SSE 连接上限/内存泄漏、或客户端重连后状态不一致的问题？
4. **认证、权限与数据安全**：检查登录认证、管理后台 `/api/admin/*` 接口鉴权、XSS/注入风险、JSON 文件持久化并发安全与数据校验。
5. **产品体验与边界条件**：检查行测/申论双视图（申论整卷材料独立分页、无采分句高亮）、开课前自选网盘讲义转存、考公笔记 `kaogong-notes/v1` 导入/导出/转存、我的页面（无用户网盘授权）是否存在边界缺陷。

请按严重程度分类输出报告：
- **Critical（必须修复）**
- **High（强烈建议修复）**
- **Medium（值得优化）**
- **Low（细节改进）**

每条问题请注明：**文件路径与行号**、**问题描述与复现路径**、**具体修复建议**。
