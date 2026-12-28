# HTTP API 与状态模型

网页业务 API 位于 `/api/v1`。单管理员会话由 `vault_session` HttpOnly cookie 承载；登录/初始化返回 `csrf`，所有已登录写请求必须附带 `X-CSRF-Token`。跨 Origin 写入被拒绝；前端与后端应由同一 Origin 提供。

JSON 错误：`{"error":"可读原因"}`。PikPak 错误另提供 `code`、`endpoint`、`upstream_status`、`verification_url`。不会把登录凭据返回给前端。耗时任务返回 HTTP 202 和任务记录；`GET /events` 提供 `event: change` 的 SSE 通知，前端收到后拉取当前状态，重连也重新拉取。

## 接口

| 方法与路径 | 输入 / 行为 |
| --- | --- |
| GET `/auth/status` | `{configured, authenticated, csrf?}` |
| POST `/auth/setup` | `{token, password}`，仅首次初始化 |
| POST `/auth/login` | `{password}` |
| POST `/auth/logout` | 注销当前会话 |
| GET `/summary` | 本地计数、缺失计数、任务数、活动账号、全站历史 `last_scan` 和当前账号 `scan:{last,next,error,phase,job?}` |
| GET `/accounts` | `{accounts, active_id}`，不含凭据 |
| POST `/accounts` | `{name, username?, password?, refresh_token?, access_token?, device_id?, captcha_token?}`，创建后异步验证 |
| PATCH `/accounts/{id}` | 同上；凭据更新验证身份后提交，不能替换为另一个用户 |
| POST `/accounts/{id}/verify` | 验证账号、容量与当前账号根目录 |
| POST `/accounts/{id}/verification` | `{callback_url}`，创建短期人工验证会话，返回 `{url,expires_at}`；返回地址仅允许同源 `/account-verification` |
| POST `/accounts/verification/complete` | `{state,captcha_token,expires_in}`，消费一次性会话并核验身份和容量；通过后返回 `{account_id}`，暂停任务仍需手动继续 |
| POST `/accounts/{id}/activate` | 切换活动账号，暂停旧账号任务，安排准备根目录 |
| GET `/files` | `parent=root`、`view`、`search`、`scope=folder`（当前及子目录）、`sort`、`direction`、`page=0`、`limit=100`（最大 500）。返回 `account_id`、`files`、`total`、`page`、`limit`、`breadcrumbs`、`transferring`。搜索附 `parent_path`。`snapshot=1` 返回全部匹配的 `items`、`account_id` 和传输跳过数 `skipped`。 |
| POST `/files` | `{name,parent_id}` 新建逻辑文件夹及持久化远端任务 |
| GET `/files/{id}` | `{file,path,source}`，不包含分享提取码 |
| POST `/files/action` | `{account_id,ids,action,name?,parent_id?,favorite?,batch?,revisions?}`。支持 rename/move/favorite/trash/restore/purge。purge 先传 `preview:true` 获取 paths、folders、files、snapshot，再传 `confirm:true` 和 snapshot。批处理返回 succeeded、skipped 和按 ID 列出的 failed。 |
| POST `/files/{id}/played` | 在播放器开始播放或调用外部播放器时记录 `played_at`，打开预览不计入播放 |
| PATCH `/files/{id}/position` | `{position,duration?,ended?}`，时间单位为秒。`ended=true` 标记看完并清空续播位置。正数进度恢复为观看中。 |
| GET `/cinema` | 返回 `account_id,folders,items,metadata`。`items[].lookup` 关联共享资料，`matched=false` 表示需要查询或刷新。未结束的关联任务见 `items[].transfer`，包含 `job_id,kind,state,progress,message` 及可选的 `stage,wait_reason`。TelDrive 阶段为 `prepare/download/verify/upload/check`，进度为任务总百分比。仅遍历本地已管理节点，不探测 WebDAV。 |
| PUT `/cinema/folders/{id}` | `{kind,online,webdav?}`，类型为 `auto`、`movies` 或 `series`。可选 `webdav: {enabled:true,url,direct,username,password}`。url 为外部检查目录，direct 为内部播放目录。省略 webdav 保留映射，`{enabled:false}` 清除映射。仅在检查地址及用户名未变时支持留空沿用密码。 |
| GET `/cinema/folders/{id}/webdav` | 读取映射，不返回密码。未配置返回 404。影视库列表只提供 webdav 布尔标记。 |
| POST `/cinema/folders/{id}/webdav/test` | 请求体为上述 webdav 对象，使用服务端 PROPFIND 验证外部文件夹，不保存配置。 |
| DELETE `/cinema/folders/{id}` | 移除影视目录配置，保留原文件和播放记录。 |
| POST `/cinema/match/{id}` | 视频节点 ID。`{}` 自动匹配，`{query}` 搜索候选，`{query,source,choose}` 选择候选 ID，`{refresh:true}` 恢复自动匹配。`{retry:true}` 仅跳过未命中或无海报缓存并保留手选。失败原因见 `reason` 和列表的 `match_reason`。目录关闭联网时返回 409。 |
| GET `/cinema/episodes/{id}` | 传入已匹配的视频节点 ID。返回当前季按正片集号索引的对象，每集可含 `name,original,summary,date,still,duration`，时长单位为秒。没有资料返回空对象。影片或目录关闭联网时返回 409。 |
| PATCH `/cinema/history/{id}` | `{action}` 取 `watched` 或 `reset`。仅操作影视库中的单个视频。 |
| POST `/imports/preview` | `{link,pass_code?}`，返回分享递归清单 |
| POST `/imports` | `{items:[{link,pass_code?,parent_id?,selected?:[顶层分享文件ID],preview?:[Entry]}]}`，每次最多 100 个来源；preview 仅用于显示已选分享项目，不作为恢复或核验依据 |
| PUT `/sources/{id}` | `{link,pass_code?,selected?}`，更新来源，保留原逐文件清单 |
| GET `/jobs` | `account`、`search`、`status`（all/running/completed/failed）、`page`（从 0 开始）、`limit`（默认及上限 500）。返回 `jobs,total,counts,retry_summary:{account_id,count,snapshot}`。重试范围限当前账号。 |
| GET `/jobs/{id}` | 任务、逐文件问题、转存阶段、归属信息及 `scan_report` 各来源的补回方式、数量和字节数。 |
| 任务字段 `wait_reason` | `state=waiting` 且 `wait_reason=disk_space` 表示等待本地磁盘空间，`next_run` 为下次本地检查时间；不会将其计为失败或消耗网络重试次数 |
| POST `/jobs/retry-all` | `{account_id,filter:{account,search,status},snapshot}`。筛选范围变化返回 409。只传 `account_id` 兼容旧版全量重试。保留缓存及上传会话，返回 restarted/skipped/skipped_reasons/message。 |
| POST `/jobs/{id}/{action}` | pause/cancel/retry/associate；associate 输入 `{source_id?,remote_ids:[]}` |
| POST `/scans` | 返回可复用的检查任务，无任务时创建。接纳同名目录时保留强制全量核对。 |
| POST `/recovery/preview` | `{ids:[]}`；空数组表示全部，返回容量估算、方法与冲突 |
| POST `/recovery` | `{ids:[],account_id:"预览返回的账号 ID",confirm:true}`，只对非回收站且未确认存在的条目创建任务 |
| GET/PATCH `/settings` | `{update_auto?,scan_minutes?,proxy_default?,folder_previews?,root_path?,current_password?,new_password?}`。PATCH 只更新提交的字段。`0` 关闭定期检查，`false` 关闭对应开关。修改密码须同时提交当前密码和新密码。 |
| GET `/export` | 来源与目录 JSON 下载，不含密码、令牌、提取码 |
| POST `/backup` | 下载包含数据库与主密钥的 ZIP 快照 |
| GET `/files/{id}/media` | 原文件、媒体选项及最新播放进度。PikPak 地址在服务端内存中按账号和文件复用，最长 90 秒。`webdav=1` 优先检查已映射影视文件，命中返回 `webdav:{root,username}` 和内部播放 URL，未命中可回退 PikPak。`webdav=1&localOnly=1` 只允许本地副本。副本不匹配且指定只用本地，或云端任务尚未完成时，禁止回退并返回 409。`prepare=1` 仅返回预连接用的 `origin`，不会更新最近打开记录或探测 WebDAV。`refresh=1` 强制刷新地址。`account` 不匹配时返回 409 |
| GET/HEAD `/files/{id}/content` | 默认按设置直连或中转。`proxy=1` 开启中转，支持 `media`、`download=1`、`text=1`。`account` 不匹配时返回 409 |
| GET `/files/{id}/thumbnail` | 鉴权后读取当前资源缩略图 |
| GET `/events` | SSE 更新通知，2 秒检查一次 |
| GET `/healthz` | 无需登录，数据库健康检查与版本 |

