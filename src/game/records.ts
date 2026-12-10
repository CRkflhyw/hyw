/**
 * 本地成绩：每张谱面的最好成绩，存在 localStorage 里。
 *
 * 成绩是**按谱面元数据**认的（曲名 + 难度），不是按文件名 —— 同一个 `.pez`
 * 在电脑上叫 `多呀2.0.pez`、在手机上可能叫 `多呀2.0 (1).pez`，文件名判不出是不是同一张谱。
 */

import type { Chart } from '../chart/types';

const RECORDS_KEY = 'hyw.records';

export interface ScoreRecord {
  /** 谱面标识，跨设备要能对上，所以由元数据拼出来 */
  chartId: string;
  name: string;
  level: string;
  charter: string;
  score: number;
  /** 0~1 */
  accuracy: number;
  rank: string;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  total: number;
  /** 毫秒时间戳 */
  playedAt: number;
  /**
   * 谱面来源名（谱面库里的文件名 / 拖进来的文件名）。
   * 只用来在谱面库列表里显示「最好成绩」，同一个文件的叫法可能变，所以不算进判断同谱的依据。
   */
  source?: string;
}

export function chartIdOf(chart: Chart): string {
  const { name, level } = chart.meta;
  return `${name} :: ${level}`;
}

function read(): Record<string, ScoreRecord> {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECORDS_KEY) ?? '{}') as Record<string, ScoreRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

let cache: Record<string, ScoreRecord> | null = null;

function all(): Record<string, ScoreRecord> {
  cache ??= read();
  return cache;
}

function persist(): void {
  localStorage.setItem(RECORDS_KEY, JSON.stringify(all()));
}

/** 成绩排序键：分数 → 准确率 → 最大连击（和云端一致的比较顺序） */
export function isBetterRecord(a: ScoreRecord, b: ScoreRecord): boolean {
  if (a.score !== b.score) return a.score > b.score;
  if (a.accuracy !== b.accuracy) return a.accuracy > b.accuracy;
  return a.maxCombo > b.maxCombo;
}

const better = isBetterRecord;

export function bestRecord(chartId: string): ScoreRecord | null {
  return all()[chartId] ?? null;
}

export function allRecords(): Record<string, ScoreRecord> {
  return { ...all() };
}

/** 记一局成绩，只有比本机纪录更好才覆盖。返回最终成绩和是否刷新了纪录。 */
export function saveRecord(record: ScoreRecord): { best: ScoreRecord; isBest: boolean } {
  const prev = all()[record.chartId];
  if (prev && !better(record, prev)) return { best: prev, isBest: false };
  all()[record.chartId] = record;
  persist();
  return { best: record, isBest: true };
}

/** 拉云端成绩合并进来，返回合入了几条。云端比本机差的条目会被忽略。 */
export function mergeRecords(remote: Record<string, ScoreRecord>): number {
  let merged = 0;
  for (const [chartId, record] of Object.entries(remote)) {
    if (!record || typeof record.score !== 'number') continue;
    const prev = all()[chartId];
    if (!prev || better(record, prev)) {
      // 云端不存 source（服务端只收认识的字段），本机有的就留着，免得谱面库里的最好成绩标签消失
      all()[chartId] = { ...record, chartId, source: record.source || prev?.source };
      merged++;
    }
  }
  if (merged > 0) persist();
  return merged;
}

export function clearRecords(): void {
  cache = {};
  persist();
}
