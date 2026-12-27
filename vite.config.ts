import { defineConfig, type Plugin } from 'vite';
import { startScoreServer } from './server/index.mjs';

/*
 * 把 /api 转发到本机的成绩服务（默认 8090，可用 HYW_API 换）。
 *
 * 网页版「服务器地址」留空时用的就是同源的 /api。没有这条代理时 vite 会拿 SPA 兜底
 * 返回 index.html（200 + text/html），客户端一解析就炸 —— 表现就是「注册不了账号」。
 * 开代理之后，本机起的网页版（含局域网 / 域名访问）留空地址也能直接用。
 */
const apiProxy = {
  '/api': {
    target: process.env.HYW_API ?? 'http://127.0.0.1:8090',
    changeOrigin: true,
  },
};

/**
 * 起开发 / 预览服务器时，顺手把**本机成绩服务**也拉起来。
 * 8090 上已经有服务在跑（比如手动起的）就跳过，用 HYW_API 指向别处的服务器时也不起。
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

  preview: {
    port: 4173,
    strictPort: true,
    allowedHosts: ['crkflry.me', '.crkflry.me'],
    proxy: apiProxy,
  },

  server: {
    /*
     * 直接跑在 80 端口：对外访问就是干净的 http://crkflry.me/（本机 hosts 可把
     * crkflry.me 指到 127.0.0.1）。strictPort 让它宁可启动失败也不偷偷换端口。
     * 80 被占用时用 `npm run dev -- --port 5173` 临时换端口即可。
     */
    port: 80,
    strictPort: true,
    host: true,
    allowedHosts: ['crkflry.me', '.crkflry.me'],
    watch: {
      ignored: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/dist-exe/**', '**/.tmp/**'],
    },
    proxy: apiProxy,
  },
});
