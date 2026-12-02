#!/usr/bin/env node
/**
 * server/gateway.mjs 的自检：协议判定 + 真连一遍。
 * 跑法：npm run check:gateway
 *
 * 公网唯一入口（25565）上同时跑着 hyw 的 HTTP 接口和 Minecraft，
 * 分流判错的后果很直接 —— 两边都不能坏，所以这里把两种流量都走一遍。
 */
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer } from 'node:net';
import { protocolOf, startGateway } from '../server/gateway.mjs';

let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`✔ ${name}`);
  } else {
    failed++;
    console.error(`✘ ${name}${detail ? `：${detail}` : ''}`);
  }
}

// —————————————— 协议判定 ——————————————
const cases = [
  ['GET / HTTP/1.1\r\n', 'http'],
  ['POST /api/register HTTP/1.1\r\n', 'http'],
  ['PUT /api/scores/x HTTP/1.1\r\n', 'http'],
  ['DELETE /api/scores/x HTTP/1.1\r\n', 'http'],
  ['HEAD / HTTP/1.1\r\n', 'http'],
  ['OPTIONS /api/health HTTP/1.1\r\n', 'http'],
  ['PRI * HTTP/2.0\r\n', 'http'],
  ['GE', 'unknown'],
  ['GET', 'unknown'],
  ['GETX', 'tcp'],
  ['HELLO', 'tcp'],
];
for (const [input, want] of cases) {
  const got = protocolOf(Buffer.from(input, 'latin1'));
  check(`协议判定 ${JSON.stringify(input)} → ${want}`, got === want, `得到 ${got}`);
}
// Minecraft 握手：长度 VarInt + 0x00 包号 + 协议版本
check('Minecraft 握手 → tcp', protocolOf(Buffer.from([0x10, 0x00, 0x2f, 0x09])) === 'tcp');

// —————————————— 真连一遍 ——————————————
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function collect(socket, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const chunks = [];
    const finish = () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(() => {
      socket.destroy();
      finish();
    }, timeoutMs);
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('close', finish);
    socket.on('error', finish);
  });
}

/** 连一下网关，把 payload 写过去（splitAt>0 时先发前半截、停一会儿再发后半截），回收全部响应 */
async function roundTrip(port, payload, splitAt = 0) {
  const socket = connect(port, '127.0.0.1');
  const result = collect(socket);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  if (splitAt > 0) {
    socket.write(payload.subarray(0, splitAt));
    // 让前半截先单独到达，模拟 TCP 拆包
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  socket.write(payload.subarray(splitAt));
  return result;
}

const httpUpstream = createHttpServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
  res.end('http-ok');
});
const tcpUpstream = createServer((socket) => {
  socket.end('tcp-ok');
});

let gateway = null;
try {
  const httpPort = await listen(httpUpstream);
  const tcpPort = await listen(tcpUpstream);
  gateway = await startGateway({ listenPort: 0, httpPort, fallbackPort: tcpPort, quiet: true });
  const listPort = gateway.port;

  const get = Buffer.from('GET /api/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n', 'latin1');
  const minecraft = Buffer.from([0x10, 0x00, 0x2f, 0x09]);

  const httpReply = await roundTrip(listPort, get);
  check('HTTP 整个请求走成绩服务', httpReply.includes('http-ok'), JSON.stringify(httpReply));

  const tcpReply = await roundTrip(listPort, minecraft);
  check('Minecraft 流量走原来的 25565', tcpReply.includes('tcp-ok'), JSON.stringify(tcpReply));

  const splitReply = await roundTrip(listPort, get, 2);
  check('HTTP 拆成两个包也能认出来', splitReply.includes('http-ok'), JSON.stringify(splitReply));

  const splitTcpReply = await roundTrip(listPort, minecraft, 1);
  check('Minecraft 拆包也不受影响', splitTcpReply.includes('tcp-ok'), JSON.stringify(splitTcpReply));
} catch (err) {
  failed++;
  console.error(`✘ 集成测试没能跑完：${err?.message ?? err}`);
} finally {
  if (gateway) await gateway.close();
  httpUpstream.close();
  tcpUpstream.close();
}

if (failed > 0) {
  console.error(`\n${failed} 项没过`);
  process.exit(1);
}
console.log('\n端口分流器自检全部通过');
