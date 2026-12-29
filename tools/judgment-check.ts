/**
 * 判定逻辑的自检脚本。
 *
 * 判定是纯时序逻辑，不需要浏览器就能严格验证：构造一张 BPM 60（1 拍 = 1 秒）的
 * 合成谱面，按精确的时刻喂输入，断言每种评级和边界。改完判定参数跑一下：
 *
 *   npm run check:judgment
 */

import { parseChart } from '../src/chart/parse';
import type { Chart, ChartDataRPE } from '../src/chart/types';
import { Playfield } from '../src/game/field';
import type { FrameTouches } from '../src/game/input';
import { Grade } from '../src/game/judgment';
import { PlaySession } from '../src/game/session';

const FRAME = 1 / 60;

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

/** BPM 60、速度恒定的单判定线谱面，1 拍 = 1 秒，方便算时间 */
function makeChart(notes: ChartDataRPE['judgeLineList'][number]['notes']): ChartDataRPE {
  return {
    BPMList: [{ bpm: 60, startTime: [0, 0, 1] }],
    META: { name: 'judgment-test', RPEVersion: 160, offset: 0 },
    judgeLineGroup: ['Default'],
    judgeLineList: [
      {
        Group: 0,
        Name: 'L',
        Texture: 'line.png',
        father: -1,
        isCover: 0,
        zOrder: 0,
        eventLayers: [
          {
            alphaEvents: [{ startTime: [0, 0, 1], endTime: [0, 0, 1], start: 255, end: 255 }],
            speedEvents: [{ startTime: [0, 0, 1], endTime: [9999, 0, 1], start: 10, end: 10 }],
          },
        ],
        notes,
      },
    ],
  };
}

const tap = (beat: number) => ({
  type: 1,
  startTime: [beat, 0, 1] as [number, number, number],
  endTime: [beat, 0, 1] as [number, number, number],
  positionX: 0,
  yOffset: 0,
  speed: 1,
  size: 1,
  above: 1,
  alpha: 255,
  isFake: 0,
  visibleTime: 999999,
});

/** 逐帧推进到 to 秒，模拟真实每帧调用 update */
function advance(
  session: PlaySession,
  from: number,
  to: number,
  pointersDown = 0,
  keysDown = 0,
): number {
  for (let t = from; t <= to; t += FRAME) session.update(t, pointersDown, keysDown);
  session.update(to, pointersDown, keysDown);
  return to;
}

const chart = parseChart(makeChart([
  tap(1),
  tap(2),
  { ...tap(3), type: 4 }, // Drag
  { ...tap(4), type: 3 }, // Flick
  // Hold：5 拍按下，7 拍结束
  { ...tap(5), type: 2, endTime: [7, 0, 1] },
]));

console.log('\n=== Tap 判定窗口 ===');
{
  const s = new PlaySession();
  s.setChart(chart);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  check('正中命中 → Perfect', s.stats.perfect, 1);

  const s2 = new PlaySession();
  s2.setChart(chart);
  s2.handleInput({ seconds: 1.079, kind: 'down', x: 0, y: 0 });
  check('+79ms → Perfect（窗口边界内）', s2.stats.perfect, 1);

  const s3 = new PlaySession();
  s3.setChart(chart);
  s3.handleInput({ seconds: 1.081, kind: 'down', x: 0, y: 0 });
  check('+81ms → Good（刚出 Perfect 窗口）', s3.stats.good, 1);

  const s4 = new PlaySession();
  s4.setChart(chart);
  s4.handleInput({ seconds: 1.159, kind: 'down', x: 0, y: 0 });
  check('+159ms → Good（Good 窗口内）', s4.stats.good, 1);

  const s5 = new PlaySession();
  s5.setChart(chart);
  s5.handleInput({ seconds: 1.161, kind: 'down', x: 0, y: 0 });
  check('+161ms → 超出窗口，不判定', s5.stats.judged, 0);

  const s6 = new PlaySession();
  s6.setChart(chart);
  s6.handleInput({ seconds: 0.9, kind: 'down', x: 0, y: 0 });
  check('-100ms → Good（提前也算）', s6.stats.good, 1);
}

