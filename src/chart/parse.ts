import { makeEasing } from './easing';
import {
  NoteType,
  type BpmPointData,
  type BpmSegment,
  type Chart,
  type ChartDataRPE,
  type ColorEventData,
  type EventData,
  type EventLayerData,
  type EventTrack,
  type JudgeLine,
  type JudgeLineData,
  type Note,
  type NoteData,
  type SpeedTrack,
  type TextEventData,
  type TextKeyframe,
  type TextTrack,
  type TimeMap,
  type TimeT,
} from './types';

/** RPE 坐标：速度 1 时音符每秒移动 120 个单位（见格式文档「每个单位代表每秒下降120px」） */
const PX_PER_SPEED_UNIT = 120;

/**
 * RPE 的旋转角是角度制，**正方向在屏幕上顺时针**（和 PhiEdit、kipphi-player、
 * phi-chart-render 都一致：旋转 90° 时线的 +x 端朝下）。
 *
 * 渲染层按 RPE 坐标（y 轴向上）做数学旋转，标准的正角是逆时针，所以这里取负号。
 */
export function rpeRotateToRadians(degrees: number): number {
  return (-degrees * Math.PI) / 180;
}

/** visibleTime 大于等于这个值表示音符全程可见 */
const VISIBLE_ALWAYS = 90000;

/** 三元组转拍数 */
export function beatOf(t: TimeT): number {
  return t[0] + t[1] / t[2];
}

export function buildTimeMap(list: BpmPointData[] | undefined): TimeMap {
  const points = (list ?? [])
    .map((p) => ({ beats: beatOf(p.startTime), bpm: p.bpm }))
    .filter((p) => Number.isFinite(p.beats) && p.bpm > 0)
    .sort((a, b) => a.beats - b.beats);

  if (points.length === 0) points.push({ beats: 0, bpm: 120 });
  // 保证 0 拍处一定有 BPM，负数拍由第一段外推
  if (points[0].beats > 0) points.unshift({ beats: 0, bpm: points[0].bpm });

  const segments: BpmSegment[] = [];
  let seconds = 0;
  for (let i = 0; i < points.length; i++) {
    const cur = points[i];
    const prev = segments[segments.length - 1];
    if (prev) seconds = prev.seconds + (cur.beats - prev.beats) * (60 / prev.bpm);
    segments.push({ beats: cur.beats, seconds, bpm: cur.bpm });
  }

  const secondsAt = (beats: number): number => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].beats <= beats) lo = mid;
      else hi = mid - 1;
    }
    const seg = segments[lo];
    return seg.seconds + (beats - seg.beats) * (60 / seg.bpm);
  };

  const beatsAt = (seconds: number): number => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].seconds <= seconds) lo = mid;
      else hi = mid - 1;
    }
    const seg = segments[lo];
    return seg.beats + (seconds - seg.seconds) / (60 / seg.bpm);
  };

  return { segments, secondsAt, beatsAt };
}

/**
 * 把一组事件编译成可快速求值的通道。
 *
 * 求值规则：取最后一个「已经开始」的事件；超过它的 endTime 就取 end 值；
 * 在第一个事件开始之前取第一个事件的 start 值。
 */
function buildTrack(events: EventData[] | undefined, defaultValue: number): EventTrack {
  if (!events || events.length === 0) return { events: [], defaultValue };

  const parsed = events
    .map((e) => {
      const startBeats = beatOf(e.startTime);
      return {
        startBeats,
        endBeats: Math.max(beatOf(e.endTime), startBeats),
        start: e.start,
        end: e.end,
        ease: makeEasing(e),
      };
    })
    .sort((a, b) => a.startBeats - b.startBeats);

  return { events: parsed, defaultValue };
}

