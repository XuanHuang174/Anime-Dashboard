# 放送来源定时核对：Vercel Hobby

实现范围：本周放送 F1 来源的采集、预检、发布及 F3 订阅账本补偿。复用原有身份匹配、频道白名单、快照及发布并发校验；不更新作品目录、不修改私人观看计划、不发送邮件。原本季选片的 Bangumi 星期表每日任务保持原状。

## 运行方式

根目录 `vercel.json` 是**独立放送同步项目**的配置，不用于既有寻找资源项目。使用 Python 3.13 / Fluid Compute；函数最长 300 秒，采集预算 180 秒。采用新版 **Schedules Beta** 的 `schedules` 字段和鉴权 POST path target，没有使用旧版每天一次的 `crons`。

- 每 4 小时触发一次检查（`17 */4 * * *`，Asia/Shanghai），计划时点为 00:17、04:17、08:17、12:17、16:17、20:17。Hobby jitter 仍为 15 分钟，每 31 天约 186 次入口调用。
- 保留北京时间 08:17、20:17 两个新观察轮次；延迟触发可补做最近轮次，未完成任务优先恢复，不叠加重复任务。调度时点不是精确上线承诺。
- 在初始化 Django 前读取私有 R2 的轻量任务状态。已完成本轮、尚未到重试时间或需人工复核时，不连接 Neon。状态使用目标库指纹隔离，R2 条件写阻止旧函数覆盖新状态，数据库租约及发布校验仍是最终依据。
- 正常调用连续推进 `collect → prepare → publish → reconcile → success`，共享最长 220 秒执行预算；每阶段仍受最多 180 秒预算限制。剩余时间不足时持久化断点，下次四小时检查恢复；原始成功响应不会重复抓取。生产函数仍为 300 秒，预留入口、R2 状态更新及连接清理时间。
- 采集窗口为本周一前 7 天至后 28 天，每周滚动。相同窗口、两天内的成功来源可增量；窗口改变、基线过旧时完整采集。跨季度自动更新审计季度，不推算未公布的分集。
- 网络请求串行，响应后至少间隔 1.1 秒。失败后至少 15 / 60 / 120 分钟退避，尊重更长的 `Retry-After`；实际恢复发生在满足退避要求的下一次四小时检查，不承诺十五分钟重试。三次失败或身份冲突、频道变化、未来精确排程为空、大量排程消失等情况进入 `needs_review`，保留旧快照。
- `recommendations.0031` 新建一张公共任务进度表，无回填。短事务领取七分钟租约；旧函数的租约过期后不能更新新任务进度或发布快照。适用于 Neon 的事务连接池，不依赖会话 advisory lock。
- 准备阶段保存完整计划、摘要和目录版本；应用时仍调用原发布函数的版本／目录校验。目录变化时重新预检，连续三次变化需复核。发布成功与任务阶段推进在同一事务中完成。
- 发布后的订阅补偿单独分页，每批最多 25 个有效订阅账号，失败从上次游标恢复，不重复发布公共快照。仅同步已选择订阅的分集账本，不改私人观看计划。

## 部署

1. 后端先部署本次代码，执行 `python manage.py migrate recommendations 0031 --noinput`。这一步只新增任务表。不要在 Vercel 构建时自动迁移。
2. Vercel 同一账号新建项目，建议 `xh-anime-airing-sync`，关联 `XuanHuang174/Anime-Dashboard`，Root Directory 为仓库根目录，Framework 选 Other，Python 3.13，启用 Fluid Compute。不要修改 `xh-anime-search`。
3. 为来源包使用**没有公开域名和公开访问权限的私有 R2 bucket**。可复用同一 Cloudflare 账号的可用额度；不要直接使用公开海报 bucket。设置 `airing-sync/v1/` 前缀对象 28 天生命周期，以限制原始响应和计划的存储量。程序不执行批量删除，也不自动更改生命周期。
4. 仅在 Vercel **Production** 设置下表变量。Preview 不配置正式凭据。初次部署 `AIRING_SYNC_ENABLED=0`，准备完成后改为 `1` 并重新部署。Worker 独立 settings 不读取本机 `.env`，缺少专用 PostgreSQL 配置直接停止，绝不回落到本地 SQLite。

