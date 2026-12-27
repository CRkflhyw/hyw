/**
 * 发信：注册、绑定邮箱、删除账号、密码重置的 6 位验证码都走这里。
 *
 * 不引第三方库，直接用 node:net / node:tls 说 SMTP。支持两种常见配置：
 *   - 465 端口：连上就是 TLS（QQ / 163 邮箱的「SSL」方式）；
 *   - 587 端口：先明文 EHLO，再 STARTTLS 升级（Gmail 等）。
 * 配置来源（前面的优先）：
 *   1. 环境变量 HYW_SMTP_HOST / HYW_SMTP_PORT / HYW_SMTP_SECURE /
 *      HYW_SMTP_USER / HYW_SMTP_PASS / HYW_SMTP_FROM
 *   2. JSON 文件（默认 server/mail.json，可用 HYW_MAIL_CONFIG 指定）：
 *      { "user": "...", "pass": "..." } —— QQ / Foxmail 的 host/port/secure/from 自动套用，
 *      其它邮箱再写 "host": "...", "port": 465, "secure": true, "from": "..."
 *   3. HYW_MAIL_DEV=1：不发信，只把验证码打到控制台，给本地测试用。
 *
 * 没配置 SMTP 时 configured=false，服务端会明确告诉用户「还没配置发信」，不会假装发成功。
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

const SMTP_TIMEOUT_MS = 12_000;
const CLIENT_NAME = 'hyw.local';

function stripCrlf(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function readConfigFile(path) {
  if (!path || !existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn(`[mail] ${path} 解析失败，忽略：${err.message}`);
    return {};
  }
}

function pick(env, file, envKey, fileKey = envKey.toLowerCase()) {
  const fromEnv = env[envKey];
  if (fromEnv !== undefined && String(fromEnv).trim() !== '') return String(fromEnv).trim();
  const fromFile = file[fileKey];
  return fromFile === undefined || fromFile === null ? '' : String(fromFile).trim();
}

/** 极简 SMTP 客户端：够发一封纯文本信就行，不处理多收件人 / 附件 / DKIM */
function sendSmtpMail({ host, port, secure, user, pass, from, to, subject, text, rejectUnauthorized }) {
  return new Promise((resolve, reject) => {
    let socket = null;
    let buffer = '';
    let pending = null;
    let finished = false;
    const timer = setTimeout(() => fail(new Error('连接邮件服务器超时')), SMTP_TIMEOUT_MS);

    function fail(err) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // 已经关了
      }
      reject(err);
    }

    function succeed() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket?.end();
      } catch {
        // 已经关了
      }
      resolve();
    }

    function pump() {
      while (pending) {
        const index = buffer.indexOf('\r\n');
        if (index === -1) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        pending.lines.push(line);
        // 250-xxx 是续行，250 xxx 才是最后一行
        if (/^\d{3} /.test(line)) {
          const waiter = pending;
          pending = null;
          waiter.resolve({ code: Number(line.slice(0, 3)), text: waiter.lines.join('\n') });
        }
      }
    }

    function attach(sock) {
      socket = sock;
      socket.setNoDelay(true);
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        pump();
      });
      socket.on('error', fail);
      socket.on('close', () => {
        if (!finished) fail(new Error('邮件服务器提前断开连接'));
      });
    }

    function expect(command, okCodes) {
      return new Promise((resolveReply, rejectReply) => {
        if (finished) {
          rejectReply(new Error('连接已经结束'));
          return;
        }
        pending = {
          lines: [],
          resolve: (reply) => {
            if (okCodes.includes(reply.code)) resolveReply(reply);
            else rejectReply(new Error(`邮件服务器返回 ${reply.code}：${reply.text.slice(0, 300)}`));
          },
        };
        if (command !== null) {
          try {
            socket.write(`${command}\r\n`);
          } catch (err) {
            fail(err);
            return;
          }
        }
        pump();
      });
    }

    function connectSocket(useTls, existingSocket = null) {
      return new Promise((resolveConnect, rejectConnect) => {
        const onError = (err) => rejectConnect(err);
        if (useTls) {
          const sock = tlsConnect({
            host,
            port,
            servername: isIP(host) ? undefined : host,
            rejectUnauthorized,
            ...(existingSocket ? { socket: existingSocket } : {}),
          });
          sock.once('error', onError);
          sock.once('secureConnect', () => {
            sock.off('error', onError);
            resolveConnect(sock);
          });
        } else {
          const sock = netConnect({ host, port });
          sock.once('error', onError);
          sock.once('connect', () => {
            sock.off('error', onError);
            resolveConnect(sock);
          });
        }
      });
    }

    (async () => {
      const first = await connectSocket(secure);
      attach(first);
      await expect(null, [220]);
      await expect(`EHLO ${CLIENT_NAME}`, [250]);

      if (!secure) {
        await expect('STARTTLS', [220]);
        // 清掉旧解析状态，在原 socket 上升级 TLS；旧 socket 的监听全部摘掉，
        // 否则它 close 时会把刚建好的 TLS 连接一起判死。
        pending = null;
        buffer = '';
        socket.removeAllListeners('data');
        socket.removeAllListeners('error');
        socket.removeAllListeners('close');
        const secured = await connectSocket(true, socket);
        attach(secured);
        await expect(`EHLO ${CLIENT_NAME}`, [250]);
      }

      if (user) {
        await expect('AUTH LOGIN', [334]);
        await expect(Buffer.from(user, 'utf8').toString('base64'), [334]);
        await expect(Buffer.from(pass, 'utf8').toString('base64'), [235]);
      }

      await expect(`MAIL FROM:<${from}>`, [250]);
      await expect(`RCPT TO:<${to}>`, [250, 251]);
      await expect('DATA', [354]);

      const body = Buffer.from(text, 'utf8')
        .toString('base64')
        .match(/.{1,76}/g)
        .join('\r\n');
      const message = [
        `From: <${from}>`,
        `To: <${to}>`,
        `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${randomBytes(12).toString('hex')}@${host}>`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        body,
      ]
        .join('\r\n')
        .replace(/^\./gm, '..');
      socket.write(`${message}\r\n.\r\n`);
      await expect(null, [250]);
      succeed();
    })().catch(fail);
  });
}

