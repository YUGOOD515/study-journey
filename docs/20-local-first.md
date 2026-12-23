# 20 本地优先重构（web/）

2026-11-30 决定：学旅改成**本地优先**。网站只是入口，每位同学的数据只存在自己浏览器里，全部计算在浏览器里完成；培养方案不再内置，导入时从同学自己的教务系统生成。目标是让每个中南大学子都能导入自己的数据，边推广边改进。

## 为什么

- 培养方案各学院、各年级经常变，很难有全校统一的数据源；每位同学教务系统里的「培养方案执行计划」才是最准的。
- 数据不经过服务器，隐私最好讲清楚；cookie 4KB 的上限也没了（IndexedDB 可以存很多）。
- 本地计算：拖课、选班立刻响应，可以离线用，没有 Python Worker 的冷启动。

## 架构

| 层 | 位置 | 说明 |
|---|---|---|
| 界面 | `web/src/pages/`、`web/src/app/` | Preact + TypeScript + Vite + Tailwind v4；样式沿用 `assets/app.css` 的 tokens 和类名 |
| 领域逻辑 | `web/src/domain/` | 纯函数，从 Python `src/study_journey/models/` 移植；共享类型在 `types.ts` |
| 存储 | `web/src/storage/db.ts` | IndexedDB（库 `study-journey`，键 `plan` 存整份 `PlanState`）；备份文件 JSON |
| 开课数据 | `public/static/data/offerings/` | 学校公开的开课表，静态 JSON，按需下载 |
| 导入 | `web/src/import/bookmarklet.src.js` | 书签在同学自己已登录的教务页面里读表格，postMessage 交给 `/import` 页 |

数据流：书签读教务 → `buildImportPlan`（生成培养方案 + 修读记录 + 问题清单）→ 预览确认 → `applyImport` → 存 IndexedDB → 页面用 `itemsOf` / `computeProgress` / `buildTimeline` / 学期课表 `build` 实时算。

## 培养方案从教务生成

- 来源：`/jsxsd/pyfa/topyfamx` 的执行计划表（分组行「01通识教育必修（应修 32 / 已修 31）」+ 每门课：编号、名称、完成情况、课程性质、课程属性、学分、学时、开设学期）。
- 分组名按关键词归到五大类（通识 / 大类平台 / 专业 / 素质 / 实践），类型按「必修 / 选修 / 限选 / 任选 / 经法管融通」判断；认不出的分组单独成一类，学分要求照教务的算。
- 完整性检查用代码做（不用 AI）：没有分组、课程太少 → 不能导入；必修学分对不上、分组不认识、重复课程、没对上分组的课 → 预览里提醒。
- **毕业要求以培养方案原文为准**（2026-12-01 定）：执行表只列有具体课程的分组，通识选修、素质教育选修这类不列课程的要求不在里面（实测 2024 级数字金融算出 139，官方 160）。同一页下方有原文，书签把「培养环节与学分安排」和「全程教学计划表」原样读出（`payload.program.plan`），`program.ts` 的 `readPlan` 解析。两边学分对不上时按原文算并提示；没读到原文时退回执行表并提示重新拖书签。
- 通识选修在原文里分六个板块（各写「≥2」），但**学校目前各板块互相打通**：板块只在选课区里展示每类排了多少，不参与「还差多少」。以后学校要强制时，在 `progress.ts` 的板块统计处加上即可（`RequirementModule.min` 已经存着）。课程按开课库里 2024 版的所属模块归到板块。
- 先修关系不在教务表里，用 `web/src/data/prerequisites.json`（课程本身的属性，跨专业通用；目前来自数字金融方案 Excel，之后可以补）。
- 待确认：教务首页 `xsMainV.htmlx` 可能有更全的数据（学业进度等），需要登录后看实物再决定要不要也读。

## 四年规划页怎么用、怎么实现（2026-12-24 改版）

版式由用户选定，样稿是 `docs/design/2026-12-24-timeline.html`：上面是学分概览和八个学期，下面是选课区。样式在 `web/src/plan.css`，颜色在 `web/src/styles.css` 开头。

