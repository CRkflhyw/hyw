/**
 * 歌曲时钟的自检：重点盯住「设了判定偏移后暂停再继续」的时间位置。
 *
 * 之前 pause() 把已经扣过 offset 的 seconds 存进了 pausedAt，恢复时又把它当成
 * 原始音频位置传给 source.start()，于是每次暂停/继续都会把歌曲往回跳一个（甚至两个）
 * offset 的长度。这里用假的 AudioContext 精确控制 currentTime 来验证。
 *
 *   npm run check:clock
 */

import { SongClock } from '../src/audio/clock';

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}\n      期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

const starts: number[] = [];
class FakeSource {
  buffer: unknown = null;
  connect(): this {
    return this;
  }
  start(_when: number, offset: number): void {
    starts.push(offset);
  }
  stop(): void {}
  disconnect(): void {}
}

const ctx = {
  state: 'running',
  currentTime: 0,
  outputLatency: 0,
  async resume(): Promise<void> {},
  async decodeAudioData(): Promise<{ duration: number }> {
    return { duration: 100 };
  },
  createBufferSource(): FakeSource {
    return new FakeSource();
  },
} as unknown as AudioContext;
const audioCtx = ctx as unknown as { currentTime: number };

const clock = new SongClock(ctx);
clock.offset = 0.2;
await clock.decode(new ArrayBuffer(0));

console.log('\n=== 从开头播放 ===');
starts.length = 0;
clock.play(0);
check('音频从原始位置 0 开始，不跳过开头', starts, [0]);
audioCtx.currentTime = 10;
check('播放 10 秒：原始位置 10', clock.rawSeconds, 10);
check('播放 10 秒：扣掉 +0.2 偏移 = 9.8', Number(clock.seconds.toFixed(3)), 9.8);

console.log('\n=== 暂停再继续（回归点）===');
clock.pause();
check('暂停后秒数保持不变', Number(clock.seconds.toFixed(3)), 9.8);
clock.play();
check('继续播放仍从原始位置 10 开始', starts, [0, 10]);
audioCtx.currentTime = 15;
check('继续 5 秒后：14.8（没被回跳 0.2 / 0.4）', Number(clock.seconds.toFixed(3)), 14.8);

console.log('\n=== seek 与负偏移 ===');
starts.length = 0;
clock.seek(20);
check('seek(20) 从原始 20 秒开始', starts, [20]);
audioCtx.currentTime = 16;
check('seek 后 1 秒：20.8', Number(clock.seconds.toFixed(3)), 20.8);
clock.offset = -0.5;
check('负偏移：21 - (-0.5) = 21.5', Number(clock.seconds.toFixed(3)), 21.5);

console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} 通过 / ${failed} 失败\n`);
if (failed > 0) process.exitCode = 1;
