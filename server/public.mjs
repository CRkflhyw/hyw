#!/usr/bin/env node
/**
 * 公网上的一整套：成绩服务（默认 8090）+ 端口分流器（默认 25567）。
 *
 * 开机由 Windows 计划任务拉起来（见 README「账号与云同步」），也可以手动 `npm run public`。
 * frpc 的 25565 隧道指向分流器，于是玩家能用 http://118.25.197.26:25565/api 注册、登录、同步成绩，
 * 同时原本的 Minecraft 隧道照常可用。
 *
 * 8090 被占（比如 dev server 先起了自带的那份）就沿用现成的，只起分流器 ——
 * 两个进程同时写 server/data.json 会互相覆盖，所以同一时间只能有一个成绩服务在跑。
 */
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGateway } from './gateway.mjs';
import { startScoreServer } from './index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HYW_PORT ?? 8090);
const GATEWAY_PORT = Number(process.env.HYW_GATEWAY_PORT ?? 25567);
/** 对外地址（网页版和接口共用这个源），只用于打印提示；客户端的默认值在 src/ui/settings.ts 里 */
const PUBLIC_ORIGIN = (process.env.HYW_PUBLIC_URL ?? 'http://118.25.197.26:25565').replace(/\/+$/, '');

let scoreService = null;
try {
  // 绑 0.0.0.0：同一个 WiFi 的手机可以用 http://本机IP:8090/ 直接打开网页版（页面和 /api 同源）。
  // 公网入口仍然走 frp → 分流器 → 127.0.0.1:8090，不依赖这个绑定地址。
  scoreService = await startScoreServer({ port: PORT, host: '0.0.0.0' });
  console.log(`✔ 成绩服务 0.0.0.0:${PORT}（本机 http://127.0.0.1:${PORT}/api）  数据 ${scoreService.dbPath}`);
} catch (err) {
  if (err?.code === 'EADDRINUSE') {
    console.log(`• 127.0.0.1:${PORT} 已被占用（多半是 dev server 自带的那个），这次只起分流器`);
  } else {
    console.error(`✘ 成绩服务没起来：${err?.message ?? err}`);
    process.exit(1);
  }
}

let gateway;
try {
  gateway = await startGateway({ listenPort: GATEWAY_PORT, httpPort: PORT, fallbackPort: 25565 });
} catch (err) {
  if (err?.code === 'EADDRINUSE') {
    console.log(`• 127.0.0.1:${GATEWAY_PORT} 已经在分流了，不用再起一份`);
    if (scoreService) scoreService.close();
    process.exit(0);
  }
  console.error(`✘ 分流器没起来：${err?.message ?? err}`);
  process.exit(1);
}

console.log(`✔ 网页版 ${PUBLIC_ORIGIN}/   接口 ${PUBLIC_ORIGIN}/api（分流器本地 127.0.0.1:${gateway.port}）`);
// 同一个 WiFi 的手机用这些地址；DHCP 换 IP 时看这里最省事（198.18.x 是代理的 fake-IP，跳过）
const lanUrls = Object.values(networkInterfaces())
  .flat()
  .filter((info) => info && info.family === 'IPv4' && !info.internal && !info.address.startsWith('198.18.'))
  .map((info) => `http://${info.address}:${PORT}/`);
if (lanUrls.length > 0) console.log(`• 局域网网页版：${lanUrls.join('  ')}`);
if (!existsSync(join(HERE, '..', 'dist', 'index.html'))) {
  console.log('• dist 还没构建，网页版暂时打不开（接口不受影响）：先跑 npm run build:web');
}

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  const done = () => {
    if (scoreService) scoreService.close().finally(() => process.exit(0));
    else process.exit(0);
  };
  gateway.close().then(done, done);
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
process.on('uncaughtException', (err) => console.error('未捕获异常：', err));
process.on('unhandledRejection', (err) => console.error('未处理的 Promise 拒绝：', err));
