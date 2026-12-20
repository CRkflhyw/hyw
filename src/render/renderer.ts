import { Container, Graphics, Sprite, Text, Texture, type Application } from 'pixi.js';
import { rpeRotateToRadians, textAt, textEventAt, trackValueAt } from '../chart/parse';
import type { LineTextures } from '../chart/textures';
import { DEFAULT_LINE_UNITS } from '../chart/textures';
import { NoteType, type Chart, type JudgeLine } from '../chart/types';
import { Grade } from '../game/judgment';
import type { PlaySession } from '../game/session';

/**
 * RPE 坐标里 playfield 的高度固定是 900（y 从 -450 到 450），渲染时按画布高度铺满。
 * 横坐标用同一个比例，所以宽屏会看到比设计稿更宽的范围，和 Phigros 的行为一致。
 */
const PLAYFIELD_HEIGHT = 900;

/**
 * 音符在 RPE 坐标下的基准尺寸。
 * 200×30 是两个参考实现用的值（kipphi-player 的 NOTE_WIDTH/NOTE_HEIGHT），
 * 也正好等于游戏里音符占屏宽的比例（约 15% × 3.3%）。
 */
const NOTE_WIDTH = 200;
const NOTE_HEIGHT = 30;
/** 拖曳音符比点按薄（PhiEdit 的 Drag2 贴图高度是 Tap2 的 0.6） */
const DRAG_HEIGHT = 18;

/** 判定线上的文字：世界坐标下的字号（playfield 高 900），以及 Pixi 文字对象用的基准字号 */
const TEXT_FONT_UNITS = 56;
const TEXT_BASE_FONT_PX = 64;
/** 谱面里写的字体基本都没装，后面这串是兜底 */
const TEXT_FONT_FALLBACK = '"Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
/** 文字跟着判定线的扩展缩放走，但别让离谱的值把画布撑爆 */
const TEXT_MAX_SCALE = 20;
const TEXT_STYLE = {
  fontFamily: TEXT_FONT_FALLBACK,
  fontSize: TEXT_BASE_FONT_PX,
  fill: 0xffffff,
};

/** 兜底判定线（真实 line.png 是游戏内置资源，谱面包里通常没有） */
const LINE_THICKNESS = DEFAULT_LINE_UNITS[1];

/** 打击特效最长持续时长，秒（各音符类型在 spawnEffect 里还有自己的时长） */
const EFFECT_MAX_SECONDS = 0.4;

/**
 * 音符配色直接取自 PhiEdit 自带的音符贴图（`Resources/Texture/Tap2.png` 等），
 * 也就是制谱者在编辑器预览里看到的那个观感：饱和的青 / 黄 / 粉，不是淡彩。
 */
const COLOR_TAP = 0x0ac3ff; // Tap2.png 主体色 rgb(10,195,255)
const COLOR_DRAG = 0xf0ed69; // Drag2.png rgb(240,237,105)
const COLOR_FLICK = 0xfe4365; // Flick2.png rgb(254,67,101)
const COLOR_HOLD = 0x99e6fc; // HoldHead.png / Hold3.png rgb(153,230,252)

/** 判定配色：Perfect 金色，Good 浅蓝，Miss 红色（和判定文字颜色保持一致） */
const GRADE_COLOR: Record<Grade, number> = {
  [Grade.Perfect]: 0xffd166,
  [Grade.Good]: 0x9be7ff,
  [Grade.Miss]: 0xff6b6b,
};

/** 断掉 / 漏掉的长条压暗到原透明度的多少倍（和 kipphi-player 的 miss 音符一致） */
const MISSED_HOLD_ALPHA = 0.35;

interface LineTransform {
  x: number;
  y: number;
  /** 弧度，RPE 坐标系（y 轴向上） */
  theta: number;
  /** 0~1，用于线和文字显示 */
  alpha: number;
  /** 累加后的原始透明度（可能为负：RPE 用负数表示隐藏这条线上的音符） */
  alphaRaw: number;
}

/**
 * 音符贴图。形状照着 PhiEdit 的内置贴图来：
 * - 点按 / 拖曳：白色圆角外框 + 中间一条饱和色带（上下各留约 22% 白边）
 * - 滑动：同一套白框 + 粉色色带，再加一个朝上的白色尖角
 * - 长按头：实心浅青（HoldHead.png 就是一块实心色）
 */
