# 配置与部署文档索引

[返回项目介绍](../README.md) · [本地开发](../README.md#本地开发)

新对话接手、全局部署与当前状态请先阅读[《项目全局架构与当前状态说明》](项目全局架构与当前状态说明.md)。其中区分代码实现、线上核查快照、历史记录和待核实项。

按要使用的功能查资料，无需先了解开发阶段编号。下列链接使用功能名称；保留原文件路径，便于既有链接继续访问。

## 基础环境与部署顺序

1. **先运行基础手账**：按[本地开发说明](../README.md#本地开发)安装依赖、配置本地数据库并执行迁移。空库可以录入私人作品，不附带线上作品资料。
2. **配置正式服务**：结合[环境变量示例](../.env.example)和 [Django 配置](../config/settings.py)设置域名、前端地址、跨域、生产数据库及邮件。媒体可使用本地存储或配置 R2；邮件验证需要可用的邮件服务。
3. **按功能准备资料**：目录、推荐、系列、人物制作和排程各有数据准备与发布流程。先确认相应迁移、资料覆盖与开关，再发布兼容的后端和前端。
4. **最后启用定时服务**：更新日邮件、分集来源核对与创作者可选通知各自配置，避免重复调度。日历应用自行拉取订阅，不能用邮件任务代替日历同步。

| 配置对象 | 查阅位置 | 需要区分的事项 |
| --- | --- | --- |
| 数据库与主站环境 | [变量示例](../.env.example)、[服务端配置](../config/settings.py) | 本地 SQLite 与生产 PostgreSQL 分开；迁移前确认目标库 |
| 海报与头像 | [封面入库与存储](recommendation-production-checklist.md)、[导入海报托管](import-posters.md)、[创作者头像处理](creator-avatars-batch.md) | 公开媒体与私有放送来源使用不同存储用途和凭据权限 |
| 账号与邮件 | [服务端配置](../config/settings.py) | 注册验证／密码找回与用户主动开启的更新日邮件分别配置 |
| 资源检索 | [检索代理与作品抽屉](anime-resource-search.md) | 独立上游及密钥；不是放送 Worker 的职责 |
| 放送 Worker | [Vercel 部署与运行](airing-sync-vercel.md)、[任务配置](../vercel.json) | 独立项目；Production 配置专用凭据，Preview 不接正式库 |
| 检查与回归 | [隔离测试配置](../config/recommendation_test_settings.py)、[PostgreSQL 测试配置](../config/recommendation_pg_test_settings.py) | 测试库和媒体配置独立，不使用生产连接运行测试 |

生产密钥不写入代码、命令示例、截图或前端 `VITE_*` 变量。部署时阅读对应功能说明中的前置条件；本索引不代替数据库迁移检查或来源发布验收。

## 手账与公开分享

私人评分、长评、状态和进度是基础记录。公开手账、精选投稿与主理人公共展示各有权限及发布流程。

| 主题 | 资料 |
| --- | --- |
| 作品身份与来源 | [私人记录的标准作品关联](journal-identity-and-sources-a.md)、[关联管理与编辑体验](journal-polish-and-identity-management.md) |
| 评分、标签与筛选 | [评分样式与统计](journal-rating-preferences.md)、[个人标签与排除筛选](personal-tags-and-negative-filters.md)、[快捷筛选](quick-filter-workshop.md) |
| 编辑与预览入口 | [工具栏与菜单](journal-toolbar.md) |
| 备份、海报与公开资料 | [资料往返和公开来源](journal-portability-and-public-sources.md) |
| 首页与主理人展示 | [首页编排、草稿预览与发布](homepage-round2-a3.md)、[公开展示权限修复](showcase-visibility-publication-fix.md) |
| 收录与使用反馈 | [手账状态收录、本人反馈与后台回复](workspace-round2-e3.md) |
| 发现动画与私人手账 | [3.0 Plus-H 前端回归与验收范围](plus-h-regression.md) |

## 观看历程与计划

历程保存实际记录与日期精度；计划保存观看意愿、优先级和安排日期。计划日期不会自动成为观看事实。

| 主题 | 资料 |
| --- | --- |
| 观看轮次与日期 | [历程模型、接口与备份](watch-history-a1.md)、[详情时间线与重看交互](watch-history-a2.md) |
| 历程维护 | [管理、清空与恢复确认](watch-history-a3.md) |
| 计划与优先级 | [计划模型和保存规则](watch-plans-b1.md)、[队列与调整工作区](watch-plans-b2.md) |
| 批量安排与联动 | [计划筛选、推荐入口与批量操作](watch-plans-b3.md) |
| 计划日历 | [全天事件、下载及订阅管理](plan-calendar-round2-e1.md) |

## 回顾与主题片单

回顾依据已记录的实际日期统计，年／月精度不足的资料单独说明；片单的编排和收录理由与手账原评价分别保存。

| 主题 | 资料 |
| --- | --- |
| 月度与自选区间 | [日期归属与统计规则](watch-review-c1.md)、[回顾工作区](watch-review-c2.md)、[内容选择与长图导出](watch-review-c3.md) |
| 年度与月份分布 | [年度统计口径](watch-review-d1.md)、[年度页面与月份往返](watch-review-d2.md)、[年度报告导出](watch-review-d3.md) |
| 私人主题片单 | [数据、备份与关联保护](curations-e1.md)、[片单创建与编排](curations-e2.md) |
| 片单收录与出图 | [手账／推荐／回顾联动及长图](curations-e3.md)、[片单筛选与移动端操作](curation-polish.md) |

## 导入与同步

先区分“快速添加新作品”和“详细核对已有作品”。JSON 恢复是私人资料恢复，不等同于从外部更新公共资料；差异或冲突需要明确选择。

| 主题 | 资料 |
| --- | --- |
| 快速导入与详细同步 | [现有入口、批次、重试与恢复关联](import-sync-experience.md) |
| 来源比较与字段取舍 | [来源快照、同步基线和安全应用](import-sync-f1.md)、[同步工作区与恢复差异预览](import-sync-f2.md) |
| 冲突与任务恢复 | [双方修改、暂停继续、条件撤销与私人报告](import-sync-f3.md) |
| 导入图片 | [R2 托管、失败重试与备份兼容](import-posters.md) |

## 公共探索与资料发布

公共目录与私人手账分别保存。推荐、系列和参与资料有各自的覆盖范围与发布开关；目录可以浏览不表示该作品已满足推荐或分集映射条件。

| 能力 | 准备与维护资料 |
| --- | --- |
| 推荐目录与封面 | [资料来源与准备](recommendation-data-sources.md)、[入库、封面和生产核查](recommendation-production-checklist.md) |
| 推荐探索与偏好 | [单番相似和标签探索发布](recommendations-11f.md)、[个人偏好设置](recommendations-preferences-workbench.md)、[评分取样阈值](recommendations-profile-sampling-p3.md) |
| 公共动画目录 | [目录接口与资料范围](discovery-round2-b1.md)、[私人状态和收录联动](discovery-round2-b2.md)、[来源刷新与发布核验](discovery-round2-b3.md) |
| 本季选片 | [来源预检与目录准入](season-round2-c1.md)、[季度与星期表](season-round2-c2.md)、[私人范围及跨季联动](season-round2-c3.md) |
| 榜单与数据 | [3.0 Plus 页面与验收](rankings-plus-f.md)、[规则、来源快照与统计接口](rankings-round2-d1.md)、[榜单和分布页面](rankings-round2-d2.md)、[私人过滤与来源更新](rankings-round2-d3.md) |
| 轻量选片 | [幸运三选与组别回退](quick-pick-plus-g.md)、[公共／我的想看与选片接口](quick-pick-round2-e2.md) |
| 系列关系 | [资料导入流程](recommendations-12f-data-import.md)、[系列功能发布核查](recommendations-12f.md) |
| 声优与制作 | [参与资料和浏览发布核查](recommendations-13f.md) |
| 创作者档案与关注 | [档案、关注与私人备注](creators-g1.md)、[档案与关注工作区](creators-g2.md)、[动态、未读与可选站内通知](creators-g3.md) |

## 放送自动核对与日历

本季星期表与精确分集使用不同来源和核对时间。来源采集、排程发布、公共页面与私人订阅依次衔接，不根据星期推算未公布的分集时刻。

| 主题 | 资料 |
| --- | --- |
| 来源、作品映射与频道 | [采集、预检和排程快照发布](airing-round2-f1.md) |
| 放送页面与站内日历 | [按日／周放送、详情安排和我的日历](airing-round2-f2.md) |
| 本季卡片排程 | [复用已发布分集、来源新鲜度与降级](season-airing-cards.md) |
| 分集日历订阅 | [范围、提醒、事件更新和订阅生命周期](airing-round2-f3.md) |
| 自动核对服务 | [Vercel 配置、私有 R2、鉴权、恢复与只读监控](airing-sync-vercel.md) |
| 来源修订异常 | [集数修订隔离与受影响订阅保护](header-and-airing-revisions.md) |

当前调度为北京时间每四小时检查，08:17、20:17 两个时段各建立一轮新来源观察。正常执行在预算内连续采集、准备、发布并同步订阅账本；未完成时保留断点，后续检查恢复。调度可能延迟，核对时间以实际来源观察为准。

空闲检查先读取私有 R2 状态，避免无任务时唤醒 Neon；私有来源桶对 `airing-sync/v1/` 前缀设置 28 天生命周期。详细数据库审计仅按需调用，不设为高频监控。不要同时启用多个调度器。

## 阅读历史记录时

旧文件中的阶段字母、迁移编号、测试数量与上线记录用于追溯当时变更，不是功能导航，也不表示现在仍需逐项开发。先读上面对应功能的说明和后续补充，再结合当前代码、已应用迁移及部署配置核对；无需按文件名顺序重新执行所有历史命令。
