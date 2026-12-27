#!/usr/bin/env node
/**
 * 发信客户端自检：起一个假的 TLS SMTP 服务器，把 AUTH LOGIN、MAIL FROM、RCPT TO、DATA
 * 整条链路走一遍，再检查正文里确实有验证码。
 *
 * 只是「客户端说得对」的离线测试；真实 QQ / 163 / Gmail 的发信还要配置授权码后试一次。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { createMailer } from '../server/mail.mjs';

const WORK = mkdtempSync(join(tmpdir(), 'hyw-mail-check-'));
const KEY = join(WORK, 'key.pem');
const CERT = join(WORK, 'cert.pem');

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

function generateCert() {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      KEY,
      '-out',
      CERT,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
}

/** 假 SMTP：只认我们发信客户端会用到的几条命令 */
function startFakeSmtp() {
  const captured = { user: '', pass: '', from: '', to: '', message: '' };
  const server = createTlsServer({ key: readFileSync(KEY), cert: readFileSync(CERT) }, (socket) => {
    socket.on('error', () => {});
    socket.write('220 fake-smtp ready\r\n');
    let buffer = '';
    let inData = false;
    let auth = '';

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          captured.message = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write('250 2.0.0 queued\r\n');
          continue;
        }
        const index = buffer.indexOf('\r\n');
        if (index === -1) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);

        if (line.startsWith('EHLO')) {
          socket.write('250-fake\r\n250 AUTH LOGIN\r\n');
        } else if (line === 'AUTH LOGIN') {
          socket.write('334 VXNlcm5hbWU6\r\n');
          auth = 'user';
        } else if (auth === 'user') {
          captured.user = Buffer.from(line, 'base64').toString('utf8');
          socket.write('334 UGFzc3dvcmQ6\r\n');
          auth = 'pass';
        } else if (auth === 'pass') {
          captured.pass = Buffer.from(line, 'base64').toString('utf8');
          socket.write('235 2.7.0 authenticated\r\n');
          auth = '';
        } else if (line.startsWith('MAIL FROM:')) {
          captured.from = line.slice('MAIL FROM:'.length).replace(/[<>]/g, '');
          socket.write('250 2.1.0 ok\r\n');
        } else if (line.startsWith('RCPT TO:')) {
          captured.to = line.slice('RCPT TO:'.length).replace(/[<>]/g, '');
          socket.write('250 2.1.5 ok\r\n');
        } else if (line === 'DATA') {
          inData = true;
          socket.write('354 end with <CRLF>.<CRLF>\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, captured, port: server.address().port });
    });
  });
}

let fake = null;
try {
  generateCert();
  fake = await startFakeSmtp();

  const mailer = createMailer({
    env: {
      HYW_SMTP_HOST: '127.0.0.1',
      HYW_SMTP_PORT: String(fake.port),
      HYW_SMTP_SECURE: '1',
      HYW_SMTP_USER: 'tester',
      HYW_SMTP_PASS: 'smtp-secret',
      HYW_SMTP_FROM: 'from@example.com',
      HYW_SMTP_INSECURE: '1',
    },
    log: () => {},
  });
  check(mailer.configured === true, '配置了 SMTP 时 mailer 可用');

  await mailer.sendResetCode({ to: 'to@example.com', code: '246810', expiresMinutes: 15 });
  check(fake.captured.user === 'tester', 'AUTH LOGIN 用户名正确', fake.captured.user);
  check(fake.captured.pass === 'smtp-secret', 'AUTH LOGIN 密码正确');
  check(fake.captured.from === 'from@example.com', 'MAIL FROM 正确', fake.captured.from);
  check(fake.captured.to === 'to@example.com', 'RCPT TO 正确', fake.captured.to);

  const bodyBase64 = fake.captured.message.split('\r\n\r\n')[1] ?? '';
  const body = Buffer.from(bodyBase64.replace(/\r\n/g, ''), 'base64').toString('utf8');
  check(body.includes('246810'), '邮件正文里有验证码');
  check(fake.captured.message.includes('Subject: =?UTF-8?B?'), '中文主题按 UTF-8 编码');

  const plain = createMailer({ env: {}, log: () => {} });
  check(plain.configured === false, '没配置 SMTP 时明确标记为不可用');

  const qq = createMailer({
    env: { HYW_SMTP_USER: 'someone@qq.com', HYW_SMTP_PASS: 'qq-auth-code' },
    log: () => {},
  });
  check(qq.configured === true, 'QQ 邮箱只填 user + pass 就能自动配置 SMTP（host/port 内置）');
  const foxmail = createMailer({
    env: { HYW_SMTP_USER: 'someone@foxmail.com', HYW_SMTP_PASS: 'qq-auth-code' },
    log: () => {},
  });
  check(foxmail.configured === true, 'Foxmail 邮箱同样自动配置');
  const qqNoPass = createMailer({ env: { HYW_SMTP_USER: 'someone@qq.com' }, log: () => {} });
  check(qqNoPass.configured === false, 'QQ 邮箱缺少授权码时仍明确标记未配置');

  let devLog = '';
  const dev = createMailer({ env: { HYW_MAIL_DEV: '1' }, log: (...args) => (devLog += args.join(' ')) });
  await dev.sendResetCode({ to: 'dev@example.com', code: '135790', expiresMinutes: 15 });
  check(devLog.includes('135790'), 'HYW_MAIL_DEV=1 时验证码打到日志');
} catch (err) {
  failed++;
  console.log(`✘ 发信自检出错：${err instanceof Error ? err.message : String(err)}`);
} finally {
  fake?.server.close();
  try {
    rmSync(WORK, { recursive: true, force: true });
  } catch {
    // Windows 上偶发占用
  }
}

console.log(`\n全部通过：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