function makeNoteTexture(
  app: Application,
  width: number,
  height: number,
  color: number,
  style: 'bar' | 'flick' | 'holdHead',
): Texture {
  const g = new Graphics();
  const radius = height * 0.34;
  const bandTop = height * 0.22;

  if (style === 'holdHead') {
    g.roundRect(-width / 2, -height / 2, width, height, radius).fill(color);
    g.roundRect(-width / 2, -height / 2, width, height * 0.3, radius * 0.6).fill({
      color: 0xffffff,
      alpha: 0.4,
    });
  } else {
    // 白色外框（flick 的外框略矮一点）
    const frameInset = style === 'flick' ? height * 0.14 : 0;
    g.roundRect(-width / 2, -height / 2 + frameInset, width, height - frameInset * 2, radius).fill(
      0xffffff,
    );
    // 中间色带
    const bandHeight = Math.max(height - bandTop * 2, height * 0.3);
    const bandInset = width * 0.02;
    g.roundRect(
      -width / 2 + bandInset,
      -bandHeight / 2,
      width - bandInset * 2,
      bandHeight,
      radius * 0.45,
    ).fill(color);
    if (style === 'flick') {
      // 朝上的白色尖角（flick 的识别标志）
      g.poly([-width * 0.16, height * 0.2, width * 0.16, height * 0.2, 0, -height * 0.3]).fill(
        0xffffff,
      );
    }
  }

  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/**
 * 长按条的身体贴图：竖直方向的**透明度渐变**（远端 39% → 靠头端 99%），
 * 数值取自 Hold3.png —— 之前用一块实心条再统一乘 0.55，观感是「一块半透明板」，
 * 和游戏里「越靠近判定线越实」的渐变条不一样。
 */
function makeHoldBodyTexture(app: Application, width: number, color: number): Texture {
  const g = new Graphics();
  const slices = 32;
  const h = 128;
  for (let i = 0; i < slices; i++) {
    const t0 = i / slices;
    const alpha = 0.39 + (0.99 - 0.39) * t0;
    g.rect(-width / 2, -h / 2 + (h * i) / slices, width, h / slices + 1).fill({ color, alpha });
  }
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

function makeBarTexture(app: Application, color: number, layers = 1): Texture {
  const g = new Graphics();
  const h = LINE_THICKNESS;
  if (layers === 1) {
    g.rect(-32, -h / 2, 64, h).fill(color);
  } else {
    // 上下渐变，让判定线边缘柔和一些
    g.rect(-32, -h / 2, 64, h).fill({ color, alpha: 0.22 });
    g.rect(-32, -h * 0.3, 64, h * 0.6).fill({ color, alpha: 0.6 });
    g.rect(-32, -h * 0.14, 64, h * 0.28).fill({ color, alpha: 1 });
  }
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** 通用打击特效贴图：外圈柔光 + 主环 + 内圈细环 */
function makeRingTexture(app: Application): Texture {
  const g = new Graphics();
  g.circle(0, 0, 34).stroke({ width: 12, color: 0xffffff, alpha: 0.2 });
  g.circle(0, 0, 32).stroke({ width: 5, color: 0xffffff, alpha: 1 });
  g.circle(0, 0, 21).stroke({ width: 2, color: 0xffffff, alpha: 0.55 });
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** 长按按住期间的小脉冲环：细环 + 一点柔光 */
function makePulseTexture(app: Application): Texture {
  const g = new Graphics();
  g.circle(0, 0, 30).stroke({ width: 10, color: 0xffffff, alpha: 0.16 });
  g.circle(0, 0, 30).stroke({ width: 3, color: 0xffffff, alpha: 0.95 });
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** 四角星芒（Tap 的亮心、Flick / Hold 的闪光） */
function makeSparkTexture(app: Application): Texture {
  const g = new Graphics();
  const R = 38;
  const r = 9;
  const points: number[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = (Math.PI / 4) * i;
    const radius = i % 2 === 0 ? R : r;
    points.push(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  g.poly(points).fill(0xffffff);
  g.circle(0, 0, r * 0.85).fill(0xffffff);
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** 滑动（Flick）的交叉刀光：两道尖头斜刃 + 中心亮点 */
function makeSlashTexture(app: Application): Texture {
  const g = new Graphics();
  const blade = (angle: number, length: number, width: number): void => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const p = (x: number, y: number): [number, number] => [
      x * cos - y * sin,
      x * sin + y * cos,
    ];
    const a = p(-length, 0);
    const b = p(-length * 0.35, -width);
    const c = p(length, 0);
    const d = p(-length * 0.35, width);
    g.poly([...a, ...b, ...c, ...d]).fill(0xffffff);
  };
  blade(-Math.PI / 4, 44, 9);
  blade(Math.PI / 4, 44, 9);
  g.circle(0, 0, 7).fill(0xffffff);
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** Miss 的叉号 */
function makeCrossTexture(app: Application): Texture {
  const g = new Graphics();
  const bar = (angle: number): void => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const p = (x: number, y: number): [number, number] => [
      x * cos - y * sin,
      x * sin + y * cos,
    ];
    const L = 19;
    const W = 4.5;
    const pts: number[] = [];
    for (const [x, y] of [
      [-L, -W],
      [L, -W],
      [L, W],
      [-L, W],
    ]) {
      pts.push(...p(x, y));
    }
    g.poly(pts).fill(0xffffff);
  };
  bar(Math.PI / 4);
  bar(-Math.PI / 4);
  const tex = app.renderer.generateTexture({ target: g, resolution: 2 });
  g.destroy();
  return tex;
}

/** 简单的精灵池，避免每帧创建销毁对象 */
class SpritePool {
  private sprites: Sprite[] = [];
  private used = 0;

  constructor(
    private readonly container: Container,
    private readonly texture: Texture,
  ) {}

  begin(): void {
    this.used = 0;
  }

  next(): Sprite {
    let sprite = this.sprites[this.used];
    if (!sprite) {
      sprite = new Sprite(this.texture);
      sprite.anchor.set(0.5);
      this.container.addChild(sprite);
      this.sprites.push(sprite);
    }
    this.used++;
    sprite.visible = true;
    return sprite;
  }

  end(): void {
    for (let i = this.used; i < this.sprites.length; i++) this.sprites[i].visible = false;
  }
}

export class ChartRenderer {
  /**
   * 所有判定线都在同一个容器里，按 zOrder 排 —— RPE 里 `zOrder` 就是「重叠顺序」
   * （kipphi-player 也是直接按 zOrder 排完就画）。
   *
   * 注意别再用 `isCover` 决定层级：它只表示「这条线是遮罩」，不是「画在最上面」。
   * 实测两个谱面里 isCover 全是 1（PhiEdit 的默认值），拿它分层会把所有线
   * 都画到音符上面 —— Algebra 那条铺满屏幕的黑色幕布就是这么把字幕和音符盖住的。
   */
  private readonly lineLayer = new Container();
  private readonly textLayer = new Container();
  private readonly noteLayer = new Container();

  private readonly taps: SpritePool;
  private readonly drags: SpritePool;
  private readonly flicks: SpritePool;
  private readonly holdHeads: SpritePool;
  private readonly holdBodies: SpritePool;
  /** 打击特效：环、星芒、滑动刀光、Miss 叉号、长按持续脉冲 */
  private readonly fxRings: SpritePool;
  private readonly fxSparks: SpritePool;
  private readonly fxFlicks: SpritePool;
  private readonly fxCrosses: SpritePool;
  private readonly fxPulses: SpritePool;

  private readonly fallbackLineTex: Texture;

  /** 每条判定线一个精灵 —— 贴图各不相同，用对象池不划算 */
  private lineSprites: (Sprite | null)[] = [];
  /** 每条线的贴图自然尺寸（RPE 单位） */
  private lineUnits: [number, number][] = [];
  private lineTextureNames: string[] = [];
  /** 带文字事件的线只画文字，不画判定线本体 */
  private isTextLine: boolean[] = [];
  private textObjects: (Text | null)[] = [];
  /** 已经设给文字对象的字体，避免每帧都让 Pixi 重画贴图 */
  private textFonts: string[] = [];
  /** 最近一帧每条线算出来的扩展缩放，调试用 */
  private lineScale: [number, number][] = [];
  /** 最近一帧每条线的当前不透明度（sprite.alpha 被隐藏时会停在旧值，这里存真值） */
  private lineAlpha: number[] = [];
  /** 最近一帧每条线的原始 alpha 累加值（可能为负；负数表示隐藏线上音符） */
  private lineAlphaRaw: number[] = [];
  /** 最近一帧每条线算出来的旋转（弧度，RPE 坐标系；隐藏时精灵不更新，所以单独存） */
  private lineTheta: number[] = [];

  /** 按 zOrder 排好的绘制顺序 */
  private drawOrder: number[] = [];

  /**
   * 最近一帧的画面上有什么。
   * 用于调试和自动化验证 —— 标签页不可见时截图不可靠，但这份统计始终可得。
   */
  readonly lastFrame = {
    beats: 0,
    linesDrawn: 0,
    texturedLines: 0,
    textsDrawn: 0,
    notesDrawn: 0,
    holdsDrawn: 0,
    effectsDrawn: 0,
    byType: { tap: 0, hold: 0, flick: 0, drag: 0 },
    /** 音符没被画出来的原因计数，排查「音符不见了」用 */
    noteSkips: { alpha: 0, lineAlpha: 0, resolved: 0, notYetVisible: 0, past: 0, culled: 0 },
    bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
  };

  constructor(private readonly app: Application) {
    app.stage.addChild(this.lineLayer, this.textLayer, this.noteLayer);

    this.fallbackLineTex = makeBarTexture(app, 0xffffff, 3);

    this.taps = new SpritePool(
      this.noteLayer,
      makeNoteTexture(app, NOTE_WIDTH, NOTE_HEIGHT, COLOR_TAP, 'bar'),
    );
    this.drags = new SpritePool(
      this.noteLayer,
      makeNoteTexture(app, NOTE_WIDTH, DRAG_HEIGHT, COLOR_DRAG, 'bar'),
    );
    this.flicks = new SpritePool(
      this.noteLayer,
      makeNoteTexture(app, NOTE_WIDTH, NOTE_HEIGHT, COLOR_FLICK, 'flick'),
    );
    this.holdHeads = new SpritePool(
      this.noteLayer,
      makeNoteTexture(app, NOTE_WIDTH, NOTE_HEIGHT, COLOR_HOLD, 'holdHead'),
    );
    this.holdBodies = new SpritePool(this.noteLayer, makeHoldBodyTexture(app, NOTE_WIDTH, COLOR_HOLD));
    this.fxRings = new SpritePool(this.noteLayer, makeRingTexture(app));
    this.fxSparks = new SpritePool(this.noteLayer, makeSparkTexture(app));
    this.fxFlicks = new SpritePool(this.noteLayer, makeSlashTexture(app));
    this.fxCrosses = new SpritePool(this.noteLayer, makeCrossTexture(app));
    this.fxPulses = new SpritePool(this.noteLayer, makePulseTexture(app));
  }

  /** 从对象池里取一个特效精灵并设置好这一帧的状态 */
  private placeEffect(
    pool: SpritePool,
    x: number,
    y: number,
    rotation: number,
    scale: number,
    alpha: number,
    tint: number,
  ): void {
    const sprite = pool.next();
    sprite.position.set(x, y);
    sprite.rotation = rotation;
    sprite.scale.set(scale);
    sprite.alpha = Math.min(1, Math.max(0, alpha));
    sprite.tint = tint;
    this.lastFrame.effectsDrawn++;
  }

  /**
   * 按音符类型和评级生成一套打击特效（完全按 age 算，任意时刻 seek 都一致）。
   * 颜色：Perfect 金色 / Good 浅蓝 / Miss 红色。
   */
  private spawnEffect(
    kind: NoteType,
    grade: Grade,
    x: number,
    y: number,
    angle: number,
    age: number,
    screenScale: number,
  ): void {
    const tint = GRADE_COLOR[grade];
    const fade = (p: number, power = 1.4): number => Math.max(0, 1 - p) ** power;
    const outCubic = (t: number): number => 1 - (1 - t) ** 3;

    if (grade === Grade.Miss) {
      const duration = 0.3;
      if (age >= duration) return;
      const p = age / duration;
      this.placeEffect(
        this.fxCrosses,
        x,
        y,
        angle + p * 0.25,
        (0.72 + 0.35 * outCubic(p)) * screenScale,
        fade(p, 1.2) * 0.9,
        tint,
      );
      this.placeEffect(
        this.fxRings,
        x,
        y,
        angle,
        (0.3 + 0.55 * outCubic(p)) * screenScale,
        fade(p, 1.6) * 0.5,
        tint,
      );
      return;
    }

    if (kind === NoteType.Drag) {
      const duration = 0.22;
      if (age >= duration) return;
      const p = age / duration;
      this.placeEffect(
        this.fxRings,
        x,
        y,
        angle,
        (0.22 + 0.68 * outCubic(p)) * screenScale,
        fade(p, 1.6) * 0.8,
        tint,
      );
      if (p < 0.55) {
        const q = p / 0.55;
        this.placeEffect(
          this.fxSparks,
          x,
          y,
          angle + 0.35 * q,
          (0.55 - 0.28 * q) * screenScale,
          (1 - q) * 0.75,
          tint,
        );
      }
      return;
    }

    if (kind === NoteType.Flick) {
      const duration = 0.34;
      if (age >= duration) return;
      const p = age / duration;
      this.placeEffect(
        this.fxFlicks,
        x,
        y,
        angle + (p - 0.35) * 0.7,
        (0.68 + 1.45 * outCubic(p)) * screenScale,
        fade(p, 1.25) * 0.95,
        tint,
      );
      if (p < 0.5) {
        const q = p / 0.5;
        this.placeEffect(
          this.fxSparks,
          x,
          y,
          angle + Math.PI / 4 + q * 0.3,
          (1.05 - 0.6 * q) * screenScale,
          (1 - q) * 0.9,
          tint,
        );
      }
      return;
    }

    if (kind === NoteType.Hold) {
      const duration = 0.36;
      if (age >= duration) return;
      const p = age / duration;
      this.placeEffect(
        this.fxRings,
        x,
        y,
        angle,
        (0.55 + 1.6 * outCubic(p)) * screenScale,
        fade(p, 1.3) * 0.95,
        tint,
      );
      const p2 = (age - 0.05) / duration;
      if (p2 >= 0 && p2 < 1) {
        this.placeEffect(
          this.fxRings,
          x,
          y,
          angle,
          (0.3 + 0.9 * outCubic(p2)) * screenScale,
          fade(p2, 1.5) * 0.6,
          tint,
        );
      }
      if (p < 0.5) {
        const q = p / 0.5;
        this.placeEffect(
          this.fxSparks,
          x,
          y,
          angle,
          (1.1 - 0.55 * q) * screenScale,
          (1 - q) * 0.9,
          tint,
        );
      }
      return;
    }

    // Tap：外扩的双层环 + 一闪而过的四角星芒
    const duration = 0.3;
    if (age >= duration) return;
    const p = age / duration;
    this.placeEffect(
      this.fxRings,
      x,
      y,
      angle,
      (0.45 + 1.35 * outCubic(p)) * screenScale,
      fade(p, 1.35) * 0.95,
      tint,
    );
    if (p < 0.55) {
      const q = p / 0.55;
      this.placeEffect(
        this.fxSparks,
        x,
        y,
        angle + 0.25 * q,
        (1.08 - 0.6 * q) * screenScale,
        (1 - q) * 0.92,
        tint,
      );
    }
  }

  setChart(chart: Chart, textures: LineTextures): void {
    this.lineLayer.removeChildren();
    this.textLayer.removeChildren();

    this.drawOrder = chart.lines
      .map((l, i) => ({ i, z: l.zOrder }))
      .sort((a, b) => a.z - b.z)
      .map((e) => e.i);

    this.lineUnits = textures.unitsByLine;
    this.lineTextureNames = chart.lines.map((l) => l.textureName);
    this.isTextLine = chart.lines.map((l) => l.text.events.length > 0);
    this.lineSprites = [];
    this.textObjects = [];
    this.textFonts = [];
    this.lineScale = [];
    this.lineAlpha = [];
    this.lineAlphaRaw = [];
    this.lineTheta = [];

    for (const [index, line] of chart.lines.entries()) {
      /*
       * 带文字事件的线在 RPE 里只显示文字 —— 它自己的贴图（哪怕填了图）根本不画。
       * 两个独立实现都是这么处理的（kipphi-player 的 hasText 分支、
       * phi-chart-render 的 isText 分支），照着来。
       */
      if (this.isTextLine[index]) {
        this.lineSprites.push(null);
        continue;
      }
      const texture = textures.map.get(line.textureName) ?? this.fallbackLineTex;
      const sprite = new Sprite(texture);
      // anchor 是判定线的旋转/缩放原点，RPE 谱面里几乎都是 [0.5, 0.5]
      sprite.anchor.set(line.anchor[0], line.anchor[1]);
      sprite.visible = false;
      this.lineSprites.push(sprite);
    }

    // 按 zOrder 把精灵挂进同一个图层：谱面里的 zOrder 就是重叠顺序
    for (const index of this.drawOrder) {
      const sprite = this.lineSprites[index];
      if (!sprite) continue;
      this.lineLayer.addChild(sprite);
    }
  }

  /**
   * 解析判定线的世界变换，顺带处理父级链。
   *
   * RPE 的 `father` 是层级变换：子线的位移要按父线的旋转摆到父线坐标系里，
   * 旋转也要累加。谱面里用得很普遍（一个参考谱面 282 条线里有 160 条带父级）。
   */
  private resolveTransforms(chart: Chart, beats: number): LineTransform[] {
    const out: (LineTransform | undefined)[] = new Array(chart.lines.length);
    const visiting = new Uint8Array(chart.lines.length);

    const compute = (index: number): LineTransform => {
      const cached = out[index];
      if (cached) return cached;

      const line: JudgeLine = chart.lines[index];
      const alphaRaw = trackValueAt(line.alpha, beats);
      const local: LineTransform = {
        x: trackValueAt(line.moveX, beats),
        y: trackValueAt(line.moveY, beats),
        // 谱面里存的是角度（正方向 = 屏幕上顺时针），转成 RPE 坐标系里的弧度
        theta: rpeRotateToRadians(trackValueAt(line.rotate, beats)),
        // 多层 alpha 相加后可能超过 255，统一夹到 0~1；负值按隐藏处理
        alpha: Math.min(1, Math.max(0, alphaRaw / 255)),
        alphaRaw,
      };

      let result = local;
      const father = line.father;
      if (father >= 0 && father < chart.lines.length && father !== index && !visiting[father]) {
        visiting[index] = 1;
        const parent = compute(father);
        visiting[index] = 0;
        const cos = Math.cos(parent.theta);
        const sin = Math.sin(parent.theta);
        result = {
          x: parent.x + local.x * cos - local.y * sin,
          y: parent.y + local.x * sin + local.y * cos,
          // 位置永远跟着父线公转；子线自己的角度只有 rotateWithFather=true 才加上父线角度
          theta: (line.rotateWithFather ? parent.theta : 0) + local.theta,
          // alpha 不沿父级相乘：它是每条线自己的属性
          alpha: local.alpha,
          alphaRaw: local.alphaRaw,
        };
      }

      out[index] = result;
      return result;
    };

    const result: LineTransform[] = new Array(chart.lines.length);
    for (let i = 0; i < chart.lines.length; i++) result[i] = compute(i);
    return result;
  }

  /**
   * 某条判定线当前的计算结果。用于调试渲染问题（比如贴图尺寸算得对不对），
   * 也方便自动化验证 —— 标签页不可见时截图不可靠。
   */
  describeLine(index: number): Record<string, unknown> | null {
    if (index < 0 || index >= this.lineTextureNames.length) return null;
    const sprite = this.lineSprites[index];
    const text = this.textObjects[index];
    const units = this.lineUnits[index] ?? DEFAULT_LINE_UNITS;
    const [scaleX, scaleY] = this.lineScale[index] ?? [null, null];
    return {
      texture: this.lineTextureNames[index],
      isTextLine: this.isTextLine[index],
      naturalUnits: [units[0], units[1]],
      // 谱面里写的就是这两个值：1 = 贴图自然大小，负数是镜像
      scaleX,
      scaleY,
      // 只有真的画出来了，屏幕尺寸才有意义（隐藏时精灵里是上一帧的旧值）
      screenWidth: sprite?.visible ? Math.round(sprite.width) : null,
      screenHeight: sprite?.visible ? Math.round(sprite.height) : null,
      x: Math.round((sprite ?? text)?.position.x ?? 0),
      y: Math.round((sprite ?? text)?.position.y ?? 0),
      // 用每帧算出来的值，线隐藏时也能查到当前角度（Sprite.rotation 会停在旧值）；
      // 按谱面里的 RPE 角度输出（正数 = 顺时针）
      rotationDeg: Math.round((-(this.lineTheta[index] ?? 0) * 180) / Math.PI),
      alpha: Number((this.lineAlpha[index] ?? 0).toFixed(3)),
      // 原始累加值：负数表示这条线上的音符被隐藏（和 alpha 夹到 0~1 后的显示值区分开）
      alphaRaw: Number((this.lineAlphaRaw[index] ?? 0).toFixed(3)),
      visible: sprite ? sprite.visible : text ? text.visible : false,
      text: text?.visible ? text.text : null,
      textFont: this.textFonts[index] ?? null,
      textFontUnits: TEXT_FONT_UNITS,
    };
  }

  /**
   * 调试开关：把谱面里「故意藏起来」的音符也画出来。
   * 谱面有两种藏音符的手法：`visibleTime` 为负（上隐/全隐）、音符自身 alpha=0。
   * 排查谱面时打开它，就能看出那些音符原本在哪。
   */
  showAllNotes = false;

  /**
   * 把谱面渲染到 `seconds` 时刻的状态。
   * 传入 `session` 后会按判定状态决定音符画不画、并播打击特效。
   */
  render(chart: Chart, seconds: number, session?: PlaySession): void {
    const width = this.app.screen.width;
    const height = this.app.screen.height;
    const scale = height / PLAYFIELD_HEIGHT;
    const centerX = width / 2;
    const centerY = height / 2;

    const beats = chart.time.beatsAt(seconds);
    const transforms = this.resolveTransforms(chart, beats);
    const lineFloors = chart.lines.map((line) => line.speed.floorAt(beats));

    this.taps.begin();
    this.drags.begin();
    this.flicks.begin();
    this.holdHeads.begin();
    this.holdBodies.begin();
    this.fxRings.begin();
    this.fxSparks.begin();
    this.fxFlicks.begin();
    this.fxCrosses.begin();
    this.fxPulses.begin();

    const stats = this.lastFrame;
    stats.beats = beats;
    stats.linesDrawn = 0;
    stats.texturedLines = 0;
    stats.textsDrawn = 0;
    stats.notesDrawn = 0;
    stats.holdsDrawn = 0;
    stats.effectsDrawn = 0;
    stats.byType = { tap: 0, hold: 0, flick: 0, drag: 0 };
    stats.noteSkips = { alpha: 0, lineAlpha: 0, resolved: 0, notYetVisible: 0, past: 0, culled: 0 };
    stats.bounds = {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    };

    // 屏幕外多留一些余量，避免边缘音符突然消失
    const marginX = width * 0.5;
    const marginY = height * 0.5;
    /** 位置离谱到这个程度就直接不画，免得出现天文数字的坐标 */
    const crazyLimit = width * 40;

    for (const index of this.drawOrder) {
      const line = chart.lines[index];
      const t = transforms[index];
      const sprite = this.lineSprites[index];

      // 判定线的拉伸/缩放完全由扩展的 scaleX/scaleY 决定（1 = 贴图自然大小）
      const scaleXValue = trackValueAt(line.scaleX, beats);
      const scaleYValue = trackValueAt(line.scaleY, beats);
      // 调试信息每帧都记，被隐藏的线也要能查到当前值
      this.lineScale[index] = [scaleXValue, scaleYValue];
      this.lineAlpha[index] = t.alpha;
      this.lineAlphaRaw[index] = t.alphaRaw;
      this.lineTheta[index] = t.theta;

      // 判定线本体的透明度只影响线自己（和线上的文字），**不影响音符**：
      // 游戏里「判定线消失」事件是很常用的手法 —— 线淡出，音符照常飞过来。
      const lineVisible = t.alpha > 0.002;
      const cos = Math.cos(t.theta);
      const sin = Math.sin(t.theta);
      const lineX = centerX + t.x * scale;
      const lineY = centerY - t.y * scale;
      if (!lineVisible) {
        if (sprite) sprite.visible = false;
        const text = this.textObjects[index];
        if (text) text.visible = false;
      } else {
        const tint =
          (((trackValueAt(line.colorR, beats) & 0xff) << 16) |
            ((trackValueAt(line.colorG, beats) & 0xff) << 8) |
            (trackValueAt(line.colorB, beats) & 0xff)) >>>
          0;

        // 判定线本体：贴图的自然尺寸 × 扩展事件的缩放 + 染色
        if (sprite) {
          const units = this.lineUnits[index] ?? [DEFAULT_LINE_UNITS[0], DEFAULT_LINE_UNITS[1]];
          let sizeX = units[0] * scaleXValue * scale;
          let sizeY = units[1] * scaleYValue * scale;

          /*
           * 两条轴的缩放分开算：`scaleX` 是线**长度**的倍数、`scaleY` 是**厚度**的倍数。
           *
           * 幕布类判定线（拿默认线当黑场/白闪，要的就是铺满屏幕）有两种写法：
           * 两个轴都写大 —— 本谱面 0 号线是 `scaleX=100` + `scaleY=200`；
           * 或者只写大纵向 —— 272 号白幕是 `scaleX=1` + `scaleY=300`
           * （默认 `line.png` 本身有约 3 屏长，长度不放大也够横着盖满）。
           * 两种写法画出来都是整屏幕布。
           *
           * 上限按轴各限「3 屏」，纯粹是防止包围盒变成天文数字的安全网：
           * 按轴而不是等比，铺满屏幕的细长条才不会被压成一根细棍。
           */
          const maxX = width * 3;
          const maxY = height * 3;
          sizeX = Math.max(-maxX, Math.min(maxX, sizeX));
          sizeY = Math.max(-maxY, Math.min(maxY, sizeY));

          // 负的缩放值在 RPE 里是「绕 anchor 镜像」，这里把符号一起交给精灵
          if (
            Math.abs(lineX) > crazyLimit ||
            Math.abs(lineY) > crazyLimit ||
            Math.abs(sizeX) < 0.5 ||
            Math.abs(sizeY) < 0.5
          ) {
            sprite.visible = false;
          } else {
            sprite.visible = true;
            sprite.position.set(lineX, lineY);
            sprite.rotation = -t.theta;
            sprite.scale.set(sizeX / sprite.texture.width, sizeY / sprite.texture.height);
            sprite.alpha = t.alpha;
            sprite.tint = tint;
            if (line.textureName !== 'line.png') stats.texturedLines++;
            stats.linesDrawn++;
          }
        }

        // 判定线上的文字（带文字事件的线只画这个）
        const textEvent = textEventAt(line.text, beats);
        const label = textAt(line.text, beats);
        let textObj = this.textObjects[index];
        if (!label) {
          if (textObj) textObj.visible = false;
        } else {
          if (!textObj) {
            textObj = new Text({ text: label, style: TEXT_STYLE });
            textObj.anchor.set(0.5);
            this.textLayer.addChild(textObj);
            this.textObjects[index] = textObj;
          } else if (textObj.text !== label) {
            textObj.text = label;
          }
          // 谱面里写的字体（cmdysj、Cambria Math…）多半没装，装了就用得上
          const family = textEvent?.font.replace(/["']/g, '').trim() ?? '';
          const fontFamily = family ? `"${family}", ${TEXT_FONT_FALLBACK}` : TEXT_FONT_FALLBACK;
          if (this.textFonts[index] !== fontFamily) {
            this.textFonts[index] = fontFamily;
            textObj.style.fontFamily = fontFamily;
          }
          const base = (TEXT_FONT_UNITS * scale) / TEXT_BASE_FONT_PX;
          const scaleX = Math.min(Math.abs(scaleXValue), TEXT_MAX_SCALE);
          const scaleY = Math.min(Math.abs(scaleYValue), TEXT_MAX_SCALE);
          textObj.visible = true;
          textObj.position.set(lineX, lineY);
          textObj.rotation = -t.theta;
          textObj.scale.set(base * scaleX, base * scaleY);
          textObj.alpha = t.alpha;
          textObj.tint = tint;
          stats.textsDrawn++;
        }
      }

      const lineFloor = lineFloors[index];
      const a = 0.008; // 跳过几乎不可见的音符

      const project = (lx: number, ly: number): [number, number] => [
        centerX + (t.x + lx * cos - ly * sin) * scale,
        centerY - (t.y + lx * sin + ly * cos) * scale,
      ];

      for (const note of line.notes) {
        // 音符自身的 alpha 为 0 = 作者把它藏起来了（调试开关可以无视）
        if (note.alpha <= a && !this.showAllNotes) {
          stats.noteSkips.alpha++;
          continue;
        }

        // RPE 的负 alpha 是特殊约定：不仅让线隐形，还把这根线上的音符一起藏掉
        // （《Ж》之类的谱面用它做音符闪烁 / 隐形音符效果）。正数 alpha 不影响音符。
        // 这个判断要在「已判定」分支之前：正在按的长条和判定特效也要跟着藏。
        if (t.alphaRaw < 0 && !this.showAllNotes) {
          stats.noteSkips.lineAlpha++;
          continue;
        }

        const runtime = session?.runtimeOf(note);
        const isHold = note.type === NoteType.Hold;
        const dir = note.above ? 1 : -1;
        const localX = note.positionX;

        // 音符相对判定线的偏移：floor 差 × 音符自身速度 + yOffset
        const offsetFor = (noteBeats: number) =>
          (line.speed.floorAt(noteBeats) - lineFloor) * note.speed + note.yOffset;

        // 已经判定过：大部分音符本身不再画，只在判定瞬间播打击特效；
        // 但断掉 / 漏掉的长条要一直压暗走到尾巴，不能点一下就整根消失
        const missedHoldRemaining =
          runtime?.resolved === true &&
          !runtime.holding &&
          isHold &&
          runtime.grade === Grade.Miss &&
          beats <= note.endBeats;
        // Drag 命中后也别提前消失：让它一直走到判定线（长条 Drag 则到尾巴）
        const resolvedDragRemaining =
          runtime?.resolved === true &&
          !runtime.holding &&
          note.type === NoteType.Drag &&
          beats <= note.endBeats;
        if (runtime?.resolved && !runtime.holding) {
          const age = seconds - runtime.resolvedAt;
          if (age >= 0 && age < EFFECT_MAX_SECONDS) {
            const [ex, ey] = project(localX, dir * note.yOffset);
            if (ex > -marginX && ex < width + marginX && ey > -marginY && ey < height + marginY) {
              this.spawnEffect(note.type, runtime.grade, ex, ey, -t.theta, age, scale);
            }
          }
          if (!missedHoldRemaining && !resolvedDragRemaining) {
            stats.noteSkips.resolved++;
            continue;
          }
        }

        // visibleBeats 为 Infinity 表示全程可见，不能直接拿来比较。
        // 负数 visibleTime 同理：作者就是在写「这个音符别出现」
        if (!this.showAllNotes && Number.isFinite(note.visibleBeats) && beats < note.visibleBeats) {
          stats.noteSkips.notYetVisible++;
          continue;
        }
        // 已经越过线就收起（长按持续到结束）—— 假音符也是到这里就消失
        if (beats > note.endBeats) {
          stats.noteSkips.past++;
          continue;
        }

        // 头部到达后钉在判定线上，尾部继续靠近 —— 长按条因此会逐帧缩短
        const headOffset = beats >= note.startBeats ? note.yOffset : offsetFor(note.startBeats);
        const tailOffset = isHold
          ? beats >= note.endBeats
            ? note.yOffset
            : offsetFor(note.endBeats)
          : headOffset;

        const noteWidth = NOTE_WIDTH * note.size;
        const noteHeightPx = (note.type === NoteType.Drag ? DRAG_HEIGHT : NOTE_HEIGHT) * scale;

        const [sx, sy] = project(localX, dir * headOffset);
        if (sx < -marginX || sx > width + marginX || sy < -marginY || sy > height + marginY) {
          stats.noteSkips.culled++;
          continue;
        }

        /*
         * Below 音符相对判定线翻转 180°（RPE/参考实现都是这么画的）：
         * 判定线转到 90° 时，Below 音符的朝向应该再转过身来。长按条的
         * 渐变方向也跟着这个角度走 —— 头那端实、远端虚。
         */
        const noteAngle = -t.theta + (note.above ? 0 : Math.PI);

        // 音符只受自己 alpha 影响（不受判定线透明度影响）；假音符也不做半透明处理。
        // 断掉 / 漏掉但还没走到尾巴的长条压暗显示。
        const baseAlpha = this.showAllNotes ? Math.max(note.alpha, 0.55) : note.alpha;
        const displayAlpha =
          missedHoldRemaining && !this.showAllNotes ? baseAlpha * MISSED_HOLD_ALPHA : baseAlpha;

        // 长按条本体
        if (isHold && Math.abs(tailOffset - headOffset) > 0.5) {
          const [tx, ty] = project(localX, dir * tailOffset);
          const body = this.holdBodies.next();
          body.position.set((sx + tx) / 2, (sy + ty) / 2);
          body.rotation = noteAngle;
          body.width = noteWidth * scale;
          body.height = Math.hypot(sx - tx, sy - ty);
          body.alpha = displayAlpha;
        }

        const pool =
          note.type === NoteType.Hold
            ? this.holdHeads
            : note.type === NoteType.Drag
              ? this.drags
              : note.type === NoteType.Flick
                ? this.flicks
                : this.taps;

        const noteSprite = pool.next();
        noteSprite.position.set(sx, sy);
        noteSprite.rotation = noteAngle;
        noteSprite.width = noteWidth * scale;
        noteSprite.height = noteHeightPx;
        noteSprite.alpha = displayAlpha;

        // 长按按住期间：每半拍在判定线位置冒一个小脉冲环（颜色跟头部评级走）
        if (isHold && runtime?.holding && beats >= note.startBeats) {
          const [hx, hy] = project(localX, dir * note.yOffset);
          const pulseRaw = (beats - note.startBeats) / 0.5;
          const phase = pulseRaw - Math.floor(pulseRaw);
          this.placeEffect(
            this.fxPulses,
            hx,
            hy,
            -t.theta,
            (0.22 + 0.62 * phase) * scale,
            (1 - phase) * 0.55,
            GRADE_COLOR[runtime.grade] ?? GRADE_COLOR[Grade.Perfect],
          );
        }

        stats.notesDrawn++;
        if (isHold) stats.holdsDrawn++;
        stats.bounds.minX = Math.min(stats.bounds.minX, sx);
        stats.bounds.maxX = Math.max(stats.bounds.maxX, sx);
        stats.bounds.minY = Math.min(stats.bounds.minY, sy);
        stats.bounds.maxY = Math.max(stats.bounds.maxY, sy);
        if (note.type === NoteType.Hold) stats.byType.hold++;
        else if (note.type === NoteType.Drag) stats.byType.drag++;
        else if (note.type === NoteType.Flick) stats.byType.flick++;
        else stats.byType.tap++;
      }
    }

    this.taps.end();
    this.drags.end();
    this.flicks.end();
    this.holdHeads.end();
    this.holdBodies.end();
    this.fxRings.end();
    this.fxSparks.end();
    this.fxFlicks.end();
    this.fxCrosses.end();
    this.fxPulses.end();
  }
}