console.log('\n=== 漏掉就是 Miss ===');
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 1.2); // 一直不点
  check('过了窗口还没点 → Miss', s.stats.miss, 1);
  check('连击被清零', s.stats.combo, 0);
}

console.log('\n=== Drag 不需要点，只要有手指按着 ===');
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 2.9, 1); // 一直按着，但 Drag 还没到判定线
  check(
    'Drag 没到判定线之前不会被提前判掉',
    { perfect: s.stats.perfect, judged: s.stats.judged },
    { perfect: 0, judged: 2 },
  );
  advance(s, 2.92, 3.05, 1);
  const stats = s.stats;
  check('有手指 → 3 拍之前的 Tap 全 Miss，Drag 到线命中', { miss: stats.miss, perfect: stats.perfect }, { miss: 2, perfect: 1 });
}
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 3.2, 0); // 一直没手指
  check('无手指 → Drag 也 Miss', s.stats.miss, 3);
}

console.log('\n=== Flick：电脑端 / 手机端 / 网页端 ===');
{
  // 手机 App：只认滑动（任意方向由 InputTracker 按距离判断），按着不划不命中
  const s = new PlaySession();
  s.flickAuto = false;
  s.setChart(chart);
  advance(s, 0, 3.3); // 把前三个音符耗掉，让第 4 拍的 Flick 成为最近的一个
  s.handleInput({ seconds: 4.0, kind: 'down', x: 0, y: 0 });
  check('手机端只点一下不判 Flick', s.stats.judged, 3);

  const s2 = new PlaySession();
  s2.flickAuto = false;
  s2.setChart(chart);
  advance(s2, 0, 3.3);
  s2.handleInput({ seconds: 3.98, kind: 'down', x: 0, y: 0 });
  s2.handleInput({ seconds: 4.0, kind: 'flick', x: -40, y: 30 }); // 任意方向都算
  check('手机端滑动 → Flick 判定为 Perfect', { judged: s2.stats.judged, perfect: s2.stats.perfect }, { judged: 4, perfect: 1 });

  const s2b = new PlaySession();
  s2b.flickAuto = false;
  s2b.setChart(chart);
  advance(s2b, 0, 3.3, 0);
  advance(s2b, 3.9, 4.2, 1, 0);
  check(
    '手机端按着不划 → Flick 仍然 Miss',
    { judged: s2b.stats.judged, perfect: s2b.stats.perfect, miss: s2b.stats.miss },
    { judged: 4, perfect: 0, miss: 4 },
  );

  // 电脑端整键盘模式：按键那一下不会把 Flick 提前当 Tap 判掉，等它到判定线自动 Perfect
  const s3 = new PlaySession();
  s3.setChart(chart);
  advance(s3, 0, 3.3);
  s3.handleInput({ seconds: 3.9, kind: 'down', x: 0, y: 0, flickable: true });
  check(
    '键盘按键提前按不会把 Flick 提前判成 Good',
    { judged: s3.stats.judged, perfect: s3.stats.perfect },
    { judged: 3, perfect: 0 },
  );

  // 电脑端键盘 / 指针按住：Flick 和 Drag 一样，到判定线时按着就自动 Perfect
  const s4 = new PlaySession();
  s4.setChart(chart);
  advance(s4, 0, 3.9, 0);
  s4.update(3.95, 0, 0);
  check('Flick 到线前不提前判', s4.stats.perfect, 0);
  advance(s4, 3.95, 4.05, 1, 1);
  check(
    '电脑端按住任意键 → Flick 到线自动 Perfect（不需要卡点）',
    { judged: s4.stats.judged, perfect: s4.stats.perfect },
    { judged: 4, perfect: 1 },
  );

  // 电脑端鼠标按住（没有键盘）：同样和 Drag 一样自动 Perfect
  const s5 = new PlaySession();
  s5.setChart(chart);
  advance(s5, 0, 3.3, 0);
  advance(s5, 3.9, 4.05, 1, 0);
  check(
    '电脑端鼠标按住 → Flick 到线自动 Perfect',
    { judged: s5.stats.judged, perfect: s5.stats.perfect, miss: s5.stats.miss },
    { judged: 4, perfect: 1, miss: 3 },
  );

  // 电脑端 / 网页端：滑动也照样能用
  const s6 = new PlaySession();
  s6.setChart(chart);
  advance(s6, 0, 3.3);
  s6.handleInput({ seconds: 3.98, kind: 'down', x: 0, y: 0 });
  s6.handleInput({ seconds: 4.0, kind: 'flick', x: 40, y: 0 });
  check('自动模式下滑动也能命中 Flick', { judged: s6.stats.judged, perfect: s6.stats.perfect }, { judged: 4, perfect: 1 });

  // Flick / Drag 没有 Good 档：在 Good 窗口里命中也是 Perfect（不会爆蓝）
  for (const [label, flickAt] of [
    ['Flick 晚 100ms 命中（Good 窗口内）→ 仍是 Perfect', 4.1],
    ['Flick 早 100ms 命中（Good 窗口内）→ 仍是 Perfect', 3.9],
  ] as const) {
    const s7 = new PlaySession();
    s7.flickAuto = false;
    s7.setChart(chart);
    advance(s7, 0, 3.3);
    s7.handleInput({ seconds: 3.98, kind: 'down', x: 0, y: 0 });
    s7.handleInput({ seconds: flickAt, kind: 'flick', x: 40, y: 0 });
    check(label, { perfect: s7.stats.perfect, good: s7.stats.good }, { perfect: 1, good: 0 });
  }
  {
    const s8 = new PlaySession();
    s8.flickAuto = false;
    s8.setChart(chart);
    advance(s8, 0, 3.3);
    s8.handleInput({ seconds: 4.17, kind: 'down', x: 0, y: 0 });
    s8.handleInput({ seconds: 4.17, kind: 'flick', x: 40, y: 0 });
    check('Flick 超出 Good 窗口仍然不命中', { perfect: s8.stats.perfect, good: s8.stats.good }, { perfect: 0, good: 0 });
  }
}

