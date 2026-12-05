# hyw

Phigros 谱面预览与游玩 —— 导入 `.pez` 谱面包，让谱面自己跑一遍看效果，或者亲自上手打。

基于 Vite + TypeScript + Pixi.js，自带 RPE 谱面解析器、判定层和一个零依赖的成绩服务。
电脑（Windows / Linux）、手机（Android / iOS）、浏览器上都能玩；官方公共账号服务已经开好，
装上就能注册，三端登录同一个账号、成绩互通。

## 直接下载安装

| 平台 | 下载 | 说明 |
| --- | --- | --- |
| 网页版 | [http://domain:25565/](http://domain:25565/) | 浏览器打开就能玩，不用安装；账号和安装版共用同一个服务 |
| Windows | [最新的 `hyw-*-win-setup.exe`](https://github.com/CRkflhyw/hyw/releases/latest) | 安装程序：双击安装，可以自己选装到哪个文件夹；装完从桌面 / 开始菜单打开（约 120 MB） |
| Linux | [Releases 里的 `hyw-*-linux.AppImage`](https://github.com/CRkflhyw/hyw/releases) | 免安装：`chmod +x` 之后直接运行（约 122 MB） |
| Android | [Releases 里的 `hyw-*.apk`](https://github.com/CRkflhyw/hyw/releases) | 手机开「允许安装未知来源」直接装（约 6.7 MB） |
| iPhone | [Releases 里的 `hyw-*-unsigned.ipa`](https://github.com/CRkflhyw/hyw/releases) | **未签名**，用 Sideloadly / AltStore 配自己的 Apple ID 重签后安装（免费 Apple ID 签名 7 天有效）；装了 TrollStore 的设备可以直接装（约 3.4 MB） |

Release 的附件**不用登录 GitHub** 就能下载。两点要注意：

- **每个 Release 里的附件不一定四端都有**：只更新桌面端的版本用四段版本号（例如 `v3.0.1.1`），
  里面只有 exe 和 AppImage；手机端挑最近一个带 `.apk` / `-unsigned.ipa` 的版本就行。
- 所有包里都只有 `Celd` 一张谱面（第三方的 `Algebra.pez` 既没进仓库也没进包，CI 里还有一道硬检查守着）。
- 每个 Release 还会带一个 `hyw_web.txt`，里面就是网页版地址，点开就能复制。

每个版本改了什么记在 [CHANGELOG.md](CHANGELOG.md)，Release 页面上的说明就是从这里取的
（见下面的「[更新日志](#更新日志)」）。想自己重新打，见「打包与发布」。

## 功能

**打歌**

- 界面照原版摆：左上角分数 + 实时评级 + 准确率，正上方连击，命中时中间跳出判定文字，
  左下角歌名、右下角难度，右上角一个暂停键。没有进度条和底部控件，打歌时画面是干净的
  （跳时间用键盘 <kbd>←</kbd> <kbd>→</kbd>）。
- **结算页**：游玩模式打完一首给分数、评级、准确率、各判定数量和最大连击，
  并记下本机最好成绩（谱面库里也显示「最好 xxx · S」）。
- **谱面库与详情页**：拖进来（或选文件）的 `.pez` 会**保存**下来并进谱面库；点一张谱面先出详情页 ——
  曲绘、曲名、难度、谱师、作曲、音符数、时长、BPM、本机最好成绩，下面才是「开始」。
  曲绘直接从 `.pez` 里取；音频等按「开始」时才解码。
- **演示模式**（设置里的开关）：只按谱面播放、不判定、不结算，用来检查谱面写出来的观感。
- 支持 RPE 扩展事件：判定线换成图片、染色、拉伸缩放，以及在判定线上显示文字；
  按谱面数据还原音符可见性（上隐 / 全隐）与假音符。
- 手机端锁横屏（谱面画布是 1350×900 的横屏比例）；用手机浏览器打开时竖屏会提示转屏，可以点掉。

**设置**（主菜单和暂停浮层都能进）

- 判定偏移：± 微调 / 直接填 / 归零，单位毫秒。
- 延迟校准：跟着 120 BPM 的「滴」声**点四下**，算出你实际按下去比节拍晚多少，直接补进偏移。
- 演示模式开关、账号入口、服务器地址；桌面版还多一块**窗口分辨率**
  （1280×720 / 1600×900 / 1920×1080 三档 + 全屏，选一次就记住）。

**账号与云同步**

- 注册 / 登录后成绩存在自己搭的服务器上，**电脑、手机、网页填同一台服务器即互通**。
- 不登录也能玩，成绩只存本机；服务器连不上时只有同步会失败，本地成绩不受影响。

**制谱 / 排查**

- 主菜单里的「新手教程」讲清四种音符、判定与计分；里面的数字直接从 `src/game/judgment.ts` 取，
  改参数教程会跟着变。
- 支持拖拽导入 `.pez`，也可以把谱面放进项目的 `charts/` 目录常驻谱面库。
- 控制台里有一组调试接口（见「渲染约定」一节）。

## 环境要求

Node.js **24+**（成绩服务用了 Node 自带的 `node:sqlite`；Vite 8 本身只需要 `^20.19.0 || >=22.12.0`）。
整个项目仍然零第三方运行时依赖，数据库也是 Node 内置的。

## 快速开始

```bash
npm install
npm run dev
```

然后打开终端里给出的地址。

### 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 类型检查通过后打包到 `dist/` |
| `npm run build:web` | 构建可以公开的网页版（构建期间把第三方谱面挪走），产物在 `dist/` |
| `npm run preview` | 预览打包产物 |
| `npm run check` | 只做类型检查（`tsc --noEmit`） |
| `npm run check:judgment` | 判定层自检（合成一份 BPM 60 的谱面，断言各评级边界与计分公式） |
| `npm run check:text` | 文字事件自检（显示时长、清除、打字机） |
| `npm run check:server` | 成绩服务自检（注册 / 登录 / 上传比较 / 跨账号隔离 / 鉴权 / CORS） |
| `npm run check:gateway` | 端口分流器自检（HTTP / Minecraft 两种流量、拆包） |
| `npm run check:mobile` | 手机端补丁自检（横屏 + 明文 HTTP，注入与幂等） |
| `npm run server` | 单独起成绩服务（开发服务器会顺手起一个，一般不用手动跑） |
| `npm run public` | 起「成绩服务 + 端口分流器」，官方公网入口用的就是它（开机计划任务也是跑这个） |
| `npm run exe` | 打 Windows 安装程序（产物在 `dist-exe/`） |
| `npm run linux` | 打 Linux AppImage（只能在 Linux 上打） |
| `npm run mobile:sync` | 构建网页 + 同步到 Capacitor 原生工程 |
| `npm run notes -- --tag v3.0.2` | 在终端预览某个版本的 Release 说明 |

## 操作

- `空格`：开始 / 暂停
- **整个键盘的字母**都能当点按用（判定不看位置，所以哪个字母都行；滑动音符按一下也算），
  `D` `F` `J` `K` 只是其中四个。
- <kbd>R</kbd> 不再是从头重来（一整套字母都在点按时，误触一下就把整首重开太致命），
  重来走暂停菜单里的「重来」。
- `Esc`：暂停 / 继续（**不会**直接退出；回主菜单要点暂停菜单里的「返回主菜单」）
- <kbd>←</kbd> <kbd>→</kbd>：暂停时前后跳 5 秒（打歌界面上没有进度条，检查谱面用这个）
- 鼠标 / 手指：打歌画面上点按；界面上的按钮不会被当成音符输入

## 设置

| 项 | 说明 |
| --- | --- |
| 判定偏移 | 音符总是晚到就调正、早到就调负，单位毫秒；按 ± 一次动 5ms，也可以直接填 |
| 延迟校准 | 跟着「滴」声**点四下**，测出你实际按下去比节拍晚多少，点「应用这次结果」补进偏移 |
| 演示模式 | 进谱面只播放、不判定、不结算 |
| 账号与云同步 | 登录 / 注册、同步按钮、清空本机成绩 |
| 谱面库 | 写着导入的谱面存在哪；桌面版有个「打开谱面文件夹」 |
| 窗口分辨率 | 只在打包的桌面版里出现：三档尺寸 + 全屏，选一次就记住（画面区域，不含标题栏） |
| 服务器地址 | 留空连官方服务器（网页版用当前站点的 `/api`）；自建服务器时填自己的地址 |

偏移和服务器地址存在浏览器里（`localStorage`）。偏移和具体设备的音频路径有关，
所以**每台设备各校准一次**更合理，不会跟着账号走。

## 账号与云同步

**装上就能注册，不用自己配服务器。** 打包出来的桌面版（exe / AppImage）和手机版（APK / IPA）
默认连官方公共服务器 `http://domain:25565/api`；官方网页版是
<http://domain:25565/>，页面和接口同一个源（开发和预览服务器则用站点的 `/api`）。
同一个账号登录三端，成绩跟着走。
「设置 → 服务器地址」里可以改，手填的优先；换账号、换服务器都不影响本机已有的成绩。

**账号现在用邮箱注册和登录**（不区分大小写），不用再记用户名。老账号仍然可以用原来的用户名登录，
登录后在「设置 → 账号」里绑定邮箱，之后就能用邮箱登录，成绩不变；旧版 App 也可以把邮箱填进
「用户名」输入框来注册 / 登录。注册时不发验证邮件，邮箱只是当作不会重名的登录名。

**忘记密码**：账号页有「忘记密码」，填注册邮箱会收到 6 位验证码（15 分钟内有效），验证通过后设置新密码；
重置成功后所有旧登录态立即失效，需要重新登录。发信服务需要配置 SMTP，见下面「发信配置」。

官方服务就是仓库里自带的那个零依赖服务（`server/index.mjs`，只用 Node 标准库，数据存在 SQLite 里），
托管在开发机上，通过 frp 的 25565 隧道出公网：

```
玩家 ──HTTP──> domain:25565 ──frp──> 本机 25567（server/gateway.mjs）
                                               ├─ HTTP  → 127.0.0.1:8090（成绩服务）
                                               └─ 其他  → 127.0.0.1:25565（Minecraft）
```

那台 frp 服务端只放行 25565 一个端口，所以加了协议分流器，让账号接口和 Minecraft 共用这个端口。
`npm run public` 会把「成绩服务 + 分流器」一起起来。Windows 上两个计划任务都是开机的
ONSTART 任务（SYSTEM 身份）：`hyw-public-server` 跑仓库里的 `server/run-public.cmd`
（进程挂了 5 秒后重来，日志在 `server/public.log`），`hyw-frp-tunnel` 跑 frp 目录下的
`run-frpc.cmd`。不想让它们常驻的话：

```powershell
Stop-ScheduledTask -TaskName hyw-public-server, hyw-frp-tunnel
Unregister-ScheduledTask -TaskName hyw-public-server, hyw-frp-tunnel -Confirm:$false
```

几个要点：

- **入口地址在构建时注入**：客户端默认地址在 `src/ui/settings.ts`；换服务器时，构建时设
  `VITE_HYW_API=http://你的地址/api`（见 `src/ui/settings.ts`），或者让玩家在设置里手填。
  公网入口用固定地址 + 非标准端口，域名是否能过备案/Host 校验要看实际线路。
- **服务只有 HTTP、没有 HTTPS**：密码会在隧道里明文传输，**别用你常用的密码**。
  自己公网部署的话建议套一层 HTTPS 反代；官方入口暂时只能这样（frp 服务端没开 vhost、也没有证书）。
- **可用性取决于托管的这台电脑**：关机、断网、frp 掉线时注册 / 登录会失败，但本地成绩照常记录，
  恢复后同步即可。服务端数据在 `server/data.db`（SQLite，已 gitignore）；备份时先停服务再拷
  `data.db`（WAL 模式下运行中直接拷可能漏掉最近几次写入）。旧版 `data.json` 首次启动会自动导入，
  文件会原样留着当备份。
- **限速**：登录按「IP + 账号」10 分钟 30 次，注册按 IP 10 分钟 60 次；找回密码按邮箱 10 分钟 3 次、
  重置验证码 10 分钟 10 次。躲在隧道后面时所有玩家共用一个 IP，所以注册上限给得比较宽，
  登录按账号分开、互不挤占。
- **自建服务器**：`npm run server` 起一个（默认 `http://0.0.0.0:8090`，数据写 `server/data.db`；
  也可以用 `HYW_PORT` / `HYW_DB` 环境变量），然后在每台设备的设置里填同一个地址
  （填主机就行，`/api` 会自动补上），例如 `http://192.168.1.15:8090`。局域网直接用内网地址，
  异地要么走 VPN（见「从别的设备打开」），要么放公网并自己加 HTTPS。
- 成绩按「分数 → 准确率 → 最大连击」比大小：同步时先把云端更好的拉下来，再把本机更好的推上去。
  邮箱当作登录名（不区分大小写），密码至少 6 位；忘记密码走邮箱验证码。
- 登录状态（token）只存在本机；服务器连不上时同步会失败并提示，**本机成绩不受影响**。
- 目前只有「账号 + 成绩」这一层：没有排行榜、玩家等级、头像，账号之间互相看不见对方的成绩。

**不用 frp 的公网部署**：把网页 + 账号服务整体放到公网服务器（Docker 或 systemd），
玩家直接打开服务器地址；步骤见 [`deploy/README.md`](deploy/README.md)。网页和 API 同源，
桌面 / 手机端把「设置 → 服务器地址」改成新域名即可。

### 发信配置（密码找回）

找回密码需要服务器能发邮件。复制 `server/mail.example.json` 为 `server/mail.json`，填上 SMTP 信息
（`server/mail.json` 已 gitignore，不会进仓库和安装包）：

```json
{
  "host": "smtp.qq.com",
  "port": 465,
  "secure": true,
  "user": "your@qq.com",
  "pass": "邮箱授权码，不是登录密码",
  "from": "your@qq.com"
}
```

- QQ / 163 邮箱用「授权码」登录，端口 465、`secure: true`；
- Gmail 等用端口 587、`secure: false`，会自动 STARTTLS；
- 也可以不写文件，改用环境变量 `HYW_SMTP_HOST` / `HYW_SMTP_PORT` / `HYW_SMTP_SECURE` /
  `HYW_SMTP_USER` / `HYW_SMTP_PASS` / `HYW_SMTP_FROM`；
- 本地调试可以设 `HYW_MAIL_DEV=1`，不发信，只把验证码打到日志；
- 没配置时「忘记密码」会明确提示「服务器还没配置发信」，不会假装发送成功。

改完配置要重启成绩服务（桌面版重开 App；公网服务重启 `hyw-public-server` 计划任务）。

## 导入谱面

三种方式，效果都是**存进谱面库**，之后点一下就能开：

1. 把 `.pez` 拖到任意页面（松手即保存）。
2. 「导入谱面」页点「选择文件」。
3. 直接把 `.pez` 放进项目根目录的 `charts/`，刷新页面 —— 这种算仓库自带的，不进「已导入」列表。

存到哪儿：

- **桌面版**（exe / AppImage）：app 数据目录下的 `charts` 文件夹，是真的文件夹 ——
  设置 →「谱面库」里有「打开谱面文件夹」，往里拖、往外拷都行。
- **网页版 / 手机版**：浏览器的数据库（刷新、关掉再开都还在；换浏览器或清站点数据会丢）。

导入的谱面在库里带一个「已导入」标记，详情页最下面有「删除这张」（只删本地的谱面，云端成绩不受影响）。
第 3 种方式走的还是构建期的 `import.meta.glob`（见 `src/ui/chartLibrary.ts`），不需要维护清单文件。

**点谱面会先打开详情页**（曲绘 + 信息 + 开始），曲绘是从 `.pez` 里现取的，音频等到按「开始」时才解码。

`.pez` 本质是个 ZIP 包，内含一份 RPE 谱面 JSON、音频、曲绘和 `info.txt` 元数据。

## 项目结构

```
src/
  chart/     RPE 谱面解析：.pez 解包、事件解析、缓动函数
  game/      输入跟踪、判定规则、一次游玩的状态机、延迟校准、本机成绩
  net/       账号与云成绩的接口客户端
  render/    Pixi.js 谱面渲染
  audio/     基于 Web Audio 的歌曲时钟
  ui/        谱面库、设置、账号与界面切换
server/      账号 / 云成绩服务（零依赖，SQLite 数据存 server/data.db）+ 网页版静态托管；
             公网入口：gateway.mjs（25565 端口分流）、public.mjs（服务 + 分流器）
electron/    Electron 主进程、preload 桥、桌面版图标
tools/       自检脚本（判定 / 文字 / 成绩服务 / 分流器 / 手机补丁）、打包与注入脚本
```

判定参数全部集中在 `src/game/judgment.ts`，每一条都注明了假设，想调手感改这一个文件就可以。
改完记得跑 `npm run check:judgment`。

`tools/` 里除了几个自检脚本，还有几支「构建期注入」的：

- `build-exe.mjs`：打桌面包，构建期间把第三方谱面临时挪出 `charts/`
- `build-web.mjs`：构建公开网页版（同样先把第三方谱面挪走，构建完还会核对 `dist` 里只有 Celd）
- `make-icon.mjs`：生成 `electron/icon.png`（AppImage 必须有图标）
- `patch-android-signing.mjs`：给生成的 Android 工程注入签名配置与版本号
- `patch-mobile-orientation.mjs`：给生成的 Android / iOS 工程锁横屏 + 放行明文 HTTP
- `release-notes.mjs`：从 `CHANGELOG.md` 生成 Release 说明

## 渲染约定（和 RPE 对齐的几处）

- **叠放顺序只看 `zOrder`**：所有判定线在同一个容器里按 `zOrder` 从小到大画，音符和文字画在线之上。
  `isCover` 不参与分层——它只是「这条线是遮罩」的标记，实测谱面里它一律是 1（编辑器默认值），
  拿它当「画在最上面」会让铺满屏幕的幕布线把字幕和音符全盖住。
- **`scaleX` 是长度倍数、`scaleY` 是厚度倍数**。拿默认线当「全屏黑幕 / 白闪」用时有两种写法：
  两个轴都写大（谱面 0 号线是 `scaleX=100` + `scaleY=200`），或者只写大纵向——272 号白幕是
  `scaleX=1` + `scaleY=300`（`line.png` 本身有约 3 屏长，长度不放大也够横着盖满）。两种写法都是
  整屏幕布。渲染时两条轴分别限制在「3 屏」以内，只是防止包围盒变成天文数字的安全网；按轴限制
  而不是等比，铺满屏幕的细长条才不会被压成一根细棍。
- **判定线的透明度只管线和线上的文字**，不管音符。游戏里「判定线消失」是常用手法。
- **音符可见性**由三样东西决定：`visibleTime`（判定前多少秒内可见；负数 = 作者故意让它不出现）、
  音符自身的 `alpha`（0 = 隐藏）、以及 `isFake`（假音符：外观和真音符一样，到判定线就消失、不参与判定和计分）。
- **音符外观**照 PhiEdit 自带的音符贴图还原：尺寸 200×30 RPE 单位（拖曳 18），配色是饱和的
  青 `#0AC3FF` / 黄 `#F0ED69` / 粉 `#FE4365`（长按浅青 `#99E6FC`）。点按和拖曳是「白色外框 + 中间色带」，
  滑动多一个白色尖角；长按条的身体是**靠头端实、远端虚的透明度渐变**，不是一块均匀的半透明板。
- **判定线的长度和粗细**由 `src/chart/textures.ts` 的 `DEFAULT_LINE_UNITS` 决定（谱面包里没有
  `line.png`，用的是兜底值），贴图按「1 像素 = 1 个坐标单位」换算。
- 带文字事件的判定线**只画文字**，不画自己的贴图。

排查谱面时可以打开控制台用这几个调试接口：

```js
hyw.showAllNotes(true)        // 把故意隐藏的音符（visibleTime<0、alpha=0）也画出来
hyw.renderAt(70).noteSkips    // 当前帧音符没画出来的原因分类：alpha / resolved / notYetVisible / fake / past / culled
hyw.lineInfo(0)               // 第 0 条判定线当前的 scaleX/scaleY、alpha、屏幕尺寸、贴图名
hyw.info()                    // 当前谱面/播放状态；lastExitReason 记着上一次为什么离开游玩画面
hyw.desktop()                 // 桌面版的窗口尺寸状态（网页版里是 null）
```

## 从别的设备打开

| 场景 | 地址 / 做法 | 说明 |
| --- | --- | --- |
| 任何人 / 公网 | `http://domain:25565/` | 官方网页版，浏览器打开即玩；不用装 App、不用加 VPN，账号也直接能用 |
| 同一个 WiFi / 局域网（**推荐**） | `http://<本机IP>:8090/` | 内置成绩服务同时托管网页版，页面和接口同一个源。防火墙已放行 TCP 8090（只限同网段）；本机 IP 看启动日志里的「局域网网页版」那行（当前 `192.168.43.94`），换了网络就重新看一次 |
| 同一个 WiFi（开发用） | `http://<本机IP>/` | 只在 `npm run dev` 跑着的时候有；Vite 启动日志的 Network 行就是当前 IP。不要拿它给手机玩：开发服务器要发很多模块请求 |
| 异地设备（**推荐**） | `http://26.39.174.48:8090/` | 让对方装 **Radmin VPN** 并加入同一个网络。点对点直连，速度够传几 MB 的谱面包（端口 8090 或 dev 的 80 都行） |
| 临时给外网看一眼 | `ssh -R 80:127.0.0.1:4173 nokey@localhost.run` | 免装软件；但免费隧道实测只有 ~2 KB/s，打开界面可以，谱面文件传不动 |
| 固定域名 | 目前没有 | `crkfl.ry.com` 只在本机 hosts 里（公网 NXDOMAIN），frp 服务端也没开 `vhostHTTPPort`，先别指望域名；账号服务走的是 IP + 25565，见「账号与云同步」 |

**别的设备打不开时先看这几条：**

- 公网入口是 **IP + 非标准端口 25565**，有些校园网 / 公司网会封非标准端口。同一个 WiFi 用上面的
  局域网地址（8090），异地用 Radmin VPN，或者换一个不封端口的网络。
- 浏览器可能把裸 IP 自动升级成 `https://`（HTTPS-Only 模式），手动在地址前写 `http://` 再试。
- 局域网地址会随 DHCP 变（以前文档里的 `192.168.1.15` 早就不是这台机器了）；以服务启动日志或
  `npm run dev` 输出里的当前 IP 为准。

几个要点：

- **给别的设备玩用 8090 的网页版**（内置成绩服务托管的 `dist/`），不要用 `npm run dev`
  那个 80 端口：开发服务器一次要发上百个模块请求、还有几 MB 的预打包依赖，手机扛不住。
  `npm run preview`（4173）只是本地预览，没配局域网防火墙。
- 隧道：`cloudflared` 在这台机器上走不通（校园网代理会拦掉到 Cloudflare 边缘的 TLS 握手），
  所以用 SSH 反向隧道（`localhost.run`），它给的域名每次启动都会变，别写死。
- ⚠️ 开发服务器**没有鉴权**，同网段的人可以读项目文件；8090 的网页版只有 `dist/` 里的东西，相对安全。
- ⚠️ 对外分享前用 `npm run build:web` 构建（构建期间会把第三方谱面挪走，服务端也会拒绝下发
  `Algebra`）；直接 `npm run build` 会把本地测试用的第三方谱面打进公开网页。

## 打包与发布

桌面版用 **Electron**，手机版用 **Capacitor**，全都在 **GitHub Actions** 上构建
（Windows 上做不了 IPA，苹果的工具链只在 macOS）。

### 本地打包

```bash
npm run exe        # Windows：dist-exe/hyw-win-setup.exe（安装程序，约 120 MB）
npm run linux      # Linux：dist-exe/hyw-<版本>-linux.AppImage（只能在 Linux 上打）

npm run mobile:sync                                # 构建网页 + 同步到原生工程
npx cap add android                                # 第一次要先生成原生工程
node tools/patch-mobile-orientation.mjs android     # 锁横屏 + 放行明文 HTTP（和 CI 一样，生成后注入）
cd android && ./gradlew assembleDebug               # 产物在 app/build/outputs/apk/debug/
```

iOS 同理：`npx cap add ios` 之后跑 `node tools/patch-mobile-orientation.mjs ios`。
`android/` 和 `ios/` 是 `cap add` 生成的，没进仓库（CI 每次自己生成）。

桌面版有两个坑已经处理掉了：① 页面用自定义协议 `app://` 加载，因为 `file://` 下 Chromium 会因 CORS
拒绝加载 ES module（白屏）；② 打包脚本在构建**期间**把 `charts/Algebra.pez` 临时挪走，保证包里只有 `Celd`。

想快速试跑（不打包，直接开窗口）：`npx electron .`；`HYW_SMOKE=1` 会在启动后把页面状态打印出来再退出，
用来在没有界面的环境里验证包能不能跑（CI 里就是这么验的，Linux 那条还会用 xvfb 跑一遍）；
再加 `HYW_SMOKE_SIZE=1600x900` 会顺手把窗口改到那个尺寸，用来验桌面端的窗口桥。

### CI 里有哪些任务

推 `v*` 标签或手动触发「打包 App」会跑五个任务：`gate`（判断这次出哪些包）+ Android + iOS +
Windows + Linux。跑完在那次 run 的页面底部 **Artifacts** 里能下载（要登录），
推标签时也会自动挂到 Releases（不用登录）。

- `hyw-android-apk` → `app-debug.apk`，debug 签名
- `hyw-ios-ipa` → **未签名**的 ipa，用 AltStore / Sideloadly 重签后安装；不能直接拖进 Finder
- `hyw-windows-setup` → 安装程序（双击安装成文件夹）
- `hyw-linux-appimage` → AppImage

两个桌面任务里有一道硬检查：把打进包的 `.pez` 列进 GitHub 注解，发现 `Algebra` 就报错退出 ——
这条注解**不用登录**就能看，是「包里只有 Celd」的核对入口。

### 版本号与 Release

**推 `v*` 标签会自动发 Release**，附件名是 `hyw-<标签>-win-setup.exe`、`-linux.AppImage`、`.apk`、
`-unsigned.ipa`。`workflow_dispatch` 手动触发的构建没有 tag，只在 Artifacts 里。

- **三段版本号（`v3.0.2`）= 四端都出**。
- **四段版本号（`v3.0.1.1`）= 只出桌面端**（exe + AppImage）：`gate` 任务会认出它，
  让 Android / iOS 直接跳过，Release 正文里也只写这两种。

**Release 的说明是自动填的**：每个任务都会调 `tools/release-notes.mjs`，它从 `CHANGELOG.md`
取当前标签那一节，拼成「这个版本装哪个 + 这一版改了什么」。所以想改某个版本的介绍，改
`CHANGELOG.md`（标题保持 `## vX.Y.Z — 日期` 的格式）再重推标签，别直接去 Release 页面上写 ——
重复推同一个标签时会顺便把已存在的 Release 的说明也更新掉（附件同样覆盖）。

### 签名

**Android** 分两种：

- 仓库配了 4 个 Secrets（`ANDROID_KEYSTORE_BASE64`、`ANDROID_STORE_PASSWORD`、
  `ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`）→ 打 **release 签名版**，签名固定，
  装过一次之后新版本可以直接覆盖安装
- 没配 → 退回 debug 版：能装，但 CI 每次都在新容器里生成调试密钥，
  **每次的签名都不一样**，覆盖安装要先卸载

签名配置没有直接写在 `android/app/build.gradle` 里（那个目录是 CI 现生成的），
而是由 `tools/patch-android-signing.mjs` 在 `cap add android` 之后注入，参数全部从环境变量读；
同一个脚本还把 `versionCode` 绑到 CI 的 run number 上，保证版本号每次都往上加。

**iOS** 的签名必须用自己的 Apple 账号（证书要联网向苹果申请、还要绑定设备），CI 里替不了。
两条路：用 Sideloadly / AltStore 配自己的 Apple ID 重签（免费，7 天有效），
或者买付费开发者账号后在 CI 里全自动签名。

打包出来的 App 默认连官方公共服务器（见「[账号与云同步](#账号与云同步)」），装上就能注册；
想用自己的服务器就在设置里改地址。不联网也能玩，只是成绩存在本机。

## 已知情况

- **iPhone 的包依赖 GitHub 的 macOS 运行器**。它偶尔会排不上号（注解里写
  `The job was not acquired by Runner of type hosted`），那一版就会缺 IPA —— 挑最近一个带
  `-unsigned.ipa` 的版本下，或者等下一次构建。别的平台不受影响。
- **Android 目前的 APK 是 debug 签名**：每次 CI 的调试密钥都不一样，覆盖安装前要先卸载旧版。
  配上那 4 个 Secrets 之后会自动变成固定签名的 release 版。
- **官方账号服务依赖这台开发机和 frp 隧道**：机器关机 / 断网 / 隧道掉线时注册、登录不了，
  本地成绩不受影响，恢复后同步即可；官方入口只有明文 HTTP，别用常用密码。
- **网页版没有域名**：备案原因只能用 IP + 25565，搜索引擎搜不到；直接打开链接或者发给朋友就行。
- **账号系统只有账号 + 成绩**：没有排行榜、玩家等级、头像，也看不到别人的成绩。
- **成绩是「信客户端」的**：服务端只做格式校验和比大小，适合自己和朋友玩，不适合公开排名。

## 更新日志

**版本号跟着打包产物走**：网页部分（`npm run dev` / `npm run preview`）永远是仓库里最新的一份，
不单独发版本；只有打出来的包才对应一个版本号。每个版本改了什么记在 [CHANGELOG.md](CHANGELOG.md)，
Release 页面上的说明就是从这里取的。

| 版本 | 日期 | 这一版做了什么 |
| --- | --- | --- |
| [v3.0.4](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.4) | 2026-12-03 | 所有玩家共用官方账号服务器（三端默认同一个号）、手机端放行明文 HTTP、登录限速按账号 |
| [v3.0.3](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.3) | 2026-12-02 | 修注册失败（成绩服务自动启动）、Windows 图标、导入谱面保存、谱面详情页 |
| [v3.0.READ](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.READ) | 2026-12-01 | 只是文档：README 按现在的样子整体重写 |
| [v3.0.2](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.2) | 2026-12-01 | 手机端锁横屏；桌面版设置里能改窗口分辨率 |
| [v3.0.1.1](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.1.1) | 2026-11-30 | 只更新桌面端：修演示模式与「继续游玩」不一致、Esc 不再误退；新增 Linux 版 |
| [v3.0.1](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.1) | 2026-11-30 | 例行打版 |
| [v3.0.0.1](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.0.1) | 2026-11-29 | 只更新 Windows 版：整个键盘的字母都能当点按用 |
| [v3.0.0](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.0) | 2026-11-29 | 打歌界面照原版重做、新增设置页与结算页、账号与三端云同步 |
| [v0.2.4](https://github.com/CRkflhyw/hyw/releases/tag/v0.2.4) | 2026-11-29 | 新增 Windows 单文件 exe；未签名的 ipa 放进仓库 |

更早的（v0.2.3 及以前、以及还没打版本号的网页阶段）都在 [CHANGELOG.md](CHANGELOG.md) 里。

## 许可证

源代码以 **MIT** 许可证授权，见 [LICENSE](LICENSE)。

`charts/` 目录下的全部资产（音频、插画、谱面数据及元数据）**不在 MIT 授权范围内**，
版权归作者所有、保留一切权利，详见 [NOTICE](NOTICE)。

构建产物中打包了以下依赖，其许可证要求保留版权声明，同样列在 [NOTICE](NOTICE) 中：
pixi.js（MIT）、fflate（MIT）。

本项目为爱好者作品，与 Phigros 及其开发方 Pigeon Games 无任何关联。
