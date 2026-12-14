#!/usr/bin/env node
/**
 * 成绩服务的自检：起一个临时实例（临时端口 + 临时数据文件），把注册、登录、
 * 上传、跨账号隔离、鉴权、CORS 这些走一遍，跑完把临时文件删掉。
 *
 * 现在账号用邮箱登录，注册 / 绑定 / 删除都要邮箱验证码；这里同时验证兼容性：
 *   - 老数据里只有 username 的账号还能用原用户名登录，登录后可以补绑邮箱；
 *   - 旧客户端登录仍可用 username 字段，但注册必须带邮箱验证码。
 *
 * 用子进程起服务而不是 import：`server/index.mjs` 一被 import 就会 listen，
 * 那样测试跑完进程不好收场。
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = mkdtempSync(join(tmpdir(), 'hyw-server-check-'));
const DB = join(WORK, 'data.db');
const LEGACY_JSON = join(WORK, 'data.json');
const PORT = 18090 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}/api`;

let serverOutput = '';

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

// 先造一条「旧版账号」数据：只有 username，没有 email，但带着会话和成绩
const LEGACY = { id: 'u_legacy000001', username: '老用户', password: 'legacy-pass' };
const LEGACY_TOKEN = 'a'.repeat(64);
const LEGACY_CHART = 'Celd :: IN 15';
const LEGACY_SCORE = {
  score: 777777,
  accuracy: 0.9123,
  rank: 'A',
  maxCombo: 200,
  perfect: 180,
  good: 15,
  miss: 5,
  total: 200,
  source: 'Celd',
  playedAt: Date.now(),
};
const legacySalt = randomBytes(16).toString('hex');
writeFileSync(
  LEGACY_JSON,
  JSON.stringify(
    {
      version: 1,
      users: [
        {
          id: LEGACY.id,
          username: LEGACY.username,
          salt: legacySalt,
          hash: scryptSync(LEGACY.password, legacySalt, 64).toString('hex'),
          createdAt: Date.now(),
        },
      ],
      sessions: [
        {
          token: LEGACY_TOKEN,
          userId: LEGACY.id,
          createdAt: Date.now(),
          expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
        },
      ],
      scores: { [LEGACY.id]: { [LEGACY_CHART]: LEGACY_SCORE } },
    },
    null,
    2,
  ),
);

function startServer() {
  const child = spawn(process.execPath, [join(ROOT, 'server', 'index.mjs'), '--port', String(PORT), '--db', DB], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // 本地自检不发真邮件；服务端会把验证码打到日志里
    env: { ...process.env, HYW_MAIL_DEV: '1' },
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('服务 10 秒内没起来')), 10000);
    let settled = false;
    child.stdout.on('data', (chunk) => {
      serverOutput += String(chunk);
      if (!settled && serverOutput.includes('已启动')) {
        settled = true;
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
    child.on('exit', (code) => {
      if (!settled) reject(new Error(`服务提前退出，退出码 ${code}`));
    });
  });
}

/** 从 dev 邮件日志里取某个用途的验证码（同用途取最后一次） */
async function waitForCode(email, label) {
  const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\[mail-dev\\] ${escaped} 的${label}验证码：(\\d{6})`, 'g');
  for (let i = 0; i < 100; i++) {
    const matches = [...serverOutput.matchAll(pattern)];
    if (matches.length > 0) return matches[matches.length - 1][1];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`没有等到${label}验证码`);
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

  // 1.5 — 旧 JSON 里的账号、会话、成绩都迁移进 SQLite
  const migrated = await api('/me', { token: LEGACY_TOKEN });
  check(
    migrated.status === 200 &&
      migrated.data?.user?.username === LEGACY.username &&
      migrated.data?.scores?.[LEGACY_CHART]?.score === LEGACY_SCORE.score,
    '旧 JSON 的会话和成绩迁移成功',
    JSON.stringify({ user: migrated.data?.user, score: migrated.data?.scores?.[LEGACY_CHART] }),
  );

  // 2 — 邮箱注册（必须先收验证码）+ /me
  const regCodeSend = await api('/register/send-code', {
    method: 'POST',
    body: { email: 'cr@example.com' },
  });
  const regCode = await waitForCode('cr@example.com', '注册');
  check(regCodeSend.status === 200 && /^\d{6}$/.test(regCode), '注册验证码已“发送”', `状态 ${regCodeSend.status}`);
  const regNoCode = await api('/register', {
    method: 'POST',
    body: { email: 'cr@example.com', password: 'hyw-hyw-hyw' },
  });
  check(regNoCode.status === 400, '注册不带验证码被拒（400）', `状态 ${regNoCode.status}`);
  const reg = await api('/register', {
    method: 'POST',
    body: { email: 'cr@example.com', password: 'hyw-hyw-hyw', code: regCode },
  });
  const token = reg.data?.token;
  check(reg.status === 201 && typeof token === 'string' && token.length === 64, '邮箱注册成功并拿到 token', `状态 ${reg.status}`);
  const me = await api('/me', { token });
  check(
    me.status === 200 &&
      me.data?.user?.email === 'cr@example.com' &&
      me.data?.user?.username === 'cr@example.com',
    '/api/me 返回邮箱（username 兼容字段也是邮箱）',
    JSON.stringify(me.data),
  );

  // 3 — 邮箱重复（大小写不敏感）
  const dup = await api('/register', {
    method: 'POST',
    body: { email: 'CR@Example.COM', password: 'hyw-hyw-hyw' },
  });
  check(dup.status === 409, '重复邮箱注册被拒（409，忽略大小写）', `状态 ${dup.status}`);
  const dupSend = await api('/register/send-code', {
    method: 'POST',
    body: { email: 'CR@Example.COM' },
  });
  check(dupSend.status === 409, '已注册邮箱不再发注册验证码（409）', `状态 ${dupSend.status}`);

  // 4 — 邮箱格式不对
  const invalid = await api('/register', {
    method: 'POST',
    body: { email: 'not-an-email', password: 'hyw-hyw-hyw' },
  });
  check(invalid.status === 400, '不合法的邮箱被拒（400）', `状态 ${invalid.status}`);

  // 5 — 密码太短
  const weak = await api('/register', {
    method: 'POST',
    body: { email: 'weak@example.com', password: '123' },
  });
  check(weak.status === 400, '密码太短被拒（400）', `状态 ${weak.status}`);

  // 6 — 密码错
  const bad = await api('/login', {
    method: 'POST',
    body: { email: 'cr@example.com', password: '不是这个密码' },
  });
  check(bad.status === 401, '密码不对登录被拒（401）', `状态 ${bad.status}`);

  // 7 — 邮箱登录忽略大小写
  const loginByEmail = await api('/login', {
    method: 'POST',
    body: { email: 'CR@EXAMPLE.COM', password: 'hyw-hyw-hyw' },
  });
  check(loginByEmail.status === 200 && typeof loginByEmail.data?.token === 'string', '邮箱登录可用（忽略大小写）', `状态 ${loginByEmail.status}`);

  // 8 — 未认证
  const anon = await api('/scores');
  check(anon.status === 401, '没带 token 读成绩被拒（401）', `状态 ${anon.status}`);

  // 9 — 上传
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

  // 10 — 更差的成绩不覆盖
  const worse = await api(`/scores/${encodeURIComponent(chartId)}`, {
    method: 'PUT',
    token,
    body: { ...sample, score: 900000, accuracy: 0.9 },
  });
  const after10 = await api('/scores', { token });
  check(
    worse.data?.isBest === false && after10.data?.scores?.[chartId]?.score === sample.score,
    '分数更低时不覆盖云端纪录',
    JSON.stringify({ isBest: worse.data?.isBest, now: after10.data?.scores?.[chartId]?.score }),
  );

  // 11 — 同分但准确率更高
  const better = await api(`/scores/${encodeURIComponent(chartId)}`, {
    method: 'PUT',
    token,
    body: { ...sample, accuracy: 0.9981 },
  });
  check(better.data?.isBest === true && better.data?.score?.accuracy === 0.9981, '同分时准确率更高算新纪录', JSON.stringify(better.data));

  // 12 — 跨账号隔离
  await api('/register/send-code', { method: 'POST', body: { email: 'other@example.com' } });
  const otherCode = await waitForCode('other@example.com', '注册');
  const reg2 = await api('/register', {
    method: 'POST',
    body: { email: 'other@example.com', password: 'another-pass', code: otherCode },
  });
  const token2 = reg2.data?.token;
  const otherScores = await api('/scores', { token: token2 });
  check(
    reg2.status === 201 && Object.keys(otherScores.data?.scores ?? {}).length === 0,
    '另一个账号看不到别人的成绩',
    JSON.stringify(otherScores.data),
  );

  // 13 — 登出后 token 失效
  const out = await api('/logout', { method: 'POST', token: token2 });
  const after13 = await api('/me', { token: token2 });
  check(out.status === 204 && after13.status === 401, '登出后原 token 失效（401）', `登出 ${out.status} / 再用 ${after13.status}`);

  // 14 — 老账号仍可用原用户名登录
  const legacyLogin = await api('/login', {
    method: 'POST',
    body: { username: LEGACY.username, password: LEGACY.password },
  });
  const legacyToken = legacyLogin.data?.token;
  check(
    legacyLogin.status === 200 && typeof legacyToken === 'string' && legacyLogin.data?.user?.email == null,
    '老账号可以用原用户名登录（兼容）',
    `状态 ${legacyLogin.status} / ${JSON.stringify(legacyLogin.data?.user)}`,
  );

  // 15 — 发绑定验证码需要正确的密码
  const bindWrong = await api('/account/email/send-code', {
    method: 'POST',
    token: legacyToken,
    body: { email: 'legacy@example.com', password: '不是这个密码' },
  });
  check(bindWrong.status === 401, '发绑定验证码时密码不对被拒（401）', `状态 ${bindWrong.status}`);

  // 16 — 不能绑到别人已经用的邮箱
  const bindDup = await api('/account/email/send-code', {
    method: 'POST',
    token: legacyToken,
    body: { email: 'CR@Example.com', password: LEGACY.password },
  });
  check(bindDup.status === 409, '绑定已被占用的邮箱被拒（409）', `状态 ${bindDup.status}`);

  // 17 — 绑定成功（必须带发到新邮箱的验证码）
  const bindCodeSend = await api('/account/email/send-code', {
    method: 'POST',
    token: legacyToken,
    body: { email: 'Legacy@Example.com', password: LEGACY.password },
  });
  const bindCode = await waitForCode('legacy@example.com', '绑定邮箱');
  check(bindCodeSend.status === 200 && /^\d{6}$/.test(bindCode), '绑定邮箱验证码已“发送”', `状态 ${bindCodeSend.status}`);
  const bindNoCode = await api('/account/email', {
    method: 'POST',
    token: legacyToken,
    body: { email: 'Legacy@Example.com', password: LEGACY.password },
  });
  check(bindNoCode.status === 400, '绑定邮箱不带验证码被拒（400）', `状态 ${bindNoCode.status}`);
  const bind = await api('/account/email', {
    method: 'POST',
    token: legacyToken,
    body: { email: 'Legacy@Example.com', password: LEGACY.password, code: bindCode },
  });
  check(
    bind.status === 200 &&
      bind.data?.user?.email === 'legacy@example.com' &&
      bind.data?.user?.username === 'legacy@example.com',
    '老账号绑定邮箱成功（统一小写）',
    JSON.stringify(bind.data),
  );

  // 18 — 绑定后能用邮箱登录
  const loginBound = await api('/login', {
    method: 'POST',
    body: { email: 'LEGACY@example.com', password: LEGACY.password },
  });
  check(loginBound.status === 200, '绑定后可以用邮箱登录（忽略大小写）', `状态 ${loginBound.status}`);

  // 19 — 绑定后原用户名也还能登录（不破坏老客户端）
  const loginOld = await api('/login', {
    method: 'POST',
    body: { username: LEGACY.username, password: LEGACY.password },
  });
  check(loginOld.status === 200, '绑定后原用户名仍然能登录', `状态 ${loginOld.status}`);

  // 20 — 老客户端不带验证码不能注册；带验证码仍可用 username 字段
  const oldClientNoCode = await api('/register', {
    method: 'POST',
    body: { username: 'oldclient@example.com', password: 'old-client-pass' },
  });
  check(oldClientNoCode.status === 400, '老客户端不带验证码不能注册（400）', `状态 ${oldClientNoCode.status}`);
  await api('/register/send-code', { method: 'POST', body: { email: 'oldclient@example.com' } });
  const oldClientCode = await waitForCode('oldclient@example.com', '注册');
  const oldClientReg = await api('/register', {
    method: 'POST',
    body: { username: 'oldclient@example.com', password: 'old-client-pass', code: oldClientCode },
  });
  check(oldClientReg.status === 201, '老客户端带验证码仍可用 username 字段注册', `状态 ${oldClientReg.status}`);
  const oldClientLogin = await api('/login', {
    method: 'POST',
    body: { username: 'oldclient@example.com', password: 'old-client-pass' },
  });
  check(
    oldClientLogin.status === 200 && oldClientLogin.data?.user?.username === 'oldclient@example.com',
    '老客户端用邮箱登录成功（username 兼容）',
    `状态 ${oldClientLogin.status}`,
  );

  // 21 — 忘记密码：dev 模式把验证码打到日志
  const forgot = await api('/password/forgot', {
    method: 'POST',
    body: { email: 'cr@example.com' },
  });
  const resetCode = await waitForCode('cr@example.com', '重置');
  check(
    forgot.status === 200 && /^\d{6}$/.test(resetCode),
    '忘记密码会生成 6 位验证码并“发信”',
    `状态 ${forgot.status}`,
  );

  // 22 — 验证码错误
  const wrongCode = resetCode === '000000' ? '000001' : '000000';
  const badReset = await api('/password/reset', {
    method: 'POST',
    body: { email: 'cr@example.com', code: wrongCode, password: 'new-password-123' },
  });
  check(badReset.status === 400, '验证码错误被拒（400）', `状态 ${badReset.status}`);

  // 23 — 正确验证码重置密码
  const reset = await api('/password/reset', {
    method: 'POST',
    body: { email: 'CR@Example.com', code: resetCode, password: 'new-password-123' },
  });
  check(reset.status === 200, '验证码正确时密码重置成功', `状态 ${reset.status}`);

  // 24 — 旧密码失效、新密码可用
  const oldPassword = await api('/login', {
    method: 'POST',
    body: { email: 'cr@example.com', password: 'hyw-hyw-hyw' },
  });
  const newPassword = await api('/login', {
    method: 'POST',
    body: { email: 'cr@example.com', password: 'new-password-123' },
  });
  check(
    oldPassword.status === 401 && newPassword.status === 200,
    '重置后旧密码失效、新密码能登录',
    `旧 ${oldPassword.status} / 新 ${newPassword.status}`,
  );

  // 25 — 重置会踢掉旧会话
  const oldSession = await api('/me', { token });
  check(oldSession.status === 401, '重置密码后旧 token 失效（401）', `状态 ${oldSession.status}`);

  // 25.5 — 删除账号也要邮箱验证码
  await api('/register/send-code', { method: 'POST', body: { email: 'delete@example.com' } });
  const deleteRegCode = await waitForCode('delete@example.com', '注册');
  const deleteReg = await api('/register', {
    method: 'POST',
    body: { email: 'delete@example.com', password: 'delete-pass', code: deleteRegCode },
  });
  const deleteToken = deleteReg.data?.token;
  const deleteSend = await api('/account/delete/send-code', { method: 'POST', token: deleteToken });
  const deleteCode = await waitForCode('delete@example.com', '删除账号');
  check(
    deleteSend.status === 200 && /^\d{6}$/.test(deleteCode),
    '删除账号验证码已“发送”',
    `状态 ${deleteSend.status}`,
  );
  const deleteWrongCode = deleteCode === '000000' ? '000001' : '000000';
  const deleteBad = await api('/account/delete', {
    method: 'POST',
    token: deleteToken,
    body: { code: deleteWrongCode },
  });
  check(deleteBad.status === 400, '删除账号验证码错误被拒（400）', `状态 ${deleteBad.status}`);
  const del = await api('/account/delete', {
    method: 'POST',
    token: deleteToken,
    body: { code: deleteCode },
  });
  check(del.status === 200, '验证码正确时账号删除成功', `状态 ${del.status}`);
  const deletedMe = await api('/me', { token: deleteToken });
  const deletedLogin = await api('/login', {
    method: 'POST',
    body: { email: 'delete@example.com', password: 'delete-pass' },
  });
  check(
    deletedMe.status === 401 && deletedLogin.status === 401,
    '删除后旧 token 失效、账号不能再登录',
    `me ${deletedMe.status} / login ${deletedLogin.status}`,
  );
  const deleteUserId = deleteReg.data?.user?.id;
  const diskDelete = new DatabaseSync(DB, { readOnly: true });
  const goneUser = diskDelete.prepare('SELECT id FROM users WHERE id = ?').get(deleteUserId);
  const goneScores = diskDelete.prepare('SELECT COUNT(*) AS n FROM scores WHERE user_id = ?').get(deleteUserId).n;
  diskDelete.close();
  check(
    !goneUser && goneScores === 0,
    '删除账号后用户和云端成绩一起清掉',
    JSON.stringify({ user: goneUser, scores: goneScores }),
  );

  // 26 — 真的落盘到 SQLite
  const disk = new DatabaseSync(DB, { readOnly: true });
  const diskUser = disk.prepare('SELECT id FROM users WHERE email = ?').get('cr@example.com');
  const diskScore = diskUser
    ? disk
        .prepare('SELECT score FROM scores WHERE user_id = ? AND chart_id = ?')
        .get(diskUser.id, chartId)
    : null;
  const diskUserCount = disk.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  disk.close();
  check(
    diskUserCount === 4 && diskScore?.score === sample.score,
    '数据写进了 SQLite（账号、成绩、旧数据迁移都在）',
    JSON.stringify({ users: diskUserCount, score: diskScore?.score }),
  );

  // 27 — CORS 预检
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
