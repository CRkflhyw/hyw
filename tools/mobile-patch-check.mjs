#!/usr/bin/env node
/**
 * tools/patch-mobile-orientation.mjs 的自检：用临时工程当样本，验证
 *   1. Android 清单会被注入 screenOrientation + usesCleartextTraffic
 *   2. iOS 的 Info.plist 会被改成只允许横屏 + 放行 ATS
 *   3. 重复跑不会改坏（幂等）
 *   4. ATS 插在根 <dict> 里，不会插进 CFBundleURLTypes 那种内层字典
 *
 * 跑法：npm run check:mobile
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { patchAndroid, patchIos } from './patch-mobile-orientation.mjs';

let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`✔ ${name}`);
  } else {
    failed++;
    console.error(`✘ ${name}${detail ? `：${detail}` : ''}`);
  }
}

const root = mkdtempSync(join(tmpdir(), 'hyw-mobile-check-'));
try {
  // —————————————— Android ——————————————
  const manifestDir = join(root, 'android', 'app', 'src', 'main');
  mkdirSync(manifestDir, { recursive: true });
  const manifestPath = join(manifestDir, 'AndroidManifest.xml');
  writeFileSync(
    manifestPath,
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">

        <activity
            android:configChanges="orientation|keyboardHidden"
            android:name=".MainActivity"
            android:exported="true">
        </activity>
    </application>
</manifest>
`,
  );

  check('Android：补丁执行成功', patchAndroid(root));
  let manifest = readFileSync(manifestPath, 'utf8');
  check('Android：锁成 sensorLandscape', manifest.includes('android:screenOrientation="sensorLandscape"'));
  check('Android：放行明文 HTTP', manifest.includes('android:usesCleartextTraffic="true"'));

  const manifestBefore = manifest;
  check('Android：重复执行也返回成功', patchAndroid(root));
  manifest = readFileSync(manifestPath, 'utf8');
  check('Android：重复执行不再改动（幂等）', manifest === manifestBefore);
  check(
    'Android：属性没写重复',
    (manifest.match(/android:usesCleartextTraffic/g) ?? []).length === 1 &&
      (manifest.match(/android:screenOrientation/g) ?? []).length === 1,
  );

  // —————————————— iOS ——————————————
  const iosDir = join(root, 'ios', 'App', 'App');
  mkdirSync(iosDir, { recursive: true });
  const plistPath = join(iosDir, 'Info.plist');
  writeFileSync(
    plistPath,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>hyw</string>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLName</key>
			<string>com.crkfl.hyw</string>
		</dict>
	</array>
	<key>UISupportedInterfaceOrientations</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
	</array>
	<key>UISupportedInterfaceOrientations~ipad</key>
	<array>
		<string>UIInterfaceOrientationPortrait</string>
		<string>UIInterfaceOrientationLandscapeLeft</string>
	</array>
</dict>
</plist>
`,
  );

  check('iOS：补丁执行成功', patchIos(root));
  let plist = readFileSync(plistPath, 'utf8');
  check('iOS：只留横屏（没有 Portrait）', !plist.includes('<string>UIInterfaceOrientationPortrait</string>'));
  check(
    'iOS：两个方向都在',
    plist.includes('<string>UIInterfaceOrientationLandscapeLeft</string>') &&
      plist.includes('<string>UIInterfaceOrientationLandscapeRight</string>'),
  );
  check('iOS：放行明文 HTTP（ATS）', plist.includes('NSAllowsArbitraryLoads'));
  check(
    'iOS：隐藏状态栏并锁定全屏',
    plist.includes('<key>UIStatusBarHidden</key>') &&
      plist.includes('<key>UIRequiresFullScreen</key>') &&
      plist.includes('<key>UIViewControllerBasedStatusBarAppearance</key>'),
  );

  const innerDict = plist.slice(
    plist.indexOf('<key>CFBundleURLTypes</key>'),
    plist.indexOf('</dict>', plist.indexOf('<key>CFBundleURLTypes</key>')),
  );
  check('iOS：ATS 没插进内层字典', !innerDict.includes('NSAppTransportSecurity'));
  check(
    'iOS：标签还配平',
    (plist.match(/<dict>/g) ?? []).length === (plist.match(/<\/dict>/g) ?? []).length &&
      (plist.match(/<array>/g) ?? []).length === (plist.match(/<\/array>/g) ?? []).length,
  );

  const plistBefore = plist;
  check('iOS：重复执行也返回成功', patchIos(root));
  plist = readFileSync(plistPath, 'utf8');
  check('iOS：重复执行不再改动（幂等）', plist === plistBefore);

  // —————————————— 找不到工程 ——————————————
  const empty = join(root, 'empty');
  mkdirSync(empty);
  check('找不到工程时如实返回失败', patchAndroid(empty) === false && patchIos(empty) === false);
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failed > 0) {
  console.error(`\n${failed} 项没过`);
  process.exit(1);
}
console.log('\n手机端补丁自检全部通过');
