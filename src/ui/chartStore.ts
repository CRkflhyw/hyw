/**
 * 导入的谱面存哪儿。
 *
 * - **桌面版**（打包的 exe / AppImage）：存进 app 的 `userData/charts` 目录，是真正的文件夹，
 *   文件管理器里能看到、能直接拖进拖出（设置页里有「打开谱面文件夹」的入口）。
 * - **网页版 / 手机版**：浏览器不给网页写磁盘，只能存进 IndexedDB —— 效果一样（刷新、关掉再开都还在），
 *   但换浏览器或者清站点数据就没了。
 *
 * 两边在界面上长得一样：拿到的都是 `{ name, url }`，url 可以直接 fetch 出 .pez 的字节。
 */

import { desktopCharts } from './desktop';

export interface SavedChart {
  /** 不带扩展名的名字（谱面库里显示的就是它） */
  name: string;
  /** 能直接 fetch 的地址 */
  url: string;
}

export type ChartStorageKind = 'folder' | 'browser';

export function chartStorageKind(): ChartStorageKind {
  return desktopCharts() ? 'folder' : 'browser';
}

export function chartStorageHint(): string {
  return chartStorageKind() === 'folder'
    ? '导入的谱面会存进本机的谱面文件夹（设置里可以打开）'
    : '导入的谱面会存在浏览器里（换浏览器或清站点数据会丢）';
}

// —————————————— 网页版：IndexedDB ——————————————

const DB_NAME = 'hyw-charts';
const STORE = 'charts';

interface StoredChart {
  name: string;
  blob: Blob;
  savedAt: number;
}

/** name → objectURL，删除时要 revoke，免得一直占着内存 */
const blobUrls = new Map<string, string>();

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('打不开浏览器数据库'));
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('浏览器数据库操作失败'));
        tx.oncomplete = () => db.close();
      }),
  );
}

async function browserList(): Promise<SavedChart[]> {
  const rows = await run<StoredChart[]>('readonly', (store) => store.getAll() as IDBRequest<StoredChart[]>);
  return rows
    .sort((a, b) => a.savedAt - b.savedAt)
    .map((row) => {
      let url = blobUrls.get(row.name);
      if (!url) {
        url = URL.createObjectURL(row.blob);
        blobUrls.set(row.name, url);
      }
      return { name: row.name, url };
    });
}

async function browserSave(name: string, bytes: ArrayBuffer): Promise<void> {
  const blob = new Blob([bytes], { type: 'application/zip' });
  const row: StoredChart = { name, blob, savedAt: Date.now() };
  await run('readwrite', (store) => store.put(row));
  const old = blobUrls.get(name);
  if (old) URL.revokeObjectURL(old);
  blobUrls.set(name, URL.createObjectURL(blob));
}

async function browserRemove(name: string): Promise<void> {
  await run('readwrite', (store) => store.delete(name));
  const url = blobUrls.get(name);
  if (url) {
    URL.revokeObjectURL(url);
    blobUrls.delete(name);
  }
}

// —————————————— 对外的三个方法 ——————————————

export async function listSavedCharts(): Promise<SavedChart[]> {
  const bridge = desktopCharts();
  if (bridge) {
    const files = await bridge.list();
    return files.map((file) => ({ name: file.name, url: file.url }));
  }
  return browserList();
}

/**
 * 存一张谱面。名字里带路径分隔符会被清掉；重名不覆盖（桌面版加 -2 后缀，浏览器里按名字覆盖）。
 * 返回存完之后的列表。
 */
export async function saveChart(name: string, bytes: ArrayBuffer): Promise<SavedChart[]> {
  const bridge = desktopCharts();
  if (bridge) {
    const files = await bridge.save(name, bytes);
    return files.map((file) => ({ name: file.name, url: file.url }));
  }
  await browserSave(normalizeName(name), bytes);
  return browserList();
}

export async function removeSavedChart(name: string): Promise<SavedChart[]> {
  const bridge = desktopCharts();
  if (bridge) {
    const files = await bridge.remove(name);
    return files.map((file) => ({ name: file.name, url: file.url }));
  }
  await browserRemove(name);
  return browserList();
}

/** 去掉扩展名和路径，剩下的当名字用 */
export function normalizeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? raw;
  return base.replace(/\.pez$/i, '').trim() || '谱面';
}
