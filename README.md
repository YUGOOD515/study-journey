# 学旅 Study Journey

学旅是面向中南财经政法大学本科生的四年选课规划工具：按培养方案把课程排进八个学期，自动计算毕业学分进度，并提醒开课学期和先修顺序。

## 现在的状态（2026-11-30）

- **主干是 `gpt-branch`**（GitHub 默认分支）；`main` 停在 2026-05 的 v0.4，已经不用了。新功能从 `gpt-branch` 开分支、用 PR 合回去（用 merge commit，不要 squash）。
- **线上跑的是本地优先版 `web/`**：数据只存在同学自己浏览器的 IndexedDB 里，培养方案从同学自己的教务数据生成，服务器只收问卷，以及转发导入预览里的「AI 补录」（DeepSeek，不保存内容）。设计见 [docs/20-local-first.md](docs/20-local-first.md)。
- 仓库里还并存两套旧代码：Flask 版（`src/`、`public/`、`assets/`、`tests/`、根目录 `wrangler.jsonc`，下面「Flask 版」各节）和更早的 TypeScript 多用户版（`app/`、`d1/`，文末「旧版说明」）。

### 线上地址

| 地址 | 部署方式 | 问卷存在哪 |
|---|---|---|
| https://study-journey.ccpcudati.workers.dev （正式） | Cloudflare Workers：`web/wrangler.jsonc`，静态资源 + `web/worker/index.ts` | D1 `study-journey-feedback`，`mode` = `local-first` |
| https://study-journey-planner.app.workbuddy.host （分享版，要带分享码打开） | WorkBuddy 托管 Node：`web/publish/server.mjs` | WorkBuddy 容器里的 `data/feedback.jsonl`，`mode` = `workbuddy` |

两个地址跑的是同一份 `web/` 构建，但浏览器数据按网址隔离：在一个地址导入的规划，另一个地址看不到；书签也要在各自的导入页分别拖。

### 本地优先版：开发和部署

```bash
cd web
npm install
npm run dev          # http://localhost:5173
npm test             # vitest
npm run build        # tsc + vite build → web/dist

# 正式站（Cloudflare）。wrangler 没全局安装时用 npx 缓存里的 wrangler.js
node <wrangler.js> deploy
# 分享版（WorkBuddy）：先 build，再同步到 web/publish/site，然后在 WorkBuddy 里重新发布 web/publish（链接不变）
node publish/sync.mjs
```

---

# Flask 版（`src/`，上一版）

以下各节说明 Flask 版。界面和规则大部分已经移植进 `web/`，功能描述两版通用；代码位置、命令只适用于 Flask 版。

## 技术栈

- 后端：Flask，按 MVC 组织：`models/` 数据与业务规则，`controllers/` 路由，`templates/` 视图
- 前端：Jinja 服务端渲染 + Tailwind CSS v4 + 少量原生 JS（拖拽、搜索、片段替换）；图标用 Lucide（`scripts/build_icons.py` 生成 `public/static/icons.svg`），界面组件在 `templates/components/`
- 数据：本地版用 SQLite；网页版没有演示数据，同学第一次打开只看到导入引导，导入自己的教务数据后才进入规划，数据只存在自己浏览器的 cookie 里（服务器不保存）
- 项目管理：uv；网页版部署：Cloudflare Python Workers
- 不需要账号，大家在自己电脑上运行

## 本地运行（Git Bash）

```bash
uv sync                                                      # 安装依赖（含开发工具）
uv run flask --app study_journey --debug run                 # 本地版：http://127.0.0.1:5000
STUDY_JOURNEY_MODE=demo uv run flask --app study_journey --debug run   # 网页版（先导入教务数据）
uv run pytest                                                # 测试
```

本地版的数据保存在 `instance/study_journey.sqlite3`（不进 Git）。入学年份默认 2024，可用环境变量 `ENROLLMENT_YEAR` 修改；
设置 `CLASS_NAME`（如 `export CLASS_NAME=数金2401班`）后，学期课表会优先选本班的教学班。

## 四年规划

顶部是学分摘要：左边是总学分和整体进度，右边五类要求各自的进度和「还差 X」。

下面左边是**课程库**：按毕业要求分组（通识教育、大类平台、专业教育……），每组显示还差多少学分。「全部」列出所有课，已经排进学期的变灰并标出学期；「未安排」只看还没排的；「必修」只看必修。手机上课程库是底部抽屉，点一下展开。右边是八个学期（大一上 … 大四下），横向滚动，打开时停在本学期；已完成的学期也照常显示。

