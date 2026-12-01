import { defineConfig } from 'vite';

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

export default defineConfig({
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
     * Vite 会校验请求的 Host 头以防 DNS rebinding，不认识的域名直接返回
     * 「Blocked request. This host is not allowed.」。
     * 穿透用的域名要在这里列出来（以 . 开头表示连同子域名一起放行）。
     *
     * - crkfl.ry.com：自己的域名
     * - .lhr.life / .trycloudflare.com：两条免费隧道的域名。
     *   cloudflared 在本机走不通（校园网代理挡掉了到 Cloudflare 边缘的 TLS），
     *   lhr.life 那条是 SSH 反向隧道（`ssh -R 80:localhost:80 nokey@localhost.run`）
     * - sh.harmoon.cn / .harmoon.cn：之前那套 frp 穿透
     */
    allowedHosts: [
      'crkfl.ry.com',
      '.ry.com',
      '.lhr.life',
      '.trycloudflare.com',
      'sh.harmoon.cn',
      '.harmoon.cn',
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