| 环境变量 | 含义 |
| --- | --- |
| `CRON_SECRET` | 至少 32 字符随机密钥，Vercel Schedules 自动以 Bearer header 发送；不能放到 URL |
| `AIRING_SYNC_ENABLED` | `0` 关闭执行，`1` 启用 |
| `AIRING_SYNC_SECRET_KEY` | Worker 独立随机 Django 密钥 |
| `AIRING_SYNC_DATABASE_URL` | 明确指定的本站 PostgreSQL 连接，支持 Neon pooled URL |
| `AIRING_SYNC_EXPECTED_TARGET` | 目标库指纹，来自下面的只读 status 命令 |
| `AIRING_SYNC_STORAGE_ENDPOINT` | 私有 R2 S3 HTTPS endpoint |
| `AIRING_SYNC_STORAGE_BUCKET` | 私有来源 bucket 名 |
| `AIRING_SYNC_STORAGE_ACCESS_KEY_ID` | 该 bucket 的对象读写凭据 |
| `AIRING_SYNC_STORAGE_SECRET_ACCESS_KEY` | 对应密钥 |

在已核对目标库的原后端环境运行 `python manage.py run_airing_sync` 可只读查看目标指纹和进度；默认不创建任务、不联网采集、不写数据库。不能把隔离测试库指纹填到正式项目。API 不接收目标、来源 URL、脚本、强制发布或 reset 参数。

5. 在 Vercel Schedules 确认 `airing-sync-heartbeat` 已注册为四小时且仅 Production 激活；手动 Run Schedule 验证。正常调用可完成全部阶段，但只有 `status=success`、`phase=null` 才表示整轮完成；HTTP 200 也可能只是跳过或保存了断点。
6. 确认状态进入 success、真实来源核对时间更新、公共 `/api/airing/` 为 fresh、未来分集及订阅补偿正确，再观察至少早晚两个周期。

## 运维及 cron-job.org 备选

`GET /api/airing_sync` 必须携带同一 Bearer header，读取 R2 缓存状态，不连接数据库；明确返回 `status_source=r2_hint`，是轻量监控而非数据库实时审计。来源超过 24 小时、缺失或任务需复核时返回 503。只有人工按需使用 `GET /api/airing_sync?detail=1` 才执行数据库强制只读状态检查。不要把详细审计接口设为高频监控，否则仍会唤醒 Neon。

控制对象位于 `airing-sync/v1/control/<目标指纹>.json`，只包含公共任务状态和时间，不包含订阅用户信息。首次缺失或内容损坏时先条件写入七分钟运行标记，再连接数据库重建状态；函数中断后标记自动允许后续恢复。R2 读取或写入失败时返回错误，不回退为无条件数据库探测。数据库提交后状态写失败可在下一次检查从数据库恢复。人工复核状态每天最多重新核对一次，显式 `--reset` 可立即绕过缓存，但仍检查数据库活跃租约。

若账号暂不可用 Schedules，可暂停 Vercel 该 schedule，改用 cron-job.org 在相同四小时时点带自定义 Authorization header 发 POST 到相同 endpoint。只能保留一种触发器。cron-job.org 30 秒超时不代表 Vercel 任务一定失败或一定继续；下次检查从持久化断点和租约恢复，不能依赖断开连接后的后台线程。

暂停：将 `AIRING_SYNC_ENABLED` 改为 0 并重新部署，同时停用 schedule。已发布来源不受影响。继续旧任务：恢复为 1。超过 20 小时仍未发布的观察需复核并重新开始。

人工复核后重建任务：在指定目标环境、启用专用存储及目标指纹后执行 `python manage.py run_airing_sync --execute --reset`。该命令只清理这一条任务的未完成进度，并在预算内连续执行阶段；保留成功来源和公共快照，活跃租约期间拒绝 reset。正式凭据不放进命令行或仓库。

## 验证

`python manage.py test recommendations.tests.test_airing_sync recommendations.tests.test_airing_f1 recommendations.tests.test_airing_publication_transport recommendations.tests.test_airing_f2 anime.test_airing_calendar --settings=config.recommendation_test_settings --noinput`

同一组合使用 `config.recommendation_pg_test_settings` 在仅本机专用 PostgreSQL 中复跑，额外验证行锁并发；严格不使用正式 `DATABASE_URL`。包括断点缓存、校验和损坏、目标错误、预检后目录改变、429、有限重试、失败保留、账本补偿恢复、同窗口幂等、鉴权及 Preview 拒绝。

本轮 PostgreSQL 组合验证加入目录刷新及来源管道后共 117 项通过。函数被强制终止且连续三次没有任何进展时会暂停，避免无限重启消耗额度。独立 worker settings 已通过初始化与 Django 检查。之后正式 Vercel 构建、来源发布及运行验收结果见下节，不能以本机验证代替。

公开采集计时入口：`python scripts/benchmark-airing-sync.py --output .tools/airing-sync-benchmark/新文件.json`。不初始化 Django、不连接数据库；增量测量另加 `--previous`，须距基线至少 15 分钟且不超过两天。原始来源包及日志只存忽略目录。