export function trackValueAt(track: EventTrack, beats: number): number {
  // 多层事件层：RPE 里各层是叠加的（位移/旋转/透明度都相加），
  // 不是「最后一个事件覆盖前面的」。
  if (track.layers && track.layers.length > 0) {
    let value = 0;
    for (const layer of track.layers) value += trackValueAt(layer, beats);
    return value;
  }

  const events = track.events;
  if (events.length === 0) return track.defaultValue;
  if (beats < events[0].startBeats) return events[0].start;

  let lo = 0;
  let hi = events.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (events[mid].startBeats <= beats) lo = mid;
    else hi = mid - 1;
  }

  const ev = events[lo];
  if (beats >= ev.endBeats) return ev.end;
  const span = ev.endBeats - ev.startBeats;
  if (span <= 0) return ev.end;
  return ev.start + (ev.end - ev.start) * ev.ease((beats - ev.startBeats) / span);
}

/**
 * 速度值通道。
 *
 * 两个坑：
 * 1. RPE 的速度事件之间是**空档期**，空档里速度保持为上一个事件的结束值，不会爬向下一个事件的起始值。
 *    谱面里很常见「0~1 拍速度 0，然后 103.75 拍才开始有速度」，这中间必须一直是 0。
 * 2. 事件端点处的值是有歧义的（左极限≠右极限）。积分时左端点要取**段内的右极限**、
 *    右端点要取**段内的左极限**，否则会把跳变当成斜坡。
 */
function buildSpeedValueAt(
  layerEvents: readonly (EventData[] | undefined)[],
  time: TimeMap,
) {
  type SpeedValueAt = (beats: number, exclusive?: boolean) => number;
  const layers: SpeedValueAt[] = [];

  for (const events of layerEvents) {
    if (!events || events.length === 0) continue;

    const parsed = events
      .map((e) => {
        const startBeats = beatOf(e.startTime);
        const endBeats = Math.max(beatOf(e.endTime), startBeats);
        return {
          startBeats,
          endBeats,
          start: e.start,
          end: e.end,
          startSeconds: time.secondsAt(startBeats),
          endSeconds: time.secondsAt(endBeats),
        };
      })
      .sort((a, b) => a.startBeats - b.startBeats);

    /**
     * @param exclusive true 表示只看「起点严格早于 beats」的事件，即取左极限
     */
    layers.push((beats: number, exclusive = false): number => {
      const cmp = (b: number) => (exclusive ? b < beats : b <= beats);

      let lo = -1;
      let hi = parsed.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (cmp(parsed[mid].startBeats)) lo = mid;
        else hi = mid - 1;
      }

      // 第一个事件开始之前的取值就是它的 start
      if (lo < 0) return parsed[0].start;

      const ev = parsed[lo];
      // 落在空档或事件末尾之后：保持到该事件的结束值
      if (beats >= ev.endBeats) return ev.end;

      const span = ev.endSeconds - ev.startSeconds;
      if (span <= 0) return ev.end;
      // 速度在事件内按时间线性变化
      const t = (time.secondsAt(beats) - ev.startSeconds) / span;
      return ev.start + (ev.end - ev.start) * t;
    });
  }

  if (layers.length === 0) return () => 0;
  if (layers.length === 1) return layers[0];
  // 每个事件层的速度也是相加的（和 phi-chart-render 的 _speed 累加一致）
  return (beats: number, exclusive = false): number => {
    let value = 0;
    for (const layer of layers) value += layer(beats, exclusive);
    return value;
  };
}

/**
 * 构造判定线的 floor position 通道。
 *
 * floor position 是「音符在这条判定线上已经走过的距离」，单位是 RPE 坐标：
 *   F(b) = 120 × ∫₀^{t(b)} S(τ) dτ
 *
 * 速度在每两个速度事件之间随时间线性变化，所以把时间轴按「速度事件边界 + BPM 变化点」
 * 切成若干段之后，每段内 F 就是拍数的二次函数，可以精确求值而不必数值积分。
 */
