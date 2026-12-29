/**
 * 判定规则。
 *
 * 这里的数值都是**可以调的**，而且我对 Phigros 具体机制有不确定的地方，
 * 所以全部集中在这个文件里、逐条注明我的假设，方便你按实际手感改。
 */

export const enum Grade {
  Perfect = 0,
  Good = 1,
  Miss = 2,
}

export const GRADE_LABEL: Record<Grade, string> = {
  [Grade.Perfect]: 'Perfect',
  [Grade.Good]: 'Good',
  [Grade.Miss]: 'Miss',
};

/** 每个评级折算的准确率，用于算分 */
export const GRADE_ACCURACY: Record<Grade, number> = {
  [Grade.Perfect]: 1,
  [Grade.Good]: 0.65,
  [Grade.Miss]: 0,
};

/** Good 折算的准确率百分比（教程文案用；跨文件不能直接用 const enum 的成员做下标） */
export const GOOD_ACCURACY_PERCENT = Math.round(GRADE_ACCURACY[Grade.Good] * 100);

export const JUDGMENT = {
  /** Perfect 判定窗口，秒 */
  perfect: 0.08,
  /** Good 判定窗口，秒；超出即 Miss */
  good: 0.16,

  /**
   * 长按松手后允许的宽限时间，秒。手指抖动一下不至于断连击。
   */
  holdGrace: 0.12,

  /**
   * 长条末尾这一段不要求一直按着（秒）。
   * 只要按到 `endSeconds - holdTail`，后面提前松手也算完整通过；
   * 比这还短的长条按一下头就等于完成（和 Phigros 的手感、kipphi-player 的
   * `PLAY_HOLD_TAIL = 400` 一致）。长条的分数和连击也在尾巴走完时才结算。
   */
  holdTail: 0.4,

  /**
   * 甩动（Flick）判定：指针从按下到移动超过这个距离就算甩动（停一下再划时也用它）。
   * 鼠标在桌面上不好做甩动，所以阈值给得比较宽松。
   */
  flickDistance: 18,

  /**
   * 甩动速度阈值，RPE 单位 / 秒（和 kipphi-player 的 flickSpeed 同一套坐标）。
   * 官方参考是 2200；这里放宽到 900，正常快速划一下都能过，
   * 但按住长条 / 手指慢慢漂移不会误触发 Flick。
   */
  flickSpeed: 900,

  /**
   * 甩动是否必须真的有滑动动作。
   * true（按 Phigros 的手感）：点一下不会命中 Flick 音符，必须滑动。
   * false：点一下也能命中，桌面鼠标操作会轻松很多。
   */
  flickRequiresGesture: true,

  /**
   * 触屏「垂直判定」带的半宽，RPE 单位（沿判定线方向）。
   *
   * Phigros 不是全屏判定，而是垂直判定：把触点换算到判定线局部坐标后，
   * 只看它沿判定线方向离音符 `positionX` 的距离，超过这个带宽就不算点中；
   * 垂直于判定线的方向没有限制（一条无限长的带）。数值和 kipphi-player 的
   * `PLAY_BAND_HALF = 150` 一致，大约是音符宽度（200）的 3/4。
   *
   * 手机 / 触屏走这套判定；电脑鼠标和键盘没有落点，仍然保持全屏判定。
   */
  touchBandHalf: 150,
} as const;

/** 星级评价，按总分划档。分段是我按 Phigros 的印象定的，可以改。 */
export const RANKS: readonly { min: number; label: string }[] = [
  { min: 1000000, label: 'Phi' },
  { min: 960000, label: 'V' },
  { min: 900000, label: 'S' },
  { min: 800000, label: 'A' },
  { min: 700000, label: 'B' },
  { min: 600000, label: 'C' },
  { min: 0, label: 'F' },
];

export function rankOf(score: number): string {
  for (const rank of RANKS) {
    if (score >= rank.min) return rank.label;
  }
  return 'F';
}
