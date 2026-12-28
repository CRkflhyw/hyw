import { rpeRotateToRadians, trackValueAt } from './parse';
import type { Chart, JudgeLine } from './types';

/**
 * 判定线在世界坐标（RPE 坐标，y 轴向上）里的变换。
 *
 * 渲染层和判定层共用这一份，保证「画出来的判定线」和「判定的判定带」永远是同一个位置。
 */
export interface LineTransform {
  x: number;
  y: number;
  /** 弧度 */
  theta: number;
  /** 0~1，用于线和文字显示 */
  alpha: number;
  /** 累加后的原始透明度（可能为负：RPE 用负数表示隐藏这条线上的音符） */
  alphaRaw: number;
}

function localTransform(line: JudgeLine, beats: number): LineTransform {
  const alphaRaw = trackValueAt(line.alpha, beats);
  return {
    x: trackValueAt(line.moveX, beats),
    y: trackValueAt(line.moveY, beats),
    // 谱面里存的是角度（正方向 = 屏幕上顺时针），转成 RPE 坐标系里的弧度
    theta: rpeRotateToRadians(trackValueAt(line.rotate, beats)),
    // 多层 alpha 相加后可能超过 255，统一夹到 0~1；负值按隐藏处理
    alpha: Math.min(1, Math.max(0, alphaRaw / 255)),
    alphaRaw,
  };
}

function combine(child: JudgeLine, local: LineTransform, parent: LineTransform): LineTransform {
  const cos = Math.cos(parent.theta);
  const sin = Math.sin(parent.theta);
  return {
    x: parent.x + local.x * cos - local.y * sin,
    y: parent.y + local.x * sin + local.y * cos,
    // 位置永远跟着父线公转；子线自己的角度只有 rotateWithFather=true 才加上父线角度
    theta: (child.rotateWithFather ? parent.theta : 0) + local.theta,
    // alpha 不沿父级相乘：它是每条线自己的属性
    alpha: local.alpha,
    alphaRaw: local.alphaRaw,
  };
}

/** 解析整张谱面在 beats 时刻所有判定线的世界变换（含父级链）。 */
export function resolveLineTransforms(chart: Chart, beats: number): LineTransform[] {
  const out: (LineTransform | undefined)[] = new Array(chart.lines.length);
  const visiting = new Uint8Array(chart.lines.length);

  const compute = (index: number): LineTransform => {
    const cached = out[index];
    if (cached) return cached;
    const line = chart.lines[index];
    const local = localTransform(line, beats);
    let result = local;
    const father = line.father;
    if (father >= 0 && father < chart.lines.length && father !== index && !visiting[father]) {
      visiting[index] = 1;
      result = combine(line, local, compute(father));
      visiting[index] = 0;
    }
    out[index] = result;
    return result;
  };

  for (let i = 0; i < chart.lines.length; i++) compute(i);
  return out as LineTransform[];
}

/**
 * 只算一条判定线（含它的父级链）在 beats 时刻的世界变换。
 *
 * 判定层每次判定要查很多次，不能像整张谱面那样给每条线分配数组；这里只顺着父级链
 * 走一遍，不分配与谱面线数成正比的临时数组。
 */
export function resolveLineTransform(
  chart: Chart,
  index: number,
  beats: number,
): LineTransform | null {
  if (index < 0 || index >= chart.lines.length) return null;

  // 子线 -> 父线 -> … -> 最顶层；遇到环就停（和整张解析时的 visiting 保护一致）
  const chain: number[] = [];
  let cur = index;
  while (cur >= 0 && cur < chart.lines.length && !chain.includes(cur)) {
    chain.push(cur);
    const father = chart.lines[cur].father;
    if (father >= 0 && father < chart.lines.length && father !== cur && !chain.includes(father)) {
      cur = father;
    } else {
      break;
    }
  }

  // 从最顶层往下算
  let result: LineTransform | null = null;
  for (let k = chain.length - 1; k >= 0; k--) {
    const i = chain[k];
    const line = chart.lines[i];
    const local = localTransform(line, beats);
    // 链尾（最顶层）没有可用的父线；其余节点直接接上已经算好的父线
    const isTop = k === chain.length - 1;
    const hasValidFather =
      !isTop &&
      line.father >= 0 &&
      line.father < chart.lines.length &&
      line.father !== i &&
      line.father === chain[k + 1];
    result = hasValidFather && result ? combine(line, local, result) : local;
  }
  return result;
}
