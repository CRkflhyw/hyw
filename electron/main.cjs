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
const { app, BrowserWindow, Menu, protocol, net } = require('electron');
const { join, normalize } = require('node:path');
const { pathToFileURL } = require('node:url');
const { existsSync, readdirSync } = require('node:fs');

const DIST = join(__dirname, '..', 'dist');
const ENTRY = 'app://hyw/index.html';

// 必须在 app ready 之前注册
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function fileFor(requestUrl) {
  const { pathname } = new URL(requestUrl);
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = normalize(join(DIST, rel));
  // 防目录穿越：解析后的路径必须还在 dist 里
  return file.startsWith(normalize(DIST)) ? file : null;
}

async function main() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    backgroundColor: '#05070c',
    title: 'hyw',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  Menu.setApplicationMenu(null);

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F5' || (input.key === 'r' && input.control)) {
      win.webContents.reload();
      event.preventDefault();
    }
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
          if (window.hyw) {
            const info = {
              ready: true,
              charts: window.hyw.library.map((l) => l.name),
              screen: window.hyw.screen(),
              // 桌面版应该自动开着整键盘输入，顺带在自检里确认一下
              fullKeyboard: window.hyw.input.fullKeyboard,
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
    app.exit(state.ready ? 0 : 2);
  }
}

app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const file = fileFor(request.url);
    if (!file) return new Response('400', { status: 400 });
    return net.fetch(pathToFileURL(file).toString());
  });
  main().catch((error) => {
    console.error(error);
    app.exit(1);
  });
});

app.on('window-all-closed', () => app.quit());
