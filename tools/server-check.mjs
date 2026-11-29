#!/usr/bin/env node
/**
 * 成绩服务的自检：起一个临时实例（临时端口 + 临时数据文件），把注册、登录、
 * 上传、跨账号隔离、鉴权、CORS 这些走一遍，跑完把临时文件删掉。
 *
 * 用子进程起服务而不是 import：`server/index.mjs` 一被 import 就会 listen，
 * 那样测试跑完进程不好收场。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = mkdtempSync(join(tmpdir(), 'hyw-server-check-'));
const DB = join(WORK, 'data.json');
const PORT = 18090 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}/api`;

let passed = 0;
let failed = 0;

function check(ok, label, detail) {
  if (ok) {
    passed++;
    console.log(`✔ ${label}`);
  } else {
    failed++;
    console.log(`✘ ${label}${detail === undefined ? '' : `　${detail}`}`);
  }
}

function startServer() {
  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.mjs'), '--port', String(PORT), '--db', DB], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务 10 秒内没起来')), 10000);
    child.stdout.on('data', (chunk) => {
      if (String(chunk).includes('已启动')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
    child.on('exit', (code) => reject(new Error(`服务提前退出，退出码 ${code}`)));
  });
}

async function api(path, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // 204 之类没有 body，正常
  }
  return { status: res.status, data, headers: res.headers };
}

const sample = {
  score: 998123,
  accuracy: 0.9965,
  rank: 'S',
  maxCombo: 421,
  perfect: 400,
  good: 8,
  miss: 1,
  total: 409,
  // 故意塞一个离谱的客户端时间，服务端应该忽略它
  playedAt: 1,
};

let server = null;
try {
  server = await startServer();

  // 1 — 健康检查
  const health = await api('/health');
  check(health.status === 200 && health.data?.ok === true, '/api/health 返回 ok', JSON.stringify(health.data));

  // 2 — 注册 + /me
  const reg = await api('/register', { method: 'POST', body: { username: 'CR', password: 'hyw-hyw-hyw' } });
  const token = reg.data?.token;
  check(reg.status === 201 && typeof token === 'string' && token.length === 64, '注册成功并拿到 token', `状态 ${reg.status}`);
  const me = await api('/me', { token });
  check(me.status === 200 && me.data?.user?.username === 'CR', '/api/me 里的用户名对得上', JSON.stringify(me.data));

  // 3 — 重名
  const dup = await api('/register', { method: 'POST', body: { username: 'CR', password: 'hyw-hyw-hyw' } });
  check(dup.status === 409, '重复用户名注册被拒（409）', `状态 ${dup.status}`);

  // 4 — 密码太短
  const weak = await api('/register', { method: 'POST', body: { username: 'kyuuu', password: '123' } });
  check(weak.status === 400, '密码太短被拒（400）', `状态 ${weak.status}`);

  // 5 — 密码错
  const bad = await api('/login', { method: 'POST', body: { username: 'CR', password: '不是这个密码' } });
  check(bad.status === 401, '密码不对登录被拒（401）', `状态 ${bad.status}`);

  // 6 — 未认证
  const anon = await api('/scores');
  check(anon.status === 401, '没带 token 读成绩被拒（401）', `状态 ${anon.status}`);

  // 7 — 上传
  const chartId = 'Celd :: IN 15';
  const put = await api(`/scores/${encodeURIComponent(chartId)}`, { method: 'PUT', token, body: sample });
  const got = await api('/scores', { token });
  const stored = got.data?.scores?.[chartId];
  check(
    put.status === 200 && put.data?.isBest === true && stored?.score === sample.score,
    '上传成绩后能读回来（isBest=true）',
    JSON.stringify({ put: put.data, stored }),
  );
  check(stored?.playedAt > 1, 'playedAt 由服务端盖章（客户端传的 1 被忽略）', String(stored?.playedAt));

  // 8 — 更差的成绩不覆盖
  const worse = await api(`/scores/${encodeURIComponent(chartId)}`, {
    method: 'PUT',
    token,
    body: { ...sample, score: 900000, accuracy: 0.9 },
  });
  const after8 = await api('/scores', { token });
  check(
    worse.data?.isBest === false && after8.data?.scores?.[chartId]?.score === sample.score,
    '分数更低时不覆盖云端纪录',
    JSON.stringify({ isBest: worse.data?.isBest, now: after8.data?.scores?.[chartId]?.score }),
  );

  // 9 — 同分但准确率更高
  const better = await api(`/scores/${encodeURIComponent(chartId)}`, {
    method: 'PUT',
    token,
    body: { ...sample, accuracy: 0.9981 },
  });
  check(better.data?.isBest === true && better.data?.score?.accuracy === 0.9981, '同分时准确率更高算新纪录', JSON.stringify(better.data));

  // 10 — 跨账号隔离
  const reg2 = await api('/register', { method: 'POST', body: { username: '另一个人', password: 'another-pass' } });
  const token2 = reg2.data?.token;
  const otherScores = await api('/scores', { token: token2 });
  check(
    reg2.status === 201 && Object.keys(otherScores.data?.scores ?? {}).length === 0,
    '另一个账号看不到别人的成绩',
    JSON.stringify(otherScores.data),
  );

  // 11 — 登出后 token 失效
  const out = await api('/logout', { method: 'POST', token: token2 });
  const after = await api('/me', { token: token2 });
  check(out.status === 204 && after.status === 401, '登出后原 token 失效（401）', `登出 ${out.status} / 再用 ${after.status}`);

  // 12 — 真的落盘了
  const onDisk = JSON.parse(readFileSync(DB, 'utf8'));
  check(
    onDisk.users?.length === 2 && onDisk.scores?.[onDisk.users[0].id]?.[chartId]?.score === sample.score,
    '数据写进了 JSON 文件（重启后还在）',
    JSON.stringify({ users: onDisk.users?.length }),
  );

  // 13 — CORS 预检
  const preflight = await api('/health', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } });
  check(
    preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === '*',
    'CORS 预检返回 204 且放开来源',
    `状态 ${preflight.status}`,
  );
} catch (err) {
  failed++;
  console.log(`✘ 自检过程中出错：${err instanceof Error ? err.message : String(err)}`);
} finally {
  server?.kill();
  try {
    rmSync(WORK, { recursive: true, force: true });
  } catch {
    // Windows 上偶发占用，删不掉就算了，临时目录会自己清
  }
}

console.log(`\n全部通过：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