- 工具栏：「‹ 本学期 ›」左右翻学期、回到本学期；「卡片显示」里可以关掉学分、成绩（记在浏览器里）
- 课程卡用边框和淡底色区分类别；卡片上一定显示课程名
- 平时只看不改：点「编辑」进入编辑模式后才能拖课程换学期（包括已完成的学期），点课程也能选学期、改修读记录（已修读 / 未通过、成绩）
- 拖到过去的学期算已修读，拖到本学期算正在修读，拖到以后的学期算计划修读，拖回课程库就是待安排
- 编辑时工具栏变成编辑栏：「撤销」（Ctrl / ⌘ + Z）一步步退回，「改动 N」列出这次打开以来的改动，「完成」退出编辑
- 搜课程名或课程号：同时会搜开课表里培养方案以外的课（通识选修、经法管融通、素质教育、其他专业的课），点一下就能加进某个学期，学分按规则计入对应要求
- 每个学期都有「排课表 →」直达那学期的课表

## 学期课表

「学期课表」页（`/timetable`）给某学期排进来的每门课选一个教学班，按周一到周日、第 1–12 节排出课表：

- 左边列出这学期的课，标签表示状态：「已选」选好了教学班、「未选」还没选、「冲突」时间冲突、「无开课」开课表里没有
- 点一门课：只是选中它，课表上用虚线框标出它所有可选的上课时间（同一时间的几个班合成一个框）；再点一次、按 Esc 或点空白处取消选中
- 点一个虚线框：旁边弹出这个时间的教学班卡片，一张一张竖着排（手机上从底部浮起）；班多时可以按老师搜
- 点一张卡片：卡片就地展开，显示上课周次和地点、班级、课序号、校区、冲突等详情，再点「选这个班」；只有一个班时直接展开
- 点课表上的空格：列出那个时间能上、而且和已选的课不冲突的课，按培养方案 / 通识选修 / 经法管融通 / 素质教育 / 其他专业课分组，「加入本学期」会同步加进四年规划
- 检查时间冲突（同一天、节次重叠、周次重叠才算冲突，前八周 / 后八周的课不算）
- 可以切换周次，只看某一周的课
- 「自动排课」只给还没选的课挑教学班：先避开冲突，再尽量选本班的；已选的保持不动
- 从没排过的学期，会先把有本班教学班的课选上本班的
- 开课表还没发布的学期，按最近一个同季学期试排（班级按年级自动换算，如 2401 → 2301）

## 导入教务数据

顶栏「导入教务数据」（`/import`）：一次把已修、未通过、正在修读的课和成绩、本学期的教学班填进规划。

1. 把页面上的「导入教务数据」按钮拖到浏览器书签栏（书签脚本，只需一次）
2. 点「去教务系统登录」：学旅自己打开教务标签，同学登录（学校统一身份认证，企业微信扫码 / 短信 / 密码都行）
3. 在教务页面上点这个书签：它在教务网站里只读地打开培养方案、成绩、学业完成情况、课表、学籍几页，
   把表格变成行，用 `postMessage` 交回原来的学旅标签，然后关掉教务标签；学旅先给出预览，确认后才写入。
   教务页面不是从学旅打开的（或者原来的学旅页已关），书签会新开一个学旅导入页来接收

学旅拿不到账号、密码和登录状态，也不读姓名、学号（只用年级、专业、班级）。规则：

- 过去和本学期以教务为准，教务里没有的课从这些学期拿掉（方案课回课程库，自选课删除）；以后学期的计划不动；导入后可以撤销
- 同一门课多次修读（补考、重修）取最高分，及格算已修读；本学期课表里的课、完成情况里「修读中」的课算正在修读
- 本学期已出成绩的课（前八周的课）仍记为正在修读；成绩单上没有、但学校算已修的课（免修、认定）学期按培养方案估计并标出来
- 培养方案以外的课先按开课表归类（和「加课」同一套规则），找不到再按教务的课程属性归类
- 只支持和学旅内置培养方案一致的年级、专业（目前 2024 级金融学（数字金融）），对不上会直接提示

代码：书签脚本 `src/study_journey/data/jwxt-bookmarklet.js.txt`（只做提取），规则 `services/importers/jwxt.py`，
页面 `controllers/jwxt_import.py`、`templates/import.html`、`public/static/js/import.js`。书签脚本绝不能调用教务系统里会写数据的地址。

## 修改样式

样式源文件是 `assets/app.css`（设计 tokens 也在这里），改完重新生成：

```bash
uv run tailwindcss -i assets/app.css -o public/static/css/app.css --minify   # 开发时加 --watch
```