`view` 支持 files、favorites、recent、video、audio、image、documents、trash、missing、folders。文件记录使用稳定本地 ID，不接受云端路径作为服务器文件路径。

导入后前端保留当前页面。`files` 在目标目录及匹配的搜索/分类中优先列出当前账号的未完成导入，计入分页和 total。传输项目带 `transfer: {job_id,state,progress,message}`；尚未核验登记的条目使用临时显示 ID 和 `state=transferring`，不能用于文件操作。没有元信息时先显示来源名称，随后使用现有上游响应更新真实文件/文件夹名称。失败、暂停仍保留状态；取消移除占位，完成后仅保留正式文件。已经登记但任务尚未完成的节点也携带 transfer。`transferring` 为当前账号未完成导入任务数，用于 SSE 之外的本地状态刷新；显示过程不额外请求 PikPak。

文件夹选择器使用 `GET /files?kind=folder&picker=1&transfers=0&parent=root`。可选的 `folder_name` 仅在当前目录的直接子文件夹中过滤，先过滤再分页。父目录不存在、已删除或不是文件夹时返回 409。

资源库列表中的文件夹返回 `child_count`，统计未移入回收站的直接子项，包括文件和子目录。计数只查询本地记录，空目录返回 0。回收站、传输占位项和 `transfers=0` 的目录选择器省略计数。

