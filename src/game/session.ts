import { NoteType, type Chart, type Note } from '../chart/types';
import type { FrameTouches, HeldSpan, TapInput, TouchSample } from './input';
import type { JudgeField } from './field';
import { Grade, GRADE_ACCURACY, JUDGMENT, rankOf } from './judgment';

/**
 * 一局游戏的判定状态机。
 *
 * 所有时间都是「谱面时间」（秒），也就是歌曲时间减去谱面自己的 offset；
 * 时间轴方向只前进，倒着走（比如拖动进度条）必须调用 reset()。
 *
 * 几个我做的判断，觉得不对可以直接改：
 * - 长按在**头部**判定 Perfect / Good 并挂起，**尾巴走完才结算**分数和连击；
 *   中途松手（超出 holdGrace）判 Miss，末尾 holdTail 秒内提前松手不算断
 * - Drag 音符不需要点：到达判定线时只要判定带上有手指 / 全屏输入按着就算 Perfect
 * - Flick 的判定方式分平台（由 `flickAuto` 控制）：
 *   电脑端 / 网页把 Flick 当 Drag 一样自动判定；手机 App 必须滑动（任意方向）
 * - 触屏输入（手机 App、网页触屏）走 Phigros 的**垂直判定**：手指要落在音符
 *   沿判定线方向的判定带里（`JUDGMENT.touchBandHalf`），判定带随判定线移动 / 旋转；
 *   鼠标和键盘没有落点，保持全屏判定
 * - 演示模式（Auto Play）由 `autoPlay` 控制：自动把所有音符判成 Perfect，
 *   但主程序不会把这一局的成绩写进纪录
 */

export interface NoteRuntime {
  /** 头部已经被判定过（长按也算） */
  readonly resolved: boolean;
  readonly grade: Grade;
  /** 判定发生的时刻，渲染层用它来播打击特效 */
  readonly resolvedAt: number;
  /** 音符本身的判定时刻；提前命中的 Flick 会留到这个时候再消失 / 播特效 */
  readonly hitSeconds: number;
  /** 长按头部已命中、正在按住 */
  readonly holding: boolean;
  /** 长按中途断了 */
  readonly broken: boolean;
}

export interface JudgeNote extends NoteRuntime {
  note: Note;
  lineIndex: number;
  hitSeconds: number;
  endSeconds: number;
  resolved: boolean;
  grade: Grade;
  resolvedAt: number;
  holding: boolean;
  broken: boolean;
  /** 长按头部按下的那一刻定下的评级，等尾巴走完再结算 */
  headGrade: Grade;
  /** 最近一次检测到手指还按着的时刻，用于宽限 */
  lastHeldAt: number;
}

export interface SessionStats {
  perfect: number;
  good: number;
  miss: number;
  combo: number;
  maxCombo: number;
  judged: number;
  total: number;
  score: number;
  accuracy: number;
  rank: string;
}

export class PlaySession {
  private notes: JudgeNote[] = [];
  private readonly byNote = new Map<Note, JudgeNote>();
  /** 第一个还没走完判定窗口的音符下标 */
  private cursor = 0;
  private readonly holding = new Set<JudgeNote>();
  /** 键盘和弦辅助后的一小段时间内吞掉同一组多出来的按键事件，避免误吃后面的音符 */
  private chordAbsorbUntil = -1;

  /**
   * 判定线几何。主程序接上后会启用触屏的垂直判定；
   * 单元测试 / 纯时序测试不接时，触屏也按原来的全屏逻辑走。
   */
  field: JudgeField | null = null;

  /**
   * Flick 是否像 Drag 一样自动判定：到判定线时有指针 / 按键按着就 Perfect。
   * 电脑端和网页端（两种都要）为 true；手机 App 为 false，只能滑动命中。
   */
  flickAuto = true;

  /** 演示模式 / Auto Play：没有玩家输入，由 update() 自动把所有音符判成 Perfect */
  autoPlay = false;

