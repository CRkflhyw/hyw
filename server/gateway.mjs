#!/usr/bin/env node
/**
 * 一个公网端口同时承载「hyw 账号接口」和「Minecraft」。
 *
 * 为什么需要这个：hyw 的官方成绩服务跑在这台电脑上，靠 frp 的 25565 隧道出公网。
 * 那台 frps 只放行 25565 一个远端端口，而 25565 原本是给 Minecraft 用的。
 * 于是让 frpc 指向这里，再按连接开头的几个字节分流：
 *
 *   GET / POST / PUT ... 开头 → 127.0.0.1:8090（成绩服务）
 *   其他（Minecraft 握手是 VarInt 长度 + 0x00 包号）→ 127.0.0.1:25565（Minecraft）
 *
 * 不会误判：Minecraft 握手的第二个字节固定是 0x00，而 HTTP 方法的第二个字符都是字母，
 * 两者不可能撞上；只有开头的半截数据（比如只收到一个 "G"）会再等一等。
 *
 * 用法：
 *   node server/gateway.mjs [--listen-port 25567] [--http-port 8090] [--fallback-port 25565] [--quiet]
 *   或 import { startGateway } from './server/gateway.mjs'
 */
import { connect, createServer } from 'node:net';
import { pathToFileURL } from 'node:url';

/** 认得的 HTTP 请求起始行。PRI 是 HTTP/2 的明文前言。 */
const HTTP_PREFIXES = ['GET ', 'POST ', 'PUT ', 'DELETE ', 'HEAD ', 'OPTIONS ', 'PATCH ', 'CONNECT ', 'PRI '];

/**
 * 看开头几个字节猜协议：'http'、'tcp'，或者 'unknown'（还不够长，等更多数据）。
 * 导出去给 tools/gateway-check.mjs 做单元测试。
 */
export function protocolOf(buffer) {
  const head = buffer.toString('latin1');
  for (const prefix of HTTP_PREFIXES) {
    if (buffer.length >= prefix.length) {
      if (head.startsWith(prefix)) return 'http';
    } else if (prefix.startsWith(head)) {
      // 例如只收到 "GE"，还不能下结论
      return 'unknown';
    }
  }
  return 'tcp';
}

/**
 * 起来一个分流器。
 * @param {{ listenHost?: string, listenPort?: number, httpHost?: string, httpPort?: number,
 *           fallbackHost?: string, fallbackPort?: number, quiet?: boolean }} [options]
 */
export function startGateway(options = {}) {
  const listenHost = options.listenHost ?? '127.0.0.1';
  const listenPort = Number(options.listenPort ?? 25567);
  const httpHost = options.httpHost ?? '127.0.0.1';
  const httpPort = Number(options.httpPort ?? 8090);
  const fallbackHost = options.fallbackHost ?? '127.0.0.1';
  const fallbackPort = Number(options.fallbackPort ?? 25565);
  const quiet = options.quiet === true;
  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  /** 把客户端接给上游；任何一边断开都把另一边关掉 */
  function bridge(client, buffered, kind) {
    const toHttp = kind === 'http';
    const upstream = connect(toHttp ? httpPort : fallbackPort, toHttp ? httpHost : fallbackHost);
    upstream.setNoDelay(true);
    // 上游连不上（比如 Minecraft 没开）就直接断开，不要让客户端干等
    upstream.on('error', () => client.destroy());
    upstream.on('connect', () => {
      if (buffered.length > 0) client.unshift(buffered);
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  }

  const server = createServer((client) => {
    client.setNoDelay(true);
    let buffered = Buffer.alloc(0);
    let decided = false;
    // 半截 HTTP 方法迟迟不来后续字节，就别一直挂着这个连接
    const timer = setTimeout(() => decide('tcp'), 10000);

    function decide(kind) {
      if (decided) return;
      decided = true;
      clearTimeout(timer);
      client.off('data', onData);
      client.pause();
      log(kind === 'http' ? `→ HTTP :${httpPort}` : `→ TCP  :${fallbackPort}`);
      bridge(client, buffered, kind);
    }

    function onData(chunk) {
      buffered = Buffer.concat([buffered, chunk]);
      const kind = protocolOf(buffered);
      if (kind !== 'unknown') decide(kind);
    }

    client.on('data', onData);
    client.on('error', () => client.destroy());
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(listenPort, listenHost, () => {
      const actualPort = server.address()?.port ?? listenPort;
      log(`hyw 端口分流器：${listenHost}:${actualPort} → HTTP :${httpPort} / 其他 :${fallbackPort}`);
      resolvePromise({
        port: actualPort,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function argValue(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : null;
}

/** `node server/gateway.mjs` 直接跑的时候才启动；被 import 时什么都不做 */
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const gateway = await startGateway({
    listenPort: Number(argValue('listen-port') ?? process.env.HYW_GATEWAY_PORT ?? 25567),
    httpPort: Number(argValue('http-port') ?? process.env.HYW_PORT ?? 8090),
    fallbackPort: Number(argValue('fallback-port') ?? process.env.HYW_MC_PORT ?? 25565),
    quiet: process.argv.includes('--quiet'),
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      gateway.close().then(() => process.exit(0));
    });
  }
}
