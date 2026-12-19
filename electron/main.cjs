/**
 * Electron 外壳：把打包好的网页（dist/）当成桌面应用跑。
 *
 * 几个关键点：
 * - **用自定义协议 `app://` 加载，不用 file://**：Chromium 不允许 file:// 下加载
 *   ES module（会被 CORS 拦掉），直接白屏。regist 成 standard + secure 之后，
 *   页面就有一个正常的源，localStorage / Web Audio / fetch 都是常规行为。
 * - `backgroundThrottling: false`：窗口切到后台时不要掐掉 requestAnimationFrame，
 *   否则切出去再切回来谱面会跳帧。
 * - Electron 默认 `autoplayPolicy = no-user-gesture-required`，所以不用先点一下才出声。
 * - `HYW_SMOKE=1` 时启动后把页面里的状态打出来就退出，用于在无人值守环境里验证打包结果。
 */
const { app, BrowserWindow, Menu, ipcMain, protocol, net, screen, shell } = require('electron');
const { join, normalize, sep } = require('node:path');
const { pathToFileURL } = require('node:url');
const { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } = require('node:fs');

const DIST = join(__dirname, '..', 'dist');
const ENTRY = 'app://hyw/index.html';

// 自检跑在临时 userData 里：免得把测试用的窗口尺寸写进用户的配置
if (process.env.HYW_SMOKE === '1') {
  app.setPath('userData', join(app.getPath('temp'), `hyw-smoke-${process.pid}`));
}

/**
 * 上次的窗口尺寸记在这儿（Electron 自己的 userData 目录，不是网页的 localStorage）——
 * 这样下次开窗口直接就是那个尺寸，不会先按默认大小闪一下再改。
 * 设置页里的「分辨率」就是改它。
 */
const DEFAULT_SIZE = { width: 1280, height: 720 };
const MIN_SIZE = { width: 960, height: 540 };
/** 设置页里给的几档，随便填的数也接受，但会夹到屏幕工作区里 */
const PRESETS = [
  { width: 1280, height: 720 },
  { width: 1600, height: 900 },
  { width: 1920, height: 1080 },
];

function stateFile() {
  return join(app.getPath('userData'), 'window.json');
}

function loadWindowState() {
  try {
    const state = JSON.parse(readFileSync(stateFile(), 'utf8'));
    if (Number.isFinite(state.width) && Number.isFinite(state.height)) return state;
  } catch {
    // 没存过或者存坏了，用默认尺寸
  }
  return {};
}

let saveTimer = null;

