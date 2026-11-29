/**
 * 给 Capacitor 生成的 Android 工程注入签名配置。
 *
 * Capacitor 的模板里 release 是**不签名**的，只有 debug 用自动生成的调试密钥；
 * 而 CI 每次跑都在新容器里重新生成调试密钥 —— 于是「装过一次之后再装新版本」
 * 会因为签名不同而装不上（必须先卸载）。要让 App 能正常升级，就得用一个固定的
 * release 密钥库签名。
 *
 * 这个脚本把 android/app/build.gradle 改成：
 *   - 从环境变量读密钥库（CI 里由 GitHub Secrets 提供）
 *   - 没配置这些变量时保持原样，assembleDebug 照样能用
 *   - 版本号也能被环境变量覆盖，方便做增量升级
 *
 * 用法（在 `npx cap add android` 之后）：
 *   node tools/patch-android-signing.mjs [android/app/build.gradle]
 */

import { readFileSync, writeFileSync } from 'node:fs';

const path = process.argv[2] ?? 'android/app/build.gradle';
let src = readFileSync(path, 'utf8');

if (src.includes('HYW_KEYSTORE_PATH')) {
  console.log('已经有签名配置，跳过');
  process.exit(0);
}

const before = src;

// 1) 在 buildTypes 之前插入 signingConfigs
src = src.replace(
  /^([ \t]*)buildTypes \{/m,
  `$1// 由 tools/patch-android-signing.mjs 注入：签名信息从环境变量读
$1signingConfigs {
$1    release {
$1        def keystorePath = System.getenv("HYW_KEYSTORE_PATH")
$1        if (keystorePath != null) {
$1            storeFile file(keystorePath)
$1            storePassword System.getenv("HYW_STORE_PASSWORD")
$1            keyAlias System.getenv("HYW_KEY_ALIAS")
$1            keyPassword System.getenv("HYW_KEY_PASSWORD")
$1        }
$1    }
$1}
$1buildTypes {`,
);

// 2) release 用上这个签名配置（只在配了密钥库时）
src = src.replace(
  /release \{\n([ \t]*)minifyEnabled/,
  (match, indent) =>
    `release {\n${indent}if (System.getenv("HYW_KEYSTORE_PATH") != null) {\n` +
    `${indent}    signingConfig signingConfigs.release\n${indent}}\n${indent}minifyEnabled`,
);

// 3) 版本号可由环境变量覆盖
src = src.replace(
  /versionCode (\d+)/,
  'versionCode = (System.getenv("HYW_VERSION_CODE") ?: "$1").toInteger()',
);
src = src.replace(
  /versionName "([^"]*)"/,
  'versionName = System.getenv("HYW_VERSION_NAME") ?: "$1"',
);

for (const [name, needle] of [
  ['signingConfigs', 'signingConfigs {'],
  ['release 签名', 'signingConfig signingConfigs.release'],
  ['versionCode', 'HYW_VERSION_CODE'],
  ['versionName', 'HYW_VERSION_NAME'],
]) {
  if (!src.includes(needle)) {
    console.error(`补丁没打上（缺少 ${name}），build.gradle 结构可能变了`);
    process.exit(1);
  }
}

if (src === before) {
  console.error('build.gradle 没有发生变化，检查一下模板');
  process.exit(1);
}

writeFileSync(path, src);
console.log(`签名配置已写入 ${path}`);
