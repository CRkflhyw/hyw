#!/usr/bin/env node
/**
 * hyw 的账号 / 云成绩服务。
 *
 * 为什么自己带一个服务、而不是接第三方云：这个项目本来就是「自己搭服务器玩」的形态
 * （网页版跑在自己机器上，手机通过 VPN / 域名连进来），成绩也只是分数，
 * 一个零依赖的服务最省事 —— 不用注册云厂商、不用配密钥、数据在谁手里一目了然。
 *
 * 存储用 Node 自带的 SQLite（server/store.mjs）：users / sessions / scores 分表，
 * 登录和成绩都只读写对应行，不再像以前那样每次改动重写整份 JSON；WAL 模式下
 * 崩溃也不会留下半份数据。第一次启动会自动把旧的 data.json 导进来。
 *
 * 除了 /api 接口，它还顺手托管构建好的网页版（dist/）——官方公网入口
 * https://crkflry.me/ 就是这么让浏览器直接打开就能玩的。
 *
 * 两种用法：
 *
 *   node server/index.mjs [--port 8090] [--host 0.0.0.0] [--db server/data.db] [--static dist]
 *     直接跑（也可以用环境变量 HYW_PORT / HYW_HOST / HYW_DB / HYW_STATIC_DIR）
 *
 *   import { startScoreServer } from './server/index.mjs'
 *     嵌进别的进程里（开发服务器、桌面版都这么用），拿到的对象里有 url 和 close()
 */
