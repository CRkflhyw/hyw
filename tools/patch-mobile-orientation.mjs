#!/usr/bin/env node
/**
 * 手机端工程补丁：锁横屏 + 放行明文 HTTP。
 *
 * Capacitor 生成的工程默认**不锁方向**（Android 清单里根本没有 screenOrientation，
 * iOS 的 Info.plist 里连竖屏都支持），手机竖着拿进去就是竖屏界面 —— 谱面画布是
 * 1350×900 的横屏比例，竖屏下等于没法看。这里在 `cap add` 之后把两边都改成只允许横屏。
 *
 * 明文 HTTP：官方成绩服务是自己搭的，没有 HTTPS（原因见 README「账号与云同步」）。
 * Android 9+ 默认禁止明文流量，iOS 的 ATS 也一样；不放行的话手机端注册会直接失败：
 *   - Android：application 上加 android:usesCleartextTraffic="true"
 *   - iOS：Info.plist 里 NSAppTransportSecurity → NSAllowsArbitraryLoads
 * （Android WebView 的混合内容开关在 capacitor.config.ts 的 allowMixedContent）
 *
 * 为什么要脚本注入而不是直接改文件：`android/` 和 `ios/` 没进仓库，CI 每次都重新生成，
 * 直接改会被下次 `cap add` 冲掉。
 *
 * 用法：node tools/patch-mobile-orientation.mjs [android|ios|all]（默认 all）
 * 找不到目标工程时**报错退出**——宁可在 CI 里红掉，也别默默出一个竖屏 / 连不上服务器的包。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 横屏，且允许两个方向。
 * 用 sensorLandscape 而不是 landscape：音游要横着拿，左边右边都能拿得顺，
 * 用 landscape 的话把手机转 180° 画面不会跟着转，反而别扭。
 */
const ANDROID_ORIENTATION = 'sensorLandscape';
const ANDROID_CLEARTEXT = 'android:usesCleartextTraffic="true"';

const IOS_ORIENTATIONS = ['UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'];
/** 官方成绩服务没有 HTTPS，ATS 不放行的话手机端连不上 */
const IOS_ATS = `<key>NSAppTransportSecurity</key>
	<dict>
		<key>NSAllowsArbitraryLoads</key>
		<true/>
	</dict>`;
/** 隐藏状态栏 + 锁定全屏：iPhone / iPad 的 WebView 铺满整屏，全屏都能判定 */
const IOS_FULLSCREEN = `<key>UIStatusBarHidden</key>
	<true/>
	<key>UIViewControllerBasedStatusBarAppearance</key>
	<false/>
	<key>UIRequiresFullScreen</key>
	<true/>`;

/**
 * 在 CI 里额外打一条注解。
 * 日志要登录 GitHub 才能看，注解不用 —— 这样「补丁到底注入成功没有」谁都能核对。
 */
function notice(message) {
  if (process.env.GITHUB_ACTIONS) console.log(`::notice::${message}`);
}

/** 把某个键下面的 <array> 内容换成给定值；键不存在就在根 </dict> 前补一个 */
function setPlistArray(source, key, values) {
  const block = `<key>${key}</key>\n\t<array>\n${values.map((v) => `\t\t<string>${v}</string>`).join('\n')}\n\t</array>`;
  const withArray = new RegExp(`<key>${key}</key>\\s*<array>[\\s\\S]*?</array>`);
  if (withArray.test(source)) {
    const text = source.replace(withArray, block);
    return { text, changed: text !== source };
  }
  if (source.includes(`<key>${key}</key>`)) return { text: source, changed: false };
  return { text: insertRootDictEntry(source, block), changed: true };
}

/** Info.plist 里可能有多个 </dict>，只有最后一个是根节点的；别插错地方 */
function insertRootDictEntry(source, block) {
  const at = source.lastIndexOf('\n</dict>');
  if (at === -1) return source;
  return `${source.slice(0, at)}\n${block}${source.slice(at)}`;
}

