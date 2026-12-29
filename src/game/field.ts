import { resolveLineTransform, type LineTransform } from '../chart/transform';
import type { Chart } from '../chart/types';

/** RPE / Phigros 的设计画布：1350×900 */
export const PLAYFIELD_WIDTH = 1350;
export const PLAYFIELD_HEIGHT = 900;

export interface LocalPoint {
  /** 沿判定线方向（RPE 单位） */
  x: number;
  /** 垂直于判定线方向，离判定线的距离（RPE 单位） */
  y: number;
}

/**
 * 判定层需要的几何查询：把屏幕触点的坐标换算到判定线的局部坐标。
 *
 * 坐标约定和渲染层完全一致。
 */
export interface JudgeField {
  localPoint(lineIndex: number, seconds: number, screenX: number, screenY: number): LocalPoint | null;
}

/**
 * 渲染 / 判定的视口布局：
 * - `fit`：按高度 fit 进 1350×900 设计比例，宽屏两侧留黑边（桌面端 / 网页版）；
 * - `fullscreen`：手机官方布局 —— 横向铺满 1350，纵向铺满 900（两个方向分别缩放），
 *   跟 Phigros / kipphi-player 一样占满整块屏幕，不缩放成中间一条 3:2 画面。
 */
export type PlayfieldLayout = 'fit' | 'fullscreen';

/**
 * 渲染视口的判定线几何。
 *
 * 手机触屏的「垂直判定」就是用它算的：把触点换到判定线局部坐标后，
 * 看它沿判定线方向离音符的 `positionX` 有多远（判定带半宽见
 * `JUDGMENT.touchBandHalf`）；垂直判定线方向是无限长的，只看沿线的距离。
 *
 * 局部坐标的缩放和官方 / kipphi 一致：判定线在自己的局部坐标系里按
 * `scaleX`（手机全屏时是屏幕宽 / 1350）统一缩放，所以旋转后的判定带
 * 在屏幕上始终和画出来的音符对齐；判定线原点的世界坐标则按 `scaleX/scaleY`
 * 分别缩放。
 */
export class Playfield implements JudgeField {
  private chart: Chart | null = null;
  private width = 0;
  private height = 0;
  private layout: PlayfieldLayout = 'fit';
  /**
   * 判定线变换缓存（秒 + 线号）。判定时同一帧会拿当前时刻 / 窗口起点 / 中点
   * 反复查询很多音符，缓存起来不用每次都顺着父级链重算。
   */
  private readonly poseCache = new Map<string, LineTransform | null>();

  setChart(chart: Chart | null): void {
    this.chart = chart;
    this.poseCache.clear();
  }

  setViewport(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  setLayout(layout: PlayfieldLayout): void {
    this.layout = layout;
  }

  get viewportWidth(): number {
    return this.width;
  }

  get viewportHeight(): number {
    return this.height;
  }

  get centerX(): number {
    return this.width / 2;
  }

  get centerY(): number {
    return this.height / 2;
  }

  /** 判定线世界坐标 / 精灵尺寸用的横向缩放 */
  get scaleX(): number {
    if (this.width <= 0 || this.height <= 0) return 0;
    return this.layout === 'fullscreen'
      ? this.width / PLAYFIELD_WIDTH
      : this.height / PLAYFIELD_HEIGHT;
  }

  /** 判定线世界坐标用的纵向缩放（两种布局都是按高度铺满 900） */
  get scaleY(): number {
    if (this.width <= 0 || this.height <= 0) return 0;
    return this.height / PLAYFIELD_HEIGHT;
  }

  /** 判定线原点的屏幕坐标 */
  lineOrigin(t: LineTransform): { x: number; y: number } {
    return {
      x: this.centerX + t.x * this.scaleX,
      y: this.centerY - t.y * this.scaleY,
    };
  }

  /**
   * 判定线局部坐标 (lx, ly) 的屏幕位置。
   *
   * 局部 x / y 分别乘 scaleX / scaleY 后再旋转（和官方 / kipphi 的非等比
   * 视口一致）；fit 布局下两个缩放相等，就是普通的等比投影。
   */
  project(t: LineTransform, lx: number, ly: number): { x: number; y: number } {
    const origin = this.lineOrigin(t);
    const ax = lx * this.scaleX;
    const ay = ly * this.scaleY;
    const cos = Math.cos(t.theta);
    const sin = Math.sin(t.theta);
    return {
      x: origin.x + ax * cos - ay * sin,
      y: origin.y - (ax * sin + ay * cos),
    };
  }

  private poseAt(lineIndex: number, seconds: number): LineTransform | null {
    const chart = this.chart;
    if (!chart) return null;
    const key = `${seconds}:${lineIndex}`;
    if (this.poseCache.has(key)) return this.poseCache.get(key) ?? null;
    if (this.poseCache.size > 1024) this.poseCache.clear();
    const pose = resolveLineTransform(chart, lineIndex, chart.time.beatsAt(seconds));
    this.poseCache.set(key, pose);
    return pose;
  }

  localPoint(
    lineIndex: number,
    seconds: number,
    screenX: number,
    screenY: number,
  ): LocalPoint | null {
    const chart = this.chart;
    if (!chart || this.width <= 0 || this.height <= 0) return null;
    if (lineIndex < 0 || lineIndex >= chart.lines.length) return null;

    const t = this.poseAt(lineIndex, seconds);
    if (!t) return null;

    // 局部坐标系（旋转 / 判定带）在手机全屏布局下仍按横向比例 scaleX 统一缩放，
    // 这样旋转后的判定带和画出来的判定线始终对得上。
    const scale = this.scaleX;
    const origin = this.lineOrigin(t);
    const ux = (screenX - origin.x) / scale;
    // 屏幕 y 轴向下，RPE 坐标 y 轴向上
    const uy = -(screenY - origin.y) / scale;
    const cos = Math.cos(t.theta);
    const sin = Math.sin(t.theta);

    return {
      x: ux * cos + uy * sin,
      y: -ux * sin + uy * cos,
    };
  }
}
