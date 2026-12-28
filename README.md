<p align="center"><img src="web/public/favicon.svg" width="88" alt="PikPak Vault"></p>
<h1 align="center">PikPak Vault</h1>
<p align="center"><strong>好内容，值得一直收藏。</strong></p>
<p align="center">给 PikPak 收藏一个自己的家。保存来源，整理目录，在需要时重拾资源。</p>
<p align="center">
  <a href="https://github.com/MengStar-L/PikPakVault/releases/latest"><img src="https://img.shields.io/github/v/release/MengStar-L/PikPakVault?style=for-the-badge&color=5689de" alt="Release"></a>
  <img src="https://img.shields.io/badge/Go-1.25%2B-00ADD8?style=for-the-badge&logo=go&logoColor=white" alt="Go">
  <img src="https://img.shields.io/badge/React-19-4C86C6?style=for-the-badge&logo=react&logoColor=white" alt="React">
  <img src="https://img.shields.io/badge/Linux-systemd-667085?style=for-the-badge&logo=linux&logoColor=white" alt="Linux systemd">
</p>
<p align="center"><a href="#界面预览">界面预览</a> · <a href="#功能特性">功能特性</a> · <a href="#快速部署">快速部署</a> · <a href="#程序更新">程序更新</a> · <a href="#完整备份与迁移">备份与迁移</a></p>

---

PikPak Vault 是一个独立登录的个人资源库。输入磁链或 PikPak 分享链接后，程序先在本地保存来源，再转存到你的 PikPak 账号。即使远端资源被删除，本地路径、来源、收藏和播放记录仍然保留，方便在原账号或新账号中手动恢复。

## 界面预览

![资源库预览](docs/images/library.png)

浅色界面、彩色文件图标、流畅的文件夹切换，以及适配手机的导航与工具栏。截图使用模拟资源，不含真实账号资料。

## 功能特性

