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
- 先修关系不在教务表里，用 `web/src/data/prerequisites.json`（课程本身的属性，跨专业通用；目前来自数字金融方案 Excel，之后可以补）。
- 待确认：教务首页 `xsMainV.htmlx` 可能有更全的数据（学业进度等），需要登录后看实物再决定要不要也读。

## 数据可靠性

- 第一次导入后申请持久存储（`navigator.storage.persist()`）。
- Safari 会清掉 7 天没打开的网站数据，换浏览器 / 换电脑也没有数据：顶部提示条常驻「下载备份」，导入页可以「用备份文件恢复」。

## 分工（2026-11-30）

- Claude：类型契约、`calendar.ts` / `order.ts` / `format.ts`、存储、全部界面、书签、审查联调。
- Codex：`program.ts`、`plan.ts`、`progress.ts`、`timeline.ts`、`jwxt.ts`（核心）和 `offerings.ts`、`timetable.ts`（课表），对照 `scripts/build_web_golden.py` 用 Python 实现生成的 golden 数据验收。

## 部署（2026-11-30 起正式地址跑这个版本）

```bash
cd web && npm run build && node <wrangler.js> deploy   # 配置 web/wrangler.jsonc：纯静态资源 + SPA 回退
```

- Worker 名字仍是 `study-journey`，正式地址不变；不再有服务器代码，服务器上没有任何个人数据。
- 回滚到旧 Flask 版：`wrangler rollback ab3ce266-de46-485a-a1a7-489a29266a9c`（仓库根目录的 wrangler.jsonc 仍是 Flask 版配置）。

## 还没做

- ~~问卷：加一个很小的 JS Worker 只处理 `POST /feedback`（D1 `study-journey-feedback`），再加「反馈」入口。~~ 已完成（2026-11-30）：`web/worker/index.ts` + `web/src/feedback/`。
- 旧 Flask 版下线前，已经用 cookie 导入过的同学：引导他们重新导入一次（cookie 里的数据没法自动搬进 IndexedDB 之外再保留）。
