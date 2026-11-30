# hyw

Phigros 谱面预览与游玩 —— 在浏览器里导入 `.pez` 谱面包，让谱面自己跑一遍看效果，或者亲自上手打。

基于 Vite + TypeScript + Pixi.js，自带一套 RPE 谱面解析器和判定层。

## 直接下载安装

| 平台 | 下载 | 说明 |
| --- | --- | --- |
| Windows | [最新的 `hyw-*-win.exe`](https://github.com/CRkflhyw/hyw/releases/latest) | 单文件免安装，双击即玩（Electron 打包，108 MB） |
| Linux | [Releases 里的 `hyw-*-linux.AppImage`](https://github.com/CRkflhyw/hyw/releases) | 免安装：`chmod +x` 之后直接运行（要 FUSE；没有就用 `--appimage-extract` 解压后跑 `squashfs-root/AppRun`） |
| Android | [Releases 里的 `hyw-*.apk`](https://github.com/CRkflhyw/hyw/releases) | 手机开「允许安装未知来源」直接装 |
| iPhone | 仓库根目录的 [`hyw-unsigned.ipa`](hyw-unsigned.ipa) | **未签名**，用 Sideloadly / AltStore 配自己的 Apple ID 重签后安装（免费 Apple ID 签名 7 天有效）；装了 TrollStore 的设备可以直接装 |

Release 的附件**不用登录 GitHub** 就能下载。注意**每个 Release 里的附件不一定四端都有**：
只更新桌面端的版本用四段版本号（例如 `v3.0.1.1`），里面只有 exe 和 AppImage —— 手机端挑最近一个带
`.apk` / `-unsigned.ipa` 的版本下即可。所有包里都只有 `Celd` 一张谱面
（第三方的 `Algebra.pez` 既没进仓库也没进包）。每个版本改了什么记在 [CHANGELOG.md](CHANGELOG.md)，
Release 页面上的说明也是从那里取的 —— 见下面的「[更新日志](#更新日志)」。想自己重新打，见「打包成 App」。

## 功能

- **打歌界面照原版摆**：左上角分数 + 实时评级 + 准确率，正上方连击，命中时中间跳出判定文字，
  左下角歌名、右下角难度，右上角一个暂停键。没有进度条和底部控件——打歌时画面上是干净的
  （跳时间用键盘 <kbd>←</kbd> <kbd>→</kbd>）。左侧留白里的信息框还在，写着谱师、作曲、音符数、BPM、
  偏移和本机最好成绩；歌名和难度已经在画面两角，信息框里就不重复了。
- **结算页**：游玩模式打完一首，给出分数、评级、准确率、各判定数量和最大连击，并记下本机最好成绩
  （谱面库里也会显示「最好 xxx · S」）。
- **设置页**：判定偏移、延迟校准（跟着节拍**点四下**测出你的按键延迟）、演示模式开关、账号与服务器地址，
  桌面版还多一块**窗口分辨率**（1280×720 / 1600×900 / 1920×1080 三档 + 全屏，选一次就记住）。
  偏移、演示模式都从原来的打歌界面上挪进了这里，数值会记住。
- **手机端锁横屏**：谱面画布是 1350×900 的横屏比例，所以打出来的 APK / IPA 只允许横屏
  （两个方向都行，转 180° 画面会跟着转）；用手机浏览器打开网页版时竖屏会提示「把手机横过来玩」，
  可以点掉。
- **账号与云同步**：注册/登录后成绩存在自己搭的服务器上，**电脑、手机、网页三端填同一台服务器即互通**
  （见下面的「账号与云同步」）。不登录也能玩，成绩只存本机。
- **新手教程**：主菜单里的「新手教程」讲清楚四种音符怎么打、判定与计分的算法、界面上的控件，
  以及给制谱者的几点说明；判定窗口这些数字直接从 `src/game/judgment.ts` 取，改参数教程会跟着变。
- **演示模式**（原「观赏模式」，现在是设置里的开关）：只按谱面播放，不做判定，用来检查谱面写出来的观感。
- **游玩模式**：带判定和计分，打完出结算。
- 支持 RPE 扩展事件：判定线换成图片、染色、拉伸缩放，以及在判定线上显示文字。
- 按谱面数据还原音符可见性（上隐 / 全隐）与假音符，和 RPE 的表现一致。
- 支持拖拽导入 `.pez`，也可以把谱面放进项目的 `charts/` 目录常驻谱面库。

## 环境要求

Node.js `^20.19.0 || >=22.12.0`（下限由 Vite 8 决定）。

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
| `npm run preview` | 预览打包产物 |
| `npm run check` | 只做类型检查（`tsc --noEmit`） |
| `npm run check:judgment` | 运行判定层自检脚本 |
| `npm run check:text` | 运行文字事件自检脚本（显示时长、清除、打字机） |
| `npm run notes -- --tag v3.0.0` | 在终端预览某个版本的 Release 说明 |
| `npm run server` | 起账号 / 云成绩服务（默认 8090 端口，见「账号与云同步」） |
| `npm run check:server` | 跑成绩服务的自检（注册 / 登录 / 上传 / 隔离 / 鉴权 / CORS） |

## 操作

- `空格`：开始 / 暂停
- `D` `F` `J` `K`：也可以当点按用
- **打包的 Windows 版**里**整个键盘的字母**都能当点按用（判定不看位置，所以哪个字母都行；
  滑动音符按一下也算），那时 <kbd>R</kbd> 不再是从头重来（一整套字母都在点按时误触太致命），
  重来走暂停菜单。网页版和手机版还是 D F J K
- `Esc`：暂停 / 继续（**不会**直接退出；回主菜单要点暂停菜单里的「返回主菜单」）
- <kbd>←</kbd> <kbd>→</kbd>：暂停时前后跳 5 秒（打歌界面上没有进度条了，检查谱面用这个）
- 暂停后可以继续、重来、进设置或返回主菜单；偏移和演示模式都在设置里

## 设置

主菜单里的「设置」，以及暂停浮层里的「设置」都能进：

| 项 | 说明 |
| --- | --- |
| 判定偏移 | 音符总是晚到就调正、早到就调负，单位毫秒；按 ± 一次动 5ms，也可以直接填 |
| 延迟校准 | 跟着「滴」声**点四下**，测出你实际按下去比节拍晚多少，点「应用这次结果」补进偏移 |
| 演示模式 | 进谱面只播放、不判定、不结算 |
| 账号与云同步 | 登录 / 注册、同步按钮、清空本机成绩 |
| 窗口分辨率 | 只在打包的桌面版里出现：三档尺寸 + 全屏，选一次就记住（画面区域，不含标题栏） |
| 服务器地址 | 留空用当前站点的 `/api`；打包出来的 App 要手填（见下） |

偏移和服务器地址存在浏览器里（`localStorage`）。偏移和具体设备的音频路径有关，
所以**每台设备各校准一次**更合理，不会跟着账号走。

## 账号与云同步

想让电脑、手机、网页的成绩互通，需要一个三端都能连上的服务器。仓库里自带了一个零依赖的
成绩服务（`server/index.mjs`，只用 Node 标准库，数据存在一个 JSON 文件里）：

```bash
npm run server                       # 默认 http://0.0.0.0:8090，数据写 server/data.json
npm run server -- --port 9000        # 换端口；也可以用 HYW_PORT / HYW_DB 环境变量
```

然后在**三端**的「设置 → 服务器地址」里填同一个地址（填主机就行，`/api` 会自动补上），例如
`http://192.168.1.15:8090`。填完点「保存」，状态行会显示连上的服务版本和账号数。

- 网页版和服务器跑在同一台机器时，服务器地址**留空**即可（自动用当前站点的 `/api`）。
  用 `npm run dev` 起网页并给别的设备玩的话，vite 不会转发 `/api`，得手填服务器地址。
- 打包出来的 exe / APK / IPA 里没有同源后端，一定要手填，否则只能当单机用。
- 服务器得让三端都能连上：局域网直接用内网地址；异地要么走 VPN（见「从别的设备打开」），
  要么放公网。**注意这个服务没有 HTTPS**，放公网的话套一层反代加密，别让密码裸奔。
- 成绩按「分数 → 准确率 → 最大连击」比大小：同步时先把云端更好的拉下来，再把本机更好的推上去。
  用户名 2~20 个字符（中文、字母、数字、下划线、短横线），密码至少 6 位。
- 登录状态（token）只存在本机；服务器连不上时同步会失败并提示，**本机成绩不受影响**。

## 导入谱面

两种方式：

1. 在「导入谱面」页把 `.pez` 拖进拖放区，或点「选择文件」。
2. 把 `.pez` 放进项目根目录的 `charts/`，刷新页面即会出现在谱面库里。

第二种方式走的是构建期的 `import.meta.glob`（见 `src/ui/chartLibrary.ts`），
所以放进去之后要刷新页面，不需要维护任何清单文件。

`.pez` 本质是个 ZIP 包，内含一份 RPE 谱面 JSON、音频、曲绘和 `info.txt` 元数据。

## 项目结构

```
src/
  chart/     RPE 谱面解析：.pez 解包、事件解析、缓动函数
  game/      输入跟踪、判定规则、一次游玩的状态机、延迟校准、本机成绩
  net/       账号与云成绩的接口客户端
  render/    Pixi.js 谱面渲染
  audio/     基于 Web Audio 的歌曲时钟
  ui/        谱面库、设置与界面切换
server/      账号 / 云成绩服务（零依赖，数据存 server/data.json）
tools/       判定层、文字事件、成绩服务的自检脚本
```

判定参数全部集中在 `src/game/judgment.ts`，每一条都注明了假设，想调手感改这一个文件就可以。
改完记得跑 `npm run check:judgment`——它会合成一份 BPM 60 的谱面，断言各评级边界、
Drag / Flick / 长按的行为以及计分公式。

判定线的长度和粗细由 `src/chart/textures.ts` 的 `DEFAULT_LINE_UNITS` 决定（谱面包里没有
`line.png`，用的是兜底值），粘贴面的扩展 `scaleX`/`scaleY` 是**直接倍数**：1 = 贴图自然大小，
负数是绕 anchor 镜像。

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
- 带文字事件的判定线**只画文字**，不画自己的贴图。

排查谱面时可以打开控制台用这几个调试接口：

```js
hyw.showAllNotes(true)        // 把故意隐藏的音符（visibleTime<0、alpha=0）也画出来
hyw.renderAt(70).noteSkips    // 当前帧音符没画出来的原因分类：alpha / resolved / notYetVisible / fake / past / culled
hyw.lineInfo(0)               // 第 0 条判定线当前的 scaleX/scaleY、alpha、屏幕尺寸、贴图名
```

## 从别的设备打开

| 场景 | 地址 / 做法 | 说明 |
| --- | --- | --- |
| 同一个 WiFi / 局域网 | `http://192.168.1.15/` | 需要在防火墙放行 TCP 80 的入站（本机已加过规则，只放行同网段） |
| 异地设备（**推荐**） | `http://26.39.174.48/` | 让对方装 **Radmin VPN** 并加入同一个网络。点对点直连，速度够传几 MB 的谱面包 |
| 临时给外网看一眼 | `ssh -R 80:127.0.0.1:4173 nokey@localhost.run` | 免装软件；但免费隧道实测只有 ~2 KB/s，打开界面可以，谱面文件传不动 |
| 固定域名 | `http://crkfl.ry.com/` | 域名要指向这台机器或穿透服务端；用 frp 的话服务端还要配 `vhostHTTPPort` |

几个要点：

- **两个服务器**：`npm run dev`（80 端口，开发用、带热更新）和 `npm run preview`（4173 端口，跑 `dist/` 打包产物）。
  给别的设备玩要用**打包产物**——开发服务器一次要发上百个模块请求、还有几 MB 的预打包依赖，手机和隧道都扛不住。
- 隧道：`cloudflared` 在这台机器上走不通（校园网代理会拦掉到 Cloudflare 边缘的 TLS 握手），
  所以用 SSH 反向隧道（`localhost.run`），它给的域名每次启动都会变，别写死。
- ⚠️ 开发服务器**没有鉴权**，同网段的人可以读项目文件；打包产物只有 `dist/` 里的东西，相对安全。
- ⚠️ 对外分享前先把 `charts/` 里**第三方谱面**（例如测试用的 `Algebra.pez`）挪走再 `npm run build`，
  否则对方能直接下载到别人的谱。

## 打包成 App（Windows / APK / IPA）

桌面版用 **Electron**，手机版用 **Capacitor**，都在 **GitHub Actions** 上构建（Windows 上做不了 IPA，
苹果的工具链只在 macOS；推一个 `v*` 标签就三个包一起出）。

**Windows 单文件 exe / Linux AppImage**：

```bash
npm run exe        # Windows：构建 + 打包，产物在 dist-exe/hyw-win-portable.exe（约 108 MB）
npm run linux      # Linux：产物是 dist-exe/hyw-<版本>-linux.AppImage（只能在 Linux 上打）
```

想快速试跑（不打包，直接开窗口）：`npx electron .`；加 `HYW_SMOKE=1` 会在启动后把页面状态打印出来再退出，
用来在没有界面的环境里验证包能不能跑（CI 里就是这么验的，Linux 那条还会用 xvfb 跑一遍）；
再加 `HYW_SMOKE_SIZE=1600x900` 会顺手把窗口改成那个尺寸，用来验桌面端的窗口桥。

桌面版有两个坑已经处理掉了：① 页面用自定义协议 `app://` 加载，因为 `file://` 下 Chromium 会因 CORS
拒绝加载 ES module（白屏）；② 构建脚本 `tools/build-exe.mjs` 会在构建**期间**把 `charts/Algebra.pez`
临时挪走，保证 exe 里只有 `Celd`。

**手机包**：到 Actions 页面点「打包 App → Run workflow」，或者推 `v*` 标签。跑完在那次 run 的页面底部
**Artifacts** 里下载（推标签时也会自动挂到 Releases，不用登录就能下）：

- `hyw-android-apk` → `app-debug.apk`，debug 签名，手机开「允许安装未知来源」就能直接装
- `hyw-ios-ipa` → **未签名**的 ipa。iOS 必须签名才能装，用 AltStore / Sideloadly 这类工具
  （免费 Apple ID 就行，签名 7 天有效）重签后再装；不能直接拖进 Finder
- `hyw-windows-exe` → 单文件免安装 exe

**推 `v*` 标签时还会自动发 Release**：三个包分别以 `hyw-<标签名>.apk`、`hyw-<标签名>-unsigned.ipa`、
`hyw-<标签名>-win.exe` 的名字挂到 [Releases](https://github.com/CRkflhyw/hyw/releases) 上。
Artifacts 要登录 GitHub 才能下载，Release 里的附件谁都能直接下 —— 分享的时候给这个链接就行，
手机上点开就能装。（`workflow_dispatch` 手动触发的构建没有 tag，不会发 Release，只在 Artifacts 里。）

**Release 的说明是自动填的**：三个 job 都会调 `tools/release-notes.mjs`，它从 `CHANGELOG.md` 取
当前标签那一节，拼成「这个版本装哪个 + 这一版改了什么」。所以想改某个版本的介绍，改 `CHANGELOG.md`
（标题保持 `## vX.Y.Z — 日期` 的格式）再重推标签，别直接去 Release 页面上写 ——
重复推同一个标签时，这一步会顺便把已存在的 Release 的说明也更新掉（附件同样覆盖）。

**四段版本号 = 只出桌面端**：`v3.0.1.1` 这种（多一段的）标签表示这次只更新桌面端
（Windows 的 exe + Linux 的 AppImage），workflow 开头的 `gate` job 会认出它、让 Android / iOS 两条
直接跳过，Release 正文里也只写这两种。想四端一起出就用三段版本号（`v3.0.1` 这种）。

**包里有什么**：`webDir` 是 `dist/`，也就是构建时 `charts/` 目录里的谱面。仓库里只提交了
`Celd.pez`，`Algebra.pez` 是第三方谱面、已被 `.gitignore` 排除 —— 所以从仓库构建出来的包里
**只有 Celd，没有 Algebra**（当前产物：APK 6.7 MB、IPA 3.4 MB、exe 108 MB；真混进 18 MB 的
Algebra 不可能这么小）。

打包出来的 App **不带成绩服务**，要自己在「设置 → 服务器地址」里填服务器地址才能用账号同步
（见「[账号与云同步](#账号与云同步)」）；不填也能玩，只是成绩存在本机。

**想在自己机器上打 APK**（需要 JDK 17+ 和 Android SDK）：

```bash
npm run mobile:sync                       # 构建网页 + 同步到原生工程
npx cap add android                       # 第一次要先生成原生工程
node tools/patch-mobile-orientation.mjs android   # 锁横屏（和 CI 一样，生成后注入）
cd android && ./gradlew assembleDebug     # 产物在 app/build/outputs/apk/debug/
```

iOS 那边同理：`npx cap add ios` 之后跑 `node tools/patch-mobile-orientation.mjs ios`
（会把 Info.plist 改成只允许横屏）。

`android/` 和 `ios/` 是 `cap add` 生成的，没进仓库（CI 每次自己生成）。
打包前记得确认 `charts/` 里没有不想公开的谱面 —— 本地构建不会像 CI 那样自动排除它们。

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

**iOS** 的签名必须用**自己的 Apple 账号**（证书要联网向苹果申请、还要绑定设备），所以这一步替不了，
两条路：

- **免费 Apple ID**：用 [Sideloadly](https://sideloadly.io/) 或 AltStore，把 CI 出的**未签名 ipa**
  拖进去，登录自己的 Apple ID，它会自动申请证书并安装到手机上（签名 7 天有效，过期重装一次）
- **付费开发者账号**（99 美元/年）：可以在 CI 里全自动签名 —— 把证书(.p12)、描述文件、
  App Store Connect API key 放进 Secrets，再用 `xcodebuild -exportArchive` 导出

装了 TrollStore（只支持部分 iOS 版本）的设备可以直接装未签名的 ipa，不需要任何账号。

## 更新日志

**版本号跟着打包产物走**：网页部分（`npm run dev` / `npm run preview`）永远是仓库里最新的一份，
不单独发版本；只有打出来的 APK / IPA / exe 才对应一个版本号。每个版本改了什么记在
[CHANGELOG.md](CHANGELOG.md)，Release 页面上的说明就是从这里取的（见上面「Release 的说明是自动填的」）。

| 版本 | 日期 | 这一版做了什么 |
| --- | --- | --- |
| [v3.0.1.1](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.1.1) | 2026-11-30 | 修演示模式与「继续游玩」不一致、封死打歌误触退主菜单的路；新增 Linux 版 |
| [v3.0.2](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.2) | 2026-12-01 | 手机端锁横屏；桌面版设置里能改窗口分辨率 |
| [v3.0.0.1](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.0.1) | 2026-11-29 | 只更新 Windows 版：整个键盘的字母都能当点按用 |
| [v3.0.0](https://github.com/CRkflhyw/hyw/releases/tag/v3.0.0) | 2026-11-29 | 打歌界面照原版重做、新增设置页与结算页、账号与三端云同步 |
| [v0.2.4](https://github.com/CRkflhyw/hyw/releases/tag/v0.2.4) | 2026-11-29 | 新增 Windows 单文件 exe；未签名的 ipa 放进仓库 |
| [v0.2.3](https://github.com/CRkflhyw/hyw/releases/tag/v0.2.3) | 2026-11-29 | 修 iOS 上传 Release 失败（`gh` 推断不出仓库名） |
| [v0.2.2](https://github.com/CRkflhyw/hyw/releases/tag/v0.2.2) | 2026-11-29 | 未签名的 ipa 也挂进 Release |
| [v0.2.1](https://github.com/CRkflhyw/hyw/releases/tag/v0.2.1) | 2026-11-29 | 推 `v*` 标签后自动发 Release |
| v0.2.0 | 2026-11-29 | 支持 Android release 签名 |
| v0.1.1 | 2026-11-28 | iOS 打包加自诊断，兼容没有 workspace 的工程 |
| v0.1.0 | 2026-11-28 | 第一次出安装包：APK + 未签名 IPA |

前三个版本（v0.1.0 / v0.1.1 / v0.2.0）只打进 Actions 的 Artifacts，没有发过 Release，所以上面没给链接。
打版本号之前的网页阶段（谱面解析与渲染、判定层、新手教程等）也都写在 [CHANGELOG.md](CHANGELOG.md) 里。

## 许可证

源代码以 **MIT** 许可证授权，见 [LICENSE](LICENSE)。

`charts/` 目录下的全部资产（音频、插画、谱面数据及元数据）**不在 MIT 授权范围内**，
版权归作者所有、保留一切权利，详见 [NOTICE](NOTICE)。

构建产物中打包了以下依赖，其许可证要求保留版权声明，同样列在 [NOTICE](NOTICE) 中：
pixi.js（MIT）、fflate（MIT）。

本项目为爱好者作品，与 Phigros 及其开发方 Pigeon Games 无任何关联。