console.log('\n=== Auto Play（演示模式，不计成绩由主程序负责） ===');
{
  const s = new PlaySession();
  s.autoPlay = true;
  s.setChart(chart);
  advance(s, 0, 7.1);
  const stats = s.stats;
  check(
    '无输入自动全 Perfect / 无 Miss',
    { perfect: stats.perfect, good: stats.good, miss: stats.miss },
    { perfect: 5, good: 0, miss: 0 },
  );
  check(
    'Auto Play 满分 Phi / 满连击',
    { score: stats.score, rank: stats.rank, maxCombo: stats.maxCombo },
    { score: 1000000, rank: 'Phi', maxCombo: 5 },
  );
  check('Auto Play 准确率 100%', stats.accuracy, 1);
}
{
  const holdChart = parseChart(makeChart([{ ...tap(1), type: 2, endTime: [3, 0, 1] }]));
  const s = new PlaySession();
  s.autoPlay = true;
  s.setChart(holdChart);
  advance(s, 0, 1.5);
  check('Auto Play 长条按住中不提前结算', s.stats.perfect, 0);
  advance(s, 1.51, 3.05);
  check(
    'Auto Play 长条自动按到尾巴结算 Perfect',
    { perfect: s.stats.perfect, miss: s.stats.miss },
    { perfect: 1, miss: 0 },
  );
}