  /**
   * 键盘和弦辅助：三押及以上同刻的 Tap/Hold，按一个键就把整组一起判掉。
   * 有些键盘同时按 3 个以上按键会漏报（ghosting），靠这个补齐；
   * 指针 / 触屏输入不受影响。
   */
  keyboardChordAssist = true;

  /** 这一局是否已经由 Auto Play 判过音符（中途关掉演示模式也不能把成绩算进纪录） */
  usedAutoPlay = false;

  private perfect = 0;
  private good = 0;
  private miss = 0;
  private combo = 0;
  private maxCombo = 0;
  /** 所有音符总数，只算要判定的（fake 不算） */
  private total = 0;

  /** 最近一次判定的结果，供 HUD 显示 */
  lastGrade: Grade | null = null;
  lastGradeAt = 0;

  setChart(chart: Chart): void {
    this.notes = [];
    this.byNote.clear();

    for (let lineIndex = 0; lineIndex < chart.lines.length; lineIndex++) {
      const line = chart.lines[lineIndex];
      for (const note of line.notes) {
        // 假音符是装饰，不参与判定，连击也不计
        if (note.isFake) continue;
        const jn: JudgeNote = {
          note,
          lineIndex,
          hitSeconds: chart.time.secondsAt(note.startBeats),
          endSeconds: chart.time.secondsAt(note.endBeats),
          resolved: false,
          grade: Grade.Miss,
          resolvedAt: 0,
          holding: false,
          broken: false,
          headGrade: Grade.Miss,
          lastHeldAt: 0,
        };
        this.notes.push(jn);
        this.byNote.set(note, jn);
      }
    }

    this.notes.sort((a, b) => a.hitSeconds - b.hitSeconds);
    this.total = this.notes.length;
    this.reset();
  }

  reset(): void {
    for (const jn of this.notes) {
      jn.resolved = false;
      jn.holding = false;
      jn.broken = false;
      jn.grade = Grade.Miss;
      jn.resolvedAt = 0;
      jn.headGrade = Grade.Miss;
      jn.lastHeldAt = 0;
    }
    this.holding.clear();
    this.cursor = 0;
    this.perfect = 0;
    this.good = 0;
    this.miss = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.lastGrade = null;
    this.lastGradeAt = 0;
    this.usedAutoPlay = false;
    this.chordAbsorbUntil = -1;
  }

  /** 渲染层用这个查音符当前状态；返回 undefined 表示这个音符不参与判定 */
  runtimeOf(note: Note): NoteRuntime | undefined {
    return this.byNote.get(note);
  }

  get stats(): SessionStats {
    const judged = this.perfect + this.good + this.miss;
    const accSum =
      this.perfect * GRADE_ACCURACY[Grade.Perfect] + this.good * GRADE_ACCURACY[Grade.Good];
    const accuracy = judged > 0 ? accSum / judged : 1;
    const score =
      this.total > 0
        ? Math.round(
            900000 * (accSum / this.total) + 100000 * (this.maxCombo / this.total),
          )
        : 0;
    return {
      perfect: this.perfect,
      good: this.good,
      miss: this.miss,
      combo: this.combo,
      maxCombo: this.maxCombo,
      judged,
      total: this.total,
      score,
      accuracy,
      rank: rankOf(score),
    };
  }

  // —————————————— 判定 ——————————————

  private applyGrade(jn: JudgeNote, grade: Grade, seconds: number): void {
    jn.resolved = true;
    jn.grade = grade;
    jn.resolvedAt = seconds;
    this.lastGrade = grade;
    this.lastGradeAt = seconds;

    if (grade === Grade.Miss) {
      this.miss++;
      this.combo = 0;
      return;
    }

    if (grade === Grade.Perfect) this.perfect++;
    else this.good++;
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
  }

