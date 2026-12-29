import { JUDGMENT } from './judgment';

/**
 * 输入采集。
 *
 * Phigros 的触屏判定是「垂直判定」：触点要落在音符沿判定线方向的判定带里
 * （带的位置要跟着判定线移动 / 旋转），不是点屏幕哪里都算。触屏的每个按下、
 * 移动、抬起都会记录带时间戳的采样，判定层拿这些采样和判定线几何去比。
 *
 * 鼠标 / 键盘没有「落点」，仍然保持全屏判定（只看时间）。
 *
 * 时间戳用事件自带的 `timeStamp` 做延迟补偿：手机主线程在渲染帧里卡一下时，
 * 事件处理函数可能晚几十到几百毫秒才跑；直接读当前歌曲时间会把输入判晚，
 * 落在判定窗口外就成了莫名其妙的 Miss。
 *
 * 输入挂在 window 的捕获阶段（而不是只挂 canvas）：HUD、信息面板等非按钮区域
 * 也能收到事件；按钮 / 输入框留给控件自己处理。
 */

export interface TapInput {
  /** 事件发生时的歌曲时间，秒（已按事件时间戳修正处理延迟） */
  seconds: number;
  kind: 'down' | 'flick';
  x: number;
  y: number;
  /**
   * 这次输入能不能命中滑动（Flick）音符。
   * 键盘没有「划一下」这个动作，开了整键盘之后得让按键也能打到滑动音符，
   * 否则纯键盘玩到带滑动的段落就断了。
   */
  flickable?: boolean;
  /** 这次输入来自键盘（三押及以上同刻 Tap/Hold 会用键盘和弦辅助补齐） */
  keyboard?: boolean;
  /** 触屏 / 触笔输入：判定层会对它做垂直判定带检查 */
  touch?: boolean;
  /** 指针 id（触屏采样和它对应） */
  pointerId?: number;
}

/** 非触屏输入（鼠标按键 / 键盘按键）按着的时间段，歌曲时间（秒）。up = Infinity 表示还按着。 */
export interface HeldSpan {
  down: number;
  up: number;
}

/** 当前还按着的触点 */
export interface ActiveTouch {
  pointerId: number;
  x: number;
  y: number;
  downSeconds: number;
}

/** 触屏 / 触笔在某个时刻的位置采样 */
export interface TouchSample {
  pointerId: number;
  seconds: number;
  x: number;
  y: number;
}

/** 交给判定层的一帧触屏快照 */
export interface FrameTouches {
  /** 当前按着的触点（屏幕 CSS 坐标） */
  active: readonly ActiveTouch[];
  /** 最近两秒内的触点轨迹采样（按下 / 移动 / 抬起），按时间顺序 */
  samples: readonly TouchSample[];
  /** 鼠标 + 键盘等全屏判定输入当前按着的数量 */
  fullscreenDown: number;
  /** 最近几秒内鼠标 / 键盘按着的时间段，用来补判帧与帧之间发生的快速点击 */
  fullscreenSpans: readonly HeldSpan[];
}