function buildSpeedTrack(
  layerEvents: readonly (EventData[] | undefined)[],
  time: TimeMap,
  endBeats: number,
): SpeedTrack {
  const speedValueAt = buildSpeedValueAt(layerEvents, time);

  const breakpoints = new Set<number>([0, endBeats]);
  for (const events of layerEvents) {
    for (const e of events ?? []) {
      breakpoints.add(beatOf(e.startTime));
      breakpoints.add(Math.max(beatOf(e.endTime), beatOf(e.startTime)));
    }
  }
  // BPM 变化点也要切开，段内每拍秒数才是常数
  for (const seg of time.segments) breakpoints.add(seg.beats);

  const bounds = [...breakpoints].filter((b) => Number.isFinite(b) && b >= 0).sort((a, b) => a - b);

  const segments: {
    b0: number;
    b1: number;
    f0: number;
    s0: number;
    s1: number;
    spb: number;
  }[] = [];
  let floor = 0;
  for (let i = 0; i < bounds.length - 1; i++) {
    const b0 = bounds[i];
    const b1 = bounds[i + 1];
    if (!(b1 > b0)) continue;
    // 段内的值：左端点取右极限，右端点取左极限
    const s0 = speedValueAt(b0, false);
    const s1 = speedValueAt(b1, true);
    const spb = (time.secondsAt(b1) - time.secondsAt(b0)) / (b1 - b0);
    segments.push({ b0, b1, f0: floor, s0, s1, spb });
    floor += PX_PER_SPEED_UNIT * spb * (b1 - b0) * ((s0 + s1) / 2);
  }

  // 最后补一段速度恒定的尾巴，让超过谱面末尾的求值也能精确外推
  const last = segments[segments.length - 1];
  if (last) {
    const tailStart = last.b1;
    const s = speedValueAt(tailStart, false);
    const spb = 60 / time.segments[time.segments.length - 1].bpm;
    segments.push({ b0: tailStart, b1: tailStart + 1024, f0: floor, s0: s, s1: s, spb });
  } else {
    segments.push({ b0: 0, b1: 1024, f0: 0, s0: 0, s1: 0, spb: 0.5 });
  }

  const floorAt = (beats: number): number => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].b0 <= beats) lo = mid;
      else hi = mid - 1;
    }
    const seg = segments[lo];
    const dx = beats - seg.b0;
    const k = (seg.s1 - seg.s0) / (seg.b1 - seg.b0);
    return seg.f0 + PX_PER_SPEED_UNIT * seg.spb * (seg.s0 * dx + (k * dx * dx) / 2);
  };

  return { segments, floorAt };
}

function parseNote(
  data: NoteData,
  time: TimeMap,
): Note {
  const startBeats = beatOf(data.startTime);
  const endBeats = Math.max(beatOf(data.endTime), startBeats);
  const visibleTime = data.visibleTime;

  const visibleBeats =
    visibleTime === undefined || visibleTime === null || visibleTime >= VISIBLE_ALWAYS
      ? Infinity
      : visibleTime < 0
        ? // 负数 visibleTime 是作者故意让音符整段不出现；用一个永远到不了的拍数，
          // 不能直接算成「start 之后多少拍」，否则长按条中途又会冒出来
          Number.MAX_VALUE
        : time.beatsAt(time.secondsAt(startBeats) - visibleTime);

  return {
    type: data.type as NoteType,
    startBeats,
    endBeats,
    positionX: data.positionX ?? 0,
    yOffset: data.yOffset ?? 0,
    speed: data.speed ?? 1,
    size: data.size ?? 1,
    // 实测数据里 1 表示上方；文档注明 2 表示下方，0 也按下处理
    above: data.above === 1,
    alpha: Math.min(1, Math.max(0, (data.alpha ?? 255) / 255)),
    isFake: data.isFake === 1,
    visibleBeats,
  };
}

/** 把 [r,g,b] 形式的颜色事件拆成单通道的数字通道 */
function buildColorTrack(
  events: ColorEventData[] | undefined,
  channel: number,
  defaultValue: number,
): EventTrack {
  if (!events || events.length === 0) return { events: [], defaultValue };

  const parsed = events
    .map((e) => {
      const startBeats = beatOf(e.startTime);
      return {
        startBeats,
        endBeats: Math.max(beatOf(e.endTime), startBeats),
        start: Array.isArray(e.start) ? (e.start[channel] ?? defaultValue) : defaultValue,
        end: Array.isArray(e.end) ? (e.end[channel] ?? defaultValue) : defaultValue,
        ease: makeEasing(e),
      };
    })
    .sort((a, b) => a.startBeats - b.startBeats);

  return { events: parsed, defaultValue };
}

