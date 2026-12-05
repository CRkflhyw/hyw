#!/usr/bin/env node
/**
 * hyw 的账号 / 云成绩服务。
 *
 * 为什么自己带一个服务、而不是接第三方云：这个项目本来就是「自己搭服务器玩」的形态
 * （网页版跑在自己机器上，手机通过 VPN / 域名连进来），成绩也只是分数，
 * 一个零依赖的服务最省事 —— 不用注册云厂商、不用配密钥、数据在谁手里一目了然。
 *
 * 存储用一个 JSON 文件：改动都在内存里做，落盘时先写临时文件再 rename，
 * 中途断电最多丢掉最后一次写入，不会写坏文件。数据量是「几个人 × 几百张谱」级别，
 * 整份读写的开销可以忽略。
 *
 * 除了 /api 接口，它还顺手托管构建好的网页版（dist/）——官方公网入口
 * http://domain:25565/ 就是这么让浏览器直接打开就能玩的。
 *
 * 两种用法：
 *
 *   node server/index.mjs [--port 8090] [--host 0.0.0.0] [--db server/data.json] [--static dist]
 *     直接跑（也可以用环境变量 HYW_PORT / HYW_HOST / HYW_DB / HYW_STATIC_DIR）
 *
 *   import { startScoreServer } from './server/index.mjs'
 *     嵌进别的进程里（开发服务器、桌面版都这么用），拿到的对象里有 url 和 close()
 */
import { createServer } from 'node:http';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 客户端版本，/api/health 报出去，方便手机端确认连的是不是同一台服务器 */
const VERSION = '3.0.6';
/** 登录有效期 */
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/** 请求体上限：成绩对象只有几百字节，64KB 已经很宽松 */
const MAX_BODY = 64 * 1024;
/** 登录限速：同一个 IP + 同一个用户名，十分钟内最多试这么多次（防撞库） */
const LOGIN_MAX = 30;
/** 注册限速：同一个 IP 十分钟内最多这么多次。官方服务躲在隧道后面时所有玩家共用一个 IP，给足余量 */
const REGISTER_MAX = 60;
const RATE_WINDOW_MS = 10 * 60 * 1000;

/**
 * 邮箱就是账号名：允许常见的 local-part 字符和域名，不追求 RFC 的边角情况。
 * 不做邮箱验证（不发验证码），只是把邮箱当作不会重名的登录名。
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL = 254;
const MIN_PASSWORD = 6;

/** 网页版静态文件的 MIME 表；不认识的一律按二进制发（.pez 是谱面包，客户端自己解） */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
  '.pez': 'application/octet-stream',
};

// —————————————— 参数 ——————————————

function argValue(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return null;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : null;
}

// —————————————— 服务本体 ——————————————

/**
 * 起来一个成绩服务。
 * @param {{ port?: number, host?: string, db?: string, quiet?: boolean, staticDir?: string }} [options]
 * @returns {Promise<{ url: string, port: number, host: string, dbPath: string, users: () => number, close: () => Promise<void> }>}
 */