  /** 开始按住一个长条：头部评级先挂起，尾巴走完再结算 */
  private startHold(jn: JudgeNote, grade: Grade, seconds: number): void {
    jn.headGrade = grade;
    // 按住期间的持续特效也要用头部评级配色
    jn.grade = grade;
    jn.holding = true;
    jn.lastHeldAt = seconds;
    this.holding.add(jn);
    // 头部仍然立刻给一次判定文字反馈
    this.lastGrade = grade;
    this.lastGradeAt = seconds;
  }

  /** 触点在某个时刻是否落在音符的垂直判定带里 */
  private touchInBandAt(jn: JudgeNote, seconds: number, x: number, y: number): boolean {
    const field = this.field;
    if (!field) return false;
    const local = field.localPoint(jn.lineIndex, seconds, x, y);
    if (!local) return false;
    return Math.abs(local.x - jn.note.positionX) <= JUDGMENT.touchBandHalf;
  }

  private fullscreenHeldBetween(
    spans: readonly HeldSpan[],
    from: number,
    to: number,
  ): boolean {
    for (const span of spans) {
      if (span.down <= to && span.up >= from) return true;
    }
    return false;
  }

  private lastFullscreenHeldBetween(
    spans: readonly HeldSpan[],
    from: number,
    to: number,
  ): number {
    let last = from;
    for (const span of spans) {
      if (span.down > to || span.up < from) continue;
      const end = Math.min(span.up, to);
      if (end > last) last = end;
    }
    return last;
  }

  /**
   * 判定窗口 [windowStart, windowEnd] 内有没有触点落在音符的垂直判定带里。
   *
   * 除了当前按着的触点（每帧检查，和 kipphi-player 一样），还会检查轨迹采样：
   * 快速点一下在帧与帧之间就抬手、或者主线程掉帧跨过了整个窗口，也能从采样里补回来。
   */
  private touchBandHitInWindow(
    jn: JudgeNote,
    windowStart: number,
    windowEnd: number,
    frame: FrameTouches,
    seconds: number,
  ): boolean {
    if (!this.field || seconds < windowStart) return false;
    const checkEnd = Math.min(seconds, windowEnd);
    if (checkEnd < windowStart) return false;

    const activeIds = new Set<number>();
    for (const touch of frame.active) {
      activeIds.add(touch.pointerId);
      if (touch.downSeconds > checkEnd) continue;
      // 帧还在窗口内：看当前位置；如果手指在窗口开始前就按着，
      // 判定线可能在这帧之前扫过手指，窗口开头 / 中点也要补查一次
      if (seconds <= windowEnd) {
        if (this.touchInBandAt(jn, seconds, touch.x, touch.y)) return true;
        if (touch.downSeconds <= windowStart) {
          const mid = (windowStart + windowEnd) / 2;
          if (this.touchInBandAt(jn, windowStart, touch.x, touch.y)) return true;
          if (this.touchInBandAt(jn, mid, touch.x, touch.y)) return true;
        }
      }
    }

    const insideIds = new Set<number>();
    for (const sample of frame.samples) {
      if (sample.seconds < windowStart) continue;
      if (sample.seconds > checkEnd) continue;
      insideIds.add(sample.pointerId);
      if (this.touchInBandAt(jn, sample.seconds, sample.x, sample.y)) return true;
    }

    // 掉帧跨过整个窗口、手指在这段时间里没动过（窗口内没有采样）：
    // 用窗口前最后一次采样位置，在窗口开头 / 中点 / 末尾各判断一次——
    // 判定线在移动时，可能在中途才扫过这根手指
    const before = new Map<number, TouchSample>();
    for (const sample of frame.samples) {
      if (sample.seconds < windowStart) before.set(sample.pointerId, sample);
    }
    for (const [id, sample] of before) {
      if (insideIds.has(id)) continue;
      let covers = activeIds.has(id);
      if (!covers) {
        for (const other of frame.samples) {
          if (other.pointerId === id && other.seconds > checkEnd) {
            covers = true;
            break;
          }
        }
      }
      if (!covers) continue;
      const mid = (windowStart + checkEnd) / 2;
      if (
        this.touchInBandAt(jn, windowStart, sample.x, sample.y) ||
        this.touchInBandAt(jn, mid, sample.x, sample.y) ||
        this.touchInBandAt(jn, checkEnd, sample.x, sample.y)
      ) {
        return true;
      }
    }
    return false;
  }

