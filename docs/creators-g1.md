# G1：创作者档案与私人关注基础

本阶段交付声优与动画制作公司的公开档案、私人关注接口、备注和置顶、JSON 备份恢复基础。档案与关注页面、导航和移动端交互在 G2 实现；作品发布动态、未读及可选通知在 G3 实现。

## 身份与权限

- 公开档案 `CreatorProfile` 使用 Bangumi person ID，类型明确区分个人与公司。存储原名、来源明确的别名、职业、简介、来源链接和时间、版本及托管图片键；不推测简介或自动翻译别名。
- 私人关注 `CreatorFollow` 唯一键为账号、kind、person ID，不外键绑定 Credits 快照或公开档案。Credits 更新、资料过期、档案缺失不会删除关注。
- 档案读取与新增关注复用 Credits 独立开关、账号准入、当前完整来源、45 天来源有效期和内容范围校验。仅有档案、但无当前范围有效参与关系的 ID 不可读取或新增关注。档案资料不扩大可见作品范围，也不宣称完整作品年表。
- 私人关注列表仅返回本人的稳定身份、备注、置顶和时间，不缓存或回传可能已不可见的公开姓名、图片、简介或作品依据。公开资料需通过单独受限接口读取。资料失效或公开功能关闭时，仍可查看、编辑和取消自己的关注。
- 关注写入统一先锁账号，校验账号关注列表 revision；过期请求返回 409。明确设值而非切换置顶状态；同版本状态未变化不递增版本。每个账号最多 1000 项，备注最多 2000 字。
- 接口仅限已登录账号，禁止传 user/owner 等字段，响应为 `private, no-store` 并按 Authorization/Cookie 区分。

## API

路径均以 `/api/recommendations/` 开始：

| 方法 | 路径 | 内容 |
| --- | --- | --- |
| GET | `credits/entities/{kind}/{person_id}/profile/` | `creators.profile.v1`，当前范围身份、覆盖说明和档案 |
| POST | `credits/entities/{kind}/{person_id}/follow/` | 新增关注，JSON 为 `revision`、可选 `note` / `pinned` |
| GET | `creators/follows/` | `creators.follows.v1`，20 项/页，支持 page、kind、pinned、revision |
| GET | `creators/follows/{kind}/{person_id}/` | 当前账号的关注状态及列表 revision，未关注时 follow 为 null |
| PATCH | 同上 | JSON 为 revision、可选 note / pinned |
| DELETE | 同上 | JSON 仅 revision，取消关注 |

kind 仅 `voice_actor` 与 `studio`。布尔值在 JSON 中必须为 true / false；身份与版本必须为整数。未知、重复查询字段及越界值拒绝处理。列表下一页可携带上一页 revision，期间关注变化则返回 409，避免拼接不同版本的列表。资料缺失返回档案 basic 状态：复用当前有效 Credits 名称、别名与职业，简介为空、图片为 null。

## 来源导入与头像托管

新增命令 `import_creator_profile`，仅由运维显式执行；用户读取、关注操作不访问上游。默认校验，不写数据库；单份文件最多 5MB。接受从可信 Bangumi 人物资料投影的单份规范化 JSON，不接受整份 Archive 或未投影的 API 原始响应。

```json
{
  "id": 201,
  "type": 2,
  "name": "合成制作公司",
  "career": ["producer"],
  "aliases": ["来源明确的别名"],
  "summary": "来源简介，可为空。",
  "image_url": "https://lain.bgm.tv/pic/crt/l/example.jpg"
}
```

id/type/name/career 必填；aliases/summary/image_url 可省略。示例仅为合成数据，不得直接发布为真实公司资料。导入时不合并同名人物，个人／公司类型不可更换。来源时间必须带时区且不晚于当前时间，来源链接固定为对应 Bangumi person 页面。相同版本相同内容幂等、旧版本不会覆盖新版本、同一来源时间内容冲突拒绝覆盖。

```powershell
# 先校验；source-at 填写实际抓取或归档的来源时间
.\.venv\Scripts\python.exe manage.py import_creator_profile .\person.json --source-at "2026-12-01T08:00:00+08:00"
# 明确应用并托管头像（此命令用于部署环境，不在开发测试中访问正式存储）
.\.venv\Scripts\python.exe manage.py import_creator_profile .\person.json --source-at "2026-12-01T08:00:00+08:00" --apply --with-image
```

图片只接受现有允许的 Bangumi 图片源，通过已有下载器验证格式、大小，优先官方来源、必要时配置代理兜底。网络／上传在数据库事务之外，发布时重新核对来源时间。采用内容摘要图片键，复用已完成的同内容上传；下载或存储失败保留原图，返回 image_status=failed，可重复显式执行重试。读取仅使用默认媒体存储生成的地址；正式 R2 配置下为 `media.xh-anime.com`，不会把 workers.dev 或上游源图作为展示兜底。没有可用头像允许返回 null。并发失效的未绑定媒体不自动删除，后续可由运维单独核对。

简介去掉 HTML 标签，以纯文本返回；G2 渲染须转义，不能使用原始 HTML 注入。来源时间与覆盖说明随档案返回，缺失资料不编造。

## JSON 恢复

仅私人手账完整导出新增可选字段，不加入公开分享、作品或片单导出：

```json
{"creator_follows":{"version":1,"items":[{"kind":"studio","person_id":201,"note":"我的备注","pinned":true}]}}
```

- 旧备份省略字段：保留当前关注与备注、置顶。
- 新备份带字段：关注集合、备注、置顶以文件为准，空 items 明确清空。不要求当前存在公开档案；恢复不会绕过公开读取权限。
- 不保存数据库用户 ID、快照 PK、头像地址或公开简介。同一身份现有关注保留原创建时间，新恢复的关注生成本地时间。
- 在任何手账替换前校验版本、结构、数量、重复身份和字段类型。恢复与作品、历程、计划、片单处于同一事务，同一账号锁；失败全部回滚。
- 差异预览返回 `creator_follows` 的 preserve/replace、保留、文件数量、新增、移除、备注／置顶变化数量。两处现有 JSON 确认界面展示该影响。
- 恢复 token 和分页 snapshot 同时绑定文件中的关注内容、当前关注和 revision；预览后修改关注或更换文件会返回 409，必须重新预览。

## 迁移与验证

部署前照常执行 `python manage.py migrate`，包含 `recommendations.0018_creatorfollowstate_creatorprofile_creatorfollow`。只新增三张表，无现有手账数据迁移，不新增环境变量。G1 不会自动读取线上人物资料或触发关注通知。

隔离测试覆盖档案来源校验、旧版本／冲突版本、命令默认校验、头像托管与失败保留、读取不发起网络请求、内容范围隔离、类型与缺失关系、快照升级、私人备注与取消关注、账号隔离、稳定分页、并发写入、旧备份保留、新备份替换／清空、无效文件拒绝、事务回滚、恢复 token／分页快照失效。

验证结果：G1 PostgreSQL 15 项通过；恢复及导入相关 SQLite 回归 144 项中 131 项通过、13 项依赖 PostgreSQL 跳过；前端 574 项及生产构建通过；Django 检查和迁移一致性检查通过。构建保留既有的大 chunk 提醒。批量运行旧测试时仅在该测试进程提高通用账号请求预算，生产限流配置不变。