## 更新培养方案数据

```bash
uv run --group importers python -m study_journey.services.importers.program_xlsx src_data/培养方案.xlsx src/study_journey/data/program.json
```

导入器只导出培养方案本身，不导出表格里的完成学期、成绩、意愿度等个人字段。

## 开课数据

学校每学期在官网公开发布开课 Excel（一学期 2～3 份：本科生选课、补退选、通识/经法管融通/素质教育课程一览表）。
它和个人数据分开存放：

| | 个人数据 | 开课数据 |
|---|---|---|
| 内容 | 培养方案、成绩、自己的规划 | 每学期开哪些课、教学班、时间、教师 |
| 来源 | 自己用脚本从教务系统获取 | 学校公开发布，维护者每学期统一导入 |
| 存放 | `instance/`，只在自己电脑上 | 仓库自带 `public/static/data/offerings/`；本机下载或导入的放 `instance/offerings/` |

两处都有同一学期时，取更新日期较新的那份。课程详情里会列出该学期的教学班；某学期的开课表还没发布时，用最近一个同季学期作参考。

**维护者：每学期导入一次并提交**

```bash
# 把新学期的 Excel 放进 src_data/，文件名保留学校原来的（要含「2026-2027学年第1学期」这样的学期信息）
uv run --group importers flask --app study_journey offerings import src_data --out public/static/data/offerings
git add public/static/data/offerings
git commit -m "data: 2026-2027-1 开课数据"
```

每个学期生成一个 JSON，`manifest.json` 记录各学期的版本指纹；内容没变的学期不会重写。「有课表课程」是个人课表导出，导入时会跳过。

**使用者：更新开课数据**（任选一种）

- `git pull`：连同代码一起更新
- 页面底部「检查开课数据更新」，或 `uv run flask --app study_journey offerings update`：从 jsDelivr / GitHub 下载新数据到 `instance/offerings/`，下载后校验指纹
- 自己导入学校的 Excel：`uv run --group importers flask --app study_journey offerings import <文件夹>`（默认写到 `instance/offerings/`）

## Cloudflare 网页版部署（Flask 版，已被 web/ 取代）

```bash
uv run --group worker pywrangler dev                                             # 用 Cloudflare 本地运行时预览
uv run --group worker pywrangler versions upload --preview-alias flask-rewrite   # 上传预览版本，不影响线上
uv run --group worker pywrangler deploy                                          # 合并到主干后正式发布
```

Flask 的 `SECRET_KEY` 是 Worker 的 secret（`wrangler versions secret put SECRET_KEY`），新上传的版本会沿用。

## 问卷反馈

顶栏「反馈」按钮打开站内问卷，提交到 `POST /feedback`（校验和存储在 `models/feedback.py`）。同一 IP 每小时最多 10 条。

- 本地：存在 `instance/feedback.sqlite3`
- Cloudflare（Flask 版）：`worker.py` 直接写 D1 `study-journey-feedback`（绑定名 `FEEDBACK_DB`，建表 SQL 是 `scripts/feedback.sql`）
- Cloudflare（本地优先版，线上在跑的）：`web/worker/index.ts` 只处理 `POST /feedback`，写同一张 D1 表；题目和校验在 `web/src/feedback/survey.ts`（和 `models/feedback.py` 对齐，`mode` 列记为 `local-first`）
- WorkBuddy 分享版：`web/publish/server.mjs` 自己校验一遍（规则抄自 `survey.ts`，改题目时两处都要改），追加写到容器里的 `data/feedback.jsonl`，不进 D1。读取用只读接口 `GET /feedback/export?key=<密钥>`（默认原样返回 jsonl，加 `&format=json` 返回数组；密钥在 `server.mjs` 里，可用环境变量 `FEEDBACK_EXPORT_KEY` 覆盖；密钥不对一律 404）。服务启动时会把已有数据复制一份到 `data/backup/`。

导出成 Excel 能直接打开的 CSV：

```bash
uv run flask --app study_journey feedback export                                  # 本地的反馈 → instance/feedback.csv
npx wrangler d1 execute study-journey-feedback --remote --json \
  --command "SELECT * FROM feedback ORDER BY id" > instance/feedback-d1.json      # 线上的反馈
uv run flask --app study_journey feedback export --d1-json instance/feedback-d1.json
```

## 目录

