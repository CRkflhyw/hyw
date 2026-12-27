import { NoteType, type Chart, type Note } from '../chart/types';
import type { TapInput } from './input';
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
 * - Drag 音符不需要点：到达判定线时只要屏幕上有手指 / 按键按着就算 Perfect
 * - Flick 的判定方式分平台（由 `flickAuto` 控制）：
 *   电脑端 / 网页把 Flick 当 Drag 一样自动判定；手机 App 必须滑动（任意方向）
 * - 演示模式（Auto Play）由 `autoPlay` 控制：自动把所有音符判成 Perfect，
 *   但主程序不会把这一局的成绩写进纪录
 */

export interface NoteRuntime {
  /** 头部已经被判定过（长按也算） */
  readonly resolved: boolean;
  readonly grade: Grade;
  /** 判定发生的时刻，渲染层用它来播打击特效 */
  readonly resolvedAt: number;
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

    let best: JudgeNote | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;

    for (let i = this.cursor; i < this.notes.length; i++) {
      const jn = this.notes[i];
      const diff = jn.hitSeconds - input.seconds;
      if (diff > JUDGMENT.good) break;
      if (jn.resolved || jn.broken || jn.holding) continue;
      if (!allowTypes.includes(jn.note.type)) continue;
      const abs = Math.abs(diff);
      if (abs > JUDGMENT.good || abs >= bestDiff) continue;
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

    const grade = gradeOf(best.hitSeconds - input.seconds);
    if (best.note.type === NoteType.Hold) {
      this.startHold(best, grade, input.seconds);
      return best;
    }

    this.applyGrade(best, grade, input.seconds);
    return best;
  }

  /**
   * 推进到 seconds 时刻。`pointersDown` 是当前屏幕上的手指数（含键盘按着的键）。
   * `keysDown` 保留给调用方兼容用；键盘按键已经计入 pointersDown，
   * 所以电脑端 / 网页的 Flick 和 Drag 一样靠 pointersDown 自动判定。
   */
  update(seconds: number, pointersDown: number, _keysDown = 0): void {
    const notes = this.notes;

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
      // Drag 和自动模式的 Flick 要等音符走到判定线（seconds >= hitSeconds）时
      // 有手指 / 按键按着才算，不能提前 0.16 秒就判掉消失
      for (let i = this.cursor; i < notes.length; i++) {
        const jn = notes[i];
        if (jn.hitSeconds - JUDGMENT.good > seconds) break;
        if (jn.resolved || jn.holding) continue;

        if (
          seconds >= jn.hitSeconds &&
          seconds <= jn.hitSeconds + JUDGMENT.good &&
          pointersDown > 0
        ) {
          if (jn.note.type === NoteType.Drag) {
            this.applyGrade(jn, Grade.Perfect, seconds);
            continue;
          }
          if (jn.note.type === NoteType.Flick && this.flickAuto) {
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
      if (this.autoPlay || pointersDown > 0) {
        jn.lastHeldAt = seconds;
        continue;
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