- **不分「查看 / 编辑」**：课随时能拖、能点开换学期，每一步都进改动记录，能撤销（提示条、右上角、Ctrl / ⌘ + Z）。不做限制，不合培养方案建议的只提示。
- **选课区按还要选的课分组**（`domain/choose.ts`）：必修没排的一组，其余每项学分要求一组。能挑的 = 规划里没排学期的课 + 开课表里还没加进规划的课。经法管课在「经法管融通」和「大类选修」里都列出，从哪一组挑，学分就归哪一组，加进来以后在课程小窗里还能改。
- **开课表**默认用本学期的，可以换成另一个季节的（下学期没发布时是往年同季）。
- **移出**：拖回选课区或在小窗里点「移出」，课留在选课区里；培养方案以外的课可以在小窗里「从规划里删掉」。
- **拖拽**（`ui/drag.ts`）：指针到了哪个学期，页面就先按「放在那里」算一遍学分和提醒（`PlanPage` 的 `preview`），松手才写 IndexedDB。触屏长按 200ms 开始拖；窄屏拖到左右边缘会翻学年。课换列时元素会重建，所以滑动动效按课程号对应（`ui/motion.tsx`）。
- **窄屏**（< 1160px）：一屏一个学年（平板两个），左右滑动或点年级；选课区默认收成一条，从里面拖课时自动收起。

## 修读记录从哪来（2026-12-01 改）

用真实账号实测发现：**本学期还没评教时，成绩页（`/kscj/cjcx_list`）和学业完成情况页都被拦截**，只返回一句 `alert('…评教未完成，不能查询…')`，HTTP 200，也没有登录表单。之前的规则只给「培养方案里写着已修」的课去课表里找学期，于是通选课、跨专业的课、挂科的课全丢了（实测 66 行课表里丢了 20 行）。现在：

- 书签识别评教拦截（`payload.blocked`），预览最前面提示「评教后重新导入能补上成绩」。
- **以前学期课表里出现过的课，记为那个学期已修读，计入已修学分**；成绩没确认的标「成绩待确认」。同一门课出现在好几个学期（跨学期的实践课）不算挂科。
- **课表按它自己的学期归类，不默认当成本学期**（2026-12-23 改）：教务课表页默认显示的学期会提前切到下学期（下学期课表公布后），也可能在学期刚开始时还停在上学期。下学期课表里的课记为那个学期的「计划修读」，本学期的课从 `payload.history` 里取；停在上学期时，那张课表按上学期已修算。学旅还没有下学期的开课表时不保存课序号，因为课表页会借往年同季的开课表，课序号会对到别的班。书签（bv 3）还会多读默认学期后面的一个学期，教务没切过去也能拿到下学期课表。原来排在下学期、公布的课表里却没有的课，在预览里让同学勾选要不要移出。开发环境用 `/import?dev-payload=next` 可以看这个情况。
- **课程号**是一到三个字母加数字：外校开的通识课以 LG、DZ、HS、HN、MD 开头，网络课程以 WL 开头。格式不认识的课会在预览里提醒，不悄悄丢掉。
- **跨专业**的课学分计入通识选修（用户定），在选课区里是「通识选修」最后一格，不混在板块里，点了它或搜索时才列出来。学分改过的课（如 B1580420）在 `courses.json` 的 `past_credits` 里记着旧学期的学分，按修读的学期取。
- **挂科显示在时间线上**：培养方案执行表写「不及格」或成绩页不及格的课，记为未通过；后来重修的，之前那次存在 `ItemRecord.failed` 里，在对应学期列显示一张虚线的「未通过」卡片。读得到分数显示分数，读不到显示「不合格」，都不计学分。
- **学分按课程号查学旅自己的开课库**，不从教务网页上猜：`public/static/data/offerings/courses.json` 是全部学期开课表按课程号合并的索引（`cd web && npm run build:courses` 生成，开课数据更新后要重新跑）。培养方案里有的课仍以方案为准。开课库里也查不到的课（比如微专业 W 开头的课）列在预览里，让同学手填学分或者跳过。
- `ewmck?id=…` 只是课表格子悬停时的二维码图片，id 是「通知单编号」，不用抓。

## AI 补录（2026-12-01）

教务页面读不到的课（微专业、辅修、交换、学分认定……）在**导入预览**里补：「还有课没导进来？」→「用 AI 补录」，同学粘贴文字或添加截图（最多 3 张，Ctrl + V 也行），AI 认出课程号、名称、学期、学分、成绩，同学在候选列表里勾选、改学期或学分，「加入这次导入」后和书签读到的课一起确认、一起撤销。入口只放在导入预览里（用户定）。

