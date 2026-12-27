/**
 * 桌面版（打包出来的 exe / .deb）才有的能力。
 *
 * Electron 通过 preload 把 `window.hywDesktop` 挂到页面上；网页版和手机版没有这个桥，
 * 相关的界面（窗口分辨率、把谱面存进文件夹）靠它来判断，不用猜环境。
 */

export interface WindowSizeState {
  /** 画面区域（不含标题栏、边框），单位像素 */
  width: number;
  height: number;
  fullScreen: boolean;
  /** 是否最大化（最大化时下面两档不会高亮） */
  maximized?: boolean;
  /** 主进程按当前屏幕可用区域算好的几档可选尺寸 */
  presets?: { width: number; height: number }[];
}

/** userData/charts 里的一张谱面 */
export interface DesktopChartFile {
  /** 不带扩展名的名字 */
  name: string;
  file: string;
  /** app://hyw/imports/... —— 页面直接 fetch 就能拿到字节 */
  url: string;
}

export interface DesktopChartsBridge {
  list(): Promise<DesktopChartFile[]>;
  save(name: string, bytes: ArrayBuffer): Promise<DesktopChartFile[]>;
  remove(name: string): Promise<DesktopChartFile[]>;
  /** 在文件管理器里打开谱面文件夹 */
  reveal(): Promise<string>;
}

export interface UpdateState {
  /** 当前应用版本（不含 v 前缀），例如 3.1.6 */
  current: string;
  /** 最新 Release 的标签，例如 v3.1.7 */
  latest: string | null;
  hasUpdate: boolean;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error';
  /** 下载进度 0~100；不知道总大小时为 null */
  progress: number | null;
  error: string | null;
  assetName: string | null;
  assetUrl: string | null;
  downloaded: string | null;
  releaseUrl: string;
  platform: string;
  canInstall: boolean;
}

export interface UpdateInstallResult {
  ok: boolean;
  error?: string;
}

export interface DesktopUpdatesBridge {
  state(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  install(): Promise<UpdateInstallResult>;
  onState(callback: (state: UpdateState) => void): void;
}

export interface DesktopBridge {
  windowSize(): Promise<WindowSizeState>;
  setWindowSize(width: number, height: number): Promise<WindowSizeState>;
  setFullScreen(on: boolean): Promise<WindowSizeState>;
  onWindowChange(callback: (state: WindowSizeState) => void): void;
  /** 导入的谱面存进 userData/charts；网页版没有这个桥，改存浏览器里（见 ui/chartStore.ts） */
  charts?: DesktopChartsBridge;
  /** 自动更新（桌面版才有；网页 / 手机版没有这个桥） */
  updates?: DesktopUpdatesBridge;
}

declare global {
  interface Window {
    hywDesktop?: DesktopBridge;
  }
}

export function desktopWindow(): DesktopBridge | undefined {
  return window.hywDesktop;
}

export function desktopCharts(): DesktopChartsBridge | undefined {
  return window.hywDesktop?.charts;
}