| | 日常使用 |
| --- | --- |
| 📁 文件资源库 | 网格 / 列表、完整路径面包屑、搜索、分类、收藏、拖动移动、多选、右键菜单和回收站 |
| 🔗 来源留存 | 批量磁链、带提取码分享、分享预览与文件选择；逐文件记录原始来源和相对路径 |
| 📨 TelDrive 同步 | 监控指定文件夹，手动 / 定时上传至当前 PikPak 账号；保留层级、跳过已保存文件、分片续传 |
| 📡 RSS 订阅 | 一条订阅绑定一个保存目录，定时发现新资源；支持磁链、PikPak 分享及下载附件，去重、暂停与记录查看 |
| ☁️ 云端账号 | 保存多个账号、切换活动账号；默认专用目录 `My Pack/PikPakVault`，设置中可自定义 |
| ✨ 即时反馈 | 在当前文件夹创建传输任务，直接显示传输中的文件与进度；持久化任务、断线重连 |
| 🎬 [影视库](#影视库) | 选择已管理的文件夹，按季选集、查看最近播放、跨设备续播、匹配海报和简介 |
| 🎞️ 预览与播放 | 图片、文本、PDF、音视频；倍速、进度记忆、上游清晰度；可选文件夹视频封面；一键使用 PotPlayer 播放 |
| 🛟 手动恢复 | 扫描缺失、预览恢复范围，依次尝试回收站、哈希秒传与原始来源，重建当前目录 |
| 📦 完整迁移 | 导出 / 导入全部数据库与配套密钥，包括账号认证、分享提取码、收藏、播放记录、任务和日志 |
| 🔄 程序更新 | 检查 GitHub 正式 Release，确认后校验、备份、安装与重启；失败自动回滚 |

> **恢复来源不等于文件备份。** 本程序不长期备份文件内容；TelDrive 上传仅使用可清理的临时下载缓存。原分享失效、磁链不可下载且云端无可用副本时，资源仍可能无法恢复；本地保留路径与失败原因，支持补充新来源。本程序只收录通过它添加的资源。扫描会核对资源库已有记录，直接上传到 PikPak 的额外文件不会加入资源库。

## 快速部署

推荐 Debian 12+ / Ubuntu 24.04+，使用 **systemd** 管理。支持 Linux `amd64`、`arm64`。服务器只需 CA 证书、`curl`、`tar`、`sha256sum`、`useradd`，无需 Go、Node.js 或外部数据库。

从 [Releases](https://github.com/MengStar-L/PikPakVault/releases/latest) 下载对应架构安装包与 `SHA256SUMS`，也可以执行：

```bash
version=0.3.23
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "暂不支持该架构"; exit 1 ;;
esac
bundle="pikpak-vault-$version-linux-$arch.tar.gz"
base="https://github.com/MengStar-L/PikPakVault/releases/download/v$version"
mkdir -p pikpak-vault-install && cd pikpak-vault-install
curl -fLO "$base/$bundle"
curl -fLO "$base/SHA256SUMS"
sha256sum --ignore-missing -c SHA256SUMS
tar -xzf "$bundle"
sudo bash deploy/install.sh
sudo journalctl -u pikpak-vault -n 30 --no-pager
```

访问 **`http://服务器IP:5675`**，使用启动日志中的初始化代码创建管理员密码，或选择「从完整备份导入」。再到「账号」连接 PikPak。

| 安装项 | 默认位置 |
| --- | --- |
| 程序 | `/opt/pikpakvalue/vault` |
| 专用 aria2 | `/opt/pikpakvalue/runtime/aria2/1.37.0/`，首次同步自动下载并校验 |
| 下载缓存与断点 | `/opt/pikpakvalue/downloads/`，上传核验成功后清理 |
| 数据库与密钥 | `/var/lib/pikpak-vault/` |
| 环境配置 | `/etc/pikpak-vault.env` |
| 监听地址 | `0.0.0.0:5675`（systemd 安装） |
| 主服务 | `pikpak-vault.service`，以独立用户 `pikpak-vault` 运行 |
| 更新组件 | `pikpak-vault-update.path` + `pikpak-vault-update.service` |
| 更新记录与备份 | `/var/lib/pikpak-vault-updater/` |

```bash
sudo systemctl status pikpak-vault
sudo systemctl restart pikpak-vault
sudo journalctl -fu pikpak-vault
curl -fsS http://127.0.0.1:5675/healthz
```

公网长期使用可参考 [Caddy 示例](deploy/Caddyfile.example) 配置 HTTPS，将 `VAULT_SECURE_COOKIES=true` 写入环境文件后重启服务。只通过 SSH 隧道访问时，可改为监听 `127.0.0.1:5675`。

## 影视库

1. 在「我的文件」打开文件夹菜单，选择「添加到影视库」。也可以从侧栏进入「影视库」并选择文件夹。
2. 选择「自动识别」「电影」或「剧集 / 番剧」。剧集支持 `S02E03`、`第 3 集`、`Season 02/03.mkv` 等命名。目录中的新增、移入、移出和回收站变更会随资源库更新。移除影视目录会保留文件和观看记录。
3. 在「我的媒体库」中点开文件夹，可按类型、观看状态筛选，按添加时间、片名、上映年份或评分排序。点击竖版海报查看详情。多季剧按海报选择季，单季剧直接显示分集和观看进度。点击横版封面直接播放，点下方标题进入详情。
4. 「继续观看」保留看到一半的位置。「接下来播放」推荐已看完一集后的下一集，可跨季。「最近播放」按时间列出电影和单集。详情中的收藏与「我的文件」共用。
5. 网页播放器每 10 秒保存进度，暂停或关闭时再保存一次。可从头播放、手动标为看完或重置单集记录。切换 PikPak 账号时保留进度。开启「自动连播」后，片尾倒计时 8 秒进入可播放的下一集，可随时取消。此偏好只保存在本机，默认关闭。
6. 影片角标显示关联任务的状态和总进度，点击可查看详情。批量恢复时，百分比表示整项任务的进展。已恢复的单集会先解除标记。页面在前台自动刷新，有活跃任务时每 5 秒复查，只有暂停、失败或待处理任务时每 20 秒复查。

新加入的目录默认优先联网匹配。程序会把从文件名或目录名提取的片名发送给 [Bangumi](https://github.com/bangumi/api/blob/master/open-api/v0.yaml)，剧集还可能查询 [TVmaze](https://www.tvmaze.com/api)。手动搜索会发送输入的关键词。海报由浏览器直接从资料源加载。不会向资料源上传视频、完整目录路径、播放链接或账号凭据。私人目录可在添加时或「管理媒体库」中关闭联网匹配。

- 自动匹配会尝试完整片名、中外文分段和资料源确认的别名。剧集可用 TVmaze 的日文别名和首播年份查找 Bangumi 中文条目。自动匹配结果缓存 7 天，未命中缓存 12 小时。单部失败不会阻断后续影片。详情页显示失败原因，「重试」可跳过未命中缓存。网络异常时保留已有资料。匹配有误时在详情内选择「重新匹配」，手动选择会一直保留，直到恢复自动匹配。
- 未找到在线海报、海报加载失败或关闭联网匹配时，复用已有缩略图缓存。缓存未命中才请求 PikPak 缩略图。不会为封面下载整段视频或解码大文件。
- 服务器缩略图缓存位于数据目录下的 `cover-cache`，定期按 30 天和 256 MiB 清理。完整备份保留影视目录、匹配资料和播放记录，不包含可重新获取的图片缓存。

界面默认显示比例为 90%，可在「设置 → 常用设置 → 界面比例」中按设备调整。

## 手机和电视

服务端提供 [影视库兼容接口](docs/API.md#findroid-兼容接口)，供适配版 Findroid 测试使用。可在「影视库 → 管理媒体库」复制服务器地址。客户端使用用户名 `vault` 和网页访问密码登录，与网页共用目录、收藏和播放记录。通过外网访问时请使用 HTTPS。切换账号后需要重新登录。本次发布不包含安卓安装包。

### WebDAV 本地优先播放

在「影视库 → 管理媒体库 → 目录设置」勾选「优先从 WebDAV 播放」。每个影视目录可以单独设置两个文件夹地址，两个地址应指向硬盘上的同一目录。

| 配置 | 示例 | 用途 |
| --- | --- | --- |
| 外部检查地址 | `http://frp.example.com:5000/dav/电影/` | 支持 HTTP 和 HTTPS，可填写域名或 IP。Vault 服务端只检查目录和文件信息。使用 frp 私有隧道时也可以填服务端本机的隧道入口，如 `http://127.0.0.1:18080/dav/电影/`。 |
| 内部播放地址 | `https://nas.home.example.com/dav/电影/` | 播放设备在家中直接读取文件，视频数据不经 Vault 或外部检查地址。 |

例如将「我的文件/电影」映射到上表两个地址后，播放「电影/星空/正片.mkv」时只拼接 `星空/正片.mkv`。点击「测试外部检查地址」用 `PROPFIND Depth: 0` 验证目录。播放时服务端用 `HEAD` 核对文件路径与字节数，浏览器从内部地址读取第一个字节，验证分段读取及总大小。不会扫描整块硬盘、下载整部影片、自动导入新文件或修改 WebDAV 内容。路径和大小相同仍可能是不同文件，本功能不做全文件哈希比对。

命中时网页播放器显示「WebDAV · 内网直连」。两种来源共用观看进度。已知文件大小时，即使上传或恢复任务尚未完成，也能点「用 WebDAV 播放」尝试本地副本。副本不可用时，可重试或查看任务。云端文件可用后，直连失败会自动回退 PikPak，也可手动切换。适配版 Findroid 需升级到支持 WebDAV 的客户端，旧版和 PotPlayer 维持原有链路。

- 外部检查使用 HTTP 时，文件路径和 Basic 认证凭据会明文传输。公网建议使用 HTTPS 或私有隧道。程序不会自动从 HTTPS 降级到 HTTP。更改外部检查地址或协议后，需重新输入该地址的密码。
- 建议使用专用只读账号。外部检查地址仅需允许 Vault 服务器访问，可限制来源 IP。服务器加密保存检查凭据，完整备份包含这份配置。浏览器直连使用同一用户名，首次需要时输入密码，刷新或退出后需重新输入。密码不会拼进播放 URL。
- 用 HTTPS 访问 Vault，并允许浏览器访问本地网络。建议内部地址也用 HTTPS。HTTP 私网 IP 仅适合可信内网，密码会明文传输，部分浏览器会阻止请求。新加 HTTP 地址或登录后需刷新页面以更新连接许可。
- 内部 WebDAV 或反向代理需支持 Basic 认证、单段 `Range`、`206` 和 `Content-Range`。跨域时允许 Vault 的确切网页来源，放行无需登录的 `OPTIONS` 预检，并在响应（含 206 和 401）设置以下头。示例中的网页域名换成你的实际来源，含非默认端口。

```http
Access-Control-Allow-Origin: https://vault.example.com
Access-Control-Allow-Methods: GET, HEAD, OPTIONS
Access-Control-Allow-Headers: Authorization, Range
Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length
```

## 网页播放

在「设置」的「网页起播画质 · 本机」中可选择原始文件、1080P 或 720P。默认保留原始文件。大文件起播慢时，可以试试「流畅优先 · 720P」。有多个可识别的转码版本时，优先选择不超过目标的最高画质，只有更高画质时选择其中较低的一档。播放器里仍可手动切换。服务端请求 PikPak 提供的播放版本，按清晰度名称和视频宽高识别。仅有原始链接时显示「仅原画」，不会在服务器上自行转码。

在资源库单选视频或打开影视详情后，程序会提前查询播放地址，直连模式下还会尝试预连接媒体站点。此时不下载视频内容，也不写入播放记录。地址只在服务端内存中复用，最长 90 秒。切换账号后清空，播放进度每次单独读取。

## 使用 PotPlayer 播放

视频预览工具栏、视频右键菜单和“更多操作”中均可点击 **使用 PotPlayer 播放**。程序获取 PikPak 播放直链后，通过 `potplayer://` 唤起本机播放器；预览页会使用当前选择的清晰度，并暂停网页播放。无需下载整个文件或在播放器中登录资源库。

本机需安装 Windows 版 PotPlayer，并注册 `potplayer://` 协议。首次打开时，在浏览器提示中允许打开 PotPlayer；若未启动，可点击提示中的“再次打开”。便携版没有注册协议时，需要先使用其安装程序或协议关联工具配置。浏览器无法替你跳过首次授权，也无法确认播放器是否已启动。

PotPlayer 直接连接 PikPak，不使用需要网页登录态的服务器中转地址。地址过期时，可以在网页预览中点「刷新播放地址」，再用 PotPlayer 打开。PotPlayer 内的播放进度暂不回传网页。

内置音视频开始播放，或成功获取地址并发起 PotPlayer 播放后，会自动保存“已播放”记录，在网格、列表和文件详情中显示。刷新页面、重命名、移动及切换云端账号后记录仍保留，并随完整备份迁移；只打开预览或获取播放地址失败不会标记。PotPlayer 的标记表示已发起播放请求，不代表已经看完。

## 账号异常与处理

账号被冻结、登录失效、需要安全验证或云端空间不足时，页面顶部和账号卡片会持续显示具体原因，不再保留“可用”的错误状态。错误会同步到受影响任务；上传会话、已提交结果和本地来源记录继续保留。

- 冻结或认证异常：暂停后续账号请求及自动保存，先在 PikPak 确认状态或更新凭据，再点击“重新检查”。
- 安全验证：点击账号卡片的“开始安全验证”，获取链接后打开 PikPak 验证页。手动完成验证码后会返回本程序核验账号身份与容量；通过前保持暂停。链接失效或页面未正常显示时，可重新获取链接。
- 空间不足：暂停新增保存、上传和恢复，仍可检查、整理及清理已有资源。释放空间后重新检查账号，在传输任务中继续原任务。
- 网络连接失败与资源来源失效分别处理，不会把某个分享失效或媒体地址过期误报为整个账号被冻结。
- 检查期间按钮显示“正在检查”，重复点击共用同一检查任务。账号恢复后提示自动消失，已暂停的任务需手动继续，避免未经确认重新提交。

容量数据在账号异常时标为上次成功读取的值，不能作为当前可用空间的保证。

## 分享保存与重试

添加资源、移动文件、添加影视目录、设置 RSS 和 TelDrive 时，单击文件夹选中它，双击或点右侧箭头进入下一级。也可以用 ↑ / ↓ 选中、Enter 进入、Backspace 返回上级。检查底部的完整路径后，点击「选择此文件夹」或「移动到这里」确认。取消或按 Esc 保留原选择。资源库的搜索框会查找当前目录所有分页中的子文件夹。

分享转存直接保存到你选择的目录，不以 `Pack From Shared` 作为中转目录。程序核对上游返回的目标位置、任务结果映射与文件清单；位置不符时显示原因并暂停处理。

如果任务显示失败或需要处理，点击“重试”会继续原任务并显示核对进度。云端已保存但响应丢失时，会重新检查原目标目录，不盲目重复转存。无法唯一匹配的结果可在任务详情中关联；旧版本落到其他目录的结果需先核对归属，再修正到原目标位置。

在「传输任务」按账号、状态或关键词筛选，再点 **重试筛选结果**。确认后会继续当前账号在所有匹配页中的失败、部分完成、需要处理及暂停任务。原任务 ID、下载缓存、上传会话和已完成进度均保留；已完成、已取消、正在执行及其他账号的任务不会重新执行。重复检查只安排一次，账号异常等暂不能继续的任务会说明跳过原因。加入队列并不代表故障已解决，后续进度和失败原因会继续显示在任务列表中。

在可编辑的资源库选择窗口中，可以直接新建文件夹、重命名或移到回收站。这些操作确认后立即生效，取消选目录不会撤销。新建后自动进入新目录，删除当前目录后返回上级。添加资源时，点击「开始保存」才会创建传输任务。

## RSS 自动收藏

在侧栏 **RSS 订阅** 中新建规则，填写 RSS / Atom 地址、选择保存目录和检查间隔。每条订阅只对应一个目录，默认每 30 分钟检查一次，新增资源会自动加入当前 PikPak 账号的传输任务。

首次检查默认只记录现有条目、从后续更新开始保存；勾选「同时保存订阅中现有的资源」可将订阅当前列出的资源一起加入队列。已保存的资源即使移动或重命名，也不会被再次下载。暂停订阅不影响已有传输任务，删除订阅不删除资源。

支持 Animes Garden 等订阅中的磁链、PikPak 分享链接及公开可下载附件；普通文章页面会跳过并说明原因。查看逐条保存状态、重试失败任务及更多细节，请参阅 [RSS 使用说明](docs/RSS.md)。

## TelDrive 文件夹同步

进入侧栏 **TelDrive 同步**，填写站点地址和 access_token，浏览选择来源目录与保存位置。默认仅手动，也可开启定时同步。程序自动下载并管理独立的 aria2，先把文件下载到程序目录下的缓存，再上传至 PikPak。支持断线续传、暂停和重启续跑；保存成功后自动清理，失败时保留缓存供重试。无需安装系统 aria2 或配置外部 RPC。

配置、流量消耗与恢复规则见 [TelDrive 使用说明](docs/TELDRIVE.md)。

同步后可以自由移动、重命名文件，重复扫描不会再上传同一资源。PikPak 副本缺失时，从保存的 TelDrive 来源恢复到资源库中的最新路径；可独立选择跟随同步、每次检查自动补回或仅手动恢复。

恢复混合来源时，程序自动拆为「云端转存」与「TelDrive 下载上传」两路任务，同时推进、各路最多执行一个任务。TelDrive 大文件下载上传不会占住磁链和分享链接的恢复队列；磁链可能仍需等待 PikPak 完成云端下载，并非保证瞬间恢复。传输任务中的小标签可区分来源，两路可分别暂停、取消或重试，重启后继续保留各自进度与上传会话。

TelDrive 下载上传会优先继续已有完整缓存和上传凭据的任务，先核对云端结果并释放缓存，再开始新的文件下载。磁盘空间暂时不足时显示「等待磁盘空间」，自动定期检查并在空间足够后续跑；等待期间不反复请求上游，也不会删除其他任务的可续传缓存。你仍可暂停或取消任务。磁盘长期不足时需清理无关文件或扩容。

资源已有恢复任务时，恢复中心会显示原任务状态与失败原因，可直接继续或重试，沿用下载缓存和上传会话。部分完成的任务只保留未完成资源的占用，已经恢复的文件以后再次缺失时仍可重新恢复。

## 程序更新

进入 **设置 → 程序更新 → 检查更新**。也可开启每日检查。发现新版本后查看发布说明，点击「安装更新」，再确认安装与重启。**检查更新不会自动安装。**

更新服务独立于主服务运行：下载正式 Release → 校验 SHA-256、包内路径与 ELF 架构 → 停止主服务 → 备份程序和数据库 / 密钥 → 原子替换程序 → 以普通服务用户启动 → 核对版本、进程、更新标记和数据库健康状态。检查失败时恢复旧程序与更新前数据。中断或服务器重启后，会读取更新记录并恢复原版本。

浏览器会自动重连，也可以刷新查看状态。更新备份不会自动删除。专用 aria2 和下载缓存不随程序升级替换。

从 **0.3.1 或更早版本** 升级时，首次需在新安装包目录执行 `sudo bash deploy/prepare-runtime.sh`，为原 systemd 服务开放程序下的两个专用可写目录；新版安装脚本和更新脚本会自动执行。然后按正常流程更新。数据库目录与凭据不变。

```bash
sudo journalctl -u pikpak-vault-update -n 60 --no-pager
sudo cat /var/lib/pikpak-vault-updater/status.json
# 将版本号替换为实际新版本
sudo bash deploy/update.sh v0.3.23
```

更新源默认是本仓库的公开 Releases，可在 root 管理的环境配置中设置 `VAULT_UPDATE_REPOSITORY=owner/repository`。Windows 和 Docker 支持检查与下载链接；网页自动安装仅用于上述 systemd 安装方式。Docker 更新请重新构建镜像并保留数据卷。

## 完整备份与迁移

**导出：** 设置 → 数据备份 → 下载完整备份。ZIP 包含 `vault.db` 与 `master.key`，覆盖所有账号认证信息、分享提取码、目录、来源清单、各账号映射、收藏、播放记录、管理员密码、设置、任务与操作日志，也包含 TelDrive 监控、认证信息及尚未过期的上传会话。

**导入现有实例：** 设置 → 数据备份 → 导入完整备份 → 校验预览 → 输入当前管理员密码 → 确认替换。程序在本地保留 `before-import-*.zip`，事务失败时当前数据不变。

**初始化导入：** 首次访问选择「从完整备份导入」，输入新实例的初始化代码，再选择备份文件。

导入后，使用**备份中的管理员密码**重新登录。所有浏览器会话失效；未完成任务暂停。核对账号与云端保存位置后，恢复后台检查，并在传输任务页选择需要继续的任务。认证信息会使用目标实例的密钥重新加密。

> 完整备份同时包含加密数据和解密密钥，持有它的人可读取账号认证信息。请私密保存，不要上传至公开仓库。来源 JSON 只供查阅，不包含账号认证或分享提取码，不能替代完整备份。

网页导入上限 512 MiB，数据库解压上限 2 GiB。超过网页上传限制时可用命令行恢复，数据库仍执行相同校验：

```bash
sudo -u pikpak-vault /opt/pikpakvalue/vault backup \
  --data /var/lib/pikpak-vault \
  --archive /var/lib/pikpak-vault/manual-backup.zip

# 只允许恢复到空目录，先停服务并保留原目录
sudo systemctl stop pikpak-vault
sudo mv /var/lib/pikpak-vault /var/lib/pikpak-vault.previous
sudo /opt/pikpakvalue/vault restore \
  --archive /安全位置/pikpak-vault-backup.zip \
  --data /var/lib/pikpak-vault
sudo chown -R pikpak-vault:pikpak-vault /var/lib/pikpak-vault
sudo systemctl start pikpak-vault
```

## 使用与开发

- [详细使用说明](docs/USAGE.md)：资源来源、恢复规则、媒体代理、路径修正与故障排查。
- [接口与状态模型](docs/API.md)：会话、CSRF、任务、导入和更新接口。
- [验证记录与边界](docs/VALIDATION.md)：自动化验证及待实测项目。
- [第三方说明](THIRD_PARTY.md)：公开接口参考与依赖。

```bash
npm ci --prefix web
npm run build --prefix web
go test ./...
go run ./cmd/vault serve --data ./data --listen 127.0.0.1:5675

# Linux 双架构发布包
bash scripts/build.sh 0.3.23
```

前端 React 19 + TypeScript + Vite + Tailwind / Radix / Motion，后端 Go `net/http` + SQLite。前端产物嵌入可执行文件。开发热更新使用 `npm run dev --prefix web`。Docker 可执行 `docker compose up -d --build`。

本项目与 PikPak 官方无隶属关系。PikPak 非公开接口可能变化；验证码、容量不足、来源失效等会显示具体原因，恢复和切换账号均由用户决定。当前不包含本地文件上传、对外分享、在线解压或多用户。
