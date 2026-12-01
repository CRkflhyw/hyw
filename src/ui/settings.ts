/**
 * 用户设置：判定偏移、演示模式、账号服务器地址。
 *
 * 偏移沿用老版本的键 `hyw.offset`（老界面上的 ± 按钮写的就是它），
 * 其余项放在 `hyw.settings` 里。两个都在 localStorage，换设备不会跟着走 ——
 * 偏移本来就和具体设备的音频路径有关，各设备分别校准更合理。
 */

import { isDesktopApp } from './platform';

const OFFSET_KEY = 'hyw.offset';
const SETTINGS_KEY = 'hyw.settings';

export interface Settings {
  /** 判定偏移，秒。正数表示谱面相对音乐更晚（音符看起来来得更晚） */
  offset: number;
  /** 演示模式：进谱面只按谱面播放一遍，不做判定、不出结算 */
  demoMode: boolean;
  /** 账号服务器地址，例如 http://192.168.1.15:8090。留空 = 跟着当前站点走 */
  serverUrl: string;
}

/**
 * 默认服务器地址：网页版就跑在同一个站点上（`/api`），
 * 但打包后的 App 里页面是 `app://` / `capacitor://` 本地协议，没有同源后端可用，
 * 所以留一个可以手填的地址。
 */
/** 桌面版自带的本机成绩服务端口（electron 主进程里起的那个） */
const LOCAL_SCORE_PORT = 8090;

export function defaultServerUrl(): string {
  // 网页版：同源的 /api（开发和预览服务器会把它转发到本机成绩服务）
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return `${location.origin}/api`;
  }
  // 桌面版：app 自己起了一个本机成绩服务，默认就用它（三端互通时再手填共享服务器）
  if (isDesktopApp()) return `http://127.0.0.1:${LOCAL_SCORE_PORT}/api`;
  // 手机版：本机没有服务，得填一台三端都连得到的
  return 'http://crkfl.ry.com/api';
}

function readSettings(): Settings {
  let parsed: Partial<Settings> = {};
  try {
    parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>;
  } catch {
    // 存坏了就当没存过
    parsed = {};
  }
  const offset = Number(localStorage.getItem(OFFSET_KEY) ?? NaN);
  return {
    offset: Number.isFinite(offset) ? offset : 0,
    demoMode: parsed.demoMode === true,
    serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
  };
}

export const settings: Settings = readSettings();

/** 存盘。传 patch 就先合并再存，返回合并后的完整设置。 */
export function saveSettings(patch: Partial<Settings> = {}): Settings {
  Object.assign(settings, patch);
  localStorage.setItem(OFFSET_KEY, String(settings.offset));
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ demoMode: settings.demoMode, serverUrl: settings.serverUrl }),
  );
  return settings;
}

/**
 * 账号接口的基地址，末尾不带斜杠。
 *
 * 设置里填的是**服务器地址**（`http://192.168.1.15:8090`），接口都挂在 `/api` 下面，
 * 所以这里统一补上；已经写了 `/api` 的也不会变成 `/api/api`。
 */
export function apiBase(): string {
  const raw = (settings.serverUrl.trim() || defaultServerUrl()).replace(/\/+$/, '');
  return /\/api$/.test(raw) ? raw : `${raw}/api`;
}
