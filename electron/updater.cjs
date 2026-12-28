/**
 * 桌面版自动更新。
 *
 * 流程（不依赖额外 npm 包）：
 *   1. 启动后自动查 GitHub Releases 最新版本（API 失败时退回 releases/latest 重定向）；
 *   2. 发现新版本后自动在后台下载安装包到 userData/updates（带进度）；
 *   3. Windows 下载完成后点「立即更新」会静默运行 NSIS 安装程序并退出当前进程；
 *      Linux 下载 .deb 后点「立即更新」用系统默认程序打开安装包。
 *
 * 只用固定的官方仓库地址，避免任意 URL 下载/执行带来的风险。
 */
const { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const logic = require('./update-logic.cjs');

function setupUpdater({ app, win, net, shell, ipcMain }) {
  const state = {
    current: app.getVersion(),
    latest: null,
    hasUpdate: false,
    status: 'idle', // idle | checking | available | downloading | ready | up-to-date | error
    progress: null,
    error: null,
    assetName: null,
    assetUrl: null,
    downloaded: null,
    releaseUrl: `https://github.com/${logic.OWNER}/${logic.REPO}/releases`,
    platform: process.platform,
    canInstall: false,
  };

  let activeDownload = null;
  let activeCheck = null;

  function broadcast() {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('hyw:update-state-changed', { ...state });
  }

  function updatesDir() {
    return join(app.getPath('userData'), 'updates');
  }

  function fetchWithTimeout(url, options = {}) {
    const timeout = options.timeout ?? 10000;
    return net.fetch(url, {
      ...options,
      headers: {
        'User-Agent': `hyw/${app.getVersion()}`,
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(timeout),
    });
  }

  /** 查最新 Release：优先 GitHub API，限流/不可用时退回 releases/latest 的 302 地址 */
  async function fetchLatestRelease() {
    try {
      const res = await fetchWithTimeout(logic.latestApiUrl(), {
        headers: { Accept: 'application/vnd.github+json' },
        timeout: 10000,
      });
      if (res.ok) {
        const data = await res.json();
        const tag = data && typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
        if (logic.isValidTag(tag) && !data.draft && !data.prerelease) {
          const assets = Array.isArray(data.assets)
            ? data.assets
                .filter((asset) => asset && typeof asset.name === 'string' && typeof asset.browser_download_url === 'string')
                .map((asset) => ({ name: asset.name, url: asset.browser_download_url }))
            : [];
          return { tag, assets };
        }
      }
    } catch {
      // 忽略 API 失败，退回下面的 releases/latest 重定向
    }

    const res = await fetchWithTimeout(logic.latestReleasePageUrl(), {
      redirect: 'follow',
      timeout: 15000,
    });
    if (!res.ok) throw new Error(`检查更新失败（HTTP ${res.status}）`);
    // Electron 的 net.fetch 在重定向后 response.url 可能为空，所以再解析一次页面 HTML
    const html = await res.text();
    const tag = logic.tagFromReleaseUrl(res.url) || logic.tagFromReleaseHtml(html);
    if (!tag) throw new Error('找不到最新版本号');
    return { tag, assets: [] };
  }

  function resetToIdle() {
    state.latest = null;
    state.hasUpdate = false;
    state.status = 'idle';
    state.progress = null;
    state.error = null;
    state.assetName = null;
    state.assetUrl = null;
    state.downloaded = null;
    state.canInstall = false;
  }

  async function downloadUpdate() {
    if (activeDownload) return activeDownload;
    const { assetUrl, assetName } = state;
    if (!assetUrl || !assetName) {
      state.status = 'error';
      state.error = '没有可下载的更新安装包';
      broadcast();
      return { ...state };
    }

    activeDownload = (async () => {
      const dir = updatesDir();
      const dest = join(dir, assetName);
      const tmp = `${dest}.download`;
      mkdirSync(dir, { recursive: true });
      state.status = 'downloading';
      state.progress = 0;
      state.error = null;
      state.canInstall = false;
      broadcast();

      try {
        const res = await fetchWithTimeout(assetUrl, {
          redirect: 'follow',
          timeout: 10 * 60 * 1000,
        });
        if (!res.ok || !res.body) throw new Error(`下载更新失败（HTTP ${res.status}）`);
        const total = Number(res.headers.get('content-length')) || 0;
        let received = 0;
        let lastBroadcast = 0;

        const counter = new Transform({
          transform(chunk, _encoding, callback) {
            received += chunk.length;
            const now = Date.now();
            if (now - lastBroadcast > 150) {
              lastBroadcast = now;
              state.progress = total ? Math.min(99, Math.round((received / total) * 100)) : null;
              broadcast();
            }
            callback(null, chunk);
          },
        });

        try {
          rmSync(tmp, { force: true });
        } catch {
          // 清理残留失败不影响重新下载
        }
        await pipeline(Readable.fromWeb(res.body), counter, createWriteStream(tmp));
        if (total && received !== total) {
          throw new Error(`下载不完整（${received}/${total} 字节）`);
        }
        if (received < 1024) throw new Error('下载的更新文件不对');
        renameSync(tmp, dest);

        state.status = 'ready';
        state.progress = 100;
        state.downloaded = dest;
        state.canInstall = true;
        broadcast();
      } catch (err) {
        try {
          rmSync(tmp, { force: true });
        } catch {
          // 忽略清理错误
        }
        state.status = 'error';
        state.error = err instanceof Error ? err.message : String(err);
        state.progress = null;
        state.canInstall = false;
        broadcast();
      } finally {
        activeDownload = null;
      }
      return { ...state };
    })();

    return activeDownload;
  }

  async function runCheck() {
    // 正在下载时不要重新检查，免得把下载状态冲掉
    if (state.status === 'downloading') return { ...state };

    state.status = 'checking';
    state.error = null;
    state.progress = null;
    broadcast();

    try {
      const release = await fetchLatestRelease();
      const tag = release.tag;
      state.latest = tag;
      state.releaseUrl = logic.releaseUrlFor(tag);

      if (logic.compareVersions(tag, state.current) <= 0) {
        state.hasUpdate = false;
        state.status = 'up-to-date';
        state.assetName = null;
        state.assetUrl = null;
        state.downloaded = null;
        state.canInstall = false;
        state.progress = null;
        broadcast();
        return { ...state };
      }

      state.hasUpdate = true;
      const assetName = logic.assetNameFor(process.platform, tag);
      const asset = assetName
        ? release.assets.find((item) => item.name === assetName)
        : null;
      state.assetName = assetName;
      state.assetUrl = asset?.url || (assetName ? logic.assetUrlFor(tag, process.platform) : null);

      if (!assetName || !state.assetUrl) {
        // 当前平台没有对应安装包（比如 Web/macOS），只报有更新
        state.status = 'available';
        state.progress = null;
        state.downloaded = null;
        state.canInstall = false;
        broadcast();
        return { ...state };
      }

      const dest = join(updatesDir(), assetName);
      if (existsSync(dest) && statSync(dest).size > 1024) {
        state.status = 'ready';
        state.progress = 100;
        state.downloaded = dest;
        state.canInstall = true;
        broadcast();
        return { ...state };
      }

      state.status = 'available';
      state.progress = null;
      state.downloaded = null;
      state.canInstall = false;
      broadcast();
      // 自动下载在后台进行，UI 通过状态事件看到进度
      void downloadUpdate();
      return { ...state };
    } catch (err) {
      state.status = 'error';
      state.error = err instanceof Error ? err.message : String(err);
      state.progress = null;
      broadcast();
      return { ...state };
    }
  }

  /**
   * 检查更新。正在检查时复用同一个 Promise：
   * 自动检查和手动点按钮撞在一起时，手动那一下也能等到结果并给出反馈。
   */
  function checkForUpdates() {
    if (activeCheck) return activeCheck;
    activeCheck = runCheck().finally(() => {
      activeCheck = null;
    });
    return activeCheck;
  }

  async function installUpdate() {
    if (!state.canInstall || !state.downloaded) {
      return { ok: false, error: '还没有可安装的更新，请先检查更新' };
    }
    const file = state.downloaded;
    if (!existsSync(file)) {
      state.status = 'error';
      state.error = '更新文件不见了，请重新检查更新';
      state.canInstall = false;
      state.downloaded = null;
      broadcast();
      return { ok: false, error: state.error };
    }

    if (process.platform === 'win32') {
      if (!app.isPackaged) {
        shell.showItemInFolder(file);
        return { ok: false, error: '开发模式不会自动安装，已打开安装包所在文件夹' };
      }
      const child = spawn(file, ['/S'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      setTimeout(() => app.quit(), 600);
      return { ok: true };
    }

    if (process.platform === 'linux') {
      const error = await shell.openPath(file);
      if (error) {
        shell.showItemInFolder(file);
        return { ok: false, error };
      }
      return { ok: true };
    }

    return { ok: false, error: '当前平台不支持自动安装更新' };
  }

  ipcMain.handle('hyw:update-state', () => ({ ...state }));
  ipcMain.handle('hyw:update-check', () => checkForUpdates());
  ipcMain.handle('hyw:update-install', () => installUpdate());

  function start() {
    if (process.env.HYW_SMOKE === '1' || process.env.HYW_NO_UPDATE_CHECK === '1') return;
    const timer = setTimeout(() => {
      void checkForUpdates().catch(() => {});
    }, 2500);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return { state, start, checkForUpdates, installUpdate, resetToIdle };
}

module.exports = { setupUpdater };