/** 文字通道。文字不做插值，只按事件顺序切换。 */
function buildTextTrack(events: TextEventData[] | undefined): TextTrack {
  if (!events || events.length === 0) return { events: [] };
  const parsed = events
    .map((e) => {
      const startBeats = beatOf(e.startTime);
      const text = String(e.start ?? '');
      const endText = String(e.end ?? '');
      return {
        startBeats,
        endBeats: Math.max(beatOf(e.endTime), startBeats),
        text,
        endText,
        // start 空、end 非空 = RPE 的「打字机」，随时间一个字一个字露出来
        typewriter: text === '' && endText !== '',
        font: String(e.font ?? ''),
        ease: makeEasing(e),
      };
    })
    // 全空的文字事件是用来「清掉」判定线上已有的文字的，不能过滤掉
    .sort((a, b) => a.startBeats - b.startBeats);
  return { events: parsed };
}

/** `beats` 时刻生效的文字事件，没有就是 null */
export function textEventAt(track: TextTrack, beats: number): TextKeyframe | null {
  // 找最后一个已经开始的事件；它会一直生效到下一个事件开始 ——
  // 谱面里写的 endTime 管的是「文字什么时候换成 endText」，不管消失
  for (let i = track.events.length - 1; i >= 0; i--) {
    const e = track.events[i];
    if (beats >= e.startBeats) return e;
  }
  return null;
}

/** 打字机效果：按缓动进度逐字显示 endText */
function typewriterAt(e: TextKeyframe, beats: number): string {
  const span = e.endBeats - e.startBeats;
  if (span <= 0 || e.endText.length <= 1) return e.endText;
  const progress = Math.min(Math.max((beats - e.startBeats) / span, 0), 1);
  // 弹性 / 回弹缓动会冲出 0~1，不夹一下会切出负下标或整段提前显示
  const eased = Math.min(1, Math.max(0, e.ease(progress)));
  const index = Math.floor(eased * (e.endText.length - 1));
  return e.endText.slice(0, index + 1);
}

/** `beats` 时刻这条判定线上该显示的文字，没有（或被清掉）返回 null */
export function textAt(track: TextTrack, beats: number): string | null {
  const event = textEventAt(track, beats);
  if (!event) return null;
  const text = event.typewriter
    ? typewriterAt(event, beats)
    : // 到 endTime 的那一帧就已经是 end 了（和参考实现的边界一致）
      beats < event.endBeats
      ? event.text
      : event.endText;
  return text === '' ? null : text;
}

/**
 * 把多层事件层叠加起来。空层（null）跳过。
 *
 * 关键：RPE 的多个事件层是**逐层相加**的，不能把所有事件摊平成一个事件表。
 * 摊平后「最后开始的事件」会覆盖别的层 —— 实测谱面里后面的空层会写一个
 * 0 值事件，把第 0 层的透明度/旋转整段盖成 0（线淡入失效、旋转不动）。
 * 这里给每层单独建一条通道，求值时再相加。
 */
function stackedTrack(
  layers: readonly (EventLayerData | null)[],
  key: keyof EventLayerData,
  defaultValue: number,
): EventTrack {
  const tracks: EventTrack[] = [];
  let hasEvents = false;
  for (const layer of layers) {
    if (!layer) continue;
    const events = layer[key];
    if (!events || events.length === 0) continue;
    hasEvents = true;
    tracks.push(buildTrack(events, 0));
  }
  if (!hasEvents) return { events: [], defaultValue };
  if (tracks.length === 1) return { ...tracks[0], defaultValue };
  return { events: [], defaultValue, layers: tracks };
}

