# hyw

Phigros 谱面预览与游玩：导入 `.pez` 谱面包，让谱面自己跑一遍看效果，或者亲自上手打。

基于 Vite + TypeScript + Pixi.js，自带 RPE 谱面解析器、判定层和一个零依赖的账号 / 云成绩服务。
电脑（Windows / Linux）、手机（Android / iOS）和浏览器都能玩；官方账号服务已经开好，装上就能注册，
三端登录同一个账号、成绩互通。

## 目录

- [功能](#功能)
- [下载与安装](#下载与安装)
- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [操作](#操作)
- [设置](#设置)
- [账号、云成绩与找回密码](#账号云成绩与找回密码)
- [导入谱面](#导入谱面)
- [渲染约定](#渲染约定)
- [调试接口](#调试接口)
- [构建与发布](#构建与发布)
- [项目结构](#项目结构)
- [常见问题](#常见问题)
- [许可证](#许可证)

## 功能

**打歌**

- 界面照原版摆：左上角分数 + 实时评级 + 准确率，正上方连击，命中时中间跳出判定文字，
  左下角歌名、右下角难度，右上角暂停键。打歌时没有进度条和底部控件
  （检查谱面时用键盘 <kbd>←</kbd> <kbd>→</kbd> 跳时间）。
- **长条判定**：头部按下定 Perfect / Good 并挂起，尾巴走完才结算分数和连击；
  末尾 0.4 秒内提前松手也算通过，中途有 0.12 秒松手宽限，超过就断成 Miss；
  断开或漏掉的长条会压暗继续走到尾巴，不会在判定线处整根消失。
- **触屏垂直判定**：触屏（手机 App / 网页触屏）按 Phigros 的垂直判定带算 —— 把触点换算到判定线局部坐标，
  沿判定线方向离音符位置在 ±150（RPE 单位，约 3/4 个音符宽）以内才算点中，垂直于判定线方向不限；
  判定带会跟着判定线移动 / 旋转。Tap / Hold / Flick 要落在带里，Drag 和长按持续期间也要有手指在带里；
  鼠标和键盘没有落点，仍然是全屏判定（点 / 按哪里都算，只看时机）。
- **Drag / Flick**：Drag（黄键）在判定线处只要判定带上有手指或按键按着就自动 Perfect，命中后会走到判定线
  再消失。Flick（红键）按平台区分：电脑端安装版和 Drag 一样，到判定线时按住鼠标 / 任意字母键自动 Perfect；
  手机 App 端要在判定带里朝任意方向滑动；网页端两种都支持（滑动或像 Drag 一样在带里按住自动判定）。
  Drag 和 Flick 都没有 Good 档：只要在 ±`good` 判定窗口内判上就是 Perfect（金色），不会爆蓝。
- **手机端漏判修复**：输入时间用事件自带的 `timeStamp` 做延迟补偿（主线程掉帧不会把输入判晚）；
  触屏按下 / 移动 / 抬起都会采样，帧与帧之间的快速点按、掉帧跨过判定窗口时用轨迹补判 Drag，
  长按用采样把宽限内最近的按住时刻找回来；鼠标 / 键盘也记录按住时间段补判帧间点击；
  同一根手指停一下再划可以连续触发 Flick。
- **键盘和弦辅助**：键盘同时出现 3 个及以上同刻的 Tap / Hold 时，按一个键就会把同刻整组一起判定
  （解决部分键盘同时按 3 个以上按键漏报的问题）；指针 / 触屏输入不受影响，仍要逐个按。
- **打击特效**：按音符类型区分（点按双环星芒、拖曳小环、滑动交叉刀光、长按双环 + 持续脉冲、Miss 红叉），
  Perfect 金色、Good 浅蓝、Miss 红色。
- **结算页**：打完一首给分数、评级、准确率、各判定数量和最大连击；游玩模式记录本机最好成绩。
- **谱面库与详情页**：导入的 `.pez` 会保存下来并进谱面库；点一张谱面先出详情页，显示曲绘、
  曲名、难度、谱师、作曲、音符数、时长、BPM 和本机最好成绩，再点「开始」。
- **GitHub 按钮与自动更新**：首页主菜单有「GitHub」入口；桌面安装版启动后会自动检查 GitHub Releases，
  有新版本就在后台下载安装包，点「立即更新」安装（Windows 静默安装并退出，Linux 打开 .deb），
  设置里也有「自动更新」区块可以手动检查。
- **演示模式（Auto Play）**：自动演奏，连击位置直接显示连击数和 Perfect 判定，结束后出结算画面，
  但成绩不计入本机 / 云端纪录，用来检查谱面写出来的观感。
- 手机端锁横屏并开启全面屏（隐藏系统栏 / 状态栏，画布铺满整块屏幕）；手机 App 去掉了键盘输入等电脑端功能，
  只保留触屏操作；用手机浏览器打开网页版时竖屏会提示转屏，可以点掉。
- **手机端切后台自动暂停**：切到后台 / 最小化时自动暂停并清空残留触点，回来直接停在暂停界面；
  暂停菜单只有继续、重来、返回主菜单。

**谱面**

- 自研 RPE 解析器，支持 `.pez`（ZIP：RPE JSON + 音频 + 曲绘 + `info.txt`）。
- 判定线贴图、染色、横向/纵向拉伸、线上的文字、父级判定线、`zOrder` 叠放。
- 事件层（`eventLayers`）：位移 / 旋转 / 透明度 / 速度逐层相加。
- 音符可见性（`visibleTime`、音符 `alpha`）、假音符、Below 音符朝向、长按条渐变。
- 内置谱面只有 `多呀2.0`；第三方的 `Algebra.pez` 只用于本地测试，不进仓库、不进包。

**账号与云成绩**

- 邮箱注册 / 登录（不区分大小写），老账号仍可用用户名登录并绑定邮箱。
- 注册、绑定邮箱、删除账号都要先收 6 位邮箱验证码；验证码 15 分钟内有效、一次性使用。
- 忘记密码：邮箱收 6 位验证码，15 分钟内有效，重置成功后作废旧登录态。
- 云端只存每个账号每张谱面的最好成绩，同步时按「分数 → 准确率 → 最大连击」取更好的一份。
- 不登录也能玩，本地成绩不受服务器可用性影响。

**制谱 / 排查**

- 主菜单的「新手教程」重写为「读谱 → 四种音符 → 长按规则 → 操作 → 判定计分 → 界面 → 制谱提示」，
  判定窗口、长按宽限和评级表直接从 `src/game/judgment.ts` 生成；主页有「更新内容」卡片。
- 支持拖拽导入 `.pez`，也可以把谱面放进项目的 `charts/` 目录常驻谱面库。
- 控制台有一组调试接口，见[调试接口](#调试接口)。

## 下载与安装

| 平台 | 下载 | 说明 |
| --- | --- | --- |
| 网页版 | [https://crkflry.me/](https://crkflry.me/) | 浏览器打开就能玩，不用安装；账号和安装版共用同一个服务 |
| Windows | [最新的 `hyw-*-win-setup.exe`](https://github.com/CRkflhyw/hyw/releases/latest) | NSIS 安装程序：双击安装，可以选安装目录；装完从桌面 / 开始菜单打开（约 120 MB） |
| Linux | [Releases 里的 `hyw-*-linux.deb`](https://github.com/CRkflhyw/hyw/releases) | Debian / Ubuntu 安装包：`sudo apt install ./hyw-*-linux.deb`（或在文件管理器里双击用软件中心安装） |
| Android | [Releases 里的 `hyw-*.apk`](https://github.com/CRkflhyw/hyw/releases) | 手机开「允许安装未知来源」直接装。v3.1.5 起是固定 release 签名，以后可以直接覆盖安装（约 6.7 MB） |
| iPhone | [Releases 里的 `.ipa`](https://github.com/CRkflhyw/hyw/releases) | 有 `hyw-v*-*.ipa`（不带 `-unsigned`）时是**已签名** IPA，描述文件里登记的设备可直接安装；只有 `hyw-*-unsigned.ipa` 时是**未签名**包，需要 iLoader / Sideloadly / AltStore 配自己的 Apple ID 重签（免费 Apple ID 7 天有效，约 3.4 MB） |

Release 附件不用登录 GitHub 就能下载。注意：

- **不是每个 Release 都有四端附件**：四段版本号（例如 `v3.0.1.1`）表示只更新桌面端，
  里面只有 exe 和 .deb 安装包；手机端找最近一个带 `.apk` / `.ipa` 的版本。
- 所有包都只带 `多呀2.0` 一张谱面，CI 里有一道检查守着，第三方谱面不会混进去。
- 每个 Release 还带一个 `hyw_web.txt`，里面是网页版地址，点开就能复制。
- 版本改动记在 [CHANGELOG.md](CHANGELOG.md)，Release 说明由它自动生成。

## 环境要求

- **Node.js 24+**。账号服务用了 Node 自带的 `node:sqlite`；Vite 8 本身只需要
  `^20.19.0 || >=22.12.0`，但仓库默认按 24 开发和打包。
- 整个项目没有第三方运行时依赖：解析、渲染、账号服务、SMTP 客户端都只依赖 Pixi.js
  和 Node 标准库。
- 浏览器需要支持 WebGL / WebGPU（Pixi.js 的渲染后端）和 Web Audio；手机端建议横屏。

## 快速开始

```bash
npm install
npm run dev
```

打开终端给出的地址即可。网页版开发服务器会把 `/api` 代理到本机的成绩服务。

### 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 类型检查通过后打包到 `dist/` |
| `npm run build:web` | 构建可以公开的网页版：把 `charts/` 里除默认谱面外的 `.pez` 临时挪走，产物在 `dist/` |
| `npm run preview` | 预览打包产物 |
| `npm run check` | 只做类型检查（`tsc --noEmit`） |
| `npm run check:judgment` | 判定层自检（评级边界、长条尾部结算与末段宽容、计分公式、Auto Play、三端 Flick 判定） |
| `npm run check:chart` | 谱面解析自检（大角度旋转、旋转方向、多层相加、负 alpha、父线、时长） |
| `npm run check:text` | 文字事件自检（显示时长、清除、打字机） |
| `npm run check:server` | 账号服务自检（注册 / 登录 / 上传比较 / 跨账号隔离 / 鉴权 / CORS） |
| `npm run check:mail` | SMTP 客户端自检（不连真服务器，用假 SMTP 断言协议流程） |
| `npm run check:clock` | 歌曲时钟自检（偏移后暂停 / 继续 / seek 的时间位置） |
| `npm run check:mobile` | 手机端补丁自检（横屏 + 明文 HTTP，注入与幂等） |
| `npm run check:update` | 自动更新逻辑自检（版本比较、Release 链接解析、安装包命名） |
| `npm run server` | 单独起账号 / 云成绩服务（默认 8090） |
| `npm run exe` | 打 Windows 安装程序（产物在 `dist-exe/`） |
| `npm run linux` | 打 Linux `.deb` 安装包（只能在 Linux 上打） |
| `npm run mobile:sync` | 构建网页 + 同步到 Capacitor 原生工程 |
| `npm run notes -- --tag v3.1.7` | 在终端预览某个版本的 Release 说明 |

## 操作

下面的键盘操作只适用于桌面版和网页版；手机 App 不接收键盘输入，只保留触屏操作。

- <kbd>空格</kbd> / <kbd>Esc</kbd>：暂停 / 继续，不会直接退出；回主菜单点暂停菜单里的「返回主菜单」。
- **整个键盘的字母**都能当点按用（判定不看位置，哪个字母都行），
  `D` `F` `J` `K` 只是其中四个。
- <kbd>R</kbd> 只是普通点按键：不会暂停、不会从头重来、也不会刷新，重来走暂停菜单里的「重来」。
- <kbd>←</kbd> <kbd>→</kbd>：暂停时前后跳 5 秒。
- 鼠标左键 / 手指：在打歌画面上点按；按住不放可以按 Hold；鼠标右键 / 中键不算判定输入；
  界面按钮不会被当成音符输入。鼠标和键盘是全屏判定；触屏要落在音符沿判定线方向的判定带里
  （垂直判定，带会跟着判定线移动 / 旋转，垂直于判定线的方向不限）。
- Drag / Flick 规则：Drag（黄键）到判定线时判定带上有手指或按键按着就自动 Perfect（不会提前判掉）。
  Flick（红键）——电脑版和 Drag 一样按住自动 Perfect；手机 App 要在判定带里朝任意方向滑动（点一下不算）；
  网页版两种都行（滑动，或像 Drag 一样在判定带里按住）。
- 键盘三押及以上：同刻 3 个及以上 Tap / Hold 按任意一个键会整组判定（键盘和弦辅助）；
  同组多按的键会在 40ms 内被忽略，不会提前吃后面的音符。
- 手机端：触屏垂直判定；切后台自动暂停并回到暂停界面；
  暂停菜单只有「继续 / 重来 / 返回主菜单」，没有设置按钮。
- Hold 规则：头部按下定 Perfect / Good 并挂起，尾巴走完才结算连击和分数；末尾 `holdTail`（0.4 秒）
  内提前松手也算通过，中途松手有 `holdGrace`（0.12 秒）宽限，超过就断成 Miss。

## 设置

| 项 | 说明 |
| --- | --- |
| 判定偏移 | 音符总是晚到就调正、早到就调负，单位毫秒；按 ± 一次动 5ms，也可以直接填 |
| 延迟校准 | 跟着 120 BPM 的「滴」声点四下，测出实际按键比节拍晚多少，点「应用这次结果」补进偏移 |
| 演示模式（Auto Play） | 自动演奏并出结算，成绩不计入本机 / 云端纪录 |
| 账号与云同步 | 登录 / 注册、绑定邮箱、忘记密码、删除账号、同步、清空本机成绩 |
| 谱面库 | 显示导入谱面的保存位置；桌面版可以「打开谱面文件夹」 |
| 窗口分辨率 | 只在打包的桌面版里出现：档位按当前屏幕可用区域自适应（已扣除标题栏 / 边框），加全屏；最大化 / 全屏后切档也生效，选一次就记住 |
| 自动更新 | 只在打包的桌面版里出现：启动后自动检查 GitHub Releases 并后台下载新版本；Windows 点「立即更新」静默安装，Linux 打开 .deb 安装包；也可以手动点「检查更新」 |
| 服务器地址 | 留空连官方服务器（网页版用当前站点的 `/api`）；自建服务器时填自己的地址 |

偏移和服务器地址存在浏览器 `localStorage` 里。偏移和具体设备的音频路径有关，
**每台设备各校准一次**更合理，不会跟着账号走。

## 账号、云成绩与找回密码

### 官方服务器

打包出来的桌面版和手机版默认连官方服务器 `https://crkflry.me/api`（工作流固定注入，不需要额外 Secret）；
官方网页版 <https://crkflry.me/> 和接口同源。三端填同一个地址就能登录同一个账号。

同一个账号在三端登录后，成绩会在同步时合并：

- 每个账号每张谱面只保留最好的一份；
- 比较顺序是「分数 → 准确率 → 最大连击」，客户端和服务端用同一套规则；
- 同步时先把云端更好的拉下来，再把本机更好的推上去；
- 登录状态（token）只存在本机，服务器连不上时只有同步失败，本地成绩不受影响。

目前只有「账号 + 云成绩」这一层：没有排行榜、玩家等级、头像，账号之间互相看不到对方的成绩。

### 邮箱登录与老账号

- 注册和登录都用邮箱，邮箱不区分大小写，不用再记用户名。
- 老账号仍可用原来的用户名登录；登录后在「设置 → 账号」里绑定邮箱，之后就能用邮箱登录，成绩不变。
- 注册、绑定邮箱、删除账号都要先点「发送验证码」，把邮箱收到的 6 位码填上才算数。
  验证码 15 分钟内有效、最多试 5 次、一次性使用。
- 旧版 App 仍可登录已有账号；但旧版没有验证码输入框，**注册需要新版客户端**。
  服务端继续接受 `username` 字段（登录时仍兼容），`/api/me` 也继续返回 `username`
  （新账号里它等于邮箱）。
- 密码至少 6 位，服务端用 scrypt + 随机 salt 存储，不存明文。
- **注册和绑定都需要服务器能发信**：没配置 SMTP 时这些接口返回 503，不会假装发送成功。

### 忘记密码

账号页点「忘记密码」，填注册邮箱，会收到 6 位验证码：

- 验证码 15 分钟内有效，最多尝试 5 次；
- 验证通过后设置新密码，重置成功会立刻作废该账号所有旧登录态；
- 服务端不返回「这个邮箱有没有注册」，两种情况回复相同；
- 发信需要服务器配置 SMTP；没配置时接口明确返回 503「服务器还没配置发信」，不会假装发送成功。

### 删除账号

登录后账号页底部有「删除账号」：

- 验证码会发到账号已绑定的邮箱，15 分钟内有效；
- 验证通过后删除账号、云端成绩和所有登录会话，**不能恢复**；
- 还没绑定邮箱的老账号需要先绑定邮箱才能删除。

### 邮箱验证码的防滥用

- 同一个邮箱同一用途 10 分钟内最多发 3 次，两次发送至少间隔 60 秒；
- 验证码只存 SHA-256 散列，成功使用或过期后立刻作废；
- 注册 / 绑定 / 删除的验证码都区分用途，不能混用；
- 绑定邮箱时除了验证码还要求账号密码，删除账号要求已登录 + 邮箱验证码。

### 服务端与数据

官方服务就是仓库自带的零依赖服务（`server/index.mjs`），只用 Node 标准库：

- 数据存在 **SQLite**（`server/data.db`，已 gitignore），表为
  `users` / `sessions` / `scores` / `password_resets` / `email_codes`；
- WAL 模式，登录和上传成绩不再整份重写 JSON，崩溃也不会写坏库；
- 第一次启动会自动导入旧的 `server/data.json`（桌面版是 `scores.json`），旧文件原样保留；
- Node 24+ 是硬要求（`node:sqlite` 是 Node 内置模块）。

常用接口都在 `/api` 下：

| 接口 | 方法 | 作用 |
| --- | --- | --- |
| `/api/health` | GET | 健康检查 / 版本 |
| `/api/register/send-code` | POST | 给注册邮箱发 6 位验证码 |
| `/api/register` | POST | 注册（邮箱 + 密码 + 验证码） |
| `/api/login` | POST | 登录（邮箱或旧版 username） |
| `/api/logout` | POST | 退出并作废当前 token |
| `/api/me` | GET | 当前账号信息 |
| `/api/account/email/send-code` | POST | 给要绑定的新邮箱发验证码（要密码） |
| `/api/account/email` | POST | 绑定邮箱（密码 + 验证码） |
| `/api/account/delete/send-code` | POST | 往绑定邮箱发删除验证码 |
| `/api/account/delete` | POST | 删除账号（验证码） |
| `/api/password/forgot` | POST | 发送 6 位重置验证码 |
| `/api/password/reset` | POST | 用验证码设置新密码 |
| `/api/scores` | GET | 拉取云端成绩 |
| `/api/scores/:chartId` | PUT / DELETE | 上传 / 删除某张谱面的成绩 |

**备份**：先停服务再拷 `server/data.db`；WAL 模式下运行中直接拷可能漏掉最近几次写入。
也可以在不停止服务的情况下用 `VACUUM INTO '备份.db'` 做一致性备份。

**限速**：登录按「IP + 账号」10 分钟 30 次，注册按 IP 10 分钟 60 次；
找回密码按 IP 每分钟 1 次、按邮箱 10 分钟 3 次，重置验证码 10 分钟 10 次。
服务挂在 HTTPS 反向代理后面时所有请求可能来自同一个代理 IP，所以注册上限给得比较宽。

### 自建账号服务器

```bash
npm run server
# 默认 http://0.0.0.0:8090，数据写到 server/data.db
# 可用 HYW_PORT / HYW_DB 改端口和数据库路径
```

然后在每台设备的「设置 → 服务器地址」里填同一个地址（填主机就行，`/api` 会自动补上），
例如 `http://192.168.1.15:8090`。局域网直接用内网地址；异地要么走 VPN，要么放公网并自己加 HTTPS。

**安全提醒**：服务本身只有 HTTP，没有内置 HTTPS。公网部署建议套一层 HTTPS 反代；
不要把常用密码直接用作 hyw 密码。

### 邮件验证码（QQ 邮箱自动发信）

注册、绑定邮箱、删除账号和找回密码都会自动发送 6 位验证码邮件。**QQ / Foxmail 邮箱的 SMTP 参数已经内置**
（`smtp.qq.com:465`、SSL、`from` 默认与 `user` 相同），`server/mail.json` 里只需要写邮箱和授权码，
不需要再填 `host` / `port` / `secure` / `from`：

```json
{
  "user": "your@qq.com",
  "pass": "邮箱授权码，不是登录密码"
}
```

- 服务会自动读取 `server/mail.json`（默认在 `server/` 目录下，也可用 `HYW_MAIL_CONFIG` 指定路径）；
  本地开发、systemd 部署和 Docker 构建都会直接带上这份文件并自动读取，不需要额外配置步骤；
- 官方服务器 `https://crkflry.me/` 已内置 QQ 邮箱自动发信，玩家端不需要配置任何东西；
- 163 / Gmail 等其它邮箱再用 `host` / `port` / `secure` / `from` 覆盖；
- 也可以不用文件，用环境变量 `HYW_SMTP_USER` / `HYW_SMTP_PASS` 等覆盖；
- 本地调试可以设 `HYW_MAIL_DEV=1`，不发信，只把验证码打到日志；
- 改完配置后重启成绩服务即可（桌面版本机服务随 App 重启）。

**`server/mail.json` 是凭据文件**：已 gitignore，electron-builder 的 `extraResources` 排除了它，
授权码只放在运行账号服务的那台机器上，**不要提交到仓库、不要打进安装包、不要贴到日志或聊天里**。
Docker 镜像只在本地构建时携带它（`.dockerignore` 不排除该文件）；公开仓库和 Release 包中没有它。

### 部署到公网

网页 + 账号服务 + SQLite 部署在 `https://crkflry.me/`，API 同源为 `https://crkflry.me/api`；
网页版和桌面 / 手机版默认都连这个地址。步骤见 [`deploy/README.md`](deploy/README.md)：

- **Docker / Compose**：`docker compose --profile https up -d --build`，Caddy 自动申请 HTTPS 证书；
- **systemd + Node 24**：`deploy/hyw.service`，数据目录和配置文件路径按需修改；
- `server/mail.json` 会随 `server/` 目录自动读取（QQ 邮箱只需 `user` + `pass`），无需额外配置。

## 导入谱面

三种方式，效果都是存进谱面库：

1. 把 `.pez` 拖到任意页面（松手即保存）；
2. 「导入谱面」页点「选择文件」；
3. 直接把 `.pez` 放进项目根目录的 `charts/`，刷新页面。这种算仓库自带的，不进「已导入」列表。

存到哪儿：

- **桌面版**（exe / .deb）：app 数据目录下的 `charts` 文件夹，是真的文件夹；
  设置 →「谱面库」里有「打开谱面文件夹」；
- **网页版 / 手机版**：浏览器的数据库（刷新、关掉再开都还在；换浏览器或清站点数据会丢）。

导入的谱面在库里带「已导入」标记，详情页最下面有「删除这张」（只删本地谱面，云端成绩不受影响）。

`.pez` 本质是 ZIP 包，内含一份 RPE 谱面 JSON、音频、曲绘和 `info.txt` 元数据。
仓库构建期用 `import.meta.glob('../../charts/*.pez')` 把默认谱面打进包，不需要维护清单文件。

## 渲染约定

下面这些是和 RPE / 参考实现对齐过的行为，排查「谱面看起来不对」时先看这里。

- **叠放顺序只看 `zOrder`**：所有判定线在同一个容器里按 `zOrder` 从小到大画，音符和文字画在线之上。
  `isCover` 不参与分层：它只是「这条线是遮罩」的标记，实测谱面里一律是 1（编辑器默认值），
  拿它当「画在最上面」会让铺满屏幕的幕布线把字幕和音符全盖住。
- **`scaleX` 是长度倍数、`scaleY` 是纵向厚度倍数**，两个轴互相独立、负值是绕 anchor 镜像。
  拿默认线当全屏黑幕 / 白闪用时，两个轴都写大（`scaleX=100` + `scaleY=200`）或只写大纵向
  （`scaleX=1` + `scaleY=300`）都行；渲染时两条轴分别限制在 3 屏以内，只是防止包围盒变成天文数字的安全网。
- **判定线的透明度**：`0~255` 只管线和线上的文字，不管音符（「判定线消失」是常用手法：
  线淡出，音符照常飞过来）。但累加后的 alpha 是**负数**时是 RPE 的特殊约定：这条线上的音符
  也会一起隐藏（谱面用负 alpha 做音符闪烁 / 隐形音符效果），**正在按住的长条和命中特效也会一起藏**；
  线自身照常按透明处理。音符自己的透明度只看音符的 `alpha` 字段。
- **父级判定线**：子线的位置总是跟着父线旋转 / 平移（像卫星一样公转）；子线自身的朝向默认不跟着
  父线转，只有 `rotateWithFather: true` 时才把父线角度也累加进来（和两个参考实现一致）。
- **多层事件层（`eventLayers`）逐层相加**：位移、旋转、透明度、速度都按层分别求值再相加。
  不能把所有事件摊平成一张表，否则后层写在开头的 0 值事件会把第 0 层的淡入 / 旋转整段盖掉。
- **旋转按角度直接插值，没有做 360° 归一化，正方向是屏幕上的顺时针**（与 PhiEdit 和参考实现一致）：
  单个事件写 0 → 720 会完整转两圈，写 7200 也是完整插值；`startTime == endTime` 的事件按瞬间阶跃处理
  （前一刻还是 start，下一帧就是 end）。`hyw.lineInfo(i).rotationDeg` 输出的就是谱面里的 RPE 角度。
- **Below 音符跟着判定线旋转后再翻转 180°**；长按条的渐变方向也跟着翻转（头那端实、远端虚）。
- **音符可见性**由三样东西决定：`visibleTime`（判定前多少秒内可见；负数 = 作者故意让它不出现）、
  音符自身的 `alpha`（0 = 隐藏）、`isFake`（假音符：外观和真音符一样，到判定线就消失、
  不参与判定和计分）。
- **音符外观**照 PhiEdit 自带贴图还原：尺寸 200×30 RPE 单位（拖曳 18），配色是饱和的
  青 `#0AC3FF` / 黄 `#F0ED69` / 粉 `#FE4365`（长按浅青 `#99E6FC`）。点按和拖曳是
  「白色外框 + 中间色带」，滑动多一个白色尖角；长按条身体是靠头端实、远端虚的透明度渐变。
- **判定线的长度和粗细**由 `src/chart/textures.ts` 的 `DEFAULT_LINE_UNITS` 决定
  （谱面包里通常没有 `line.png`，用兜底值），贴图按「1 像素 = 1 个坐标单位」换算。
- 带文字事件的判定线**只画文字**，不画自己的贴图。

## 调试接口

打开浏览器控制台（桌面版是开发者工具）后可以用 `window.hyw`：

```js
hyw.info()                    // 当前谱面 / 播放状态 / 版本信息
hyw.game()                    // 本局判定状态、分数、接下来要判的音符
hyw.renderAt(70)              // 渲染到第 70 秒，返回这一帧的统计
hyw.showAllNotes(true)        // 把故意隐藏的音符（visibleTime<0、alpha=0）也画出来
hyw.lineInfo(0)               // 第 0 条判定线当前的旋转、alpha、缩放、屏幕尺寸、贴图名
hyw.seek(120)                 // 跳到第 120 秒
hyw.finish()                  // 直接结算
hyw.go('settings')            // 切到设置画面
hyw.snapshot()                // 导出当前画面（base64 PNG）
hyw.desktop()                 // 桌面版窗口尺寸状态；网页版是 null
```

`hyw.renderAt(...).noteSkips` 会按原因统计这一帧没画出来的音符：
`alpha` / `lineAlpha` / `resolved` / `notYetVisible` / `past` / `culled`，排查「音符不见了」很省事
（`lineAlpha` 是判定线 alpha 累加为负、整条线音符被隐藏的数量）。

## 构建与发布

### 本地打包

```bash
npm run build:web      # 公开网页版，dist/，只带默认谱面
npm run exe            # Windows NSIS 安装程序，dist-exe/
npm run linux          # Linux .deb 安装包（只能在 Linux 上打）
npm run mobile:sync    # 构建并同步 Capacitor 工程，再用 Android Studio / Xcode 出包
```

桌面版安装出来的文件夹叫 `hyw`；安装包本身带平台后缀。安装程序可以选安装目录，
卸载时默认保留用户数据（成绩、谱面库）。

**第三方谱面不会公开**：`npm run build:web` 和 `npm run exe` / `npm run linux` 构建期间会把
`charts/` 里除 `多呀2.0.pez` 之外的所有 `.pez` 临时挪走；账号服务的静态托管也只放行文件名
含 `多呀2.0` 的 `.pez`，其它 `.pez` 一律返回 404。CI 的 Android / Windows / Linux 包检查同样只允许默认谱面。

### CI 出包

推 `v*` 标签会触发「打包 App」工作流：

1. **gate**：判断这次出哪些包；官方地址已经固定为 `https://crkflry.me/`（API
   `https://crkflry.me/api`），不需要再配置地址 Secret。
2. **Android APK**：Capacitor 构建。四个 Secrets：`ANDROID_KEYSTORE_BASE64` / `ANDROID_STORE_PASSWORD` /
   `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`。配了就打 release 签名包并挂进 Release；
   没配时只留 debug 测试 Artifact，**不会把 debug 包挂进 Release**（发布用 APK 必须是固定 release 签名）。
3. **iOS IPA**：配了 `IOS_CERTIFICATE_BASE64` / `IOS_CERTIFICATE_PASSWORD` /
   `IOS_PROVISIONING_PROFILE_BASE64` / `IOS_TEAM_ID` 时，CI 用证书 + 描述文件（Ad Hoc / Development）
   归档并导出**已签名** `hyw-<tag>.ipa`；可选 `IOS_SIGN_IDENTITY`（默认 `Apple Development`）、
   `IOS_EXPORT_METHOD`（默认 `development`）。没配这些 Secrets 时退回未签名 `hyw-<tag>-unsigned.ipa`，
   需要玩家自己用 Sideloadly / iLoader / AltStore 重签。
   仓库里的 `.github/skip-ios` 存在时，gate 会跳过 iOS job、Release 说明里也不列 IPA（要重新出 IPA 删掉这个文件）。
4. **Windows NSIS** / **Linux .deb**：electron-builder 构建，`--publish never`，
   最后由工作流统一上传 Release。
5. **Release**：附带上一步的产物和自动生成的 `hyw_web.txt`，说明正文从 `CHANGELOG.md` 取。

版本号规则：

- `vX.Y.Z`：四端都出；
- `vX.Y.Z.W`（四段）：只出桌面端（Windows + Linux），省一遍 CI，也避免重复上传手机包；
- 每次 CI 的 Android `versionCode` 递增，安装过的设备才能覆盖安装（签名一致时）。

### 版本与更新日志

- 版本号跟着打包产物走：网页开发版永远是仓库最新，不单独发版本；
- 发版前把 `package.json` / `package-lock.json` / `server/index.mjs` 的版本号改成同一个；
- 在 `CHANGELOG.md` 增加 `## vX.Y.Z — 日期` 小节，标题格式不要改，`tools/release-notes.mjs` 靠它取正文；
- 本地预览 Release 说明：`npm run notes -- --tag v3.1.7`。

## 项目结构

```
src/
  chart/     RPE 解析：.pez 解包、事件 / 缓动 / 速度通道、贴图
  game/      输入跟踪、判定规则、游玩状态机、延迟校准、本机成绩
  net/       账号与云成绩接口客户端
  render/    Pixi.js 谱面渲染
  audio/     基于 Web Audio 的歌曲时钟
  ui/        谱面库、设置、账号、界面切换
server/      账号 / 云成绩服务（零依赖 + SQLite）+ 网页静态托管
electron/    Electron 主进程、preload 桥、桌面版图标
tools/       自检脚本、打包与构建期注入脚本
deploy/      Docker / Compose / systemd / Caddy 部署文件
charts/      构建进包里的默认谱面（只有 多呀2.0）
```

判定参数集中在 `src/game/judgment.ts`，每条都注明了假设；改完跑 `npm run check:judgment`。
渲染相关的坐标 / 缩放 / 可见性约定集中在 `src/render/renderer.ts` 和 `src/chart/textures.ts`。

## 常见问题

**Q：网页版在别的设备上打不开？**
官方网页版走公网入口；本机开发时用 `npm run dev` 给的地址。确认防火墙放行、手机和电脑在同一网络，
或者直接用公网 / 自建服务器地址。开发服务器默认只监听本机，需要局域网访问时加 `--host`。

**Q：打歌时只有网页版能玩，安装版登录不上？**
安装版默认连官方服务器；如果服务器暂时不可用，注册 / 登录会失败，但本地成绩照常记录。
也可以在「设置 → 服务器地址」填自建地址；网页版留空时用当前站点的 `/api`。

**Q：端口 8090 被占用 / 启动报 EACCES？**
桌面版本机服务遇到 8090 被占用会跳过启动，直接连已有的服务；报 EACCES 时按端口占用处理。
换端口用 `HYW_PORT`，或先关掉占用 8090 的进程。

**Q：为什么打开只有《多呀 2.0》？**
官方包只带默认谱面，第三方谱面（如 `Algebra.pez`）不进仓库和安装包。
自己导入 `.pez` 就会出现在「已导入」里。

**Q：判定线不旋转 / 看起来透明度不对？**
先确认谱面用的是多事件层还是单层。3.0.9 起 `eventLayers` 按层相加，
不会再被后层的 0 值事件覆盖；3.1.2 起旋转正方向改成屏幕顺时针（和 PhiEdit 一致），
负 alpha 隐藏音符的判断也提前到「已判定 / 正在长按」之前（按住的长条和特效会一起隐藏）。
控制台用 `hyw.lineInfo(i)` 看当前旋转（RPE 角度）和 `alphaRaw`；
如果谱面本身在第 0 拍就写了 0 值事件，先检查谱面数据。

**Q：注册 / 绑定 / 忘记密码收不到验证码？**
官方服务器 <https://crkflry.me/> 已经内置 QQ 邮箱自动发信，玩家端不需要任何配置。
自建服务器只要 `server/mail.json` 里有 QQ 邮箱的 `user` 和 `pass`（**授权码**，不是登录密码）就会自动读取并发信
（`smtp.qq.com:465`、SSL、`from` 都已内置）；本地调试可以设 `HYW_MAIL_DEV=1` 把验证码打到日志。
同一个邮箱同一用途 10 分钟内最多发 3 次、间隔至少 60 秒；发太频繁会被限速。

**Q：旧版 App 还能注册吗？**
不能。注册现在要填邮箱验证码，旧版界面没有这个输入框；已有账号仍可正常登录。
升级到带验证码的版本后即可注册。

**Q：iPhone 怎么装？**
有已签名 IPA（`hyw-v*-*.ipa`，不带 `-unsigned`）时，描述文件里登记的设备直接安装即可；
只有未签名 IPA（`hyw-*-unsigned.ipa`）时用 iLoader / Sideloadly / AltStore 配自己的 Apple ID 重签；
免费账号签名 7 天有效，到期重签即可。装了 TrollStore 的设备可以直接安装未签名 IPA。
仓库根目录的 `hyw-unsigned.ipa` 是用旧 iOS 壳替换当前 `dist/` 重新打包的未签名包，方便直接在 Windows 上用 iLoader 安装。

**Q：桌面版怎么自动更新？**
桌面安装版启动约 2.5 秒后会自动查询 GitHub Releases 的最新版本（API 不可用时退回 releases/latest 重定向）。
发现新版本会在后台下载安装包到 userData/updates，首页和设置里会显示进度；下载完成后点「立即更新」，
Windows 会静默运行 NSIS 安装包并退出当前进程，Linux 会用系统默认程序打开下载好的 .deb。
没有新版本时设置里会显示「当前已是最新版本」；网页版永远直接加载最新代码，手机安装版需要去 GitHub 下载新包。

**Q：数据存在哪？怎么备份？**
账号 / 成绩：`server/data.db`（SQLite，WAL）；桌面版也可以只在本地玩，不登录。
备份时先停服务再拷 `data.db`，或用 `VACUUM INTO` 做一致性备份。
谱面库在 app 数据目录的 `charts/`（桌面版）或浏览器数据库（网页 / 手机版）。

**Q：支持 macOS 吗？**
仓库没有 macOS 打包 job；可以用 `npm run dev` 在 macOS 浏览器里玩，或者自己用 Electron 打包。
iOS 的 IPA 在仓库没配 Apple 签名证书 Secrets 时是未签名产物，需要自签；配好证书 / 描述文件后 CI 会出已签名 IPA。

## 许可证

[MIT](LICENSE)
