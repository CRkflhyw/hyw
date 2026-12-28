import { resolveLineTransform, type LineTransform } from '../chart/transform';
import type { Chart } from '../chart/types';

/** RPE 坐标里 playfield 的高度固定是 900；渲染层按画布高度铺满 */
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
 * 坐标约定和渲染层完全一致：判定线世界坐标 (x, y) 以屏幕中心为原点、
 * 按画布高度 / 900 缩放；theta 是 RPE 坐标里的弧度（y 轴向上）。
 */
export interface JudgeField {
  localPoint(lineIndex: number, seconds: number, screenX: number, screenY: number): LocalPoint | null;
}

/**
 * 渲染视口的判定线几何。
 *
 * 手机触屏的「垂直判定」就是用它算的：把触点换到判定线局部坐标后，
 * 看它沿判定线方向离音符的 `positionX` 有多远（判定带半宽见
 * `JUDGMENT.touchBandHalf`）；垂直判定线方向是无限长的，只看沿线的距离。
 */
export class Playfield implements JudgeField {
  private chart: Chart | null = null;
  private width = 0;
  private height = 0;
  /** 最近一次查询的时刻对应的拍数与各线变换缓存（同一帧 / 同一事件里多次查询直接复用） */
  private cacheSeconds = Number.NaN;
  private cacheBeats = 0;
  private readonly poseCache = new Map<number, LineTransform | null>();

  setChart(chart: Chart | null): void {
    this.chart = chart;
    this.poseCache.clear();
    this.cacheSeconds = Number.NaN;
  }

  setViewport(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  private poseAt(lineIndex: number, seconds: number): LineTransform | null {
    const chart = this.chart;
    if (!chart) return null;
    if (seconds !== this.cacheSeconds) {
      this.cacheSeconds = seconds;
      this.cacheBeats = chart.time.beatsAt(seconds);
      this.poseCache.clear();
    }
    let pose = this.poseCache.get(lineIndex);
    if (pose === undefined) {
      pose = resolveLineTransform(chart, lineIndex, this.cacheBeats);
      this.poseCache.set(lineIndex, pose);
    }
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

    const scale = this.height / PLAYFIELD_HEIGHT;
    const ux = (screenX - this.width / 2) / scale - t.x;
    // 屏幕 y 轴向下，RPE 坐标 y 轴向上
    const uy = -(screenY - this.height / 2) / scale - t.y;
    const cos = Math.cos(t.theta);
    const sin = Math.sin(t.theta);

    return {
      x: ux * cos + uy * sin,
      y: -ux * sin + uy * cos,
    };
  }
}