/** 默认用来代替手指的按键（整键盘模式下所有字母都算） */
const TAP_KEYS = new Set(['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
/** event.code 里字母键长这样 */
const LETTER_KEY = /^Key[A-Z]$/;
/** 手指停住超过这个时间再动，算一次新的滑动（同一根手指可以连着 Flick） */
const FLICK_REARM_PAUSE = 0.06;
/** 用掉一次 Flick 之后，手指速度低于这个值（CSS 像素 / 秒）就重新给下一次 Flick 蓄力 */
const FLICK_REARM_SPEED = 450;
/** 单次移动至少要有这么多 CSS 像素，避免触屏抖动的高频小位移误判成甩动 */
const FLICK_MIN_STEP = 4;
/** 触屏采样保留多久（秒） */
const SAMPLE_KEEP_SECONDS = 2;
/** 鼠标 / 键盘按住时间段保留多久（秒） */
const SPAN_KEEP_SECONDS = 3;

/** 输入框里打字时不要把字母当成游戏按键，也不要把空格等快捷键吞掉 */
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** 点在这些可交互控件上的触摸留给控件自己处理（暂停键、暂停菜单按钮等） */
function isUiControl(target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el || typeof el.closest !== 'function') return false;
  return !!el.closest('button, a, input, textarea, select, label');
}

function isTouchPointer(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen';
}

interface PointerState {
  readonly id: number;
  readonly pointerType: string;
  /** 最近一次移动到的位置（当前触点位置） */
  lastX: number;
  lastY: number;
  /** 这一轮滑动手势的起点（用来判断位移是否过了 Flick 阈值） */
  anchorX: number;
  anchorY: number;
  /** 最近一次移动的歌曲时间，用来判断手指是不是停了一下 */
  lastMoveSeconds: number;
  /** 最近一次有效移动的位移方向（用来识别快速折返，一根手指连续划红键） */
  lastMoveDx: number;
  lastMoveDy: number;
  downSeconds: number;
  /** 这一轮滑动已经过阈值，正在等待 Flick 判定 */
  armed: boolean;
  /** 这一轮滑动已经判掉过一个 Flick，需要减速 / 停一下才会重新蓄力 */
  used: boolean;
  /** 非触屏指针的按住时间段 */
  span: HeldSpan | null;
}

export class InputTracker {
  private readonly queue: TapInput[] = [];
  /** 当前按着的所有指针（鼠标 / 触屏 / 触笔） */
  private readonly pointers = new Map<number, PointerState>();
  /** 当前按着的字母键，值是它的按住时间段 */
  private readonly keys = new Map<string, HeldSpan>();
  /** 触屏 / 触笔的位置采样 */
  private readonly samples: TouchSample[] = [];
  /** 鼠标 / 键盘按着的时间段（全屏判定补帧用） */
  private readonly spans: HeldSpan[] = [];

  private disposed = false;

  /**
   * 把整个键盘的字母都当点按用（所有版本默认打开）。
   *
   * 一只手能盖住的范围比 D F J K 大得多，打高难谱更顺手；代价是 R 也不再是
   * 「从头重来」—— 那一整套字母都在点按时，误触一下就把整首重开太伤了，重来走暂停菜单。
   */
  fullKeyboard = true;

  /**
   * 是否接收键盘输入。手机 App 没有键盘操作（Flick 只能滑动），
   * 关掉后 keydown / keyup 全部忽略，避免外接键盘或系统按键干扰。
   */
  keyboardEnabled = true;

  /** 累计收到的输入事件数。用于调试和自动化验证「事件真的接上了」。 */
  received = 0;

  constructor(
    private readonly target: HTMLElement,
    /** 读取当前歌曲时间 */
    private readonly now: () => number,
    /** 当前布局下 1 个 RPE 单位对应多少 CSS 像素（把 flickSpeed 换算成屏幕速度） */
    private readonly layoutScale: () => number = () => 1,
  ) {
    // 捕获阶段挂在 window 上：点在画布、HUD、信息面板甚至任意非按钮区域都算判定
    window.addEventListener('pointerdown', this.onPointerDown, true);
    window.addEventListener('pointermove', this.onPointerMove, true);
    window.addEventListener('pointerup', this.onPointerUp, true);
    window.addEventListener('pointercancel', this.onPointerUp, true);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    // 拖拽选择会打断输入
    target.addEventListener('dragstart', this.preventDefault);
    target.addEventListener('contextmenu', this.preventDefault);
  }

  /** 当前按下的指针数：每个触点、每个按住的键盘键都各算一个（长按、Drag 和 Flick 都靠它） */
  get pointersDown(): number {
    return this.pointers.size + this.keys.size;
  }

  /** 当前按着的字母键数量 */
  get keysDown(): number {
    return this.keys.size;
  }

  /** 当前按着的鼠标 + 键盘数量（全屏判定输入，不含触屏） */
  get nonTouchDown(): number {
    let count = this.keys.size;
    for (const pointer of this.pointers.values()) {
      if (!isTouchPointer(pointer.pointerType)) count++;
    }
    return count;
  }

  /** 取走这一帧积累的输入事件 */
  poll(): TapInput[] {
    this.flushArmedFlicks();
    if (this.queue.length === 0) return [];
    const out = this.queue.slice();
    this.queue.length = 0;
    return out;
  }

  /**
   * 已经蓄力、但手指停住（没有再触发 pointermove）的触点也要能判 Flick：
   * 每帧按当前歌曲时间补一个候选事件，直到主程序判定命中并调用
   * `consumeFlick(pointerId)` 把这一轮滑动用掉。
   */
  private flushArmedFlicks(): void {
    if (this.pointers.size === 0) return;
    const seconds = this.now();
    for (const pointer of this.pointers.values()) {
      if (!pointer.armed || pointer.used) continue;
      this.queue.push({
        seconds,
        kind: 'flick',
        x: pointer.lastX,
        y: pointer.lastY,
        touch: isTouchPointer(pointer.pointerType),
        pointerId: pointer.id,
      });
    }
  }

  /**
   * 某个触点已经判掉了一个 Flick：同一轮连续滑动不再重复命中，
   * 等手指减速或停一下再重新蓄力（这样一根手指可以连着划多个红键）。
   */
  consumeFlick(pointerId: number | undefined): void {
    if (pointerId === undefined) return;
    const pointer = this.pointers.get(pointerId);
    if (!pointer) return;
    pointer.used = true;
    pointer.armed = false;
  }

  /** 给判定层的一帧触屏 / 全屏输入快照 */
  frameTouches(): FrameTouches {
    const now = this.now();
    this.pruneHistory(now);
    const active: ActiveTouch[] = [];
    for (const pointer of this.pointers.values()) {
      if (!isTouchPointer(pointer.pointerType)) continue;
      active.push({
        pointerId: pointer.id,
        x: pointer.lastX,
        y: pointer.lastY,
        downSeconds: pointer.downSeconds,
      });
    }
    return {
      active,
      samples: this.samples,
      fullscreenDown: this.nonTouchDown,
      fullscreenSpans: this.spans,
    };
  }

  reset(): void {
    this.queue.length = 0;
    this.pointers.clear();
    this.keys.clear();
    this.samples.length = 0;
    this.spans.length = 0;
    this.received = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('pointerdown', this.onPointerDown, true);
    window.removeEventListener('pointermove', this.onPointerMove, true);
    window.removeEventListener('pointerup', this.onPointerUp, true);
    window.removeEventListener('pointercancel', this.onPointerUp, true);
    this.target.removeEventListener('dragstart', this.preventDefault);
    this.target.removeEventListener('contextmenu', this.preventDefault);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private readonly preventDefault = (event: Event): void => {
    event.preventDefault();
  };

  /** 切到别的窗口时收不到 keyup/pointerup，把按下的状态清掉，免得一直当作手指按住 */
  private readonly onBlur = (): void => {
    const now = this.now();
    for (const pointer of this.pointers.values()) {
      if (isTouchPointer(pointer.pointerType)) {
        this.samples.push({ pointerId: pointer.id, seconds: now, x: pointer.lastX, y: pointer.lastY });
      }
      if (pointer.span) pointer.span.up = Math.min(pointer.span.up, now);
    }
    for (const span of this.keys.values()) span.up = Math.min(span.up, now);
    this.pointers.clear();
    this.keys.clear();
  };

  /**
   * 事件实际发生时的歌曲时间。
   *
   * 事件处理函数可能因为主线程掉帧晚跑；`event.timeStamp` 记录的是事件产生时刻，
   * 用 `performance.now() - timeStamp` 就能把这段处理延迟扣回去。时间戳明显不可信
   * （老 WebView 用 epoch、合成事件差值异常）时退回当前时间。
   */
  private eventSeconds(event: { timeStamp?: number }): number {
    const songNow = this.now();
    const ts = event.timeStamp;
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      const delay = (performance.now() - ts) / 1000;
      if (delay > 0.0005 && delay < 0.75) return songNow - delay;
    }
    return songNow;
  }

  private pruneHistory(now: number): void {
    const sampleCutoff = now - SAMPLE_KEEP_SECONDS;
    while (this.samples.length > 0 && this.samples[0].seconds < sampleCutoff) {
      this.samples.shift();
    }
    const spanCutoff = now - SPAN_KEEP_SECONDS;
    let write = 0;
    for (const span of this.spans) {
      if (span.up === Number.POSITIVE_INFINITY || span.up >= spanCutoff) {
        this.spans[write++] = span;
      }
    }
    this.spans.length = write;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // 鼠标只认左键：右键 / 中键不应该被当成点按（右键菜单已经 preventDefault 掉了）
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // 暂停按钮、菜单按钮等交互控件留给控件自己处理，不当作音符输入
    if (isUiControl(event.target)) return;

    if (event.pointerType === 'mouse') {
      try {
        this.target.setPointerCapture(event.pointerId);
      } catch {
        // 合成出来的指针事件没有真实指针，捕获会失败；不影响判定
      }
    }

    const x = Number.isFinite(event.clientX) ? event.clientX : 0;
    const y = Number.isFinite(event.clientY) ? event.clientY : 0;
    const seconds = this.eventSeconds(event);
    const touch = isTouchPointer(event.pointerType);

    let span: HeldSpan | null = null;
    if (touch) {
      this.samples.push({ pointerId: event.pointerId, seconds, x, y });
      this.pruneHistory(seconds);
    } else {
      span = { down: seconds, up: Number.POSITIVE_INFINITY };
      this.spans.push(span);
      this.pruneHistory(seconds);
    }

    this.received++;
    this.pointers.set(event.pointerId, {
      id: event.pointerId,
      pointerType: event.pointerType,
      lastX: x,
      lastY: y,
      anchorX: x,
      anchorY: y,
      lastMoveSeconds: seconds,
      lastMoveDx: 0,
      lastMoveDy: 0,
      downSeconds: seconds,
      armed: false,
      used: false,
      span,
    });
    // 时间戳在事件处理里立刻读，晚读会让判定整体偏晚
    this.queue.push({
      seconds,
      kind: 'down',
      x,
      y,
      touch,
      pointerId: event.pointerId,
    });
  };

  /**
   * 更新指针位置并检查是否划出了 Flick。
   *
   * 和之前「只有越过阈值的那一下才发一次 flick 事件」不同：
   * - 越过阈值后会保持 `armed`，之后每次移动 / 每帧都会给出候选事件，
   *   所以提前开始划、一直划到判定窗口里，或者手指刚好在帧间卡住，都不会漏；
   * - 判掉一个 Flick 后用 `consumeFlick()` 标记 `used`，同一轮连续滑动只算一个，
   *   手指减速、停住超过 FLICK_REARM_PAUSE 或重新按下才会重新蓄力，
   *   这样一根手指也能连着划好几个红键，不用每下都抬手。
   */
  private movePointer(
    pointer: PointerState,
    x: number,
    y: number,
    seconds: number,
    allowRearm: boolean,
  ): void {
    const dt = Math.max(seconds - pointer.lastMoveSeconds, 0);
    const segX = x - pointer.lastX;
    const segY = y - pointer.lastY;
    const step = Math.hypot(segX, segY);
    const speed = dt > 0.0005 ? step / dt : Number.POSITIVE_INFINITY;
    const paused = dt > FLICK_REARM_PAUSE;
    let restart = false;

    const prevMoveLen = Math.hypot(pointer.lastMoveDx, pointer.lastMoveDy);
    const reversing =
      prevMoveLen >= FLICK_MIN_STEP &&
      step >= FLICK_MIN_STEP &&
      pointer.lastMoveDx * segX + pointer.lastMoveDy * segY < -0.35 * prevMoveLen * step;

    if (pointer.used) {
      const slowed = dt > 0.001 && speed < FLICK_REARM_SPEED;
      // 一根手指左右快速折返划连续红键时，中间不一定有足够慢的移动事件；
      // 方向明显相反就当作新一轮手势重新蓄力
      if (!allowRearm || (!paused && !slowed && !reversing)) {
        if (step >= FLICK_MIN_STEP) {
          pointer.lastMoveDx = segX;
          pointer.lastMoveDy = segY;
        }
        pointer.lastX = x;
        pointer.lastY = y;
        pointer.lastMoveSeconds = seconds;
        return;
      }
      pointer.used = false;
      pointer.armed = false;
      restart = true;
    } else if (paused && allowRearm) {
      // 手指停了一下再动：从停下的位置重新开始算一轮新手势
      pointer.armed = false;
      restart = true;
    }

    if (restart) {
      pointer.anchorX = pointer.lastX;
      pointer.anchorY = pointer.lastY;
    }

    pointer.lastX = x;
    pointer.lastY = y;
    pointer.lastMoveSeconds = seconds;
    if (step >= FLICK_MIN_STEP) {
      pointer.lastMoveDx = segX;
      pointer.lastMoveDy = segY;
    }

    let emit = false;
    if (!pointer.armed) {
      const dx = x - pointer.anchorX;
      const dy = y - pointer.anchorY;
      const anchorDistance = Math.hypot(dx, dy);
      // 速度够快，或者停了一下之后明确划出一段距离，都算蓄力；
      // 慢慢漂移（比如按住长条时的轻微移动）不会误触发 Flick
      const fast = step >= FLICK_MIN_STEP && speed >= JUDGMENT.flickSpeed * this.layoutScale();
      const deliberate = paused && anchorDistance >= JUDGMENT.flickDistance;
      if (!fast && !deliberate) return;
      pointer.armed = true;
      emit = true;
    } else if (allowRearm) {
      // 已经在蓄力状态：之后每次移动都给出新的位置 / 时间候选
      emit = true;
    }
    if (!emit) return;

    this.received++;
    this.queue.push({
      seconds,
      kind: 'flick',
      x,
      y,
      touch: isTouchPointer(pointer.pointerType),
      pointerId: pointer.id,
    });
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    // 高刷屏 / 掉帧时浏览器会把多次 pointermove 合并成一个事件（getCoalescedEvents）。
    // 只处理合并后的终点会漏掉手指穿过判定带的那一段，快速划红键就会莫名其妙 Miss；
    // 把中间采样逐个喂进来，轨迹和 Flick 判定都按真实路径算。
    const coalesced =
      typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
    const moves: PointerEvent[] = [];
    for (const move of coalesced) {
      if (Number.isFinite(move.clientX) && Number.isFinite(move.clientY)) moves.push(move);
    }
    const last = moves[moves.length - 1];
    if (
      !last ||
      last.clientX !== event.clientX ||
      last.clientY !== event.clientY ||
      last.timeStamp !== event.timeStamp
    ) {
      moves.push(event);
    }

    const touch = isTouchPointer(pointer.pointerType);
    for (const move of moves) {
      if (!Number.isFinite(move.clientX) || !Number.isFinite(move.clientY)) continue;
      const seconds = this.eventSeconds(move);
      if (touch) {
        this.samples.push({
          pointerId: move.pointerId,
          seconds,
          x: move.clientX,
          y: move.clientY,
        });
      }
      this.movePointer(pointer, move.clientX, move.clientY, seconds, true);
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    const seconds = this.eventSeconds(event);
    // pointercancel 的坐标在部分 WebView 上会被清成 0，用最后已知位置更可靠
    const useEventCoords =
      event.type !== 'pointercancel' && Number.isFinite(event.clientX) && Number.isFinite(event.clientY);
    const x = useEventCoords ? event.clientX : pointer.lastX;
    const y = useEventCoords ? event.clientY : pointer.lastY;
    const touch = isTouchPointer(pointer.pointerType);

    if (touch) {
      this.samples.push({ pointerId: event.pointerId, seconds, x, y });
    }
    // 快速滑动时最后一次位移可能没有单独的 pointermove，抬手前再补判一次
    if (event.type === 'pointerup') {
      this.movePointer(pointer, x, y, seconds, false);
    }
    if (pointer.span) pointer.span.up = seconds;
    this.pointers.delete(event.pointerId);
  };

  private isTapKey(code: string): boolean {
    if (TAP_KEYS.has(code)) return true;
    return this.fullKeyboard && LETTER_KEY.test(code);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.keyboardEnabled) return;
    if (event.repeat || isEditableTarget(event.target) || !this.isTapKey(event.code)) return;
    if (this.keys.has(event.code)) return;
    const seconds = this.eventSeconds(event);
    const span: HeldSpan = { down: seconds, up: Number.POSITIVE_INFINITY };
    this.spans.push(span);
    this.keys.set(event.code, span);
    this.pruneHistory(seconds);
    this.received++;
    // 键盘没有落点，放在屏幕中心（判定层按全屏判定处理，不看坐标）
    this.queue.push({
      seconds,
      kind: 'down',
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
      flickable: this.fullKeyboard,
      keyboard: true,
      touch: false,
    });
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!this.keyboardEnabled) return;
    const span = this.keys.get(event.code);
    if (span) span.up = this.eventSeconds(event);
    this.keys.delete(event.code);
  };
}
