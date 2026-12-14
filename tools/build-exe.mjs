/**
 * 打包桌面版：Windows 安装程序（NSIS）、Linux AppImage。
 *
 * 为什么要这个脚本而不是直接 `electron-builder`：
 * 打进包里的谱面 = 构建时 `charts/` 里的内容，而第三方/本地测试谱面（如 Algebra）
 * 只用于本地测试（已经被 .gitignore 排除）。这里在构建期间把 `charts/` 里除默认谱面
 * （`多呀2.0.pez`）以外的 .pez 临时挪走，保证包里**只有默认谱面**，跑完再原样放回来。
 *
 *   npm run exe        # Windows：dist-exe/hyw-win-setup.exe（安装程序，装出来是文件夹）
 *   npm run linux      # Linux：dist-exe/hyw-<版本>-linux.AppImage（要在 Linux 上打）
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/** 打包目标：win（默认）或 linux */
const TARGET = process.argv.includes('--linux') ? 'linux' : 'win';
const CHARTS_DIR = 'charts';
const DEFAULT_CHART = '多呀2.0.pez';
const moved = [];

/** electron-builder 的二进制都从国内镜像拉，否则它会去 GitHub 慢慢下 */
const MIRRORS = {
  ELECTRON_MIRROR: 'https://registry.npmmirror.com/-/binary/electron/',
  ELECTRON_BUILDER_BINARIES_MIRROR:
    'https://registry.npmmirror.com/-/binary/electron-builder-binaries/',
};

function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    console.error(`命令失败（退出码 ${result.status}）：${command} ${args.join(' ')}`);
    restore();
    process.exit(result.status ?? 1);
  }
}

function restore() {
  for (const [from, to] of moved.splice(0)) {
    if (existsSync(from)) renameSync(from, to);
  }
}

// 1) 把不想进包的非默认谱面临时挪走
mkdirSync('.tmp', { recursive: true });
if (existsSync(CHARTS_DIR)) {
  for (const name of readdirSync(CHARTS_DIR)) {
    if (!name.toLowerCase().endsWith('.pez') || name === DEFAULT_CHART) continue;
    const original = join(CHARTS_DIR, name);
    const hold = join('.tmp', `${name}.${process.pid}.hold`);
    renameSync(original, hold);
    moved.push([hold, original]);
    console.log(`临时挪出 ${original}（保证不进包）`);
  }
}

process.on('exit', restore);
process.on('SIGINT', () => {
  restore();
  process.exit(130);
});

try {
  // 2) 构建网页部分
  run('npm', ['run', 'build']);

  // 3) 打包
  //    --publish never 是必须的：在 tag 上跑时 electron-builder 会「隐式发布」，
  //    想自己去建 GitHub Release，而这一步的环境里没有 GH_TOKEN，于是直接报错退出。
  //    发布交给 CI 的 gh release 那一步，别让它插手。
  if (TARGET === 'linux') {
    run('npx', ['electron-builder', '--linux', 'AppImage', '--publish', 'never'], MIRRORS);
  } else {
    run('npx', ['electron-builder', '--win', 'nsis', '--publish', 'never'], MIRRORS);
  }
} finally {
  restore();
}

console.log(
  TARGET === 'linux'
    ? '\n完成：dist-exe/ 里的 hyw-*-linux.AppImage'
    : '\n完成：dist-exe/hyw-win-setup.exe（安装程序）',
);