export function parseChart(data: ChartDataRPE): Chart {
  const time = buildTimeMap(Array.isArray(data.BPMList) ? data.BPMList : undefined);
  const rawLines = Array.isArray(data.judgeLineList) ? data.judgeLineList : [];

  // 先算出谱面实际结束拍数，用于给速度通道收尾、决定歌曲时长
  let endBeats = 0;
  for (const line of rawLines) {
    for (const e of line.eventLayers ?? []) {
      if (!e) continue;
      for (const key of [
        'alphaEvents',
        'moveXEvents',
        'moveYEvents',
        'rotateEvents',
        'speedEvents',
      ] as const) {
        for (const ev of e[key] ?? []) {
          endBeats = Math.max(endBeats, beatOf(ev.endTime));
        }
      }
    }
    const ext = line.extended;
    if (ext) {
      for (const key of ['scaleXEvents', 'scaleYEvents', 'colorEvents', 'textEvents'] as const) {
        for (const ev of ext[key] ?? []) {
          endBeats = Math.max(endBeats, beatOf(ev.endTime));
        }
      }
    }
    for (const n of line.notes ?? []) {
      endBeats = Math.max(endBeats, beatOf(n.endTime));
    }
  }
  endBeats += 1;

  const lines: JudgeLine[] = [];
  const lineIndexById = new Map<number, number>();
  let maxCombo = 0;
  let totalNotes = 0;

  rawLines.forEach((raw: JudgeLineData, index: number) => {
    const layers = raw.eventLayers ?? [];
    const ext = raw.extended ?? {};
    const rawAnchor = Array.isArray(raw.anchor) ? raw.anchor : null;
    const anchor: [number, number] =
      rawAnchor && Number.isFinite(rawAnchor[0]) && Number.isFinite(rawAnchor[1])
        ? [rawAnchor[0], rawAnchor[1]]
        : [0.5, 0.5];

    const notes = (raw.notes ?? [])
      .map((n) => parseNote(n, time))
      .sort((a, b) => a.startBeats - b.startBeats || a.positionX - b.positionX);

    for (const note of notes) {
      totalNotes++;
      if (!note.isFake) maxCombo++;
    }

    lines.push({
      id: index,
      name: raw.Name ?? `line ${index}`,
      zOrder: raw.zOrder ?? 0,
      isCover: raw.isCover === 1,
      father: raw.father ?? -1,
      rotateWithFather: raw.rotateWithFather === true,
      anchor,
      // alpha 缺省是满不透明（255），其余通道缺省是 0
      alpha: stackedTrack(layers, 'alphaEvents', 255),
      moveX: stackedTrack(layers, 'moveXEvents', 0),
      moveY: stackedTrack(layers, 'moveYEvents', 0),
      rotate: stackedTrack(layers, 'rotateEvents', 0),
      speed: buildSpeedTrack(
        layers.map((l) => l?.speedEvents),
        time,
        endBeats,
      ),
      textureName: raw.Texture ?? 'line.png',
      // 扩展事件：缺省是「不缩放、不染色、无文字」
      scaleX: buildTrack(ext.scaleXEvents, 1),
      scaleY: buildTrack(ext.scaleYEvents, 1),
      colorR: buildColorTrack(ext.colorEvents, 0, 255),
      colorG: buildColorTrack(ext.colorEvents, 1, 255),
      colorB: buildColorTrack(ext.colorEvents, 2, 255),
      text: buildTextTrack(ext.textEvents),
      notes,
    });
    lineIndexById.set(index, index);
  });

  const durationBeats = endBeats;
  const durationSeconds = time.secondsAt(durationBeats);

  return {
    meta: {
      name: data.META?.name ?? 'untitled',
      level: data.META?.level ?? '',
      composer: data.META?.composer ?? '',
      charter: data.META?.charter ?? '',
      illustrator: data.META?.illustrator ?? '',
      // RPE 的 offset 单位是毫秒
      offset: (data.META?.offset ?? 0) / 1000,
    },
    time,
    lines,
    lineIndexById,
    maxCombo,
    totalNotes,
    totalBeats: durationBeats,
    durationSeconds,
  };
}