开启 `folder_previews` 后，可用文件夹的列表记录带 `folder_previews: [{id,url}]`，最多三个视频。候选来自本地记录，优先直接子文件，再读取可用子目录中的视频；不遍历云端目录。回收站、缺失、未绑定文件与不可用子目录不会参与。网格按需加载缩略图，列表及关闭状态使用普通文件夹图标。缩略图请求绑定账号、远端对象及所属文件夹；优先复用已记录地址，地址缺失或过期时才重新获取文件元信息，浏览器私有缓存五分钟。不下载视频或在服务器截帧，没有上游缩略图时回退普通图标。

## 持久化与恢复

- 数据库版本 6 增加 `cinema_webdav`，映射按影视目录 ID 保存，移除目录时级联删除。导入完整备份时用目标密钥重新加密。旧数据库升级后默认无映射。
- 数据库版本 5 增加 `cinema_folders`、`cinema_matches` 和节点字段 `duration`、`watched`。升级与导入旧备份时沿用既有 `position` 和 `played_at`。
- `nodes` 保存本地期望目录、来源相对路径、大小、哈希、收藏、回收站、播放进度和版本号。
- `sources` 保存原始来源及逐文件清单，提取码单独加密。不会将临时播放地址当作恢复来源。
- `bindings` 按 `(account_id,node_id)` 保存远端 ID 和可用状态。账号身份不匹配时拒绝更新。
- `jobs` 保存工作阶段、暂存目录、上游任务 ID、已知结果、已完成条目和问题。目录操作与排队共用数据库事务。
- `events` 保存操作事件；`sessions` 保存散列会话令牌；`settings` 保存实例、管理员密码哈希和偏好。

文件状态：present、pending、missing、drift、conflict、unknown、unbound、trashed。扫描只在相关分页与缺失复核全部成功后提交缺失结论；失败时更新为 unknown。扫描不改变本地目录意图。

任务状态：queued → running → completed / partial / failed / attention；未完成上游任务进入 waiting，临时故障进入 retry，暂停/取消为 paused/cancelled。阶段保留，重启和继续先核对已提交结果。恢复任务固定绑定账号；当前账号切换后，旧账号写入受门控，已返回结果只进入原任务。

转存使用 `.vault-task-<job>-<source>` 专用暂存目录。阶段先落盘再请求；请求结果不明确时保留 dispatching，核对暂存目录或明确返回的结果 ID。不能证明关联时等待人工指定结果，不将同名无关文件当作转存结果。

文件夹创建使用 `.vault-folder-<nodeID>` 临时名称，提交绑定后恢复用户名称，从而能核对创建成功但响应丢失的情况。恢复前后均核对父目录、名称、类型、大小及双方可用的哈希，同名冲突不覆盖。

## 媒体中转

代理只接受已登录用户的本地资源 ID，HTTP 客户端不接收任意目标 URL。上游及重定向只允许 HTTPS、公网地址，DNS 解析后的实际连接目标也检查私有/回环/链路地址。HLS 清单中的分片、密钥及子清单转换为短时加密绑定的本站请求；绑定资源、账号和过期时间，切号后不能继续使用旧绑定。服务器只流式传输文件内容，文本预览限 1 MiB，清单限 2 MiB，缩略图限 5 MiB。


