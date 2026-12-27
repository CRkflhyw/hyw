import { JUDGMENT } from './judgment';

/**
 * 输入采集。
 *
 * Phigros 是纯点按游戏：**没有位置判定**，手指点在哪里都算，
 * 所以这里只关心两件事：什么时候按下、以及按下之后有没有滑动。
 * 坐标只在打开 `JUDGMENT.checkPosition` 时才会用到。
 *
 * 滑动不限方向：从按下点往任意方向移动超过 `JUDGMENT.flickDistance` 就算一次 flick。
 */

export interface TapInput {
  /** 事件发生时的歌曲时间，秒 */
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
}

/** 默认用来代替手指的按键（整键盘模式下所有字母都算） */
const TAP_KEYS = new Set(['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
/** event.code 里字母键长这样 */
const LETTER_KEY = /^Key[A-Z]$/;

/** 输入框里打字时不要把字母当成游戏按键，也不要把空格等快捷键吞掉 */
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export class InputTracker {
  private readonly queue: TapInput[] = [];
  /** pointerId -> 按下时的位置，用来判断滑动 */
  private readonly pointers = new Map<number, { x: number; y: number; flicked: boolean }>();
  /** 当前按着的字母键（用集合而不是计数，失焦/漏 keyup 时不会卡住） */
  private readonly keys = new Set<string>();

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
  ) {
    target.addEventListener('pointerdown', this.onPointerDown);
    target.addEventListener('pointermove', this.onPointerMove);
    target.addEventListener('pointerup', this.onPointerUp);
    target.addEventListener('pointercancel', this.onPointerUp);
    target.addEventListener('pointerleave', this.onPointerUp);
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

  /** 当前按着的字母键数量（键盘模式下用来把 Flick 当作 Drag 自动判定） */
  get keysDown(): number {
    return this.keys.size;
  }

  /** 取走这一帧积累的输入事件 */
  poll(): TapInput[] {
    if (this.queue.length === 0) return [];
    const out = this.queue.slice();
    this.queue.length = 0;
    return out;
  }

  reset(): void {
    this.queue.length = 0;
    this.pointers.clear();
    this.keys.clear();
    this.received = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.target.removeEventListener('pointerdown', this.onPointerDown);
    this.target.removeEventListener('pointermove', this.onPointerMove);
    this.target.removeEventListener('pointerup', this.onPointerUp);
    this.target.removeEventListener('pointercancel', this.onPointerUp);
    this.target.removeEventListener('pointerleave', this.onPointerUp);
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
    this.pointers.clear();
    this.keys.clear();
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    // 鼠标只认左键：右键 / 中键不应该被当成点按（右键菜单已经 preventDefault 掉了）
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try {
      this.target.setPointerCapture(event.pointerId);
    } catch {
      // 合成出来的指针事件没有真实指针，捕获会失败；不影响判定
    }
    this.received++;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, flicked: false });
    // 时间戳在事件处理里立刻读，晚读会让判定整体偏晚
    this.queue.push({
      seconds: this.now(),
      kind: 'down',
      x: event.clientX,
      y: event.clientY,
    });
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer || pointer.flicked) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (dx * dx + dy * dy < JUDGMENT.flickDistance * JUDGMENT.flickDistance) return;

    pointer.flicked = true;
    this.received++;
    this.queue.push({
      seconds: this.now(),
      kind: 'flick',
      x: event.clientX,
      y: event.clientY,
    });
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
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
    this.keys.add(event.code);
    this.received++;
    // 键盘没有落点，放在屏幕中心
    this.queue.push({
      seconds: this.now(),
      kind: 'down',
      x: window.innerWidth / 2,
      y: window.innerHeight / 2,
      flickable: this.fullKeyboard,
      keyboard: true,
    });
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!this.keyboardEnabled) return;
    this.keys.delete(event.code);
  };
}