export function patchAndroid(root = ROOT) {
  const manifest = join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (!existsSync(manifest)) {
    console.error(`✘ 找不到 ${manifest}（先跑 npx cap add android）`);
    return false;
  }

  const source = readFileSync(manifest, 'utf8');
  let text = source;
  const notes = [];

  const orientationAttr = `android:screenOrientation="${ANDROID_ORIENTATION}"`;
  if (!text.includes(orientationAttr)) {
    if (/android:screenOrientation="[^"]*"/.test(text)) {
      text = text.replace(/android:screenOrientation="[^"]*"/, orientationAttr);
    } else {
      // 插到 <activity 后面，和模板里其它属性一样的缩进
      text = text.replace(/(<activity\b)/, `$1\n            ${orientationAttr}`);
    }
    notes.push(`锁横屏（${ANDROID_ORIENTATION}）`);
  }

  if (!text.includes(ANDROID_CLEARTEXT)) {
    text = text.replace(/(<application\b)/, `$1\n        ${ANDROID_CLEARTEXT}`);
    notes.push('放行明文 HTTP');
  }

  // 两处都得真的在，模板结构变了宁可红掉
  if (!text.includes(orientationAttr) || !text.includes(ANDROID_CLEARTEXT)) {
    console.error('✘ Android 清单没改全，模板结构可能变了 —— 打开看看再改脚本');
    return false;
  }
  if (text === source) {
    console.log('✔ Android：横屏和明文 HTTP 都已就位，不用改');
    return true;
  }
  writeFileSync(manifest, text);
  console.log(`✔ Android：${notes.join('；')}`);
  notice(`Android：${notes.join('；')}`);
  return true;
}

export function patchIos(root = ROOT) {
  const plist = join(root, 'ios', 'App', 'App', 'Info.plist');
  if (!existsSync(plist)) {
    console.error(`✘ 找不到 ${plist}（先跑 npx cap add ios，这一步只能在 macOS 上做）`);
    return false;
  }

  const source = readFileSync(plist, 'utf8');
  let text = source;
  const notes = [];

  const landscapeOnly =
    IOS_ORIENTATIONS.every((value) => text.includes(`<string>${value}</string>`)) &&
    !text.includes('<string>UIInterfaceOrientationPortrait</string>');
  if (!landscapeOnly) {
    for (const key of ['UISupportedInterfaceOrientations', 'UISupportedInterfaceOrientations~ipad']) {
      text = setPlistArray(text, key, IOS_ORIENTATIONS).text;
    }
    notes.push('只保留横屏方向');
  }

  if (!text.includes('NSAllowsArbitraryLoads')) {
    text = insertRootDictEntry(text, IOS_ATS);
    notes.push('放行明文 HTTP（ATS）');
  }

  if (!text.includes('UIStatusBarHidden')) {
    text = insertRootDictEntry(text, IOS_FULLSCREEN);
    notes.push('隐藏状态栏并锁定全屏');
  }

  const patched =
    text.includes('NSAllowsArbitraryLoads') &&
    text.includes('UIStatusBarHidden') &&
    text.includes('UIRequiresFullScreen') &&
    text.includes('<string>UIInterfaceOrientationLandscapeLeft</string>') &&
    !text.includes('<string>UIInterfaceOrientationPortrait</string>');
  if (!patched) {
    console.error('✘ iOS 的 Info.plist 没改全，模板结构可能变了 —— 打开看看再改脚本');
    return false;
  }
  if (text === source) {
    console.log('✔ iOS：横屏和明文 HTTP 都已就位，不用改');
    return true;
  }
  writeFileSync(plist, text);
  console.log(`✔ iOS：${notes.join('；')}`);
  notice(`iOS：${notes.join('；')}`);
  return true;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const which = (process.argv[2] ?? 'all').toLowerCase();
  const results = [];
  if (which === 'android' || which === 'all') results.push(patchAndroid());
  if (which === 'ios' || which === 'all') results.push(patchIos());
  process.exit(results.every(Boolean) ? 0 : 1);
}
