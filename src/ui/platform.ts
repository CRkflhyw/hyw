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
