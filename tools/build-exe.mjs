/**
 * 打包 Windows 版（单文件 exe）。
 *
 * 为什么要这个脚本而不是直接 `electron-builder`：
 * 打进包里的谱面 = 构建时 `charts/` 里的内容，而 `charts/Algebra.pez` 是第三方的、
 * 只用于本地测试（已经被 .gitignore 排除）。这里在构建期间把它临时挪出 charts/，
 * 保证 exe 里**只有 Celd**，跑完再原样放回来。
 *
 *   npm run exe        # 构建 + 打包成 dist-exe/hyw-win-portable.exe
 */

import { spawnSync } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const EXCLUDE = ['charts/Algebra.pez'];
const moved = [];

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

// 1) 把不想进包的谱面临时挪走
for (const name of EXCLUDE) {
  if (!existsSync(name)) continue;
  const tmp = join('.tmp', `${name.split('/').pop()}.hold`);
  renameSync(name, tmp);
  moved.push([tmp, name]);
  console.log(`临时挪出 ${name}（保证不进包）`);
}

process.on('exit', restore);
process.on('SIGINT', () => {
  restore();
  process.exit(130);
});

try {
  // 2) 构建网页部分
  run('npm', ['run', 'build']);

  // 3) 打包成单文件 exe（electron-builder 的 portable 目标）
  //    镜像走国内，否则它会去 GitHub 拉 nsis/winCodeSign
  run('npx', ['electron-builder', '--win', 'portable'], {
    ELECTRON_MIRROR: 'https://registry.npmmirror.com/-/binary/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR:
      'https://registry.npmmirror.com/-/binary/electron-builder-binaries/',
  });
} finally {
  restore();
}

console.log('\n完成：dist-exe/hyw-win-portable.exe');
