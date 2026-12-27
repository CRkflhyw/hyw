#!/usr/bin/env node
/**
 * 自动更新纯逻辑自检：版本号比较、Release 标签解析、安装包命名与下载地址。
 * 跑法：npm run check:update
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const logic = require('../electron/update-logic.cjs');

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}\n      期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

console.log('\n=== 版本号比较 ===');
check('v3.1.6 > 3.1.5', logic.compareVersions('v3.1.6', '3.1.5'), 1);
check('3.1.5 < v3.1.6', logic.compareVersions('3.1.5', 'v3.1.6'), -1);
check('v3.1.5 == 3.1.5', logic.compareVersions('v3.1.5', '3.1.5'), 0);
check('3.1.10 > 3.1.9（数字比较而不是字符串）', logic.compareVersions('v3.1.10', '3.1.9'), 1);
check('3.1.5.1 > 3.1.5', logic.compareVersions('v3.1.5.1', '3.1.5'), 1);
check('3.2 > 3.1.99', logic.compareVersions('v3.2', '3.1.99'), 1);

console.log('\n=== Release 链接与标签 ===');
check('从 releases/tag 链接取标签', logic.tagFromReleaseUrl('https://github.com/CRkflhyw/hyw/releases/tag/v3.1.6'), 'v3.1.6');
check('取标签时去掉 query', logic.tagFromReleaseUrl('https://github.com/CRkflhyw/hyw/releases/tag/v3.1.6?foo=1'), 'v3.1.6');
check('不接受乱写的标签', logic.tagFromReleaseUrl('https://github.com/CRkflhyw/hyw/releases/tag/../../evil'), null);
check(
  '从 releases/latest 页面 HTML 取标签',
  logic.tagFromReleaseHtml('<a href="/CRkflhyw/hyw/releases/tag/v3.1.7">Latest</a>'),
  'v3.1.7',
);
check(
  '从页面标题取标签',
  logic.tagFromReleaseHtml('<title>Release v3.1.7 · CRkflhyw/hyw · GitHub</title>'),
  'v3.1.7',
);
check('页面里没有标签时返回 null', logic.tagFromReleaseHtml('<html></html>'), null);
check('isValidTag 接受四段', logic.isValidTag('v3.1.5.1'), true);
check('isValidTag 拒绝注入', logic.isValidTag('v3.1.5/../x'), false);

console.log('\n=== 安装包命名与地址 ===');
check('Windows 安装包名', logic.assetNameFor('win32', 'v3.1.6'), 'hyw-v3.1.6-win-setup.exe');
check('Linux 安装包名', logic.assetNameFor('linux', 'v3.1.6'), 'hyw-v3.1.6-linux.deb');
check('macOS 没有安装包', logic.assetNameFor('darwin', 'v3.1.6'), null);
check(
  'Windows 下载地址',
  logic.assetUrlFor('v3.1.6', 'win32'),
  'https://github.com/CRkflhyw/hyw/releases/download/v3.1.6/hyw-v3.1.6-win-setup.exe',
);
check(
  'Linux 下载地址',
  logic.assetUrlFor('v3.1.6', 'linux'),
  'https://github.com/CRkflhyw/hyw/releases/download/v3.1.6/hyw-v3.1.6-linux.deb',
);
check('官方仓库地址', logic.latestReleasePageUrl(), 'https://github.com/CRkflhyw/hyw/releases/latest');

console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} 通过 / ${failed} 失败\n`);
if (failed > 0) process.exitCode = 1;