import { createServer } from 'node:http';
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMailer } from './mail.mjs';
import { openStore } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 客户端版本，/api/health 报出去，方便手机端确认连的是不是同一台服务器 */
const VERSION = '3.1.3';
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
 * 注册 / 绑定 / 删除账号都会往邮箱发 6 位验证码；邮箱统一小写存储。
 */
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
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
  const dbOption = resolve(options.db ?? process.env.HYW_DB ?? join(HERE, 'data.db'));
  // 兼容老的 --db server/data.json：写到同目录的 .db，旧 JSON 当作导入源
  const dbPath = /\.json$/i.test(dbOption) ? dbOption.replace(/\.json$/i, '.db') : dbOption;
  const defaultLegacy = /\.json$/i.test(dbOption)
    ? dbOption
    : /\.db$/i.test(dbPath)
      ? dbPath.replace(/\.db$/i, '.json')
      : `${dbPath}.json`;
  const legacyJson = resolve(options.legacyJson ?? process.env.HYW_LEGACY_JSON ?? defaultLegacy);
  // 网页版构建产物；没有这个目录也不影响 /api
  const staticDir = resolve(options.staticDir ?? process.env.HYW_STATIC_DIR ?? join(HERE, '..', 'dist'));
  const quiet = options.quiet === true;

  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  const store = openStore({ dbPath, legacyJson, log });
  const mailer = options.mailer ?? createMailer({
    configPath: options.mailConfig ?? process.env.HYW_MAIL_CONFIG ?? join(HERE, 'mail.json'),
    log,
  });
  if (!mailer.configured) {
    log('邮件验证码未配置：复制 server/mail.example.json 为 server/mail.json 并填 SMTP 授权码（注册 / 绑定 / 删除 / 找回都需要，或设 HYW_SMTP_* 环境变量）');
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
    store.createSession({ token, userId, createdAt: now, expiresAt: now + SESSION_MS });
    return token;
  }

  function userByToken(token) {
    return store.userByToken(token);
  }

  /** 邮箱统一小写存储；非字符串按空串处理 */
  function normalizeEmail(value) {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }

  /** 重置验证码只存散列；即使数据库泄露也不至于直接看到还没用的码 */
  function hashResetCode(userId, code) {
    return createHash('sha256').update(`${userId}:${code}`).digest('hex');
  }

  function resetCodeMatches(storedHash, userId, code) {
    const candidate = Buffer.from(hashResetCode(userId, code), 'hex');
    const expected = Buffer.from(String(storedHash), 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  // —————————————— 邮箱验证码（注册 / 绑定 / 删除） ——————————————

  const CODE_TTL_MS = 15 * 60 * 1000;
  const CODE_COOLDOWN_MS = 60 * 1000;
  /** 每个「用途 + 邮箱」最近一次发码时间，防止连点 */
  const codeSentAt = new Map();

  function hashEmailCode(purpose, email, code) {
    return createHash('sha256').update(`${purpose}:${email}:${code}`).digest('hex');
  }

  function emailCodeMatches(row, purpose, email, code) {
    const candidate = Buffer.from(hashEmailCode(purpose, email, code), 'hex');
    const expected = Buffer.from(String(row.code_hash), 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  /** 校验并消费一次性验证码；成功返回 null，失败返回给用户看的错误 */
  function consumeEmailCode({ purpose, email, code, userId = null }) {
    if (!/^\d{6}$/.test(code)) return '验证码是 6 位数字';
    const row = store.emailCode(purpose, email);
    if (!row) return '验证码不对或已过期';
    if (row.expires_at <= Date.now() || row.attempts >= 5) {
      store.deleteEmailCode(purpose, email);
      return '验证码不对或已过期';
    }
    // 绑定 / 删除的码必须由发起请求的账号使用
    if (purpose !== 'register' && row.user_id !== userId) return '验证码不对或已过期';
    if (!emailCodeMatches(row, purpose, email, code)) {
      store.bumpEmailCodeAttempts(purpose, email);
      return '验证码不对或已过期';
    }
    store.deleteEmailCode(purpose, email);
    return null;
  }

  /**
   * 生成并发送一次性验证码。会先做限速 / 冷却检查；发送失败会把码删掉，
   * 免得占着一个用户永远收不到的码。
   */
  async function issueEmailCode({ req, purpose, email, userId = null }) {
    if (!mailer.configured) {
      throw Object.assign(new Error('服务器还没配置发信，暂时不能发送验证码'), { status: 503 });
    }
    const ip = clientIp(req);
    if (rateLimited(`code|${purpose}|${ip}`, 30) || rateLimited(`code|${purpose}|${email}`, 3)) {
      throw Object.assign(new Error('验证码发得太频繁，稍后再试'), { status: 429 });
    }
    const cooldownKey = `${purpose}|${email}`;
    const now = Date.now();
    const last = codeSentAt.get(cooldownKey) ?? 0;
    if (now - last < CODE_COOLDOWN_MS) {
      const wait = Math.ceil((CODE_COOLDOWN_MS - (now - last)) / 1000);
      throw Object.assign(new Error(`刚发过验证码，${wait} 秒后再试`), { status: 429 });
    }
    codeSentAt.set(cooldownKey, now);
    if (codeSentAt.size > 5000) {
      for (const [key, at] of codeSentAt) {
        if (now - at >= CODE_COOLDOWN_MS) codeSentAt.delete(key);
      }
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    store.replaceEmailCode({
      purpose,
      email,
      userId,
      codeHash: hashEmailCode(purpose, email, code),
      createdAt: now,
      expiresAt: now + CODE_TTL_MS,
    });
    try {
      await mailer.sendCode({ to: email, code, expiresMinutes: 15, purpose });
    } catch (err) {
      store.deleteEmailCode(purpose, email);
      codeSentAt.delete(cooldownKey);
      console.error(`${purpose} 验证码发送失败（${email}）：`, err?.message ?? err);
      throw Object.assign(new Error('验证码邮件发送失败，请稍后再试'), { status: 502 });
    }
    return '验证码已经发到邮箱里了，15 分钟内有效。';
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
    const header = req.headers['x-forwarded-for'];
    const forwarded = Array.isArray(header) ? header.join(',') : header;
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      // 用最后一段：反向代理会把真实客户端追加在末尾；取第一段会被客户端自己伪造的
      // X-Forwarded-For 绕过限速
      const last = forwarded.split(',').pop()?.trim();
      if (last) return last;
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  // 登录 / 注册的限速：内存里记每个 key 的尝试时刻。重启就清零，够用了。
  // 官方服务躲在隧道后面时，所有请求的 IP 都是 127.0.0.1 —— 登录只按 IP 算的话，
  // 一个账号被撞就会连累全服；所以登录的 key 带上用户名，各人互不影响。
  const attempts = new Map();

  function rateLimited(key, max) {
    const now = Date.now();
    const recent = (attempts.get(key) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
    recent.push(now);
    attempts.set(key, recent);
    // 长时间运行后把过期的 key 清掉，别让限速表无限长
    if (attempts.size > 5000) {
      for (const [k, list] of attempts) {
        if (!list.some((at) => now - at < RATE_WINDOW_MS)) attempts.delete(k);
      }
    }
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
<p>版本 ${VERSION} ・ 用户 ${store.userCount()} ・ 在线会话 ${store.sessionCount()}</p>
<p>网页版还没构建：在仓库里跑 <code>npm run build:web</code>，再刷新这个页面。</p>
<p>接口状态：<a href="/api/health" style="color:#6cf">/api/health</a></p>
</body>`;
  }

  /**
   * 托管 dist/ 里的网页版：/api 以外的请求都走这里，找不到文件就回退 index.html。
   * 公开下发的 .pez 只允许默认谱面（多呀2.0）；第三方或临时放进 dist 的谱面一律 404。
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
    if (extname(file).toLowerCase() === '.pez' && !basename(file).includes('多呀2.0')) {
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
        users: store.userCount(),
        uptime: Math.round(process.uptime()),
      });
      return;
    }

    // 注册前先给邮箱发验证码
    if (segments[0] === 'register' && segments[1] === 'send-code' && segments.length === 2 && method === 'POST') {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL) {
        sendError(res, 400, '注册要用邮箱（例如 name@example.com）');
        return;
      }
      if (store.findUserByEmail(email)) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }
      const message = await issueEmailCode({ req, purpose: 'register', email });
      send(res, 200, { ok: true, message });
      return;
    }

    if (segments[0] === 'register' && segments.length === 1 && method === 'POST') {
      if (rateLimited(`register|${clientIp(req)}`, REGISTER_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const body = await readJson(req);
      // 老客户端也会把邮箱填进 username 字段；但新流程必须带邮箱验证码
      const rawEmail = typeof body.email === 'string' ? body.email : body.username;
      const email = normalizeEmail(rawEmail);
      const password = typeof body.password === 'string' ? body.password : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL) {
        sendError(res, 400, '注册要用邮箱（例如 name@example.com）');
        return;
      }
      if (password.length < MIN_PASSWORD) {
        sendError(res, 400, `密码至少 ${MIN_PASSWORD} 个字符`);
        return;
      }
      if (store.findUserByEmail(email)) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        sendError(res, 400, '请先获取邮箱验证码');
        return;
      }
      const codeError = consumeEmailCode({ purpose: 'register', email, code });
      if (codeError) {
        sendError(res, 400, codeError);
        return;
      }

      const salt = randomBytes(16).toString('hex');
      let user;
      try {
        user = store.createUser({ email, salt, hash: hashPassword(password, salt) });
      } catch (err) {
        // 并发注册撞上唯一索引时也按重复邮箱处理
        if (/unique/i.test(String(err?.message ?? ''))) {
          sendError(res, 409, '这个邮箱已经注册过了');
          return;
        }
        throw err;
      }
      const token = createSession(user.id);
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
      const user = store.findUserByIdentifier(identifier);
      // 账号不存在和密码不对返回同一句话，不告诉别人这个邮箱有没有注册过
      if (!user || !verifyPassword(password, user)) {
        sendError(res, 401, '邮箱或密码不对');
        return;
      }
      const token = createSession(user.id);
      send(res, 200, { token, user: publicUser(user) });
      return;
    }

    // —————————————— 忘记密码 ——————————————
    if (segments[0] === 'password' && segments[1] === 'forgot' && segments.length === 2 && method === 'POST') {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const ip = clientIp(req);
      if (rateLimited(`forgot|${ip}`, 60) || rateLimited(`forgot|${ip}|${email}`, 3)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      if (!mailer.configured) {
        sendError(res, 503, '服务器还没配置发信，暂时不能找回密码');
        return;
      }
      // 不告诉请求者这个邮箱有没有注册：两种情况的回复完全一样
      if (EMAIL_RE.test(email) && email.length <= MAX_EMAIL) {
        const user = store.findUserByEmail(email);
        if (user) {
          const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
          const now = Date.now();
          store.replacePasswordReset({
            userId: user.id,
            codeHash: hashResetCode(user.id, code),
            createdAt: now,
            expiresAt: now + 15 * 60 * 1000,
          });
          // 发信放在后台：SMTP 慢不该让玩家一直转圈；失败只记日志，不向请求者泄露
          void mailer
            .sendResetCode({ to: user.email, code, expiresMinutes: 15 })
            .catch((err) => console.error(`重置邮件发送失败（${email}）：`, err?.message ?? err));
        }
      }
      send(res, 200, { ok: true, message: '如果这个邮箱注册过，验证码已经发到邮箱里了。' });
      return;
    }

    if (segments[0] === 'password' && segments[1] === 'reset' && segments.length === 2 && method === 'POST') {
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (rateLimited(`reset|${clientIp(req)}|${email}`, 10)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        sendError(res, 400, '验证码是 6 位数字');
        return;
      }
      if (password.length < MIN_PASSWORD) {
        sendError(res, 400, `密码至少 ${MIN_PASSWORD} 个字符`);
        return;
      }
      const user = store.findUserByEmail(email);
      const pending = user ? store.passwordReset(user.id) : null;
      if (
        !user ||
        !pending ||
        pending.expires_at <= Date.now() ||
        pending.attempts >= 5 ||
        !resetCodeMatches(pending.code_hash, user.id, code)
      ) {
        if (user && pending) store.bumpPasswordResetAttempts(user.id);
        sendError(res, 400, '验证码不对或已过期');
        return;
      }
      const salt = randomBytes(16).toString('hex');
      store.updatePassword(user.id, salt, hashPassword(password, salt));
      store.deletePasswordReset(user.id);
      // 改密码后所有旧登录态作废，防止别人还拿着旧 token
      store.deleteSessionsForUser(user.id);
      send(res, 200, { ok: true, message: '密码已重置，请用新密码登录。' });
      return;
    }

    // 下面几个都要登录
    const token = bearer(req);
    const user = token ? userByToken(token) : null;
    if (!user) {
      sendError(res, 401, '请先登录');
      return;
    }
    // 绑定邮箱之前，先往新邮箱发验证码（要密码确认是本人在操作）
    if (
      segments[0] === 'account' &&
      segments[1] === 'email' &&
      segments[2] === 'send-code' &&
      segments.length === 3 &&
      method === 'POST'
    ) {
      if (rateLimited(`bind-code|${clientIp(req)}|${user.id}`, LOGIN_MAX)) {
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
      const owner = store.findUserByEmail(email);
      if (owner && owner.id !== user.id) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }
      const message = await issueEmailCode({ req, purpose: 'bind', email, userId: user.id });
      send(res, 200, { ok: true, message });
      return;
    }

    // 老账号把邮箱绑上（新账号也可以用它换邮箱）；改登录名要密码 + 邮箱验证码
    if (segments[0] === 'account' && segments[1] === 'email' && segments.length === 2 && method === 'POST') {
      if (rateLimited(`bind|${clientIp(req)}|${user.id}`, LOGIN_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const body = await readJson(req);
      const email = normalizeEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      if (!EMAIL_RE.test(email) || email.length > MAX_EMAIL) {
        sendError(res, 400, '邮箱格式不对（例如 name@example.com）');
        return;
      }
      if (!verifyPassword(password, user)) {
        sendError(res, 401, '密码不对');
        return;
      }
      const owner = store.findUserByEmail(email);
      if (owner && owner.id !== user.id) {
        sendError(res, 409, '这个邮箱已经注册过了');
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        sendError(res, 400, '请先获取邮箱验证码');
        return;
      }
      const codeError = consumeEmailCode({ purpose: 'bind', email, code, userId: user.id });
      if (codeError) {
        sendError(res, 400, codeError);
        return;
      }
      try {
        store.setUserEmail(user.id, email);
      } catch (err) {
        if (/unique/i.test(String(err?.message ?? ''))) {
          sendError(res, 409, '这个邮箱已经注册过了');
          return;
        }
        throw err;
      }
      user.email = email;
      send(res, 200, { user: publicUser(user) });
      return;
    }

    // —————————————— 删除账号（需要邮箱验证码） ——————————————
    if (
      segments[0] === 'account' &&
      segments[1] === 'delete' &&
      segments[2] === 'send-code' &&
      segments.length === 3 &&
      method === 'POST'
    ) {
      if (!user.email) {
        sendError(res, 400, '账号还没绑定邮箱，不能删除；请先绑定邮箱');
        return;
      }
      if (rateLimited(`delete-code|${clientIp(req)}|${user.id}`, LOGIN_MAX)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const message = await issueEmailCode({
        req,
        purpose: 'delete',
        email: user.email,
        userId: user.id,
      });
      send(res, 200, { ok: true, message });
      return;
    }

    if (segments[0] === 'account' && segments[1] === 'delete' && segments.length === 2 && method === 'POST') {
      if (!user.email) {
        sendError(res, 400, '账号还没绑定邮箱，不能删除；请先绑定邮箱');
        return;
      }
      if (rateLimited(`delete|${clientIp(req)}|${user.id}`, 10)) {
        sendError(res, 429, '尝试太频繁，稍后再试');
        return;
      }
      const body = await readJson(req);
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      if (!/^\d{6}$/.test(code)) {
        sendError(res, 400, '验证码是 6 位数字');
        return;
      }
      const codeError = consumeEmailCode({
        purpose: 'delete',
        email: user.email,
        code,
        userId: user.id,
      });
      if (codeError) {
        sendError(res, 400, codeError);
        return;
      }
      store.deleteEmailCodesForUser(user.id);
      store.deleteEmailCodesForEmail(user.email);
      store.deleteUser(user.id);
      send(res, 200, { ok: true, message: '账号已删除，云端成绩和登录状态都清掉了。' });
      return;
    }

    if (segments[0] === 'logout' && segments.length === 1 && method === 'POST') {
      store.deleteSession(token);
      res.writeHead(204, { 'access-control-allow-origin': '*' });
      res.end();
      return;
    }

    if (segments[0] === 'me' && segments.length === 1 && method === 'GET') {
      send(res, 200, { user: publicUser(user), scores: store.scoresFor(user.id) });
      return;
    }

    if (segments[0] === 'scores' && segments.length === 1 && method === 'GET') {
      send(res, 200, { scores: store.scoresFor(user.id) });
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
        const current = store.score(user.id, chartId);
        const isBest = isBetter(score, current);
        if (isBest) store.saveScore(user.id, chartId, score);
        send(res, 200, { score: store.score(user.id, chartId), isBest });
        return;
      }

      if (method === 'DELETE') {
        store.deleteScore(user.id, chartId);
        res.writeHead(204, { 'access-control-allow-origin': '*' });
        res.end();
        return;
      }
    }

    sendError(res, 404, '没有这个接口');
  }

  const server = createServer((req, res) => {
    const started = process.hrtime.bigint();
    let url;
    try {
      // 不用请求里的 Host 当 URL 基准：畸形 Host 会让 new URL 抛错，把这个请求直接打死
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendError(res, 400, '请求地址不对');
      return;
    }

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

    server.listen(port, host, () => {
      const actualPort = server.address()?.port ?? port;
      log(`hyw 成绩服务已启动 http://${host}:${actualPort}  数据文件 ${dbPath}`);
      resolvePromise({
        url: `http://127.0.0.1:${actualPort}/api`,
        port: actualPort,
        host,
        dbPath,
        users: () => store.userCount(),
        close: () =>
          new Promise((done) => {
            server.close(() => {
              store.close();
              done();
            });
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
  const db = argValue('db') ?? process.env.HYW_DB ?? join(HERE, 'data.db');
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