- **只有这一步经过学旅的服务器**：用学旅自己的 DeepSeek Key，浏览器拿不到 Key。Worker（`web/worker/ai.ts`）只转发这一次请求，不写日志、不存内容；D1 `ai_usage` 表只记每天的次数和 token 数（第一次用到时自动建表）。
- **只做课表识别**：模型 `deepseek-flash`（能看图）、系统提示词、JSON 输出格式、`max_tokens` 都写死在 Worker 里；同学只能传文字（≤ 6000 字）和截图（前端压到最长边 2000 像素的 JPEG），令牌被拿走也没法拿来随便聊天。
- **授权和限额**（用户定：人机验证 + 每台设备限额）：Cloudflare Turnstile 通过后发一个 30 天的设备令牌（HMAC 签名，存在 localStorage）；每台设备每天 20 次、全站每天 1000 次（北京时间按天，`wrangler.jsonc` 的 `vars` 可改），`AI_ENABLED = "false"` 是总开关。DeepSeek 出错不扣次数。
- **AI 只负责读**：学分优先按培养方案、开课库（`courses.json`，按课程号或课程名，名称比较忽略括号、空格和「（一）/Ⅰ/1」写法），都查不到才用 AI 读到的学分；状态按学期和成绩判断（本学期 = 在修，以后的学期不收，等级制 A–D / P 算通过）。没有课程号又对不上的课，学旅课程号记成 `X-课程名`。领域逻辑在 `web/src/domain/ai-import.ts`，界面在 `web/src/pages/import/AiSupplement.tsx`。
- **开发**：`web/.dev.vars`（不进 Git）放 `DEEPSEEK_API_KEY`、`TURNSTILE_SECRET`（本地用 Cloudflare 测试密钥 `1x0000000000000000000000000000000AA`）、`AI_TOKEN_SECRET`；`.claude/launch.json` 的 `web-worker` 起 `wrangler dev`（8787），`web` 的 Vite 把 `/ai` 代理过去。前端开发时自动用 Turnstile 测试站点密钥。
- **上线要做**：在 Cloudflare 后台建 Turnstile 小组件（域名 `study-journey.ccpcudati.workers.dev`）；`wrangler secret put` 三个密钥（`DEEPSEEK_API_KEY`、`TURNSTILE_SECRET`、随机的 `AI_TOKEN_SECRET`）；构建时带 `VITE_TURNSTILE_SITEKEY=<站点密钥>`。没配齐时面板显示「AI 补录还没开通」。WorkBuddy 分享版没有 `/ai`，面板会提示这个网址不支持。

## 数据可靠性

- **学期往前走**（2026-12-23）：同学没重新导入时，过去学期里「正在修读」的课算已修、成绩待确认（`plan.ts` 的 `settled`）；必修课的默认安排以最近一次导入时的学期为准，不会掉回待安排。两条都是读的时候推出来的，存储里的记录不改。排在过去学期、状态还是「计划修读」的课不替同学算进已修，只提示重新导入。
- **几个标签页**：每次改动在一个 IndexedDB 事务里读最新数据、改、写回（`db.ts` 的 `updateState`），再用 BroadcastChannel 通知其他标签页。
- **撤销**：记录改动前那一门课的完整内容（`snapshotCourse`），撤销时原样放回；整份数据换掉后（导入、恢复、清除）改动记录清空。
- **坏数据**：`storage/repair.ts` 检查每门课，坏的跳过并提示；整份读不懂或页面渲染出错时显示 `app/Recovery.tsx`，可以下载原始数据。
- **手机**：没有能拖书签的书签栏，导入页改成「复制链接，去电脑打开」和「选择备份文件」。
- 第一次导入后申请持久存储（`navigator.storage.persist()`）。
- Safari 会清掉 7 天没打开的网站数据，换浏览器 / 换电脑也没有数据：顶部提示条常驻「下载备份」，导入页可以「用备份文件恢复」。

## 分工（2026-11-30）

- Claude：类型契约、`calendar.ts` / `order.ts` / `format.ts`、存储、全部界面、书签、审查联调。
- Codex：`program.ts`、`plan.ts`、`progress.ts`、`timeline.ts`、`jwxt.ts`（核心）和 `offerings.ts`、`timetable.ts`（课表），对照 `scripts/build_web_golden.py` 用 Python 实现生成的 golden 数据验收。

