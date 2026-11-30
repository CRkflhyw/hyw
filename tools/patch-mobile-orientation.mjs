#!/usr/bin/env node
/**
 * 把手机端锁成横屏。
 *
 * Capacitor 生成的工程默认**不锁方向**（Android 清单里根本没有 screenOrientation，
 * iOS 的 Info.plist 里连竖屏都支持），所以手机竖着拿进去就是竖屏界面 —— 谱写面的画布是
 * 1350×900 的横屏比例，竖屏下等于没法看。这里在 `cap add` 之后把两边都改成只允许横屏。
 *
 * 为什么要脚本注入而不是直接改文件：`android/` 和 `ios/` 没进仓库，CI 每次都重新生成，
 * 直接改会被下次 `cap add` 冲掉。
 *
 * 用法：node tools/patch-mobile-orientation.mjs [android|ios|all]（默认 all）
 * 找不到目标工程时**报错退出**——宁可在 CI 里红掉，也别默默出一个竖屏的包。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const which = (process.argv[2] ?? 'all').toLowerCase();

/**
 * 横屏，且允许两个方向。
 * 用 sensorLandscape 而不是 landscape：音游要横着拿，左边右边都能拿得顺，
 * 用 landscape 的话把手机转 180° 画面不会跟着转，反而别扭。
 */
const ANDROID_ORIENTATION = 'sensorLandscape';

const IOS_ORIENTATIONS = ['UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'];

/**
 * 在 CI 里额外打一条注解。
 * 日志要登录 GitHub 才能看，注解不用 —— 这样「横屏到底注入成功没有」谁都能核对。
 */
function notice(message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::notice::${message}`);
}

function patchAndroid() {
  const manifest = join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifest)) {
    console.error(`✘ 找不到 ${manifest}（先跑 npx cap add android）`);
    return false;
  }

  const source = readFileSync(manifest, 'utf8');
  const attr = `android:screenOrientation="${ANDROID_ORIENTATION}"`;
  let patched;

  if (source.includes(attr)) {
    console.log(`✔ Android：已经是 ${ANDROID_ORIENTATION}，不用改`);
    return true;
  }

  if (/android:screenOrientation="[^"]*"/.test(source)) {
    patched = source.replace(/android:screenOrientation="[^"]*"/, attr);
  } else {
    // 插到 <activity 后面，和模板里其它属性一样的缩进
    patched = source.replace(/(<activity\b)/, `$1\n            ${attr}`);
  }

  if (patched === source) {
    console.error('✘ Android 清单没改动，模板结构可能变了 —— 打开看看再改脚本');
    return false;
  }
  writeFileSync(manifest, patched);
  console.log(`✔ Android：activity 的 screenOrientation 设为 ${ANDROID_ORIENTATION}`);
  notice(`Android 已锁横屏（${ANDROID_ORIENTATION}）`);
  return true;
}

/** 把某个键下面的 <array> 内容换成横屏；键不存在就在 </dict> 前补一个 */
function setPlistArray(source, key, values) {
  const block = `<key>${key}</key>\n\t<array>\n${values.map((v) => `\t\t<string>${v}</string>`).join('\n')}\n\t</array>`;
  const withArray = new RegExp(`<key>${key.replace('~', '~')}</key>\\s*<array>[\\s\\S]*?</array>`);
  if (withArray.test(source)) return { text: source.replace(withArray, block), changed: true };
  if (source.includes(`<key>${key}</key>`)) return { text: source, changed: false };
  return { text: source.replace(/\n<\/dict>/, `\n${block}\n</dict>`), changed: true };
}

function patchIos() {
  const plist = join(ROOT, 'ios', 'App', 'App', 'Info.plist');
  if (!existsSync(plist)) {
    console.error(`✘ 找不到 ${plist}（先跑 npx cap add ios，这一步只能在 macOS 上做）`);
    return false;
  }

  const source = readFileSync(plist, 'utf8');
  const alreadyLandscape = IOS_ORIENTATIONS.every((value) => source.includes(`<string>${value}</string>`)) &&
    !source.includes('<string>UIInterfaceOrientationPortrait</string>');
  if (alreadyLandscape) {
    console.log('✔ iOS：已经是只允许横屏，不用改');
    return true;
  }

  let text = source;
  for (const key of ['UISupportedInterfaceOrientations', 'UISupportedInterfaceOrientations~ipad']) {
    const result = setPlistArray(text, key, IOS_ORIENTATIONS);
    text = result.text;
  }

  if (text === source) {
    console.error('✘ iOS 的 Info.plist 没改动，模板结构可能变了 —— 打开看看再改脚本');
    return false;
  }
  writeFileSync(plist, text);
  console.log('✔ iOS：Info.plist 只保留横屏方向');
  notice('iOS 已锁横屏（Info.plist 只留横屏方向）');
  return true;
}

const results = [];
if (which === 'android' || which === 'all') results.push(patchAndroid());
if (which === 'ios' || which === 'all') results.push(patchIos());

process.exit(results.every(Boolean) ? 0 : 1);