console.log('\n=== 键盘三押辅助 ===');
{
  const chordChart = parseChart(makeChart([tap(1), tap(1), tap(1), tap(1.05)]));
  const s = new PlaySession();
  s.setChart(chordChart);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0, keyboard: true, flickable: true });
  check('键盘三押：一个键命中同刻 3 个 Tap', { perfect: s.stats.perfect, combo: s.stats.combo }, { perfect: 3, combo: 3 });
  s.handleInput({ seconds: 1.01, kind: 'down', x: 0, y: 0, keyboard: true, flickable: true });
  check('三押后同组多余按键被吞掉，不误吃后面的音符', { perfect: s.stats.perfect, judged: s.stats.judged }, { perfect: 3, judged: 3 });
  s.handleInput({ seconds: 1.05, kind: 'down', x: 0, y: 0, keyboard: true, flickable: true });
  check('后面的音符照常判定', s.stats.perfect, 4);
}
{
  // 指针 / 触屏输入不做和弦辅助：三押仍然要按三下
  const chordChart = parseChart(makeChart([tap(1), tap(1), tap(1)]));
  const s = new PlaySession();
  s.setChart(chordChart);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  check('指针三押只按一下只命中 1 个', s.stats.perfect, 1);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  check('指针三押按三下才命中 3 个', s.stats.perfect, 3);
}
{
  const holdChord = parseChart(makeChart([
    { ...tap(1), type: 2, endTime: [2, 0, 1] },
    { ...tap(1), type: 2, endTime: [2, 0, 1] },
    { ...tap(1), type: 2, endTime: [2, 0, 1] },
  ]));
  const s = new PlaySession();
  s.setChart(holdChord);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0, keyboard: true, flickable: true });
  advance(s, 1.01, 2.05, 1);
  check('键盘三连 Hold：一个键挂起三条并一起按满', { perfect: s.stats.perfect, miss: s.stats.miss }, { perfect: 3, miss: 0 });
}

console.log('\n=== 长按 ===');
// 下面每个用例都先 advance 到 4.3 秒把前面 4 个音符漏掉，
// 所以断言要看**增量**，不然会把基线里的 4 个 Miss 算进来。
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 4.3);
  const missedBefore = s.stats.miss;

  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  check(
    '按下头部 → 先挂起，不立刻计分（等尾巴结算）',
    { perfect: s.stats.perfect, combo: s.stats.combo },
    { perfect: 0, combo: 0 },
  );
  advance(s, 5.01, 6.99, 1);
  check('还没到尾巴时仍不结算', s.stats.perfect, 0);
  advance(s, 7.0, 7.05, 1);
  check(
    '按满全程 → 尾巴走完结算 Perfect 并加连击',
    { perfect: s.stats.perfect, combo: s.stats.combo, miss: s.stats.miss - missedBefore },
    { perfect: 1, combo: 1, miss: 0 },
  );
}
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 4.3);
  const missedBefore = s.stats.miss;

  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  advance(s, 5.01, 6.0, 0); // 中途松手
  check(
    '中途松手 → 记 Miss（头部没结算过，不需要撤分）',
    { perfect: s.stats.perfect, miss: s.stats.miss - missedBefore },
    { perfect: 0, miss: 1 },
  );
  check('连击断了', s.stats.combo, 0);
}
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 4.3);
  const missedBefore = s.stats.miss;

  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  // 松手 0.08 秒后又按住，在宽限期内不该断
  advance(s, 5.01, 5.08, 0);
  advance(s, 5.09, 7.05, 1);
  check(
    '宽限期内松手不断连',
    { perfect: s.stats.perfect, miss: s.stats.miss - missedBefore },
    { perfect: 1, miss: 0 },
  );
}
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 4.3);
  const missedBefore = s.stats.miss;

  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  // 末段 0.4 秒（6.6 之后）不要求一直按着：6.7 松手也算通过
  advance(s, 5.01, 6.7, 1);
  advance(s, 6.71, 7.05, 0);
  check(
    '末段宽容：尾巴前 0.4 秒内松手仍算 Perfect',
    { perfect: s.stats.perfect, miss: s.stats.miss - missedBefore },
    { perfect: 1, miss: 0 },
  );
}
{
  const s = new PlaySession();
  s.setChart(chart);
  advance(s, 0, 4.3);
  const missedBefore = s.stats.miss;

  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  // 6.5 还没进末段宽容（6.6），松手超过 holdGrace 就断
  advance(s, 5.01, 6.5, 1);
  advance(s, 6.51, 6.7, 0);
  check(
    '末段宽容之前松手 → Miss',
    { perfect: s.stats.perfect, miss: s.stats.miss - missedBefore },
    { perfect: 0, miss: 1 },
  );
}
{
  // 短于 holdTail 的长条：头判完就等效于 Tap，松不松手都会在尾巴处通过
  const shortChart = parseChart(makeChart([
    { ...tap(1), type: 2, endTime: [1.1, 0, 1] },
  ]));
  const s = new PlaySession();
  s.setChart(shortChart);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  advance(s, 1.01, 1.2, 0);
  check('短长条：按一下头就通过', { perfect: s.stats.perfect, miss: s.stats.miss }, { perfect: 1, miss: 0 });
}
{
  // 长按挂起期间，后面的 Tap 仍然要被输入命中（游标不能卡在正在按的长条上）
  const overlapChart = parseChart(makeChart([
    { ...tap(1), type: 2, endTime: [3, 0, 1] },
    tap(2),
  ]));
  const s = new PlaySession();
  s.setChart(overlapChart);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  advance(s, 1.01, 1.99, 1);
  s.handleInput({ seconds: 2.0, kind: 'down', x: 0, y: 0 });
  advance(s, 2.01, 3.05, 1);
  check(
    '长按按住期间后面的 Tap 照样能判',
    { perfect: s.stats.perfect, combo: s.stats.combo, miss: s.stats.miss },
    { perfect: 2, combo: 2, miss: 0 },
  );
}