  /** 长按期间最近一次有触点停在判定带里的时刻 */
  private lastTouchBandContact(
    jn: JudgeNote,
    from: number,
    to: number,
    frame: FrameTouches,
  ): number {
    let last = from;
    for (const touch of frame.active) {
      if (touch.downSeconds > to) continue;
      // 掉帧时判定线可能在两帧之间扫过静止的手指，中间也补查一下
      const mid = (from + to) / 2;
      for (const t of [from, mid, to]) {
        if (t >= from && t <= to && t > last && this.touchInBandAt(jn, t, touch.x, touch.y)) {
          last = t;
        }
      }
    }
    for (const sample of frame.samples) {
      if (sample.seconds < from) continue;
      if (sample.seconds > to) continue;
      if (sample.seconds > last && this.touchInBandAt(jn, sample.seconds, sample.x, sample.y)) {
        last = sample.seconds;
      }
    }
    return last;
  }

  /**
   * 处理一个输入事件。返回被判定到的音符，没命中返回 null。
   */
  handleInput(input: TapInput): JudgeNote | null {
    if (input.keyboard && input.seconds <= this.chordAbsorbUntil) return null;

    const allowTypes: NoteType[] =
      input.kind === 'flick'
        ? [NoteType.Flick]
        : input.flickable
          ? // 桌面版整键盘模式：Flick 不靠按下那一下判，而是在 update 里
            // 按「到判定线时任意键按着」自动 Perfect（和 Drag 一样）
            [NoteType.Tap, NoteType.Hold]
          : JUDGMENT.flickRequiresGesture
            ? [NoteType.Tap, NoteType.Hold]
            : [NoteType.Tap, NoteType.Hold, NoteType.Flick];

    // 触屏输入且有判定线几何时走垂直判定：只看触点沿判定线方向离音符位置的距离
    const positional = input.touch === true && this.field !== null;

    let best: JudgeNote | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    let bestRank = Number.POSITIVE_INFINITY;
    let bestPriority = Number.POSITIVE_INFINITY;

    for (let i = this.cursor; i < this.notes.length; i++) {
      const jn = this.notes[i];
      const diff = jn.hitSeconds - input.seconds;
      if (diff > JUDGMENT.good) break;
      if (jn.resolved || jn.broken || jn.holding) continue;
      if (!allowTypes.includes(jn.note.type)) continue;
      const abs = Math.abs(diff);
      if (abs > JUDGMENT.good) continue;

      if (positional) {
        const local = this.field!.localPoint(jn.lineIndex, input.seconds, input.x, input.y);
        if (!local) continue;
        const band = Math.abs(local.x - jn.note.positionX);
        if (band > JUDGMENT.touchBandHalf) continue;
        // 同一条带里有两个音符时按二维距离挑最近的；Tap 优先于 Hold 头
        const rank = jn.note.type === NoteType.Hold ? 1 : 0;
        const priority = Math.hypot(band, local.y);
        if (
          rank < bestRank ||
          (rank === bestRank &&
            (priority < bestPriority ||
              (priority === bestPriority && abs < bestDiff)))
        ) {
          best = jn;
          bestDiff = abs;
          bestRank = rank;
          bestPriority = priority;
        }
        continue;
      }

      if (abs >= bestDiff) continue;
      best = jn;
      bestDiff = abs;
    }

    if (!best) return null;

    const gradeOf = (diff: number): Grade =>
      Math.abs(diff) <= JUDGMENT.perfect ? Grade.Perfect : Grade.Good;

    // 键盘三押及以上同刻 Tap/Hold：按一个键就把同刻整组一起判掉，
    // 解决部分键盘同时按 3 个以上按键会漏报（ghosting）的问题。
    if (input.keyboard && this.keyboardChordAssist) {
      const group = this.notes.filter(
        (jn) =>
          !jn.resolved &&
          !jn.broken &&
          !jn.holding &&
          (jn.note.type === NoteType.Tap || jn.note.type === NoteType.Hold) &&
          Math.abs(jn.hitSeconds - best.hitSeconds) <= 0.005 &&
          Math.abs(jn.hitSeconds - input.seconds) <= JUDGMENT.good,
      );
      if (group.length >= 3) {
        this.chordAbsorbUntil = input.seconds + 0.04;
        for (const jn of group) {
          const grade = gradeOf(jn.hitSeconds - input.seconds);
          if (jn.note.type === NoteType.Hold) this.startHold(jn, grade, input.seconds);
          else this.applyGrade(jn, grade, input.seconds);
        }
        return group[0] ?? best;
      }
    }

    // Phigros 的 Drag / Flick 没有 Good 档：只要在判定窗口内判上了就是 Perfect
    // （kipphi-player 也是这样：flick 命中不会闪蓝字 / 蓝特效）
    const grade =
      best.note.type === NoteType.Flick
        ? Grade.Perfect
        : gradeOf(best.hitSeconds - input.seconds);
    if (best.note.type === NoteType.Hold) {
      this.startHold(best, grade, input.seconds);
      return best;
    }

    this.applyGrade(best, grade, input.seconds);
    return best;
  }