export function startScoreServer(options = {}) {
  const port = Number(options.port ?? process.env.HYW_PORT ?? 8090);
  const host = options.host ?? process.env.HYW_HOST ?? '0.0.0.0';
  const dbPath = resolve(options.db ?? process.env.HYW_DB ?? join(HERE, 'data.json'));
  // 网页版构建产物；没有这个目录也不影响 /api
  const staticDir = resolve(options.staticDir ?? process.env.HYW_STATIC_DIR ?? join(HERE, '..', 'dist'));
  const quiet = options.quiet === true;

  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  const emptyData = () => ({ version: 1, users: [], sessions: [], scores: {} });

  function loadData() {
    if (!existsSync(dbPath)) return emptyData();
    try {
      const parsed = JSON.parse(readFileSync(dbPath, 'utf8'));
      return {
        version: parsed.version ?? 1,
        users: Array.isArray(parsed.users) ? parsed.users : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        scores: parsed.scores && typeof parsed.scores === 'object' ? parsed.scores : {},
      };
    } catch (err) {
      // 文件坏了不能装作没事：手工改坏的 JSON 很常见，备份一份再重来
      const backup = `${dbPath}.broken-${Date.now()}`;
      renameSync(dbPath, backup);
      console.error(`数据文件解析失败（${err.message}），已备份到 ${backup}，这次从空数据开始`);
      return emptyData();
    }
  }

  let data = loadData();

  function saveData() {
    const tmp = `${dbPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, dbPath);
  }

  /** 密码散列：scrypt + 每条自己的盐 */
  function hashPassword(password, salt) {
    return scryptSync(password, salt, 64).toString('hex');
  }

  function verifyPassword(password, user) {
    const hash = Buffer.from(hashPassword(password, user.salt), 'hex');
    const stored = Buffer.from(user.hash, 'hex');
    return hash.length === stored.length && timingSafeEqual(hash, stored);
  }

  function createSession(userId) {
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    // 顺手清掉过期的，省得 sessions 无限长
    data.sessions = data.sessions.filter((s) => s.expiresAt > now);
    data.sessions.push({ token, userId, createdAt: now, expiresAt: now + SESSION_MS });
    return token;
  }

  function userByToken(token) {
    const session = data.sessions.find((s) => s.token === token && s.expiresAt > Date.now());
    if (!session) return null;
    return data.users.find((u) => u.id === session.userId) ?? null;
  }

  /** 邮箱统一小写存储；非字符串按空串处理 */
  function normalizeEmail(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }

  /** 登录既认新邮箱，也认老账号的用户名（老数据没有 email 字段） */
  function findUserByIdentifier(value) {
    const identifier = typeof value === 'string' ? value.trim() : '';
    if (identifier === '') return null;
    const lowered = identifier.toLowerCase();
    const byEmail = data.users.find(
      (u) => typeof u.email === 'string' && u.email.toLowerCase() === lowered,
    );
    if (byEmail) return byEmail;
    // 只有老账号才有 username；保持以前的区分大小写
    return data.users.find((u) => typeof u.username === 'string' && u.username === identifier) ?? null;
  }

  function publicUser(user) {
    // username 留给还没升级的老客户端：新账号显示邮箱，老账号显示原来的用户名
    return {
      id: user.id,
      email: user.email ?? null,
      username: user.email ?? user.username ?? null,
      createdAt: user.createdAt,
    };
  }

  // —————————————— HTTP 工具 ——————————————

  function send(res, status, payload) {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type,authorization',
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    });
    res.end(body);
  }

  function sendError(res, status, message) {
    send(res, status, { error: message });
  }

  function readBody(req) {
    return new Promise((resolvePromise, rejectPromise) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          rejectPromise(Object.assign(new Error('请求体太大'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
      req.on('error', rejectPromise);
    });
  }

  async function readJson(req) {
    const raw = await readBody(req);
    if (raw.trim() === '') return {};
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('不是对象');
      }
      return parsed;
    } catch {
      throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 });
    }
  }

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  // 登录 / 注册的限速：内存里记每个 key 的尝试时刻。重启就清零，够用了。
  // 官方服务躲在 frp 隧道后面时，所有请求的 IP 都是 127.0.0.1 —— 登录只按 IP 算的话，
  // 一个账号被撞就会连累全服；所以登录的 key 带上用户名，各人互不影响。
  const attempts = new Map();

  function rateLimited(key, max) {
    const now = Date.now();
    const recent = (attempts.get(key) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    recent.push(now);
    attempts.set(key, recent);
    return recent.length > max;
  }

  function bearer(req) {
    const header = req.headers.authorization ?? '';
    const match = /^Bearer\s+([0-9a-f]{64})$/i.exec(header.trim());
    return match ? match[1] : null;
  }

  // —————————————— 成绩 ——————————————

  /** 只收认识的字段，数字都过一遍边界检查 —— 客户端传什么都不该把数据弄脏 */
  function sanitizeScore(input) {
    const num = (value, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return min;
      const clamped = Math.min(max, Math.max(min, n));
      return integer ? Math.round(clamped) : clamped;
    };
    return {
      score: num(input.score, { max: 10_000_000, integer: true }),
      accuracy: num(input.accuracy, { max: 1 }),
      rank: typeof input.rank === 'string' ? input.rank.slice(0, 8) : '',
      maxCombo: num(input.maxCombo, { integer: true }),
      perfect: num(input.perfect, { integer: true }),
      good: num(input.good, { integer: true }),
      miss: num(input.miss, { integer: true }),
      total: num(input.total, { integer: true }),
      // 谱面来源名只是展示用的标签（谱面库里认「最好成绩」用），不参与比较
      source: typeof input.source === 'string' ? input.source.slice(0, 80) : '',
      // playedAt 由服务端盖章：客户端设备的时间不一定准，云端纪录要能互相比较
      playedAt: Date.now(),
    };
  }

  /** 谁更好：分数 → 准确率 → 最大连击，和客户端本地纪录用同一套顺序 */
  function isBetter(candidate, current) {
    if (!current) return true;
    if (candidate.score !== current.score) return candidate.score > current.score;
    if (candidate.accuracy !== current.accuracy) return candidate.accuracy > current.accuracy;
    return candidate.maxCombo > current.maxCombo;
  }

  // —————————————— 网页版静态文件 ——————————————

  async function statOrNull(path) {
    try {
      return await stat(path);
    } catch {
      return null;
    }
  }

  function sendStatic(res, headOnly, status, type, body, cache) {
    const payload = typeof body === 'string' ? Buffer.from(body) : body;
    res.writeHead(status, {
      'content-type': type,
      'content-length': payload.length,
      'cache-control': cache,
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    });
    res.end(headOnly ? undefined : payload);
  }

  /** dist 还没构建时给的提示页；/api 照常可用 */
  function staticMissingPage() {
    return `<!doctype html><meta charset="utf-8"><title>hyw</title>
<body style="font:16px/1.7 system-ui;background:#0b0d12;color:#e8eaf0;padding:40px">
<h1>hyw 账号 / 云成绩服务</h1>
<p>版本 ${VERSION} ・ 用户 ${data.users.length} ・ 在线会话 ${data.sessions.length}</p>
<p>网页版还没构建：在仓库里跑 <code>npm run build:web</code>，再刷新这个页面。</p>
<p>接口状态：<a href="/api/health" style="color:#6cf">/api/health</a></p>
</body>`;
  }

  /**
   * 托管 dist/ 里的网页版：/api 以外的请求都走这里，找不到文件就回退 index.html。
   * 第三方谱面（Algebra）就算混进了 dist 也绝不下发 —— 仓库规定它不能公开。
   */
  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, '这里只支持 GET / HEAD');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendError(res, 400, '路径编码不对');
      return;
    }

    const rel = pathname === '/' ? '/index.html' : pathname.replace(/\\/g, '/');
    let file = resolve(staticDir, `.${rel}`);
    // 防目录穿越
    if (file !== staticDir && !file.startsWith(staticDir + sep)) {
      sendError(res, 403, '不许出去');
      return;
    }
    if (/algebra/i.test(file)) {
      sendError(res, 404, '没有这个文件');
      return;
    }

    let info = await statOrNull(file);
    if (!info || info.isDirectory()) {
      // 带扩展名的按真 404 处理；不带扩展名的当单页应用的路由，回退到 index.html
      if (!info && extname(file) !== '') {
        sendError(res, 404, '没有这个文件');
        return;
      }
      file = join(staticDir, 'index.html');
      info = await statOrNull(file);
    }

    if (!info || !info.isFile()) {
      const body = staticMissingPage();
      const status = rel === '/index.html' ? 200 : 404;
      sendStatic(res, req.method === 'HEAD', status, 'text/html; charset=utf-8', body, 'no-cache');
      return;
    }

    let body;
    try {
      body = await readFile(file);
    } catch {
      sendError(res, 500, '读文件失败');
      return;
    }
    // 打包出来的 assets 带内容哈希，可以长缓存；index.html 必须每次回源
    const cache = rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    sendStatic(res, req.method === 'HEAD', 200, type, body, cache);
  }

  // —————————————— 路由 ——————————————

  async function route(req, res, url) {
    const method = req.method ?? 'GET';
    const path = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type,authorization',
        'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }

    if (!path.startsWith('/api/')) {
      await serveStatic(req, res, url);
      return;
    }

    const segments = path.slice('/api/'.length).split('/');

    if (segments[0] === 'health' && segments.length === 1 && method === 'GET') {
      send(res, 200, {
        ok: true,
        version: VERSION,
        users: data.users.length,
        uptime: Math.round(process.uptime()),
      });
      return;
    }

    if (segments[0] === 'register' && segments.length === 1 && method === 'POST') {
      if (rateLimited(`register|${clientIp(req)}`, REGISTER_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const body = await readJson(req);
      // 老客户端的输入框字段叫 username：也接住，让它把邮箱填进去就能注册
      const rawEmail = typeof body.email === 'string' ? body.email : body.username;
      const email = normalizeEmail(rawEmail);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL) {
        sendError(res, 400, '注册要用邮箱（例如 name@example.com）');
        return;
      }
      if (password.length < MIN_PASSWORD) {
        sendError(res, 400, `密码至少 ${MIN_PASSWORD} 个字符`);
        return;
      }
      if (data.users.some((u) => normalizeEmail(u.email) === email)) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }

      const salt = randomBytes(16).toString('hex');
      const user = {
        id: `u_${randomBytes(6).toString('hex')}`,
        email,
        salt,
        hash: hashPassword(password, salt),
        createdAt: Date.now(),
      };
      data.users.push(user);
      data.scores[user.id] = {};
      const token = createSession(user.id);
      saveData();
      send(res, 201, { token, user: publicUser(user) });
      return;
    }

    if (segments[0] === 'login' && segments.length === 1 && method === 'POST') {
      const body = await readJson(req);
      // 新客户端发 email，老客户端发 username；两个都接
      const rawIdentifier = typeof body.email === 'string' ? body.email : body.username;
      const identifier = typeof rawIdentifier === 'string' ? rawIdentifier.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      // 按「IP + 登录名」限：隧道后面所有玩家共用一个 IP，不分账号会互相挤占
      if (rateLimited(`login|${clientIp(req)}|${identifier.toLowerCase()}`, LOGIN_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const user = findUserByIdentifier(identifier);
      // 账号不存在和密码不对返回同一句话，不告诉别人这个邮箱有没有注册过
      if (!user || !verifyPassword(password, user)) {
        sendError(res, 401, '邮箱或密码不对');
        return;
      }
      const token = createSession(user.id);
      saveData();
      send(res, 200, { token, user: publicUser(user) });
      return;
    }

    // 下面几个都要登录
    const token = bearer(req);
    const user = token ? userByToken(token) : null;
    if (!user) {
      sendError(res, 401, '请先登录');
      return;
    }
    const myScores = (data.scores[user.id] ??= {});

    // 老账号把邮箱绑上（新账号也可以用它换邮箱）；改登录名要密码确认
    if (segments[0] === 'account' && segments[1] === 'email' && segments.length === 2 && method === 'POST') {
      if (rateLimited(`bind|${clientIp(req)}|${user.id}`, LOGIN_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL) {
        sendError(res, 400, '邮箱格式不对（例如 name@example.com）');
        return;
      }
      if (!verifyPassword(password, user)) {
        sendError(res, 401, '密码不对');
        return;
      }
      if (data.users.some((u) => u.id !== user.id && normalizeEmail(u.email) === email)) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }
      user.email = email;
      saveData();
      send(res, 200, { user: publicUser(user) });
      return;
    }

    if (segments[0] === 'logout' && segments.length === 1 && method === 'POST') {
      data.sessions = data.sessions.filter((s) => s.token !== token);
      saveData();
      res.writeHead(204, { 'access-control-allow-origin': '*' });
      res.end();
      return;
    }

    if (segments[0] === 'me' && segments.length === 1 && method === 'GET') {
      send(res, 200, { user: publicUser(user), scores: myScores });
      return;
    }

    if (segments[0] === 'scores' && segments.length === 1 && method === 'GET') {
      send(res, 200, { scores: myScores });
      return;
    }

    if (segments[0] === 'scores' && segments.length === 2) {
      let chartId = '';
      try {
        chartId = decodeURIComponent(segments[1]);
      } catch {
        sendError(res, 400, '谱面标识不是合法的 URL 编码');
        return;
      }
      chartId = chartId.trim();
      if (chartId === '' || chartId.length > 120) {
        sendError(res, 400, '谱面标识不能为空，也不要超过 120 个字符');
        return;
      }

      if (method === 'PUT') {
        const body = await readJson(req);
        const score = sanitizeScore(body);
        const current = myScores[chartId] ?? null;
        const isBest = isBetter(score, current);
        if (isBest) {
          myScores[chartId] = score;
          saveData();
        }
        send(res, 200, { score: myScores[chartId], isBest });
        return;
      }

      if (method === 'DELETE') {
        delete myScores[chartId];
        saveData();
        res.writeHead(204, { 'access-control-allow-origin': '*' });
        res.end();
        return;
      }
    }

    sendError(res, 404, '没有这个接口');
  }

  const server = createServer((req, res) => {
    const started = process.hrtime.bigint();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      log(`${req.method} ${url.pathname} → ${res.statusCode} ${ms.toFixed(1)}ms`);
    });

    route(req, res, url).catch((err) => {
      const status = typeof err?.status === 'number' ? err.status : 500;
      if (status >= 500) {
        console.error(`处理 ${req.method} ${url.pathname} 时出错：`, err);
        sendError(res, 500, '服务器内部错误');
      } else {
        sendError(res, status, err?.message ?? '请求有问题');
      }
    });
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);

    try {
      mkdirSync(dirname(dbPath), { recursive: true });
    } catch {
      // 目录已经存在，忽略
    }

    server.listen(port, host, () => {
      const actualPort = server.address()?.port ?? port;
      log(`hyw 成绩服务已启动 http://${host}:${actualPort}  数据文件 ${dbPath}`);
      resolvePromise({
        url: `http://127.0.0.1:${actualPort}/api`,
        port: actualPort,
        host,
        dbPath,
        users: () => data.users.length,
        close: () =>
          new Promise((done) => {
            saveData();
            server.close(() => done());
          }),
      });
    });
  });
}

/** `node server/index.mjs` 直接跑的时候才自动启动；被 import 时什么都不做 */
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  // 单个请求出问题不该把服务带走（嵌进别的进程时不动人家的全局处理器）
  process.on('uncaughtException', (err) => console.error('未捕获异常：', err));
  process.on('unhandledRejection', (err) => console.error('未处理的 Promise 拒绝：', err));

  const port = Number(argValue('port') ?? process.env.HYW_PORT ?? 8090);
  const host = argValue('host') ?? process.env.HYW_HOST ?? '0.0.0.0';
  const db = argValue('db') ?? process.env.HYW_DB ?? join(HERE, 'data.json');
  const staticDir = argValue('static') ?? process.env.HYW_STATIC_DIR ?? undefined;

  startScoreServer({ port, host, db, staticDir }).then((service) => {
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => {
        service.close().then(() => {
          console.log('\n已保存数据，退出');
          process.exit(0);
        });
      });
    }
  }).catch((err) => {
    console.error(`启动失败：${err?.message ?? err}`);
    process.exit(1);
  });
}
