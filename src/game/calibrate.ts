/**
 * 「跟着节拍点四下」的延迟校准。
 *
 * 原理：按固定间隔（120 BPM，0.5 秒一下）播 4 下「滴」声，用户跟着点 4 下，
 * 取「点击时刻 − 节拍时刻」的平均值。这两次测量用的是同一个时间轴
 * （都取 AudioContext.currentTime），所以输出延迟在相减时正好抵消 ——
 * 剩下的就是用户自己的反应时间 + 输入路径的延迟，这正是判定层还需要补的那部分。
 *
 * 结果直接加在 `clock.offset` 上即可：它表示「你实际按下去的时刻比谱面以为的晚多少」。
 */

/** 校准用的节拍间隔（秒）—— 120 BPM，跟着数拍子最自然 */
const BEAT_INTERVAL = 0.5;
/** 点出来的时刻离节拍超过这个距离就不算这一下（手滑/多点/漏点） */
const MATCH_WINDOW = 0.35;
/** 开头留一点准备时间，不然第一下必然漏 */
const LEAD_IN = 1.2;
/** 至少要有这么多次有效点击才给结果 */
const MIN_TAPS = 3;

export const CALIBRATION_TAPS = 4;

export type CalibrationPhase = 'idle' | 'running' | 'done' | 'failed';

export class LatencyCalibration {
  private readonly ctx: AudioContext;
  private timer: number | null = null;
  /** 4 个待点节拍的绝对时刻（AudioContext 时间轴） */
  private beats: number[] = [];
  private matched: (number | null)[] = [];
  private overshoot = 0;

  phase: CalibrationPhase = 'idle';
  /** 每次命中的偏差（秒），正数 = 点晚了 */
  deltas: number[] = [];
  /** 平均值，没测出来时为 null */
  mean: number | null = null;
  /** 下一次节拍的序号，界面拿它显示「第 n / 4 下」 */
  nextBeat = 0;

  /** 状态有任何变化都会调它，界面据此重绘 */
  onChange: (() => void) | null = null;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
  }

  /** 开始一轮校准。上一轮还没结束就先取消。 */
  start(): void {
    this.cancel(false);
    void this.ctx.resume();

    const first = this.ctx.currentTime + LEAD_IN;
    this.beats = Array.from({ length: CALIBRATION_TAPS }, (_, i) => first + i * BEAT_INTERVAL);
    this.matched = this.beats.map(() => null);
    this.deltas = [];
    this.mean = null;
    this.nextBeat = 0;
    this.overshoot = 0;
    this.phase = 'running';

    for (let i = 0; i < this.beats.length; i++) {
      // 第一下之前先来两下预备拍，好让用户找到节奏
      if (i === 0) {
        this.click(this.beats[0] - BEAT_INTERVAL, 660, 0.05);
        this.click(this.beats[0] - BEAT_INTERVAL * 2, 660, 0.05);
      }
      this.click(this.beats[i], 1000, 0.07);
    }

    this.timer = window.setInterval(() => this.tick(), 30);
    this.onChange?.();
  }

  /** 用户点了一下。返回这一下是被记下了还是浪费了。 */
  tap(): void {
    if (this.phase !== 'running') return;
    const now = this.ctx.currentTime;

    // 找最近的、还没被认领的节拍
    let bestIndex = -1;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.beats.length; i++) {
      if (this.matched[i] !== null) continue;
      const diff = now - this.beats[i];
      if (Math.abs(diff) < bestDiff) {
        bestDiff = Math.abs(diff);
        bestIndex = i;
      }
    }

    if (bestIndex === -1 || bestDiff > MATCH_WINDOW) {
      this.overshoot++;
      this.onChange?.();
      return;
    }

    const delta = now - this.beats[bestIndex];
    this.matched[bestIndex] = delta;
    this.deltas.push(delta);
    this.mean = this.deltas.reduce((sum, d) => sum + d, 0) / this.deltas.length;
    this.onChange?.();
    this.finishIfResolved();
  }

  cancel(notify = true): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.phase === 'running') {
      this.phase = 'idle';
      if (notify) this.onChange?.();
    }
  }

  private click(at: number, freq: number, gain: number): void {
    const osc = this.ctx.createOscillator();
    const amp = this.ctx.createGain();
    osc.frequency.value = freq;
    osc.type = 'sine';
    // 40ms 的短促「滴」，带一点起落，不然会有爆音
    amp.gain.setValueAtTime(0, at);
    amp.gain.linearRampToValueAtTime(gain, at + 0.004);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.04);
    osc.connect(amp).connect(this.ctx.destination);
    osc.start(at);
    osc.stop(at + 0.06);
  }

  /** 每 30ms 推进一次：结算漏掉的那几下，界面也靠它刷新「第几下了」 */
  private tick(): void {
    if (this.phase !== 'running') return;
    const now = this.ctx.currentTime;

    let next = 0;
    while (next < this.beats.length && (this.matched[next] !== null || now > this.beats[next] + MATCH_WINDOW)) {
      next++;
    }
    if (next !== this.nextBeat) {
      this.nextBeat = next;
      this.onChange?.();
    }

    // 所有节拍都过了窗口
    if (now > this.beats[this.beats.length - 1] + MATCH_WINDOW + 0.1) {
      this.finishIfResolved(true);
    }
  }

  private finishIfResolved(force = false): void {
    if (this.phase !== 'running') return;
    const pending = this.matched.filter((m) => m === null).length;
    if (!force && pending > 0) return;

    this.cancel(false);
    if (this.deltas.length >= MIN_TAPS) {
      // 用平均值而不是中位数：只有 4 个点，中位数会把一次偏大的点击直接丢掉，
      // 而「总是不自觉地晚一点」恰恰是需要补偿的那种偏差
      this.mean = this.deltas.reduce((sum, d) => sum + d, 0) / this.deltas.length;
      this.phase = 'done';
    } else {
      this.mean = null;
      this.phase = 'failed';
    }
    this.onChange?.();
  }
}