### 云端保存路径

`GET /settings` 返回 `root_path`（默认 `My Pack/PikPakVault`）、`root_path_applied`（当前账号已应用的规则）、`active_account` 和 `root_job`（该路径最近的迁移任务）。路径规则已应用不代表已删除的目录或文件被恢复。

`PATCH /settings` 可传 `root_path`。使用 `/` 分隔，最多 16 层、1024 字节，不允许空层级、`.`、`..`。省略该字段保留当前路径。配置和当前账号迁移任务在同一事务中保存，响应 `job` 返回任务或 null。迁移沿用已绑定的目录 ID，不合并已绑定根目录与目标同名目录；非活动账号在切换时应用。根目录已删除时保存规则，后续显式恢复在新位置重建。

新账号尚未绑定根目录时，可以接纳保存路径下唯一的同名文件夹。根目录绑定、待扫描标记和 `scan` 任务在同一事务中保存；完整扫描成功前，调度器优先完成扫描，普通保存任务等待。扫描按完整本地路径核对尚无远端 ID 的资源，唯一匹配且类型、大小和已知哈希一致、远端保存完成时建立绑定；缺失、冲突、未完成和无法核验分别保留对应状态。额外远端内容不导入，已绑定文件仍按原 ID 核对。全量结果原子提交；分页失败、文件变化、本地目录修订或切号均不提交部分绑定。旧版因唯一同名根目录而进入 `attention` 的任务会自动重新排队。

## 完整导入与程序更新

- `POST /data/import/preview`：请求体为原始 ZIP，返回导入编号与账号、文件、来源、任务数量。限 512 MiB。
- `POST /data/import/commit`：`{id, confirm:true, current_password}`，事务替换所有业务表，保留导入前备份；要求重新登录。
- 初始化使用 `/auth/import/preview` 与 `/auth/import/commit`，附 `X-Setup-Token`，无需当前密码，仅在未初始化时有效。
- `POST /data/resume`：用户核对后解除导入维护标记，允许后台调度；暂停任务仍需手动继续。
- `GET /updates`：当前版本、更新仓库、每日检查开关 `auto`、最近尝试 `checked`、最近成功 `success`、检查错误 `error`、可用版本、安装能力及持久化更新状态。
- `POST /updates/check`：检查 GitHub 最新正式 Release；网络错误保留原因。
- `POST /updates/install`：`{tag, confirm:true}`，仅 systemd 安装可用，返回 202；后续轮询状态。
- 更新阶段：queued → downloading → stopping → installing → verifying → completed；失败为 failed / rolled_back，恢复失败保持 rolling_back 以便独立服务重试。
- `/healthz` 返回版本、PID、就绪状态和更新实例标记；更新检查期间 `ready:false`，用户写入与后台调度暂停。
## TelDrive 同步接口

以下接口均需管理员会话；写请求需 `X-CSRF-Token`。认证信息仅写入，不返回。

| 方法 | `/api/v1` 路径 | 用途 |
| --- | --- | --- |
| GET | `/teldrive` | 监控列表、目标路径、最近扫描任务、当前账号 |
| POST | `/teldrive/browse` | 使用 `base_url`、`token`、`folder_id`、`page` 浏览来源；已有监控可传 `id` 并留空 token |
| POST | `/teldrive` | 新建；字段 `name`、`base_url`、`token`、`folder_id`、`folder_path`、`parent_id`、`auto_minutes` |
| PATCH | `/teldrive/{id}` | 修改名称、认证、周期与 `repair` 策略（follow/auto/off）；来源和目标必须与原规则一致 |
| POST | `/teldrive/{id}/sync` | 扫描并排队上传，202 返回绑定当前账号的任务；重复提交返回已有活跃扫描 |

`auto_minutes=0` 仅手动，开启范围 5–10080。来源 `folder_id=""` 表示 TelDrive 根目录，目标 `parent_id="root"` 表示本资源库根目录。任务类型为 `teldrive_scan` 和 `teldrive_upload`，控制与进度复用现有 jobs、SSE 和文件传输状态接口。

## RSS 订阅接口