## 部署（2026-11-30 起正式地址跑这个版本）

### 正式站：Cloudflare（https://study-journey.ccpcudati.workers.dev）

```bash
cd web && npm run build && node <wrangler.js> deploy   # 配置 web/wrangler.jsonc：静态资源 + SPA 回退 + 问卷 Worker
```

- Worker 名字仍是 `study-journey`，正式地址不变。服务器代码只有 `web/worker/index.ts`，`run_worker_first` 只匹配 `/feedback`，其余请求直接走静态资源；服务器上没有同学的规划数据。
- 2026-11-30 当前线上版本 `14814e78`（含问卷、经法管自选归属、书签逐学期读课表）。
- 回滚到旧 Flask 版：`wrangler rollback ab3ce266-de46-485a-a1a7-489a29266a9c`（仓库根目录的 wrangler.jsonc 仍是 Flask 版配置）。

### 分享版：WorkBuddy（https://study-journey-planner.app.workbuddy.host）

2026-11-30 另外用 WorkBuddy 发布了一份，和正式站并存、互不影响（没有动 Cloudflare）。

- 适配层在 `web/publish/`：`server.mjs` 只用 Node 内置模块，做静态托管、History 路由回退到 `index.html`、`POST /feedback`（校验和限流规则抄自 `web/src/feedback/survey.ts`，写到容器里的 `data/feedback.jsonl`，`mode` 记为 `workbuddy`）；`sync.mjs` 把 `web/dist` 复制到 `web/publish/site/`。
- 发布参数：目录 `web/publish`，语言 node，启动命令 `node server.mjs`，端口 3000，域名前缀 `study-journey-planner`。
- 更新：`cd web && npm run build && node publish/sync.mjs`，再在 WorkBuddy 里重新发布同一目录（链接不变）。**正式站更新后分享版不会自动跟上**，要手动再发一次。
- 访问要带分享码（`?sharecode=…`，在 WorkBuddy 里看，不要写进这个公开仓库）。不带分享码直接打开会得到 403「链接不完整」；用分享链接打开过一次后浏览器会记住，书签跳回 `/import?from=jwxt` 时不带分享码也能打开（2026-11-30 实测）。如果这个 cookie 过期，书签导入会打不开，需要先重新点一次分享链接。

注意：

- **数据按网址隔离**：两个地址的 IndexedDB 互不相通，在正式站导入的规划在分享版看不到，反之亦然；书签里写死了生成它的那个网址，所以要在哪个站用，就在哪个站的导入页拖书签。可以用「下载备份 / 用备份文件恢复」在两站之间搬数据。
- **问卷分两处存**：正式站在 D1，分享版在 WorkBuddy 容器的文件里（重新发布或容器重建时会不会保留，还没确认）。统计问卷时两边都要导出。
- **问卷校验有两份**：`survey.ts` 改了题目或选项，`server.mjs` 也要同步改，否则分享版会把新选项判成 400。

## 还没做

- ~~问卷：加一个很小的 JS Worker 只处理 `POST /feedback`（D1 `study-journey-feedback`），再加「反馈」入口。~~ 已完成（2026-11-30）：`web/worker/index.ts` + `web/src/feedback/`。
- 旧 Flask 版下线前，已经用 cookie 导入过的同学：引导他们重新导入一次（cookie 里的数据没法自动搬进 IndexedDB 之外再保留）。
- 分享版：确认 `data/feedback.jsonl` 在重新发布后是否保留；考虑让 `server.mjs` 直接复用 `survey.ts` 的校验（或把问卷转发到正式站的 `/feedback`），免得两份规则不一致。

## 按偏好排课

- 课表页「排课偏好」：不要早八（第 1 节）、不要晚课（第 10 节起）、想空出的日子、每门课想上哪位老师。存在 `PlanState.wishes`，八个学期共用，重新导入时保留。
- 先后顺序：不冲突 > 点名的老师 > 时间偏好 > 本班（必修课也能换班）（`timetable.ts` 的 `WISH_COST`）。没满足的逐门列出来。
- 只重选还没开始修的课；「换回之前的班」恢复这次重排前的选择。
- 开课数据没有容量、给分方式、考核方式和老师评价，所以不能按这些排。