```text
├─ web/                      # 本地优先版（线上在跑的），见 docs/20
│  ├─ src/                   # Preact 界面、domain/ 领域逻辑、import/ 书签、feedback/ 问卷
│  ├─ worker/index.ts        # Cloudflare 上唯一的服务器代码：POST /feedback
│  ├─ wrangler.jsonc         # 正式站配置
│  └─ publish/               # WorkBuddy 分享版：server.mjs + sync.mjs（site/ 是构建副本，不进 Git）
├─ pyproject.toml / uv.lock
├─ wrangler.jsonc            # Flask 版的 Cloudflare 配置（回滚用）
├─ assets/app.css            # Tailwind 源文件与设计 tokens
├─ public/static/            # 生成的 CSS、JS、第三方库（Cloudflare 直接返回）
│  └─ data/offerings/        # 各学期开课数据（公开，网页版和下载更新都用这里）
├─ src/
│  ├─ worker.py              # Cloudflare 入口（网页版，MODE=demo）
│  └─ study_journey/
│     ├─ models/             # Model：培养方案、计划、学分进度、时间轴、数据仓库
│     ├─ controllers/        # Controller：Flask 路由
│     ├─ templates/          # View：Jinja 页面与组件
│     ├─ services/importers/ # 学校数据导入（培养方案、开课 Excel）
│     ├─ services/offerings_sync.py # 本地版下载开课数据
│     └─ data/               # 培养方案（JSON）、书签脚本源码
├─ tests/
├─ fetch/、scripts/          # 原有 Python 抓取与导入脚本，后续并入 services/
└─ app/、d1/、docs/ …        # 旧 TypeScript 版本，迁移完成后删除
```

---

## 旧版说明（TypeScript）

学旅是面向本科课程规划的 Web 应用：培养方案课程、自选课程、八学期时间轴、学分进度、学期课表、垃圾篓，以及学校开课数据查询。

现在它是一个**开放注册的多用户网站**，运行在 Cloudflare 上：

- 前端：React + Vite + Tailwind（`app/src`）
- 后端：Cloudflare Worker + Hono（`app/server`），静态资源由同一个 Worker 托管
- 数据库：Cloudflare D1（迁移在 `d1/migrations/`）
- 账号：Better Auth 邮箱密码登录 + Turnstile 人机验证；每个用户的计划、成绩、课表互相隔离
- 示例模式：不注册也能访问 `/demo` 体验完整的八学期示例数据（临时账号，24 小时后清除，见 [docs/19](docs/19-demo-mode.md)）

## 快速启动（本地）

```bash
cd app
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
python3 ../scripts/build_d1_seed.py --db <本地 course_planner_v2.sqlite>
npx wrangler d1 execute study-journey --local --file=../.d1-data/public.sql
npm run dev            # http://localhost:6173
```

## 部署

```bash
scripts/cloudflare-setup.sh multiuser-v1   # 上传名为 multiuser-v1 的预览版本
cd app && npm run deploy                   # 合并到主干后发布生产
```

详见 [docs/18-cloudflare-deployment.md](docs/18-cloudflare-deployment.md)。

## 目录

```text
项目根目录/
├─ app/          # React 前端 + Worker 后端（wrangler.jsonc）
├─ d1/           # 线上 D1 迁移（以此为准）
├─ migrations/   # 本地 SQLite 导入库的建表脚本（只用于学校数据导入 → 生成 D1 种子）
├─ scripts/      # 学校数据导入、D1 种子生成、Cloudflare 部署脚本
├─ src_data/     # 学校原始 Excel 数据
├─ fetch/        # 教务数据抓取脚本（输出写到 fetch/outputs/，不进 Git）
└─ docs/         # 文档（docs/archive/ 为历史计划与分析）
```

## 数据与隐私

- 个人数据（计划、成绩、课表）只存在 D1 的每用户表里，不进 Git。
- `db/*.sqlite`、`.d1-data/`、个人课表抓取结果已加入 `.gitignore`。
- 注销账号会级联删除该用户的全部数据。

## 文档导航

建议按以下顺序阅读：

1. [文档索引](docs/00-document-index.md)
2. [项目总览](docs/01-project-overview.md)
3. [运行与开发说明](docs/02-run-and-development.md)
4. [项目架构说明](docs/03-architecture.md)
5. [后端设计说明](docs/04-backend-design.md)
6. [前端设计说明](docs/05-frontend-design.md)
7. [数据库设计说明](docs/06-database-design.md)
8. [数据导入与 raw 表说明](docs/07-data-import-and-raw-tables.md)
9. [API 接口说明](docs/08-api-reference.md)
10. [Cloudflare 部署与多用户架构](docs/18-cloudflare-deployment.md) ← 运行、部署、数据以此为准