| 方法与路径 | 输入 / 行为 |
| --- | --- |
| GET `/rss` | `{subscriptions,active_account}`，含目标路径、最近检查、错误、最近扫描任务与条目计数 |
| POST `/rss` | `{name,url,parent_id,interval_minutes:30,enabled:true,import_existing:false}`，保存配置后自动调度 |
| PATCH `/rss/{id}` | 同上，支持部分字段；URL 固定，修改目标只影响后续新条目 |
| DELETE `/rss/{id}` | 移除规则与条目记录；保留资源、来源和已有保存任务 |
| POST `/rss/{id}/check` | 返回 HTTP 202 和持久化 `rss_scan` 任务，可手动检查暂停的规则；需活动账号可用 |
| GET `/rss/{id}/entries` | `page=0&limit=50`，返回 `{entries,total,page,limit}`；状态为 pending/saved/failed/skipped，含原任务 ID |

所有接口需要管理员会话，写请求需要 CSRF。RSS URL 含查询令牌时加密存储，但可在管理员配置界面读取；日志不保存完整地址。`rss_subscriptions` 保存规则，`rss_entries` 保存订阅内的条目与资源去重身份。条目登记、来源和 import 任务在同一 SQLite 事务中提交；订阅列表根据原任务状态显示保存结果。RSS 和 Atom 的公开附件走 PikPak URL 离线接口，`sources.kind=url` 可通过来源更新接口替换失效链接。

## Findroid 兼容接口

独立前缀 `/jellyfin`，面向 Findroid 使用的 Jellyfin 12 API 子集。服务标识为 `PikPak Vault`，`Version` 为协议兼容版本，`VaultVersion` 为程序版本。路径后缀和查询参数名支持大小写变化，ID 接受有连字符或没有连字符的 UUID。接口只读已配置的影视目录和视频，允许写入个人观看状态及收藏。

| 路径（相对 `/jellyfin`） | 行为 |
| --- | --- |
| GET `/System/Info/Public`、`/Users/Public`、`/Branding/Configuration`、`/QuickConnect/Enabled` | 服务器发现、登录选项。Quick Connect 关闭 |
| POST `/Users/AuthenticateByName` | 使用 `{"Username":"vault","Pw":"网页访问密码"}` 获取 `AccessToken`，与网页登录共享限流 |
| GET `/Users/Me`、`/UserViews`、`/Items`、`/Items/{id}` | 当前用户、媒体库、分类分页、影片详情。支持 parentId、recursive、searchTerm、includeItemTypes、filters、sortBy、sortOrder、startIndex 和 limit |
| GET `/Items/Latest`、`/Items/Suggestions`、`/UserItems/Resume`、`/Shows/NextUp` | 最近添加、推荐、继续观看、接下来播放 |
| GET `/Shows/{id}/Seasons`、`/Shows/{id}/Episodes` | 选季、分集，可传 seasonId 和 startItemId。分集详情和列表返回每集的 Name、Overview、PremiereDate 和 RunTimeTicks，优先使用实测时长。分集 Primary 优先使用对应剧照。 |
| GET `/Items/{id}/Images/Primary`、`/Items/{id}/Images/Backdrop/0` | 联网海报优先。已有备用缩略图时，联网查找与下载共用 1.5 秒等待时间。支持 `ETag` 与 `If-None-Match`，内容未变时返回 304。 |
| POST `/Items/{id}/PlaybackInfo`、GET 或 HEAD `/Videos/{id}/stream` | 获取媒体源，通过 Vault 中转原文件，支持 Range |
| GET `/Videos/{id}/WebDAV?mediaSourceId=…` | Vault 扩展。使用对应影片的播放凭证检查外部地址，命中返回 `{available:true,url,root,username,size}`，只含内部播放地址及用户名。未命中返回 `{available:false}`。客户端自行认证并验证分段读取。云端任务未完成时仍可使用副本，回退到 stream 会返回 409。 |
| POST `/Sessions/Playing`、`/Sessions/Playing/Progress`、`/Sessions/Playing/Stopped` | PositionTicks 和 Item.RunTimeTicks 以每秒一千万刻度换算 |
| POST 或 DELETE `/UserFavoriteItems/{id}`、`/UserPlayedItems/{id}` | 收藏、看完或重置，剧集和季的操作作用于其下各集 |
| GET 或 POST `/UserItems/{id}/UserData` | 读取或同步单个视频的观看位置、已看状态和收藏 |
| POST `/Sessions/Logout` | 撤销当前客户端会话 |

客户端传 `Authorization: MediaBrowser ... Token="..."` 或 `X-Emby-Token`。会话有效期 30 天，绑定当前账号，与管理网页的登录状态分开。图片的 `tag` 和视频的 `mediaSourceId` 是限定用途、条目和会话的临时凭据，最长 12 小时。请避免在反向代理中记录带参数的完整媒体 URL。禁止将访问密码或会话令牌拼接到 URL。
