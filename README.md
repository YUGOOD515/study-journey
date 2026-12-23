# 学旅 Study Journey

学旅是面向中南财经政法大学本科生的四年选课规划工具：导入自己的教务数据，看清毕业学分修了多少、还差多少，把课排进八个学期，再给每个学期挑教学班。

数据只存在同学自己的浏览器里。服务器只收问卷，以及转发导入时的「AI 补录」（不保存内容）。

## 线上地址

| 地址 | 部署方式 | 问卷存在哪 |
|---|---|---|
| https://study-journey.ccpcudati.workers.dev （正式） | Cloudflare Workers：`web/wrangler.jsonc` | D1 `study-journey-feedback`，`mode` = `local-first` |
| https://study-journey-planner.app.workbuddy.host （分享版，要带分享码打开） | WorkBuddy 托管 Node：`web/publish/server.mjs` | WorkBuddy 容器里的 `data/feedback.jsonl`，`mode` = `workbuddy` |

两个地址用同一份构建，但浏览器数据按网址隔离：在一个地址导入的规划，另一个地址看不到；书签也要在各自的导入页分别拖。

## 开发

```bash
cd web
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # 类型检查 + 构建，输出到 web/dist
```

## 部署

```bash
cd web
npm run build

# 正式站。wrangler 没全局安装时用 npx 缓存里的 wrangler.js
node <wrangler.js> deploy

# 分享版：同步到 web/publish/site，再在 WorkBuddy 里重新发布 web/publish（链接不变）
node publish/sync.mjs
```

主干是 `gpt-branch`（GitHub 默认分支），`main` 停在 2026-05，不再使用。新功能从 `gpt-branch` 开分支，用 PR 合回去（merge commit，不要 squash）。

## 每学期更新开课数据

学校每学期公开发布 2～3 份开课 Excel（本科生选课、补退选、通识 / 经法管融通 / 素质教育课程一览表）。放进 `src_data/`，文件名保留学校原来的（要含「2026-2027学年第1学期」这样的学期信息），然后在仓库根目录运行：

```bash
uv run python scripts/import_offerings.py    # 每学期生成一个 JSON，更新 manifest.json；内容没变的学期不重写
npm --prefix web run build:courses           # 重建课程索引 courses.json（按课程号查学分、归类用）
git add src_data public/static/data/offerings
git commit -m "data: 2026-2027-1 开课数据"
```

「有课表课程」和「培养方案」是个人数据，不进 Git，导入时也会跳过。

## 问卷

顶栏「反馈」提交到 `POST /feedback`，同一 IP 每小时最多 10 条。题目和校验在 `web/src/feedback/survey.ts`；分享版的 `web/publish/server.mjs` 有一份同样的校验，导出脚本有一份选项的中文名，改题目时三处一起改。D1 建表语句是 `scripts/feedback.sql`。

导出成 Excel 能直接打开的 CSV（写到 `instance/`，不进 Git）：

```bash
# 正式站
npx wrangler d1 execute study-journey-feedback --remote --json \
  --command "SELECT * FROM feedback ORDER BY id" > instance/feedback-d1.json
python scripts/export_feedback.py --d1-json instance/feedback-d1.json

# 分享版（密钥和分享码也可以用环境变量 FEEDBACK_EXPORT_KEY、WORKBUDDY_SHARECODE）
python scripts/export_feedback.py --key <导出密钥> --sharecode <分享码>
```

## 目录

```text
├─ web/                     # 网站
│  ├─ src/                  # 界面 pages/ ui/ app/、计算规则 domain/、存储 storage/、书签 import/、问卷 feedback/
│  ├─ worker/               # Cloudflare 上的服务器代码：问卷、AI 补录
│  ├─ publish/              # WorkBuddy 分享版（site/ 是构建副本，不进 Git）
│  └─ test/
├─ public/static/           # 随网站发布的静态文件：图标、各学期开课数据
├─ scripts/                 # 维护脚本：import_offerings、export_feedback、build_icons
├─ src_data/                # 学校发布的开课 Excel
├─ tests/                   # 维护脚本的测试：uv run pytest
├─ docs/                    # 文档，从 docs/20-local-first.md 看起
└─ app/、d1/、migrations/、fetch/ …   # 2026-11 以前的 TypeScript 多用户版，已不在线上
```

网站的设计、导入规则和注意事项见 [docs/20-local-first.md](docs/20-local-first.md)，其他文档见 [文档索引](docs/00-document-index.md)。

## 旧版本

- **Flask 版**（2026-10 至 11 月）：2026-12-24 删除，最后一次包含它的提交是 `886268b`。
- **TypeScript 多用户版**（更早）：代码还在 `app/`、`d1/`，说明见 [docs/18](docs/18-cloudflare-deployment.md) 和 [docs/02](docs/02-run-and-development.md)。