2026-12-09 本机公开完整采集实测：35 天窗口，19 次串行请求，2,686 条节目排程，475 个来源标题，约 9.4 MB，30.504 秒。这里的节目数不是本站成功匹配的分集数；耗时不包含正式库预检、发布或订阅补偿，不能当作 Vercel 运行耗时。

官方配置依据：[Schedules 配置](https://vercel.com/docs/schedules/configuration)、[Hobby 限制](https://vercel.com/docs/schedules/limits)、[path 鉴权与运行语义](https://vercel.com/docs/schedules/handle-runs)、[函数限制](https://vercel.com/docs/functions/limitations)、[Syoboi bot 规范](https://docs.cal.syoboi.jp/rule/bot/)。Beta 能力及免费额度以部署时账号实际可用状态为准。

## 正式部署及首次发布（2026-12-09）

- 已在 XuanHuang174 的 Hobby 账号创建独立项目 [xh-anime-airing-sync](https://vercel.com/xuan-huang174/xh-anime-airing-sync)，关联原 GitHub 仓库及 main 生产分支。原寻找资源项目没有调整。生产入口为 `https://xh-anime-airing-sync.vercel.app/api/airing_sync`，必须鉴权，不是供访客浏览的页面。
- 按用户明确授权，将正式数据库连接和专用私有 R2 对象读写凭据仅配置到该项目 Production；密钥以 Secret 存储。启用前完成关闭态探测、私有来源桶 HEAD 与校验和读写验证。Preview 未配置这些凭据。
- 正式库只读检查确认 0030、0031、0045 及对应表均已应用，本轮没有重复执行迁移，也没有导出私人库备份。
- 实际上传清单经 CLI dry-run 检查：417 个文件，约 2.5 MB，无 `.env`、本机图片、数据库、`.tools` 或前端产物。Vercel 的 `.vercelignore` 不继承原 `.gitignore` 的全部排除效果，需保留本轮的明确排除规则；根 `/data` 与所需的 `recommendations/data` 必须区分。首轮白名单试配漏掉 API，已在任何任务启用前修复。成功构建的 Python function 约 58.16 MB，生产构建约 24 秒。
- 新版 Schedules 已实际注册并处于 active。通过官方 `schedules invoke` 触发的来源采集成功，Vercel 执行记录耗时 38.351 秒；后续预检 33.494 秒、发布 27.509 秒、订阅补偿 11.314 秒。所有阶段均小于 Hobby 函数时限。
- 首次新快照为 **revision 2**，来源实际核对时刻 **北京时间 2026-12-09 01:16:17**，发布成功约 01:19:18。Worker 最终状态 `success`、`ready=true`；只读 `audit_airing_readiness --require-ready` 通过，核查时有 136 个未来去重分集。
- 原站匿名 `/api/airing/?date=2026-12-09&span=week&tz=Asia%2FShanghai` 已返回 fresh／precise_ready，本周 52 条精确日程、49 部未确定分集时刻参考。数量会随来源及日期变化，不代表所有作品均有精确排程。重复调用同一更新窗口返回 skipped，revision 和实际核对时刻保持不变，没有重复采集或发布。
- 增量补测发现相同窗口的 UTC／日本时区 ISO 表示被误判不同，现已改为按实际时间点比较，并增加采集器与任务基线两层回归。修复后本机公开增量采集实测 12.846 秒、8 次请求（完整采集为 19 次），并保留两天基线和滚动窗口需完整采集的限制。
- 用户已配置专用来源前缀的 28 天生命周期；新写入测试对象的 HEAD 实际返回 `airing-source-28d` 过期规则，校验和读写通过。没有修改公开海报桶或进行批量删除。
- 早晚两个完整自然更新周期仍需继续观察；本轮首次发布和同窗口幂等验证不能代替长期运行记录。

官方入门配置也已完成：全局 Vercel CLI 68.9.0 登录、共享 MCP `https://mcp.vercel.com` 添加及 OAuth 授权。官方插件安装未能检查当前 Codex 插件状态，按入门文档退回全局独立技能包，安装完成。12/9 会话尚未载入新增 MCP 工具；12/11 恢复工作时，已实际成功调用 `list_teams` 与 `search_vercel_documentation`，共享连接验证通过。

12/11 恢复验收：原站公开接口返回 **revision 8**，来源核对时刻为北京时间 **2026-12-11 20:31:37**，`fresh`、`precise_ready=true`。Worker 为 `success`、`ready=true`，最近发布成功为 21:02:07。中断前暂存的增量时区修复原先尚未提交；恢复后重跑来源和任务核心回归共 45 项通过（两项 PostgreSQL 专用测试跳过，先前 PostgreSQL 117 项已通过），再提交部署该修复。
