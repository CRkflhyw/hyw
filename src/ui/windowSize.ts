/**
 * 桌面版的「窗口分辨率」设置。
 *
 * 打包出来的 exe 里，Electron 通过 preload 把 `window.hywDesktop` 挂到页面上；
 * 网页版和手机版没有这个桥，设置里那一块就整个不显示 —— 靠它来判断，不用猜环境。
 */

export interface WindowSizeState {
  /** 画面区域（不含标题栏、边框），单位像素 */
  width: number;
  height: number;
  fullScreen: boolean;
  /** 主进程给的几档可选尺寸 */
  presets?: { width: number; height: number }[];
}

export interface DesktopBridge {
  windowSize(): Promise<WindowSizeState>;
  setWindowSize(width: number, height: number): Promise<WindowSizeState>;
  setFullScreen(on: boolean): Promise<WindowSizeState>;
  onWindowChange(callback: (state: WindowSizeState) => void): void;
}

declare global {
  interface Window {
    hywDesktop?: DesktopBridge;
  }
}

export function desktopWindow(): DesktopBridge | undefined {
  return window.hywDesktop;
}