function saveWindowState(win) {
  clearTimeout(saveTimer);
  // 拖动窗口边框会连着触发 resize，攒一下再写盘
  saveTimer = setTimeout(() => {
    if (win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    writeFileSync(
      stateFile(),
      JSON.stringify({ width, height, fullScreen: win.isFullScreen() }, null, 2),
    );
  }, 400);
}

function currentSizePayload(win) {
  const [width, height] = win.getContentSize();
  return { width, height, fullScreen: win.isFullScreen(), presets: PRESETS };
}

// 必须在 app ready 之前注册
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function fileFor(requestUrl) {
  try {
    const { pathname } = new URL(requestUrl);
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = normalize(join(DIST, rel));
    const root = normalize(DIST);
    // 防目录穿越：解析后的路径必须在 dist 目录里，且不能只是同前缀的兄弟目录（dist2 之类）；
    // 文件不存在也要返回 null —— 否则 app://hyw/imports/... 会被这里抢先接走，
    // 变成一个读不到的 dist 路径（表现就是导入的谱面加载不出来）
    return (file === root || file.startsWith(root + sep)) && existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** 导入的谱面存这儿：userData 下的 charts 目录（真文件夹，文件管理器里能看到） */
function CHARTS_DIR() {
  return join(app.getPath('userData'), 'charts');
}

/** 只留文件名，挡掉路径分隔符和 ..，并且必须以 .pez 结尾 */
function safeChartFileName(name) {
  const base = String(name).replace(/^.*[\\/]/, '').trim();
  if (base === '' || base.includes('..')) return null;
  const withExt = /.pez$/i.test(base) ? base : `${base}.pez`;
  return /[<>:"|?*]/.test(withExt) ? null : withExt;
}

function listSavedCharts() {
  try {
    mkdirSync(CHARTS_DIR(), { recursive: true });
  } catch {
    return [];
  }
  return readdirSync(CHARTS_DIR())
    .filter((file) => /.pez$/i.test(file))
    .map((file) => ({
      name: file.replace(/.pez$/i, ''),
      file,
      url: `app://hyw/imports/${encodeURIComponent(file)}`,
    }));
}

/** app://hyw/imports/<文件名> → userData/charts/<文件名> */
function importedChartFile(requestUrl) {
  try {
    const { pathname } = new URL(requestUrl);
    const prefix = '/imports/';
    const rel = decodeURIComponent(pathname);
    if (!rel.startsWith(prefix)) return null;
    const file = safeChartFileName(rel.slice(prefix.length));
    if (!file) return null;
    const full = join(CHARTS_DIR(), file);
    return existsSync(full) ? full : null;
  } catch {
    return null;
  }
}

async function main() {
  const saved = loadWindowState();
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const clamp = (value, min, max) => Math.min(Math.max(Number(value) || min, min), max);
  const width = clamp(saved.width ?? DEFAULT_SIZE.width, MIN_SIZE.width, workArea.width);
  const height = clamp(saved.height ?? DEFAULT_SIZE.height, MIN_SIZE.height, workArea.height);

  const win = new BrowserWindow({
    width,
    height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    // width/height 指的是画面区域（不含标题栏）——设置页里的「分辨率」就是它
    useContentSize: true,
    backgroundColor: '#05070c',
    title: 'hyw',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  Menu.setApplicationMenu(null);
  if (saved.fullScreen) win.setFullScreen(true);

  // 设置页 ←→ 窗口：尺寸变化同步给页面，并把尺寸记到 userData 里，下次开窗就是这么大
  const notifySize = () => {
    if (win.isDestroyed()) return;
    win.webContents.send('hyw:window-changed', currentSizePayload(win));
    saveWindowState(win);
  };
  win.on('resize', notifySize);
  win.on('enter-full-screen', notifySize);
  win.on('leave-full-screen', notifySize);

  ipcMain.handle('hyw:window-size', () => currentSizePayload(win));
  ipcMain.handle('hyw:set-window-size', (_event, size) => {
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const targetWidth = clamp(size?.width, MIN_SIZE.width, area.width);
    const targetHeight = clamp(size?.height, MIN_SIZE.height, area.height);
    if (win.isFullScreen()) win.setFullScreen(false);
    // 先挪回屏幕内再改尺寸：窗口原本贴在右边时，从 1280 拉到 1920 会有一半顶出屏幕
    const bounds = win.getBounds();
    const x = Math.min(Math.max(bounds.x, area.x), Math.max(area.x, area.x + area.width - targetWidth));
    const y = Math.min(Math.max(bounds.y, area.y), Math.max(area.y, area.y + area.height - targetHeight));
    win.setPosition(x, y);
    win.setContentSize(targetWidth, targetHeight);
    return currentSizePayload(win);
  });
  ipcMain.handle('hyw:set-full-screen', (_event, on) => {
    win.setFullScreen(Boolean(on));
    return currentSizePayload(win);
  });

  // 导入的谱面：存进 userData/charts（真的文件夹），并通过 app://hyw/imports/<文件> 读回来
  ipcMain.handle('hyw:charts-list', () => listSavedCharts());
  ipcMain.handle('hyw:charts-save', (_event, payload) => {
    const file = safeChartFileName(payload?.name ?? '');
    if (!file) throw new Error('谱面文件名不对');
    const bytes = payload?.bytes;
    if (!bytes) throw new Error('没收到谱面内容');
    mkdirSync(CHARTS_DIR(), { recursive: true });
    // 重名不覆盖：加 -2、-3 这样的后缀，免得手滑把以前导入的顶掉
    let target = join(CHARTS_DIR(), file);
    for (let i = 2; existsSync(target); i++) {
      target = join(CHARTS_DIR(), file.replace(/\.pez$/i, '') + `-${i}.pez`);
    }
    writeFileSync(target, Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)));
    return listSavedCharts();
  });
  ipcMain.handle('hyw:charts-remove', (_event, name) => {
    const file = safeChartFileName(String(name ?? ''));
    if (file) {
      try {
        unlinkSync(join(CHARTS_DIR(), file));
      } catch {
        // 文件不在了就算了，返回最新列表即可
      }
    }
    return listSavedCharts();
  });
  ipcMain.handle('hyw:charts-reveal', () => shell.openPath(CHARTS_DIR()));

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F5') {
      // 只留 F5 刷新；Ctrl+R 会让人按 R 时误触重载（打歌时看起来像突然暂停），去掉
      win.webContents.reload();
      event.preventDefault();
    }
  });

  // 桌面版自带本机成绩服务：登录已有账号 / 云成绩不用另开终端跑 npm run server。
  // 注册 / 绑定 / 删除 / 找回都要邮箱验证码，所以本机服务要有 SMTP 配置才能发信；
  // 默认连官方服务器（那边已配置发信），本机服务是离线 / 自建时的备选。
  // 8090 被占（比如已经手动起了一个）就跳过。server 目录通过 extraResources 放在 asar 外面，能直接 import。
  let scoreService = null;
  let localServerNote = process.env.HYW_NO_LOCAL_SERVER === '1' ? 'disabled' : 'started';
  if (process.env.HYW_NO_LOCAL_SERVER !== '1') {
    const entry = app.isPackaged
      ? join(process.resourcesPath, 'server', 'index.mjs')
      : join(__dirname, '..', 'server', 'index.mjs');
    try {
      const { startScoreServer } = await import(pathToFileURL(entry).href);
      scoreService = await startScoreServer({
        port: Number(process.env.HYW_API_PORT ?? 8090),
        host: '127.0.0.1',
        // SQLite；旁边的旧 scores.json 首次启动会自动导入
        db: join(app.getPath('userData'), 'scores.db'),
        quiet: true,
      });
      console.log(`本机成绩服务：${scoreService.url}`);
    } catch (err) {
      const code = err && err.code;
      // Windows 上 0.0.0.0:8090 已经被别的进程监听时，再绑 127.0.0.1 可能报
      // EACCES 而不是 EADDRINUSE（开发机上同时开着公网服务就会这样）。
      // 两种都按「端口被占用，用现成的」处理，不要误报成成绩服务启动失败。
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        localServerNote = 'port-busy（用现成的那个）';
        console.log('8090 上已经有成绩服务在跑，用现成的那个');
      }
      else {
        localServerNote = `failed: ${err && err.message}`;
        console.warn('成绩服务没能起来（账号功能可能不可用）：', err);
      }
    }
  }
  app.on('will-quit', () => {
    if (scoreService) scoreService.close();
  });

  if (!existsSync(join(DIST, 'index.html'))) {
    console.error(`dist/index.html 不存在（${DIST}）——先跑 npm run build`);
    app.exit(1);
    return;
  }
  await win.loadURL(ENTRY);

  if (process.env.HYW_SMOKE === '1') {
    // 自检：等页面里的脚本跑起来，把谱面库和渲染状态打出来
    const state = await win.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const deadline = Date.now() + 20000;
        const tick = () => {
          // 桌面桥的初始化是异步的（要先问主进程），等它画完再看设置页那一块
          const bridgeReady = !window.hywDesktop || (window.hyw && window.hyw.desktop());
          if (window.hyw && bridgeReady) {
            const info = {
              ready: true,
              charts: window.hyw.library.map((l) => l.name),
              screen: window.hyw.screen(),
              // 桌面版应该自动开着整键盘输入，顺带在自检里确认一下
              fullKeyboard: window.hyw.input.fullKeyboard,
              // 分辨率的设置块只有桌面版才有
              windowBlockHidden: document.getElementById('setting-window').hidden,
              // 打包版的默认服务器应该是官方公共地址（app:// 没有同源后端）
              defaultServer: window.hyw.account().defaultServerUrl,
            };
            resolve(info);
          } else if (Date.now() > deadline) {
            resolve({ ready: false, title: document.title, body: document.body ? document.body.innerText.slice(0, 80) : null });
          } else setTimeout(tick, 300);
        };
        tick();
      })
    `);
    console.log('SMOKE ' + JSON.stringify(state));

    // 顺手验一下桌面桥：窗口尺寸读得到、也改得动（HYW_SMOKE_SIZE=1600x900 时顺便改一次）
    const sizeBefore = await win.webContents.executeJavaScript(
      'window.hywDesktop ? window.hywDesktop.windowSize() : null',
    );
    let sizeAfter = null;
    const wanted = process.env.HYW_SMOKE_SIZE;
    if (wanted && sizeBefore) {
      const [w, h] = wanted.split('x').map(Number);
      sizeAfter = await win.webContents.executeJavaScript(
        `window.hywDesktop.setWindowSize(${w}, ${h})`,
      );
    }
    console.log('SMOKE-WINDOW ' + JSON.stringify({ sizeBefore, sizeAfter }));

    // 顺带验一下谱面文件夹那条链路：存进去 → 列出来 → 再用 app:// 读回来
    let charts = null;
    if (process.env.HYW_SMOKE_CHARTS === '1' && sizeBefore) {
      charts = await win.webContents.executeJavaScript(`(async () => {
        const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
        const saved = await window.hywDesktop.charts.save('smoke-test.pez', bytes);
        const list = await window.hywDesktop.charts.list();
        const hit = list.find((item) => item.name.startsWith('smoke-test'));
        const res = await fetch(hit.url);
        const back = new Uint8Array(await res.arrayBuffer());
        return { saved: saved.map((item) => item.name), list: list.map((item) => item.name), bytes: Array.from(back) };
      })()`);
    }
    console.log('SMOKE-CHARTS ' + JSON.stringify(charts));

    // 本机成绩服务：起没起来、/api/health 通不通
    let localServer = { note: localServerNote };
    if (typeof scoreService !== 'undefined' && scoreService) {
      try {
        const res = await fetch(`${scoreService.url}/health`);
        const body = await res.json();
        localServer = { note: localServerNote, url: scoreService.url, status: res.status, ok: body.ok, users: body.users };
      } catch (err) {
        localServer = { note: localServerNote, url: scoreService.url, error: String(err) };
      }
    }
    console.log('SMOKE-LOCAL-SERVER ' + JSON.stringify(localServer ?? { note: localServerNote }));

    app.exit(state.ready ? 0 : 2);
  }
}

app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    try {
      const file = fileFor(request.url) ?? importedChartFile(request.url);
      if (!file) return new Response('400', { status: 400 });
      return net.fetch(pathToFileURL(file).toString());
    } catch {
      return new Response('400', { status: 400 });
    }
  });
  main().catch((error) => {
    console.error(error);
    app.exit(1);
  });
});

app.on('window-all-closed', () => app.quit());
