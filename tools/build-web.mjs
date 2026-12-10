/**
 * 构建**可以公开**的网页版：产物在 dist/，由成绩服务直接托管（官方入口 /）。
 *
 * 和 `npm run build` 的区别只有一个：构建期间把 charts/Algebra.pez 这类第三方谱面
 * 临时挪出 charts/。它们被 .gitignore 排除、只用于本地测试，直接 `npm run build`
 * 会把它们打进公开网页 —— 千万别那么发。
 *
 *   npm run build:web
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const EXCLUDE = ['charts/Algebra.pez'];
const moved = [];

function restore() {
  for (const [from, to] of moved.splice(0)) {
    if (existsSync(from)) renameSync(from, to);
  }
}

process.on('exit', restore);
process.on('SIGINT', () => {
  restore();
  process.exit(130);
});

try {
  mkdirSync('.tmp', { recursive: true });
  for (const name of EXCLUDE) {
    if (!existsSync(name)) continue;
    const tmp = join('.tmp', `${name.split('/').pop()}.hold`);
    renameSync(name, tmp);
    moved.push([tmp, name]);
    console.log(`临时挪出 ${name}（保证不进公开网页）`);
  }

  const result = spawnSync('npm', ['run', 'build'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`构建失败（退出码 ${result.status}）`);
    process.exit(result.status ?? 1);
  }
} finally {
  restore();
}

// 构建完再核对一遍：dist 里只该有默认谱面（多呀2.0）
const assetsDir = join('dist', 'assets');
if (existsSync(assetsDir)) {
  const charts = readdirSync(assetsDir).filter((name) => name.endsWith('.pez'));
  console.log(`dist 里的谱面：${charts.length > 0 ? charts.join('、') : '（没有）'}`);
  const leaked = charts.filter((name) => /algebra/i.test(name));
  if (leaked.length > 0) {
    console.error(`✘ dist 里混进了第三方谱面：${leaked.join('、')}`);
    process.exit(1);
  }
}

console.log('\n完成：dist/ 就是可以公开的网页版。');
