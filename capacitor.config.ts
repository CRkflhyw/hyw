import type { CapacitorConfig } from '@capacitor/cli';

/**
 * 把网页版包成手机 App 用的配置。
 *
 * 打包流程（本地）：
 *   npm run build && npx cap add android && npx cap sync android
 * 之后用 Android Studio 或 `cd android && ./gradlew assembleDebug` 出 APK。
 * iOS 只能在 macOS 上构建，仓库里的 GitHub Actions 工作流会在 macOS runner 上
 * 打一个**未签名**的 IPA（用 AltStore / Sideloadly 这类工具重签后安装）。
 *
 * 注意：`webDir` 指向 dist，所以**打进包里的谱面就是构建时 `charts/` 里的那些**。
 * `charts/Algebra.pez` 是第三方谱面、已被 .gitignore 排除，CI 从仓库构建时天然不含它；
 * 本地打包如果也想排除，先把它挪出 charts/ 再 build。
 */
const config: CapacitorConfig = {
  appId: 'com.crkfl.hyw',
  appName: 'hyw',
  webDir: 'dist',
  android: {
    // 用 https://localhost 作为 WebView 的源，音频/存储这些 API 在安全上下文里行为更一致。
    // 但官方成绩服务是自建的明文 HTTP（原因见 README「账号与云同步」），
    // 不放开混合内容的话，页面里的 fetch 会被 WebView 直接拦掉（注册就会失败）。
    allowMixedContent: true,
  },
  ios: {
    // 音游是横屏玩的
    // @ts-expect-error CapacitorConfig 里这个是实验性字段，但确实生效
    preferredContentMode: 'mobile',
    // 禁止 WKWebView 滚动 / 回弹 / 链接预览：触摸拖动不会触发 pointercancel，判定不丢
    scrollEnabled: false,
    allowsLinkPreview: false,
    contentInset: 'never',
    zoomEnabled: false,
  },
  plugins: {
    SystemBars: {
      // Android 全面屏沉浸模式：隐藏状态栏 / 导航栏，WebView 铺满整屏，全屏都能判定
      hidden: true,
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