/** 验证码用途 -> 邮件/日志里用的中文名 */
function purposeLabel(purpose) {
  switch (purpose) {
    case 'register':
      return '注册';
    case 'bind':
      return '绑定邮箱';
    case 'delete':
      return '删除账号';
    default:
      return '重置';
  }
}

export function createMailer({ env = process.env, configPath = null, log = console.log } = {}) {
  if (env.HYW_MAIL_DEV === '1') {
    return {
      configured: true,
      dev: true,
      async sendCode({ to, code, expiresMinutes, purpose = 'reset' }) {
        log(`[mail-dev] ${to} 的${purposeLabel(purpose)}验证码：${code}（${expiresMinutes} 分钟内有效）`);
      },
      async sendResetCode(args) {
        return this.sendCode({ ...args, purpose: 'reset' });
      },
    };
  }

  const file = readConfigFile(configPath);
  const user = pick(env, file, 'HYW_SMTP_USER', 'user');
  const pass = pick(env, file, 'HYW_SMTP_PASS', 'pass');
  const from = pick(env, file, 'HYW_SMTP_FROM', 'from') || user;
  const portValue = pick(env, file, 'HYW_SMTP_PORT', 'port');
  // QQ / Foxmail 邮箱内置 SMTP 参数：配置里只写 user + pass 也能直接发信
  const qqMailbox = /@(qq|foxmail)\.com$/i.test(user);
  const host = pick(env, file, 'HYW_SMTP_HOST', 'host') || (qqMailbox ? 'smtp.qq.com' : '');
  const port = Number(portValue) || 465;
  const secureValue = pick(env, file, 'HYW_SMTP_SECURE', 'secure');
  const secure = secureValue === '' ? port === 465 : /^(1|true|yes|ssl)$/i.test(secureValue);
  const rejectUnauthorized = !/^(1|true|yes)$/i.test(env.HYW_SMTP_INSECURE ?? '');
  // 有用户名却没填授权码 = 没配好；不能假装 configured，否则找回密码会「发送成功」但永远收不到信
  const authIncomplete = user !== '' && pass === '';

  if (!host || !from || authIncomplete) {
    return {
      configured: false,
      dev: false,
      async sendCode() {
        throw new Error(authIncomplete ? 'SMTP 授权码是空的' : '没有配置 SMTP');
      },
      async sendResetCode() {
        throw new Error(authIncomplete ? 'SMTP 授权码是空的' : '没有配置 SMTP');
      },
    };
  }

  return {
    configured: true,
    dev: false,
    async sendCode({ to, code, expiresMinutes, purpose = 'reset' }) {
      const label = purposeLabel(purpose);
      const intro =
        purpose === 'register'
          ? '你正在注册 hyw 账号。'
          : purpose === 'bind'
            ? '你正在给 hyw 账号绑定这个邮箱。'
            : purpose === 'delete'
              ? '你正在删除 hyw 账号，删除后云端成绩和账号数据无法恢复。'
              : '你正在重置 hyw 账号的密码。';
      const text = [
        `hyw ${label}验证码`,
        '',
        `验证码：${code}`,
        '',
        `${intro}${expiresMinutes} 分钟内有效。`,
        '如果不是你本人操作，请忽略这封邮件，账号不会有任何变化。',
      ].join('\n');
      await sendSmtpMail({
        host,
        port,
        secure,
        user,
        pass,
        from: stripCrlf(from),
        to: stripCrlf(to),
        subject: `hyw ${label}验证码`,
        text,
        rejectUnauthorized,
      });
    },
    async sendResetCode(args) {
      return this.sendCode({ ...args, purpose: 'reset' });
    },
  };
}
