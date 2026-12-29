/**
 * 延迟校准的自检：输出延迟 / 事件时间补偿不能把位置算偏。
 *
 * 场景：设备 outputLatency = 120ms，玩家每次比听到的节拍晚 45ms 点击。
 * 点击事件发生在 ctx 时间轴 beat + 120ms + 45ms，tap(atCtxTime) 应该得到 45ms，
 * 而不是 165ms（旧实现会把 outputLatency 再加进偏移，和 SongClock 扣两次）。
 *
 *   npm run check:calibrate
 */

import { LatencyCalibration } from '../src/game/calibrate';

// calibrate.ts 里用 window.setInterval；Node 下用 globalThis 顶替
(globalThis as { window?: unknown }).window ??= globalThis;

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

function makeContext(outputLatency: number): { ctx: AudioContext; state: { currentTime: number } } {
  const state = { currentTime: 0 };
  const gain = {
    gain: {
      setValueAtTime(): void {},
      linearRampToValueAtTime(): void {},
      exponentialRampToValueAtTime(): void {},
    },
    connect(): unknown {
      return destination;
    },
  };
  const destination = {};
  const ctx = {
    get currentTime() {
      return state.currentTime;
    },
    outputLatency,
    destination,
    async resume(): Promise<void> {},
    createOscillator(): unknown {
      return {
        frequency: { value: 0 },
        type: 'sine',
        connect(): unknown {
          return gain;
        },
        start(): void {},
        stop(): void {},
      };
    },
    createGain(): unknown {
      return gain;
    },
  } as unknown as AudioContext;
  return { ctx, state };
}

console.log('\n=== 校准不重复计算 outputLatency ===');
{
  const { ctx } = makeContext(0.12);
  const cal = new LatencyCalibration(ctx);
  cal.start();
  const firstBeat = 1.2; // start() 时 currentTime = 0，LEAD_IN = 1.2
  for (let i = 0; i < 4; i++) {
    const beat = firstBeat + i * 0.5;
    // 事件在 ctx 轴上的时刻 = 节拍 + 输出延迟 + 玩家晚 45ms
    cal.tap(beat + 0.12 + 0.045);
  }
  check('4 下点击后完成校准', cal.phase, 'done');
  check('平均偏差只保留 45ms 玩家延迟（不含 120ms 输出延迟）', Math.round((cal.mean ?? 0) * 1000), 45);
  check('每次的偏差都对', cal.deltas.map((d) => Math.round(d * 1000)), [45, 45, 45, 45]);
}

console.log('\n=== 没有 outputLatency / 异常值 ===');
{
  const { ctx } = makeContext(Number.NaN);
  const cal = new LatencyCalibration(ctx);
  cal.start();
  for (let i = 0; i < 4; i++) cal.tap(1.2 + i * 0.5 + 0.03);
  check('NaN 的输出延迟按 0 处理', Math.round((cal.mean ?? 0) * 1000), 30);
}
{
  const { ctx } = makeContext(0);
  const cal = new LatencyCalibration(ctx);
  cal.start();
  for (let i = 0; i < 4; i++) cal.tap(1.2 + i * 0.5 - 0.02);
  check('提前 20ms 点击得到负偏差', Math.round((cal.mean ?? 0) * 1000), -20);
}

console.log('\n=== 校准开始 / 取消状态 ===');
{
  const { ctx, state } = makeContext(0.05);
  const cal = new LatencyCalibration(ctx);
  cal.start();
  check('启动后进入 running', cal.phase, 'running');
  cal.cancel();
  check('取消后回到 idle', cal.phase, 'idle');
  state.currentTime = 10;
  cal.tap(10);
  check('取消后点击不再计入', cal.deltas.length, 0);
}

console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} 通过 / ${failed} 失败\n`);
if (failed > 0) process.exitCode = 1;
