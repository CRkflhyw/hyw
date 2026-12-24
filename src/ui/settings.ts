import { isCapacitorApp } from './platform';

/**
 * 用户设置：判定偏移、演示模式、账号服务器地址。
 *
 * 偏移沿用老版本的键 `hyw.offset`（老界面上的 ± 按钮写的就是它），
 * 其余项放在 `hyw.settings` 里。两个都在 localStorage，换设备不会跟着走 ——
 * 偏移本来就和具体设备的音频路径有关，各设备分别校准更合理。
 */

const OFFSET_KEY = 'hyw.offset';
const SETTINGS_KEY = 'hyw.settings';

export interface Settings {
  /** 判定偏移，秒。正数表示谱面相对音乐更晚（音符看起来来得更晚） */
  offset: number;
  /** 演示模式（Auto Play）：自动演奏并出结算，成绩不计入纪录 */
  demoMode: boolean;
  /** 账号服务器地址，例如 http://192.168.1.15:8090。留空 = 官方服务器（网页版是同源 /api） */
  serverUrl: string;
}

/**
 * 官方公共服务器：打包出来的桌面版 / 手机版**默认都连它**。
 * 玩家装上就能注册，三端登录同一个账号，成绩跟着走。
 *
 * 想换成自己的服务器：构建时设 `VITE_HYW_API=http://你的地址/api`，
 * 或者在「设置 → 服务器地址」里手填（手填的优先）。
 *
 * 官方服务走域名 + HTTPS（https://crkflry.me/api），网页版和接口同源。
 */
const OFFICIAL_SERVER = (
  (import.meta.env.VITE_HYW_API as string | undefined)?.trim() || 'https://crkflry.me/api'
).replace(/\/+$/, '');

export function defaultServerUrl(): string {
  // 打包版（桌面 app://、手机 capacitor:// 或 Android 的 https://localhost）没有同源后端，
  // 连官方公共服务器。手机端必须先判断，不然 Android 的 https://localhost 会被当成网页版。
  if (isCapacitorApp() || location.protocol === 'app:') {
    return OFFICIAL_SERVER;
  }
  // 网页版：同源的 /api —— 开发和预览服务器会把它代理到本机成绩服务；
  // 自己部署网页时，把 /api 反代到成绩服务就行
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return `${location.origin}/api`;
  }
  return OFFICIAL_SERVER;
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
 *
 * 只写了主机/端口（`192.168.1.15:8090`）时补 `http://` —— 不补的话 fetch 会把它当成
 * 当前站点下的相对路径，结果是拿网页当接口数据，报一句看不懂的 JSON 解析错误。
 */
export function apiBase(): string {
  let raw = (settings.serverUrl.trim() || defaultServerUrl()).replace(/\/+$/, '');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !raw.startsWith('/')) {
    raw = `http://${raw}`;
  }
  return /\/api$/.test(raw) ? raw : `${raw}/api`;
}
