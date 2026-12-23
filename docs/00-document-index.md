# 文档索引

本文档是当前项目的说明入口。正式说明由根目录 `README.md` 与 `docs/` 下的子文档组成，阶段性文档放在 `docs/archive/`。

## 先看这两份

| 文档 | 用途 |
|---|---|
| `README.md` | 线上地址、开发、部署、更新开课数据、导出问卷 |
| `docs/20-local-first.md` | 现在这个网站的架构、导入规则、四年规划页、AI 补录、部署注意事项 |

学分口径：`docs/16-credit-rule-finalization-and-frontend-plan.md`（开头的 2026-11-30 更新是现行规则），依据是 `docs/15-经法管融通学分规则-需求对齐问卷.md`。
四年规划页的样稿在 `docs/design/`，定稿是 `2026-12-24-timeline.html`。

## 旧 TypeScript 多用户版的文档

描述的是 `app/`、`d1/` 里那套已经不在线上的代码，只作参考：

| 文档 | 内容 |
|---|---|
| `docs/01-project-overview.md` | 项目目标、业务概念 |
| `docs/02-run-and-development.md` | 安装、启动、调试 |
| `docs/03-architecture.md`、`04-backend-design.md`、`05-frontend-design.md` | 架构、后端、前端 |
| `docs/06-database-design.md`、`07-data-import-and-raw-tables.md` | 数据库、学校 Excel 导入 raw 表 |
| `docs/08-api-reference.md`、`10-api-redesign.md` | 接口 |
| `docs/18-cloudflare-deployment.md`、`19-demo-mode.md` | 部署与账号体系、示例模式 |

## 归档文档

`docs/archive/` 下是阶段性的计划、分析和状态快照，内容可能已过时，只作历史参考：

| 文档 | 内容 |
|---|---|
| `docs/archive/09-maintenance-and-refactor-plan.md` | 迁移前的维护与重构计划 |
| `docs/archive/12-actual-schedule-and-course-selection-view-plan.md` | 学期课表数据导入与选课界面设计 |
| `docs/archive/13-term-schedule-redesign-plan.md` | 学期课表界面视觉升级计划 |
| `docs/archive/14-codebase-analysis-2026-05-29.md` | 2026-05-29 代码质量分析 |
| `docs/archive/17-project-status-and-roadmap-2026-05-31.md` | 2026-05-31 项目近况与路线图 |

## 维护规则

功能、规则或部署方式变了，改 `docs/20-local-first.md`；日常操作的命令变了，改 `README.md`。不在功能目录里另写 README。
