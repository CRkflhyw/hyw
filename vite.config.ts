import { defineConfig, type Plugin } from 'vite';
import { startScoreServer } from './server/index.mjs';

/*
 * 把 /api 转发到本机的成绩服务（默认 8090，可用 HYW_API 换）。
 *
 * 网页版「服务器地址」留空时用的就是同源的 /api。没有这条代理时 vite 会拿 SPA 兜底
 * 返回 index.html（200 + text/html），客户端一解析就炸 —— 表现就是「注册不了账号」。
 * 开代理之后，本机起的网页版（含局域网 / 隧道 / 域名访问）留空地址也能直接用。
 */
const apiProxy = {
  '/api': {
    target: process.env.HYW_API ?? 'http://127.0.0.1:8090',
    changeOrigin: true,
  },
};

/**
 * 起开发 / 预览服务器时，顺手把**本机成绩服务**也拉起来。
 *
 * 以前要另开一个终端跑 `npm run server` 才能注册账号，忘了开就是「注册失败」——
 * 现在 `npm run dev` 一条命令全有；8090 上已经有服务在跑（比如手动起的）就跳过，
 * 用 HYW_API 指向别处的服务器时也不起。
 *
 * 放在模块级：改 vite 配置会重启服务器，重启时复用同一个实例，不会越起越多。
 */
let scoreService: Awaited<ReturnType<typeof startScoreServer>> | null = null;

function scoreServerPlugin(): Plugin {
  const start = async (): Promise<void> => {
    if (scoreService || process.env.HYW_API) return;
    try {
      scoreService = await startScoreServer({
        port: Number(process.env.HYW_API_PORT ?? 8090),
        host: '127.0.0.1',
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      // Windows 上已有进程监听 0.0.0.0:8090 时，绑 127.0.0.1 可能报 EACCES 而不是 EADDRINUSE
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        console.log('[hyw] 8090 上已经有成绩服务在跑，直接用那个');
      } else {
        console.warn('[hyw] 本机成绩服务没能起来（账号相关的功能会不可用）：', err);
      }
    }
  };

  return {
    name: 'hyw-score-server',
    configureServer: start,
    configurePreviewServer: start,
  };
}

export default defineConfig({
  plugins: [scoreServerPlugin()],
  /*
   * 资源用相对路径引用。桌面版（Electron）通过自定义协议加载 index.html，
   * 绝对路径（/assets/...）在那里解析不到；相对路径在网页、Capacitor、Electron 里都成立。
   */
  base: './',

  /*
   * 打包产物的预览服务器：给「别的设备/外网访问」用。
   * 开发服务器走隧道不现实（每个模块一次请求、还有几 MB 的预打包依赖），
   * 而打包产物只有几个请求，手机和隧道都轻松。
   */
  preview: {
    port: 4173,
    strictPort: true,
    allowedHosts: ['crkfl.ry.com', '.ry.com', '.lhr.life', '.trycloudflare.com'],
    proxy: apiProxy,
  },

  server: {
    /*
     * 直接跑在 80 端口：这样对外用的地址是干净的 http://crkfl.ry.com/ 而不是带 :5173 的。
     * strictPort 让它宁可启动失败也不偷偷换端口 —— 否则「域名打开是别的服务」这种问题很难查。
     * 80 被占用时用 `npm run dev -- --port 5173` 临时换端口即可。
     */
    port: 80,
    strictPort: true,

    /*
     * 监听所有网卡。三个作用：
     *   1. 局域网里用手机直接开 http://<本机IP>/ 测试（音游的触屏手感只能在真机上试）
     *   2. 内网穿透工具（frp 等）回源。默认只绑 localhost 时它连 127.0.0.1 会连接失败
     *   3. 配合 hosts 里的 `127.0.0.1 crkfl.ry.com`，本机可以直接用域名访问
     */
    host: true,

    /*
     * 打包产物和测试用的临时文件不归开发服务器管。盯着它们只会拖垮 watcher：
     * electron-builder 写 dist-exe、无头浏览器写 .tmp 时都触发过大量 EBUSY 文件监听错误。
     */
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/dist-exe/**', '**/.tmp/**'],
    },

    /*
     * Vite 会校验请求的 Host 头以防 DNS rebinding，不认识的域名直接返回
     * 「Blocked request. This host is not allowed.」。
     * 穿透用的域名要在这里列出来（以 . 开头表示连同子域名一起放行）。
     *
     * - crkfl.ry.com：自己的域名
     * - .lhr.life / .trycloudflare.com：两条免费隧道的域名。
     *   cloudflared 在本机走不通（校园网代理挡掉了到 Cloudflare 边缘的 TLS），
     *   lhr.life 那条是 SSH 反向隧道（`ssh -R 80:localhost:80 nokey@localhost.run`）
     */
    allowedHosts: [
      'crkfl.ry.com',
      '.ry.com',
      '.lhr.life',
      '.trycloudflare.com',
    ],

    // 成绩服务的同源入口（见文件开头 apiProxy 的说明）
    proxy: apiProxy,

    /*
     * 如果穿透后页面上 HMR（热更新）连不上、控制台报 websocket 错误，
     * 多半是隧道对外的协议/端口和内部不一致（比如对外是 https 443）。
     * 那时候把下面这段打开，端口改成隧道对外的那个：
     *   hmr: { protocol: 'wss', clientPort: 443 },
     * 注意：HMR 连不上不影响游玩，只是改代码后要手动刷新。
     */
  },
});
