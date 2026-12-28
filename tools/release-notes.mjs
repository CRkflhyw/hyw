#!/usr/bin/env node
/**
 * 生成 Release 的正文：从 CHANGELOG.md 取当前标签那一节，前面拼一张「这个版本装哪个」的表。
 *
 * 三个平台的 job 都调用它生成**同一份**正文，所以 Release 由谁先创建、谁后补写都不会歪 ——
 * 以前是各写各的，正文里可能只提了 iPhone 却挂着 Windows 的 exe。
 *
 * 用法：node tools/release-notes.mjs --tag v0.2.4 [--signed] [--ios-signed] [--platforms win,linux,apk,ipa]
 *   --signed      Android 包是 release 签名（仓库配了 keystore 的 4 个 Secrets），不给就按 debug 签名写。
 *   --ios-signed  iPhone 包是已签名 IPA（`hyw-<tag>.ipa`），不给就按未签名 IPA（`hyw-<tag>-unsigned.ipa`）写。
 *   --platforms   这次 Release 里实际有哪些包，只写出来的那几种（默认四个都有）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_URL = `https://github.com/${process.env.GITHUB_REPOSITORY ?? 'CRkflhyw/hyw'}`;
/** 网页地址：优先 HYW_PUBLIC_URL，其次从 API 地址去掉 /api；都没有才用官方域名 */
const WEB_URL = (process.env.HYW_PUBLIC_URL ?? process.env.VITE_HYW_API ?? 'https://crkflry.me/api')
  .replace(/\/api\/?$/i, '')
  .replace(/\/+$/, '');

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const eq = arg.indexOf('=');
  if (eq !== -1) {
    args.set(arg.slice(2, eq), arg.slice(eq + 1));
    continue;
  }
  const next = process.argv[i + 1];
  if (next && !next.startsWith('--')) {
    args.set(arg.slice(2), next);
    i++;
  } else {
    args.set(arg.slice(2), true);
  }
}

const tag = args.get('tag');
if (typeof tag !== 'string' || tag === '') {
  console.error('用法：node tools/release-notes.mjs --tag v0.2.4 [--signed]');
  process.exit(2);
}
const signedArg = args.get('signed');
// `--signed` 等价于 `--signed=true`；写成 `--signed=false` 表示明确按 debug 签名写
const signed = signedArg === true || String(signedArg) === 'true';
const iosSignedArg = args.get('ios-signed');
const iosSigned = iosSignedArg === true || String(iosSignedArg) === 'true';

/** 取 CHANGELOG 里这个标签那一节（标题形如 `## v0.2.4 — 2026-11-29`），取不到就返回空串 */
function changelogSection(tag) {
  const lines = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8').split(/\r?\n/);
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 标题后面必须跟破折号：否则取 v0.1.0 时「## v0.1.0 之前」之类也会被算进去
  const heading = new RegExp(`^##\\s+${escape(tag)}\\s+—`);
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return '';
  const end = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  return lines.slice(start + 1, end === -1 ? lines.length : end).join('\n').trim();
}

const apkSigning = signed
  ? 'release 签名，签名固定，以后的新版本可以直接覆盖安装'
  : 'debug 签名，CI 每次的调试签名都不一样，覆盖安装前要先卸载旧版';

const ipaRow = iosSigned
  ? `| iPhone | \`hyw-${tag}.ipa\` | **已签名**（Apple Developer 证书）：描述文件里登记的设备可直接安装 |`
  : `| iPhone | \`hyw-${tag}-unsigned.ipa\` | **未签名**，用 Sideloadly / iLoader / AltStore 配自己的 Apple ID 重签后安装` +
    '（免费 Apple ID 签名 7 天有效）；装了 TrollStore 的设备可以直接装 |';

const section = changelogSection(tag);

const wanted = String(args.get('platforms') ?? 'win,linux,apk,ipa')
  .split(',')
  .map((name) => name.trim().toLowerCase())
  .filter((name) => name !== '');

const rows = {
  win: `| Windows | \`hyw-${tag}-win-setup.exe\` | 安装程序：双击安装，可以自己选装到哪个文件夹；装完从桌面 / 开始菜单打开（约 120 MB） |`,
  linux:
    `| Linux | \`hyw-${tag}-linux.deb\` | Debian / Ubuntu 安装包：\`sudo apt install ./hyw-${tag}-linux.deb\`` +
    '（或者文件管理器里双击用软件中心安装） |',
  apk: `| Android | \`hyw-${tag}.apk\` | 手机打开「允许安装未知来源」直接装；${apkSigning} |`,
  ipa: ipaRow,
};

/** 表格里出现哪几行；只出了一端（比如只更新桌面端）时，正文别去提没有的安装包 */
const allPlatforms = ['win', 'linux', 'apk', 'ipa'];
const listed = allPlatforms.filter((name) => wanted.includes(name));
const downloadRows = listed.length > 0 ? listed : allPlatforms;
const COUNT_WORD = { 1: '包里', 2: '两个包里都', 3: '三个包里都', 4: '四个包里都' };
const howMany = COUNT_WORD[downloadRows.length] ?? `${downloadRows.length} 个包里都`;

const downloads = [
  '这个版本的文件（就是本页列出的那几个附件）：',
  '',
  '| 平台 | 文件 | 怎么装 |',
  '| --- | --- | --- |',
  ...downloadRows.map((name) => rows[name]),
  '',
  `${howMany}只有 \`多呀2.0\` 一张谱面（第三方的 \`Algebra\` 没进包）。`,
  '',
  `也可以不安装，直接用浏览器玩：**${WEB_URL}/**（网页版和安装版共用同一个账号服务）。`,
  '',
  '这个网址也单独放在附件 `hyw_web.txt` 里，点开就能复制。',
].join('\n');

const changes = section === ''
  ? `这一版改了什么见仓库里的 [CHANGELOG.md](${REPO_URL}/blob/main/CHANGELOG.md)。`
  : `## 这一版改了什么\n\n${section}`;

console.log(`${downloads}\n\n${changes}\n\n> 更早的版本见[更新日志](${REPO_URL}/blob/main/CHANGELOG.md)。`);
