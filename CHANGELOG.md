# 更新日志

每个版本改了什么。**版本号跟着打包产物走**：网页部分（`npm run dev` / `npm run preview`）永远是仓库里
最新的一份，不单独发版本，只有打出来的 APK / IPA / exe 才对应一个版本号。

推 `v*` 标签打包时，Release 的说明由 `tools/release-notes.mjs` 从本文件里取对应标签那一节自动填好 ——
所以**改版本说明改这里**（标题格式保持 `## vX.Y.Z — 日期` 才能被取到），不要直接改 Release 页面。

## v0.2.4 — 2026-11-29

- **新增 Windows 单文件版**：用 Electron 打包成免安装的 `hyw-v0.2.4-win.exe`，下载双击即玩，不再只有手机能装。
- 仓库根目录放了一份未签名的 `hyw-unsigned.ipa`，README 加了「直接下载安装」一节，iPhone 包不用登录也能拿到。
- 打包 exe 的脚本（`tools/build-exe.mjs`）会在构建**期间**把 `charts/Algebra.pez` 临时挪走，
  保证本地打出来的 exe 里也只有 `Celd`。

## v0.2.3 — 2026-11-29

- 修 iOS 上传 Release 失败：那一步在临时目录里跑，`gh` 推断不出仓库名，显式加 `--repo`。
  上一版的 ipa 就是因为这个没进 Release，只能在 Actions 的 Artifacts 里下。

## v0.2.2 — 2026-11-29

- iPhone 的未签名 ipa 也挂进 Release（Artifacts 要登录 GitHub 才能下，Release 的附件谁都能直接下）。
- 三个 job 并行上传会抢着创建同一个 Release，加重试循环兜住这个竞态。

## v0.2.1 — 2026-11-29

- 推 `v*` 标签后自动发 Release：APK 以 `hyw-<标签>.apk` 挂上去，不用登录就能下载安装。

## v0.2.0 — 2026-11-29

- 支持 Android release 签名：keystore 从仓库 Secrets 读、由 `tools/patch-android-signing.mjs` 注入，
  `versionCode` 绑到 CI 的 run number 上，以后的版本可以直接覆盖安装。没配 Secrets 时退回 debug 签名。
- README 补了「打包成手机 App」一节。

## v0.1.1 — 2026-11-28

- iOS 打包加自诊断：`xcodebuild` 失败时把真正的报错塞进 GitHub 注解（未登录也能看见），
  并兼容没有 CocoaPods workspace 的工程 —— 没有 workspace 就退回用 `App.xcodeproj` 构建。

## v0.1.0 — 2026-11-28

- 第一次出安装包：Capacitor 工程 + GitHub Actions，产出 Android APK 和**未签名**的 iOS IPA。

## 网页阶段（还没打版本号）

从零到能玩的这段时间，改动都在这：

- RPE 谱面解析与渲染：`.pez` 解包、事件解析、缓动函数，判定线支持换图片、染色、拉伸缩放和线上文字。
- 判定层：Tap / Drag / Flick / 长按的判定窗口与计分，参数集中在 `src/game/judgment.ts`。
- 判定线按 `zOrder` 叠放；`scaleX` 是长度倍数、`scaleY` 是厚度倍数，两条轴分别限幅在 3 屏内，
  这样铺满屏幕的幕布线才不会被等比压成一根细棍。
- 音符外观照 PhiEdit 内置贴图还原（饱和配色 + 长按条的透明度渐变），并按 `visibleTime` / `alpha` /
  `isFake` 还原上隐、全隐和假音符。
- 判定线的透明度只管线和线上的文字，不再连坐把音符一起隐藏。
- 主菜单加「新手教程」，讲四种音符怎么打、判定与计分算法、界面控件，以及给制谱者的几点说明。
- 站点地址定为 `http://crkfl.ry.com/`（开发服务器挪到 80 端口），README 写了「从别的设备打开」的几种办法。
