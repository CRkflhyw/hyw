/**
 * 运行环境判断。
 *
 * 打包出来的桌面版（Electron）里页面走自定义协议 `app://`，网页版是 http(s)，
 * 手机版（Capacitor）是 `capacitor://` 或 `https://localhost`。有些行为要分环境，比如
 * 桌面版把整个键盘的字母都当点按用。
 */

/**
 * 是不是打包出来的桌面版。
 *
 * 只认协议，不看 UA —— 判断依据必须**只有打包版才有**。
 * 一开始还加了 `navigator.userAgent` 里有没有 Electron，结果嵌在 Electron 里的浏览器
 * （各种应用内的 webview）UA 也带 Electron，网页版就被误判成桌面版了。
 */
export function isDesktopApp(): boolean {
  return location.protocol === 'app:';
}

declare global {
  interface Window {
    Capacitor?: { isNativePlatform?: () => boolean };
    androidBridge?: unknown;
  }
}

/**
 * 是不是 Capacitor 打包出来的手机 App（Android / iOS）。
 *
 * Android 的 WebView 源是 `https://localhost`，和网页版的 https 协议一模一样，
 * 不能只靠协议判断 —— 否则手机版会把「官方服务器」当成同源的 localhost/api。
 * Capacitor 原生运行时会在页面里注入 window.Capacitor，用它区分。
 */
export function isCapacitorApp(): boolean {
  try {
    const cap = window.Capacitor;
    if (cap && typeof cap.isNativePlatform === 'function') return cap.isNativePlatform();
    if (window.androidBridge) return true;
  } catch {
    // 某些环境访问 window.Capacitor 可能抛错，按网页处理
  }
  return location.protocol === 'capacitor:';
}

export type Platform = 'desktop' | 'mobile' | 'web';

/** 当前运行在哪个端：电脑安装版 / 手机 App / 浏览器网页 */
export function platformOf(): Platform {
  if (isDesktopApp()) return 'desktop';
  if (isCapacitorApp()) return 'mobile';
  return 'web';
}
