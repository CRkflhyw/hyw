/**
 * 谱面解析的边界自检：旋转、透明度、父线、可见性、时长。
 *
 * 重点盯住：
 *   - 单次旋转超过 360°（如 0 → 720）必须完整插值，而不是被归一化/截断；
 *   - 零时长事件（startTime == endTime）是瞬间阶跃；
 *   - 多层事件层逐层相加（位移 / 旋转 / alpha 都是）；
 *   - alpha 的原始值可能是负数（RPE 用负 alpha 隐藏线上音符，不能被提前夹成 0）；
 *   - rotateWithFather 缺省 false；visibleTime 负数整段不显示。
 *
 *   npm run check:chart
 */

import { parseChart, rpeRotateToRadians, trackValueAt } from '../src/chart/parse';
import type { ChartDataRPE, EventData, JudgeLineData, NoteData } from '../src/chart/types';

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

const T = (beat: number): [number, number, number] => [beat, 0, 1];
const near = (n: number) => Math.round(n * 1000) / 1000;

function event(
  startBeats: number,
  endBeats: number,
  start: number,
  end: number,
  easingType = 1,
): EventData {
  return { startTime: T(startBeats), endTime: T(endBeats), start, end, easingType };
}

function note(beat: number, extra: Partial<NoteData> = {}): NoteData {
  return {
    type: 1,
    startTime: T(beat),
    endTime: T(beat),
    positionX: 0,
    yOffset: 0,
    speed: 1,
    size: 1,
    above: 1,
    alpha: 255,
    isFake: 0,
    visibleTime: 999999,
    ...extra,
  };
}

function makeChart(
  line: Partial<JudgeLineData> = {},
  extra: Partial<ChartDataRPE> = {},
): ChartDataRPE {
  return {
    BPMList: [{ bpm: 60, startTime: T(0) }],
    META: { name: 'chart-check', level: 'test', offset: 0 },
    judgeLineList: [{ Name: 'L', Texture: 'line.png', father: -1, ...line }],
    ...extra,
  };
}

console.log('\n=== 旋转 ===');
{
  const chart = parseChart(makeChart({
    eventLayers: [
      {
        rotateEvents: [
          event(0, 2, 0, 720),
          // 零时长事件：第 3 拍瞬间从 720 跳到 1080
          event(3, 3, 720, 1080),
        ],
      },
    ],
  }));
  const rotate = chart.lines[0].rotate;
  check('0 → 720：起点 0', trackValueAt(rotate, 0), 0);
  check('0 → 720：中点 360（没有被归一化成 0）', trackValueAt(rotate, 1), 360);
  check('0 → 720：终点 720', trackValueAt(rotate, 2), 720);
  check('零时长事件：前一拍还是 720', trackValueAt(rotate, 2.9), 720);
  check('零时长事件：到点瞬间变成 1080', trackValueAt(rotate, 3), 1080);
  check('零时长事件之后保持 1080', trackValueAt(rotate, 4), 1080);
}
{
  const chart = parseChart(makeChart({
    eventLayers: [
      { rotateEvents: [event(0, 1, 0, 360)] },
      { rotateEvents: [event(0, 1, 0, 180)] },
    ],
  }));
  check('多层旋转相加：0.5 拍 = 270', near(trackValueAt(chart.lines[0].rotate, 0.5)), 270);
}
{
  const chart = parseChart(makeChart({
    eventLayers: [{ rotateEvents: [event(0, 1, 45, 45)] }],
  }));
  check('单值事件保持 45', trackValueAt(chart.lines[0].rotate, 0.5), 45);
  // RPE 正角度在屏幕上是顺时针（PhiEdit / kipphi-player / phi-chart-render 一致）：
  // 渲染层用 y 轴向上的数学坐标，所以要取负号转弧度
  check('RPE 旋转角 +90° → 数学坐标 -π/2（屏幕顺时针）', rpeRotateToRadians(90), -Math.PI / 2);
  check('RPE 旋转角 0° → 0', rpeRotateToRadians(0), 0);
  check('RPE 旋转角 -90° → +π/2', rpeRotateToRadians(-90), Math.PI / 2);
}

console.log('\n=== 判定线缩放（横向 / 纵向） ===');
{
  const chart = parseChart(makeChart({
    extended: {
      scaleXEvents: [event(0, 1, 1, 3)],
      scaleYEvents: [event(0, 1, 1, 5)],
    },
  }));
  check('scaleX（长度）独立插值：0.5 拍 = 2', trackValueAt(chart.lines[0].scaleX, 0.5), 2);
  check('scaleY（纵向厚度）独立插值：0.5 拍 = 3', trackValueAt(chart.lines[0].scaleY, 0.5), 3);
  check('两轴缺省都是 1', [trackValueAt(parseChart(makeChart()).lines[0].scaleX, 0), trackValueAt(parseChart(makeChart()).lines[0].scaleY, 0)], [1, 1]);
}

console.log('\n=== 透明度与 negative alpha ===');
{
  const chart = parseChart(makeChart({
    eventLayers: [
      { alphaEvents: [event(0, 1, 255, 255)] },
      { alphaEvents: [event(0, 1, -1, -1)] },
    ],
  }));
  check('多层 alpha 原始和保留负数（255 + -1 = 254）', trackValueAt(chart.lines[0].alpha, 0.5), 254);
  const negative = parseChart(makeChart({
    eventLayers: [{ alphaEvents: [event(0, 1, -1, -1)] }],
  }));
  check('单独 -1 的线保留负 alpha', trackValueAt(negative.lines[0].alpha, 0.5), -1);
}

console.log('\n=== 父线 ===');
{
  const defaultChart = parseChart(makeChart({ father: 0 }));
  check('rotateWithFather 缺省 false', defaultChart.lines[0].rotateWithFather, false);
  const trueChart = parseChart(makeChart({ father: 0, rotateWithFather: true }));
  check('rotateWithFather=true 被读入', trueChart.lines[0].rotateWithFather, true);
}

console.log('\n=== 音符可见性 ===');
{
  const chart = parseChart(makeChart({
    eventLayers: [],
    notes: [note(1, { visibleTime: -1 }), note(2, { visibleTime: 999999 })],
  }));
  const [hidden, always] = chart.lines[0].notes;
  check('visibleTime 负数 = 一直不显示（极大但有限）', Number.isFinite(hidden.visibleBeats) && hidden.visibleBeats > 1e6, true);
  check('visibleTime 999999 = 全程可见（Infinity）', Number.isFinite(always.visibleBeats), false);
}

console.log('\n=== 时长包含扩展 / 文字事件 ===');
{
  const chart = parseChart(makeChart({
    eventLayers: [{ alphaEvents: [event(0, 5, 255, 255)] }],
    notes: [note(3)],
    extended: {
      textEvents: [{ startTime: T(0), endTime: T(12), start: 'hi', end: 'hi' }],
    },
  }));
  // 12 拍 + 1 拍尾巴 = 13 拍，BPM 60 → 13 秒
  check('文字事件把谱面时长撑到 13 秒', chart.durationSeconds, 13);
}

console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} 通过 / ${failed} 失败\n`);
if (failed > 0) process.exitCode = 1;