  /**
   * 推进到 seconds 时刻。
   *
   * `pointersDown` 是当前按下的指针总数（含键盘），没有 `frame` 时按传统的全屏判定用。
   * 主程序每帧会传 `frame`：
   * - `fullscreenDown` / `fullscreenSpans`：鼠标 + 键盘（全屏判定，补帧用）
   * - `active` / `samples`：触屏 / 触笔的当前位置与轨迹（垂直判定带）
   */
  update(seconds: number, pointersDown: number, _keysDown = 0, frame?: FrameTouches): void {
    const notes = this.notes;
    const field = this.field;

    // 演示模式：不需要任何输入，音符到线自动 Perfect；长条自动按到尾巴
    if (this.autoPlay) {
      for (let i = this.cursor; i < notes.length; i++) {
        const jn = notes[i];
        if (jn.hitSeconds > seconds) break;
        if (jn.resolved || jn.holding) continue;
        this.usedAutoPlay = true;
        if (jn.note.type === NoteType.Hold) {
          jn.headGrade = Grade.Perfect;
          jn.grade = Grade.Perfect;
          jn.holding = true;
          jn.lastHeldAt = seconds;
          this.holding.add(jn);
          this.lastGrade = Grade.Perfect;
          this.lastGradeAt = seconds;
        } else {
          this.applyGrade(jn, Grade.Perfect, seconds);
        }
      }
    } else {
      // 该判的都判掉：窗口内没被点到的直接 Miss；
      // Drag（以及电脑端 / 网页自动判定的 Flick）要等音符走到判定线之后才算，
      // 但会检查窗口内的触屏轨迹 / 全屏按键时间段，帧掉得再厉害也能补回来
      for (let i = this.cursor; i < notes.length; i++) {
        const jn = notes[i];
        if (jn.hitSeconds - JUDGMENT.good > seconds) break;
        if (jn.resolved || jn.holding) continue;

        const isDrag = jn.note.type === NoteType.Drag;
        const isAutoFlick = jn.note.type === NoteType.Flick && this.flickAuto;
        if ((isDrag || isAutoFlick) && seconds >= jn.hitSeconds) {
          const windowStart = jn.hitSeconds;
          const windowEnd = jn.hitSeconds + JUDGMENT.good;
          const atFrameInWindow = seconds <= windowEnd;
          let hit = false;

          if (frame) {
            if (this.fullscreenHeldBetween(frame.fullscreenSpans, windowStart, windowEnd)) {
              hit = true;
            }
            if (!hit && atFrameInWindow && frame.fullscreenDown > 0) {
              // 兜底：没有记录到 span 时，当前按着且在窗口内也算
              hit = true;
            }
            if (!hit && field && this.touchBandHitInWindow(jn, windowStart, windowEnd, frame, seconds)) {
              hit = true;
            }
          } else if (atFrameInWindow && pointersDown > 0) {
            hit = true;
          }

          if (hit) {
            this.applyGrade(jn, Grade.Perfect, seconds);
            continue;
          }
        }

        if (seconds > jn.hitSeconds + JUDGMENT.good) {
          this.applyGrade(jn, Grade.Miss, seconds);
        }
      }
    }

    // 游标只往前走：已经判定过 / 断开 / 正在按的长按 / 过了判定窗口的音符，
    // 以后都不会再被输入命中
    while (this.cursor < notes.length) {
      const jn = notes[this.cursor];
      if (!jn.resolved && !jn.broken && !jn.holding && seconds <= jn.hitSeconds + JUDGMENT.good) break;
      this.cursor++;
    }

    // 长按跟踪：按到尾巴就结算，中途松手超时就断开
    for (const jn of this.holding) {
      if (seconds >= jn.endSeconds) {
        jn.holding = false;
        this.holding.delete(jn);
        this.applyGrade(jn, jn.headGrade, seconds);
        continue;
      }

      if (this.autoPlay) {
        jn.lastHeldAt = seconds;
        continue;
      }

      let held = false;
      if (!frame) {
        held = pointersDown > 0;
      } else if (frame.fullscreenDown > 0) {
        held = true;
      } else if (!field) {
        // 没有判定线几何时退回全屏判定：有触点按着就算
        held = frame.active.length > 0;
      } else {
        for (const touch of frame.active) {
          if (touch.downSeconds <= seconds && this.touchInBandAt(jn, seconds, touch.x, touch.y)) {
            held = true;
            break;
          }
        }
      }
      if (held) {
        jn.lastHeldAt = seconds;
        continue;
      }

      // 这一帧没按住：用采样 / 时间段把宽限内最近的按住时刻找回来（帧掉帧时不误断）
      if (frame) {
        let last = jn.lastHeldAt;
        if (frame.fullscreenSpans.length > 0) {
          last = Math.max(
            last,
            this.lastFullscreenHeldBetween(frame.fullscreenSpans, jn.lastHeldAt, seconds),
          );
        }
        if (field) {
          last = Math.max(last, this.lastTouchBandContact(jn, jn.lastHeldAt, seconds, frame));
        }
        jn.lastHeldAt = last;
      }

      // 末尾 holdTail 秒是宽容段：已经按到这里，提前松手也当作按满
      if (jn.lastHeldAt >= jn.endSeconds - JUDGMENT.holdTail) continue;
      if (seconds - jn.lastHeldAt > JUDGMENT.holdGrace) this.breakHold(jn, seconds);
    }
  }

  /**
   * 长按中途松手：头部挂起的评级作废，记一次 Miss 并断连击。
   * 头部的评级本来就没计入统计，这里不用撤分。
   */
  private breakHold(jn: JudgeNote, seconds: number): void {
    this.miss++;
    this.combo = 0;
    jn.grade = Grade.Miss;
    jn.resolved = true;
    jn.broken = true;
    jn.resolvedAt = seconds;
    jn.holding = false;
    this.holding.delete(jn);
    this.lastGrade = Grade.Miss;
    this.lastGradeAt = seconds;
  }

  /** 供渲染层遍历用（已按命中时间排序） */
  get judgeNotes(): readonly JudgeNote[] {
    return this.notes;
  }
}
