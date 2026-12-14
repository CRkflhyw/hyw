/**
 * 构建**可以公开**的网页版：产物在 dist/，由成绩服务直接托管（官方入口 /）。
 *
 * 和 `npm run build` 的区别只有一个：构建期间把 `charts/` 里除默认谱面
 * （`多呀2.0.pez`）以外的 .pez 临时挪走。第三方/本地测试谱面被 .gitignore 排除，
 * 直接 `npm run build` 会把它们打进公开网页 —— 千万别那么发。
 *
 *   npm run build:web
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const CHARTS_DIR = 'charts';
const DEFAULT_CHART = '多呀2.0.pez';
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
  if (existsSync(CHARTS_DIR)) {
    for (const name of readdirSync(CHARTS_DIR)) {
      if (!name.toLowerCase().endsWith('.pez') || name === DEFAULT_CHART) continue;
      const original = join(CHARTS_DIR, name);
      const hold = join('.tmp', `${name}.${process.pid}.hold`);
      renameSync(original, hold);
      moved.push([hold, original]);
      console.log(`临时挪出 ${original}（只让默认谱面进公开网页）`);
    }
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
  const leaked = charts.filter((name) => !name.includes('多呀2.0'));
  if (leaked.length > 0) {
    console.error(`✘ dist 里混进了非默认谱面：${leaked.join('、')}`);
    process.exit(1);
  }
  if (!charts.some((name) => name.includes('多呀2.0'))) {
    console.error('✘ dist 里没有默认谱面（多呀2.0）');
    process.exit(1);
  }
}

console.log('\n完成：dist/ 就是可以公开的网页版。');