console.log('\n=== 触屏垂直判定（判定带随判定线移动 / 旋转） ===');
{
  // 1000×600 视口：scale = 600/900 = 2/3，屏幕中心 (500, 300) 对应判定线局部 (0, 0)
  // 判定带半宽 150 RPE = 屏幕 100px：x=500 在带内，x=650（局部 225）在带外
  const makeField = (s: PlaySession, c: Chart) => {
    const field = new Playfield();
    field.setChart(c);
    field.setViewport(1000, 600);
    s.field = field;
  };
  const touchFrame = (over: Partial<FrameTouches> = {}): FrameTouches => ({
    active: [],
    samples: [],
    fullscreenDown: 0,
    fullscreenSpans: [],
    ...over,
  });

  const bandChart = parseChart(makeChart([tap(1), { ...tap(2), positionX: 300 }]));
  const make = () => {
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(bandChart);
    makeField(s, bandChart);
    return s;
  };
  {
    const s = make();
    s.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 80, touch: true });
    check('触屏：落在判定带里（同一条垂直带，远处 y 也算）→ Perfect', s.stats.perfect, 1);
  }
  {
    const s = make();
    s.handleInput({ seconds: 1.0, kind: 'down', x: 650, y: 300, touch: true });
    check('触屏：判定带外 → 不判定', s.stats.judged, 0);
  }
  {
    const s = make();
    s.handleInput({ seconds: 1.0, kind: 'down', x: 650, y: 300 });
    check('鼠标 / 键盘仍是全屏判定：带外也命中', s.stats.perfect, 1);
  }
  {
    const two = parseChart(makeChart([tap(1), { ...tap(1), positionX: 300 }]));
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(two);
    makeField(s, two);
    s.handleInput({ seconds: 1.0, kind: 'down', x: 700, y: 300, touch: true });
    const hit300 = s.judgeNotes.find((jn) => jn.note.positionX === 300)?.resolved === true;
    const hit0 = s.judgeNotes.find((jn) => jn.note.positionX === 0)?.resolved === true;
    check(
      '触屏：同刻两个音符都在带里时按二维距离挑最近的',
      { hit300, hit0 },
      { hit300: true, hit0: false },
    );
  }
  {
    const th = parseChart(makeChart([tap(1), { ...tap(1), type: 2, endTime: [2, 0, 1] }]));
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(th);
    makeField(s, th);
    s.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 300, touch: true });
    const tapHit = s.judgeNotes.find((jn) => jn.note.type === 1)?.resolved === true;
    const holdHit = s.judgeNotes.find((jn) => jn.note.type === 2)?.holding === true;
    check(
      '触屏：判定带里同时有 Tap 和 Hold 头 → 先判 Tap',
      { tapHit, holdHit },
      { tapHit: true, holdHit: false },
    );
  }
  {
    // 判定线旋转 90°：判定带沿屏幕纵向，横向再远也不受限制
    const raw = makeChart([tap(1)]);
    raw.judgeLineList[0].eventLayers![0]!.rotateEvents = [
      { startTime: [0, 0, 1], endTime: [0, 0, 1], start: 90, end: 90 },
    ];
    const rotated = parseChart(raw);
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(rotated);
    makeField(s, rotated);
    s.handleInput({ seconds: 1.0, kind: 'down', x: 900, y: 300, touch: true });
    check('旋转 90° 的判定线：判定带跟着转，垂直于线的方向不限', s.stats.perfect, 1);

    const s2 = new PlaySession();
    s2.flickAuto = false;
    s2.setChart(rotated);
    makeField(s2, rotated);
    s2.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 100, touch: true });
    check('旋转 90° 的判定线：沿判定线方向超出带宽 → 不判定', s2.stats.judged, 0);
  }
  {
    // 手机全屏官方布局：844×390 横屏。横向铺满 1350（scaleX=844/1350），
    // 纵向铺满 900（scaleY=390/900）；判定带半宽约 94px，不再被缩成 65px
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(bandChart);
    const fullField = new Playfield();
    fullField.setLayout('fullscreen');
    fullField.setViewport(844, 390);
    fullField.setChart(bandChart);
    s.field = fullField;
    s.handleInput({ seconds: 1.0, kind: 'down', x: 422 + 80, y: 195, touch: true });
    check(
      '手机全屏布局：官方判定带宽度（80px 偏位）能命中',
      { perfect: s.stats.perfect, miss: s.stats.miss },
      { perfect: 1, miss: 0 },
    );

    const sOut = new PlaySession();
    sOut.flickAuto = false;
    sOut.setChart(bandChart);
    sOut.field = fullField;
    sOut.handleInput({ seconds: 1.0, kind: 'down', x: 422 + 100, y: 195, touch: true });
    check('手机全屏布局：超出官方判定带（100px 偏位，>150 RPE）不命中', sOut.stats.judged, 0);
  }
  {
    // 全屏布局 + 旋转 90°：判定线横坐标按 scaleX 铺满 1350 后，再在
    // 局部坐标系里旋转；触点在垂直方向远处同样命中，沿线方向超出带宽不命中
    const raw = makeChart([{ ...tap(1), positionX: 300 }]);
    raw.judgeLineList[0].eventLayers![0]!.rotateEvents = [
      { startTime: [0, 0, 1], endTime: [0, 0, 1], start: 90, end: 90 },
    ];
    const rotatedFull = parseChart(raw);
    const field = new Playfield();
    field.setLayout('fullscreen');
    field.setViewport(844, 390);
    field.setChart(rotatedFull);
    const sx = 844 / 1350;
    // 旋转 90° 后局部 +x 朝屏幕下方：音符 positionX=300 落在中心下方 300*sx 处
    const s = new PlaySession();
    s.flickAuto = false;
    s.setChart(rotatedFull);
    s.field = field;
    s.handleInput({ seconds: 1.0, kind: 'down', x: 700, y: 195 + 300 * sx, touch: true });
    check('手机全屏布局 + 旋转 90°：垂直于线方向不限，判定带跟着转', s.stats.perfect, 1);

    const sOut = new PlaySession();
    sOut.flickAuto = false;
    sOut.setChart(rotatedFull);
    sOut.field = field;
    sOut.handleInput({ seconds: 1.0, kind: 'down', x: 422, y: 195 + 100 * sx, touch: true });
    check('手机全屏布局 + 旋转 90°：沿线方向偏 200 RPE → 不判定', sOut.stats.judged, 0);
  }

  console.log('\n=== Drag / 长按：垂直判定带 + 帧间采样补判 ===');
  {
    const dragChart = parseChart(makeChart([{ ...tap(3), type: 4 }]));
    const makeDrag = () => {
      const s = new PlaySession();
      s.flickAuto = false;
      s.setChart(dragChart);
      makeField(s, dragChart);
      return s;
    };
    {
      const s = makeDrag();
      s.update(
        3.08,
        1,
        0,
        touchFrame({
          active: [{ pointerId: 1, x: 500, y: 300, downSeconds: 2.9 }],
          samples: [
            { pointerId: 1, seconds: 2.9, x: 500, y: 300 },
            { pointerId: 1, seconds: 3.08, x: 500, y: 300 },
          ],
        }),
      );
      check(
        'Drag：判定带里有触点 → Perfect',
        { perfect: s.stats.perfect, miss: s.stats.miss },
        { perfect: 1, miss: 0 },
      );
    }
    {
      const s = makeDrag();
      s.update(
        3.2,
        1,
        0,
        touchFrame({
          active: [{ pointerId: 1, x: 650, y: 300, downSeconds: 2.9 }],
          samples: [
            { pointerId: 1, seconds: 2.9, x: 650, y: 300 },
            { pointerId: 1, seconds: 3.08, x: 650, y: 300 },
          ],
        }),
      );
      check('Drag：触点在判定带外按着 → Miss', s.stats.miss, 1);
    }
    {
      const s = makeDrag();
      s.update(
        2.9,
        1,
        0,
        touchFrame({ active: [{ pointerId: 1, x: 500, y: 300, downSeconds: 2.8 }] }),
      );
      check('Drag：没到判定线之前不会被提前判掉', s.stats.judged, 0);
      s.update(
        3.02,
        1,
        0,
        touchFrame({ active: [{ pointerId: 1, x: 500, y: 300, downSeconds: 2.8 }] }),
      );
      check('Drag：到判定线后才判 Perfect', s.stats.perfect, 1);
    }
    {
      const s = makeDrag();
      // 快速点一下整个发生在两帧之间，帧跑到 3.2（窗口都过去了）才处理
      s.update(
        3.2,
        0,
        0,
        touchFrame({
          samples: [
            { pointerId: 2, seconds: 2.99, x: 500, y: 80 },
            { pointerId: 2, seconds: 3.01, x: 500, y: 80 },
          ],
        }),
      );
      check(
        'Drag：判定带内快速点按落在帧间 → 用采样补判 Perfect',
        { perfect: s.stats.perfect, miss: s.stats.miss },
        { perfect: 1, miss: 0 },
      );
    }
    {
      const s = makeDrag();
      s.update(
        3.3,
        0,
        0,
        touchFrame({
          samples: [
            { pointerId: 3, seconds: 2.5, x: 500, y: 300 },
            { pointerId: 3, seconds: 3.2, x: 500, y: 300 },
          ],
        }),
      );
      check('Drag：手指一直按着、掉帧跨过整个窗口也能补判', s.stats.perfect, 1);
    }
    {
      const s = makeDrag();
      s.update(3.2, 0, 0, touchFrame({ fullscreenSpans: [{ down: 2.99, up: 3.01 }] }));
      check('鼠标 / 键盘全屏判定：帧间快速点击也能补判 Drag', s.stats.perfect, 1);
    }
    {
      // 判定线在窗口内从 -250 扫到 +250：手指一直停在屏幕中央（对应线在 0 的位置），
      // 只有窗口中间那一瞬间判定带扫过手指；整帧晚到窗口之后也要能补判
      const raw = makeChart([{ ...tap(3), type: 4 }]);
      raw.judgeLineList[0].eventLayers![0]!.moveXEvents = [
        { startTime: [3, 0, 1], endTime: [3.16, 0, 1], start: -250, end: 250 },
      ];
      const moving = parseChart(raw);
      const s = new PlaySession();
      s.flickAuto = false;
      s.setChart(moving);
      const field = new Playfield();
      field.setLayout('fullscreen');
      field.setViewport(844, 390);
      field.setChart(moving);
      s.field = field;
      s.update(
        3.3,
        1,
        0,
        touchFrame({
          active: [{ pointerId: 1, x: 422, y: 195, downSeconds: 2.9 }],
          samples: [{ pointerId: 1, seconds: 2.9, x: 422, y: 195 }],
        }),
      );
      check(
        'Drag：判定线在掉帧期间扫过静止手指，中点补判 Perfect',
        { perfect: s.stats.perfect, miss: s.stats.miss },
        { perfect: 1, miss: 0 },
      );
    }
  }
  {
    const holdChart = parseChart(makeChart([{ ...tap(1), type: 2, endTime: [2, 0, 1] }]));
    const makeHold = () => {
      const s = new PlaySession();
      s.flickAuto = false;
      s.setChart(holdChart);
      makeField(s, holdChart);
      return s;
    };
    {
      const s = makeHold();
      s.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 300, touch: true });
      const frame = touchFrame({
        active: [{ pointerId: 1, x: 500, y: 300, downSeconds: 1.0 }],
      });
      for (let t = 1.02; t < 1.99; t += 0.04) s.update(t, 1, 0, frame);
      s.update(2.05, 0, 0, touchFrame());
      check(
        'Hold：触点在判定带里一直按着 → 尾巴结算 Perfect',
        { perfect: s.stats.perfect, miss: s.stats.miss },
        { perfect: 1, miss: 0 },
      );
    }
    {
      const s = makeHold();
      s.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 300, touch: true });
      const frame = touchFrame({
        active: [{ pointerId: 1, x: 650, y: 300, downSeconds: 1.0 }],
      });
      for (let t = 1.02; t < 1.5; t += 0.04) s.update(t, 1, 0, frame);
      check('Hold：手指移出判定带超过宽限 → 断成 Miss', s.stats.miss, 1);
    }
    {
      const s = makeHold();
      s.handleInput({ seconds: 1.0, kind: 'down', x: 650, y: 300, touch: true });
      check('Hold：头部在判定带外按下 → 不判定', s.stats.judged, 0);
    }
  }
  {
    const flickChart = parseChart(makeChart([{ ...tap(1), type: 3 }]));
    const makeFlick = () => {
      const s = new PlaySession();
      s.flickAuto = false;
      s.setChart(flickChart);
      makeField(s, flickChart);
      return s;
    };
    {
      const s = makeFlick();
      s.handleInput({ seconds: 1.0, kind: 'down', x: 500, y: 300, touch: true });
      check('触屏 Flick：判定带里只点一下不算', s.stats.judged, 0);
    }
    {
      const s = makeFlick();
      s.handleInput({ seconds: 1.0, kind: 'flick', x: 650, y: 300, touch: true });
      check('触屏 Flick：判定带外滑动不命中', s.stats.judged, 0);
    }
    {
      const s = makeFlick();
      s.handleInput({ seconds: 1.0, kind: 'flick', x: 500, y: 80, touch: true });
      check('触屏 Flick：判定带内任意方向滑动 → Perfect', s.stats.perfect, 1);
    }
    {
      const s = makeFlick();
      s.handleInput({ seconds: 1.1, kind: 'flick', x: 500, y: 80, touch: true });
      check(
        '触屏 Flick：Good 窗口内晚 100ms 命中 → 仍是 Perfect（不爆蓝）',
        { perfect: s.stats.perfect, good: s.stats.good },
        { perfect: 1, good: 0 },
      );
    }
    {
      const s = makeFlick();
      s.flickAuto = true;
      s.setChart(flickChart);
      makeField(s, flickChart);
      s.update(
        1.05,
        1,
        0,
        touchFrame({ active: [{ pointerId: 1, x: 500, y: 300, downSeconds: 0.95 }] }),
      );
      check('网页触屏：Flick 也能像 Drag 一样在判定带里按住自动 Perfect', s.stats.perfect, 1);
    }
  }
}

console.log('\n=== 计分 ===');
{
  const s = new PlaySession();
  s.setChart(chart);
  // 全部完美命中
  advance(s, 0, 0.5);
  s.handleInput({ seconds: 1.0, kind: 'down', x: 0, y: 0 });
  s.handleInput({ seconds: 2.0, kind: 'down', x: 0, y: 0 });
  advance(s, 2.1, 3.0, 1); // Drag（到判定线时有手指）
  s.handleInput({ seconds: 4.0, kind: 'flick', x: 40, y: 0 });
  s.handleInput({ seconds: 5.0, kind: 'down', x: 0, y: 0 });
  advance(s, 5.1, 7.1, 1);

  const stats = s.stats;
  check('全 Perfect：连击拉满', stats.maxCombo, 5);
  check('全 Perfect：满分 1000000', stats.score, 1000000);
  check('全 Perfect：准确率 100%', stats.accuracy, 1);
  check('全 Perfect：评级 Phi', stats.rank, 'Phi');
  check('没有 Miss', stats.miss, 0);
}

console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} 通过 / ${failed} 失败\n`);
if (failed > 0) process.exitCode = 1;
