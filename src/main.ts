import { Application, Rectangle } from 'pixi.js';
import { SongClock } from './audio/clock';
import { isPez, loadPez } from './chart/pez';
import { parseChart } from './chart/parse';
import { disposeLineTextures, loadLineTextures, type LineTextures } from './chart/textures';
import type { Chart } from './chart/types';
import { CALIBRATION_TAPS, LatencyCalibration } from './game/calibrate';
import { Playfield } from './game/field';
import { InputTracker } from './game/input';
import { GOOD_ACCURACY_PERCENT, GRADE_LABEL, JUDGMENT, RANKS, type Grade } from './game/judgment';
import {
  allRecords,
  bestRecord,
  chartIdOf,
  clearRecords,
  isBetterRecord,
  mergeRecords,
  saveRecord,
  type ScoreRecord,
} from './game/records';
import { PlaySession } from './game/session';
import { account, ApiError } from './net/api';
import { ChartRenderer } from './render/renderer';
import { chartLibrary } from './ui/chartLibrary';
import { apiBase, defaultServerUrl, saveSettings, settings } from './ui/settings';
import { chartStorageHint, listSavedCharts, normalizeName, removeSavedChart, saveChart } from './ui/chartStore';
import {
  desktopCharts,
  desktopWindow,
  type DesktopUpdatesBridge,
  type UpdateState,
  type WindowSizeState,
} from './ui/desktop';
import { platformOf } from './ui/platform';
import './style.css';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`找不到元素 #${id}`);
  return el as T;
};

const app = new Application();
await app.init({
  background: '#0b0d12',
  resizeTo: window,
  antialias: true,
  autoDensity: true,
  resolution: window.devicePixelRatio,
});
// 画布必须排在两条留白遮罩前面，否则会盖住它们
$('stage').prepend(app.canvas);

/**
 * 当前运行端：电脑安装版（desktop）/ 手机 App（mobile）/ 浏览器网页（web）。
 * 手机 App 去掉键盘等电脑端功能，并使用官方的全屏坐标布局：
 * 横向铺满 1350、纵向铺满 900（不再缩成中间一条 3:2 画面）。
 */
const platform = platformOf();
const mobileApp = platform === 'mobile';
document.body.dataset.platform = platform;
document.body.classList.toggle('platform-mobile', mobileApp);

/** 渲染和判定共用的视口几何，保证画出来的判定线和垂直判定带永远一致 */
const field = new Playfield();
field.setLayout(mobileApp ? 'fullscreen' : 'fit');

const renderer = new ChartRenderer(app, field);

/** 窗口拖到不同缩放比例的显示器 / 系统缩放变化时，让 Pixi 的渲染分辨率跟着 DPR 走 */
function syncRendererResolution(): void {
  const dpr = window.devicePixelRatio || 1;
  if (Math.abs(app.renderer.resolution - dpr) > 0.001) {
    app.renderer.resize(window.innerWidth, window.innerHeight, dpr);
  }
}

let dprQuery: MediaQueryList | null = null;
function onDprChanged(): void {
  syncRendererResolution();
  watchDpr();
}
function watchDpr(): void {
  dprQuery?.removeEventListener('change', onDprChanged);
  dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  dprQuery.addEventListener('change', onDprChanged, { once: true });
}

// 音频上下文可以在没有用户交互时创建（会处于 suspended 状态），
// decodeAudioData 在挂起状态下也能正常工作，所以先把谱面解出来。
const clock = new SongClock(new AudioContext());
clock.offset = settings.offset;

let chart: Chart | null = null;
let chartName = '';
let artUrl: string | null = null;
/** 当前谱面的判定线贴图，换谱面时要释放掉旧的 */
let lineTextures: LineTextures | null = null;

/** 游玩模式才有判定和计分；演示模式（设置里的开关）进谱面时不打开它 */
let playMode = true;
/**
 * 按设置里的「演示模式」决定这一局是游玩还是观赏。
 * 进谱面、「继续游玩」、以及开关被拨动时都要调它 ——
 * 只在 startPlaying 里算一次的话，「先开演示模式再点继续游玩」会变成带判定的游玩模式。
 */
function applyPlayMode(): void {
  playMode = !settings.demoMode;
  session.autoPlay = !playMode;
}
type Screen = 'home' | 'import' | 'chart' | 'tutorial' | 'play' | 'settings' | 'account' | 'result';
let screen: Screen = 'home';
/** 设置/账号是从哪个画面进去的，返回时回到那儿 */
let settingsReturn: Screen = 'home';
let accountReturn: Screen = 'settings';
/** 这一局是否已经出过结算，避免每帧重复触发 */
let resultShown = false;
/**
 * 上一次离开游玩画面的原因。
 * 「打着打着回主菜单」这种问题不好复现，所以每次离开都记一笔，
 * 控制台里 `hyw.info().lastExitReason` 就能看到是谁把它送回去的。
 */
let lastExitReason = '';

const session = new PlaySession();
/** 触屏「垂直判定」用的判定线几何（和 renderer 共用同一个 field） */
session.field = field;

/** 当前谱面时间：歌曲时间扣掉谱面自己的 offset */
const chartSeconds = (): number => (chart ? clock.seconds - chart.meta.offset : 0);

/**
 * 一首歌什么时候算打完（clock.seconds 坐标）。
 *
 * 用谱面的最后事件而不是音频长度：很多谱面只映射了歌曲的一段，音频后面还有几十秒尾奏，
 * 按音频算的话打完最后一个音符要干等很久才出结算。加 0.6 秒尾巴，最后一个音符的
 * 判定和特效不会被切掉；只有空谱（没有时长）才退回音频长度。
 */
function songEndSeconds(): number {
  if (!chart) return 0;
  const chartEnd = chart.durationSeconds + chart.meta.offset;
  return chartEnd > 0.5 ? chartEnd + 0.6 : clock.duration;
}

// 输入挂到 canvas 上，点界面按钮就不会被当成音符输入
const input = new InputTracker(app.canvas, chartSeconds, () => field.scaleX);
// Flick：电脑端和网页端都当 Drag 一样自动判定（网页端同时保留滑动）；
// 手机 App 只能滑动，且不接收键盘输入（去掉电脑端功能）
session.flickAuto = !mobileApp;
input.keyboardEnabled = !mobileApp;
input.fullKeyboard = !mobileApp;

const infoEl = $('info');

/**
 * 谱面设计宽高比。RPE / PhiEdit 的设计画布是 1350×900，也就是 1.5。
 * 谱面包里带 aspectRatio 的话（Phira 的 info.yml 有）就用它。
 */
const DEFAULT_PLAYFIELD_ASPECT = 1.5;
let playfieldAspect = DEFAULT_PLAYFIELD_ASPECT;

/**
 * 两侧留白窄于这个宽度就塞不下信息面板，只能让它浮在画面上。
 * 参考：1280×720 的窗口按 1.5 比例留白，每侧只有 100px。
 */
const MIN_BAR_FOR_INFO = 88;

let statusTimer = 0;
function setStatus(text: string, kind: 'info' | 'error' = 'info', clearAfterMs = 0): void {
  if (statusTimer) {
    window.clearTimeout(statusTimer);
    statusTimer = 0;
  }
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
  el.hidden = text === '';
  if (text !== '' && clearAfterMs > 0) {
    statusTimer = window.setTimeout(() => {
      statusTimer = 0;
      setStatus('');
    }, clearAfterMs);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/** 焦点在输入框里时，不要把这些按键当成游戏快捷键（比如密码里的空格） */
function isEditableEvent(event: Event): boolean {
  const el = event.target as HTMLElement | null;
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

// —————————————— 画面切换 ——————————————

function showScreen(next: Screen): void {
  screen = next;
  document.body.dataset.screen = next;
  // 离开游玩画面就暂停，免得在菜单上还在响
  if (next !== 'play' && clock.isPlaying) clock.pause();
  // 菜单上不需要渲染，停掉 ticker 省点 CPU
  if (next === 'play') app.ticker.start();
  else app.ticker.stop();
  if (next !== 'play') $('pause-overlay').hidden = true;
  if (next !== 'settings' && calibration.phase === 'running') {
    calibration.cancel();
    $('calib-status').textContent = '校准已取消。';
  }
  if (next === 'play') {
    // 别让隐藏的按钮 / 输入框留着焦点抢走键盘事件（比如设置页的输入框）
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
    syncPauseUi();
  }
  if (next === 'settings') refreshSettingsUi();
  if (next === 'account') refreshAccountUi();
  updateHome();
  updateAccountUi();
}

function openSettings(from: Screen): void {
  settingsReturn = from;
  showScreen('settings');
}

/**
 * 回主菜单。所有从游玩画面退出的地方都走这里，顺手记下原因 ——
 * 见 `lastExitReason` 的注释。
 */
function leavePlay(reason: string): void {
  lastExitReason = reason;
  paused = false;
  input.reset();
  console.info(`[hyw] 离开游玩画面：${reason}`);
  showScreen('home');
}

function openAccount(from: Screen): void {
  accountReturn = from;
  showScreen('account');
}

function updateHome(): void {
  const resume = $('go-resume');
  const canResume = chart !== null;
  resume.hidden = !canResume;
  if (canResume) $('resume-note').textContent = chartName;
}

/**
 * 按窗口尺寸和谱面比例算两侧留白，并决定信息面板放哪儿。
 * 窗口比设计比例更窄时留白会是 0（甚至为负），这时不限制游玩区。
 */
function updateLayout(): void {
  // 手机 App 按官方全屏布局铺满整块屏幕，没有两侧留白
  const bar = mobileApp
    ? 0
    : Math.max(
        0,
        Math.round((window.innerWidth - window.innerHeight * playfieldAspect) / 2),
      );
  document.documentElement.style.setProperty('--scene-bar', `${bar}px`);
  field.setViewport(window.innerWidth, window.innerHeight);

  const placement = bar >= MIN_BAR_FOR_INFO ? 'bar' : 'overlay';
  if (infoEl.dataset.placement !== placement) infoEl.dataset.placement = placement;
}

function updateChartInfo(): void {
  updatePlayLabels();
  if (!chart) {
    infoEl.hidden = true;
    return;
  }

  const beats = chart.time.beatsAt(chartSeconds());
  const bpm = chart.time.segments[0]?.bpm ?? 0;
  // 塞进侧边留白时只有 80~140px 宽，长句子会折成一大坨，所以换成逐行短内容
  const compact = infoEl.dataset.placement === 'bar';
  const best = bestRecord(chartIdOf(chart));
  const bestLine = best ? `最好 ${best.score} · ${best.rank}` : '还没有成绩';
  // 歌名和难度挪到画面左下 / 右下两角了，这里不再重复
  $('info').innerHTML = compact
    ? `
    <div class="sub">${escapeHtml(chart.meta.charter)}</div>
    <div class="dim">${escapeHtml(chart.meta.composer)}</div>
    <div class="dim">${chart.totalNotes} 音符 · ${bpm} BPM</div>
    <div class="dim">${escapeHtml(bestLine)}</div>
  `
    : `
    <div class="sub">${escapeHtml(chart.meta.charter)} · ${escapeHtml(chart.meta.composer)}</div>
    <div class="sub">${chart.lines.length} 条判定线 · ${chart.totalNotes} 音符 · 最大连击 ${chart.maxCombo} · ${bpm} BPM</div>
    <div class="dim">${escapeHtml(chartName)} · ${beats.toFixed(1)} 拍 · 偏移 ${(settings.offset * 1000).toFixed(0)}ms · ${escapeHtml(bestLine)}</div>
  `;
  infoEl.hidden = false;
  updateInfoFade();
}

/**
 * 信息框浮在画面上时（窗口太窄、塞不进留白）打歌会压住音符，
 * 所以那种情况下播放中就把它淡到几乎看不见；挪进留白里的则一直显示。
 */
function updateInfoFade(): void {
  const dim = chart !== null && infoEl.dataset.placement === 'overlay' && clock.isPlaying ? '1' : '0';
  if (infoEl.dataset.dim !== dim) infoEl.dataset.dim = dim;
}

// —————————————— 谱面列表 ——————————————

/**
 * 谱面库里每行显示「最好成绩」时用它找记录。
 * 成绩里存的是加载时的文件名（`Algebra.pez`），谱面库里的名字没有扩展名，
 * 所以两种写法都要认 —— 老记录里存过带扩展名的。
 */
function bestForSource(sourceName: string): ScoreRecord | null {
  return (
    Object.values(allRecords()).find(
      (record) => record.source === sourceName || record.source === `${sourceName}.pez`,
    ) ?? null
  );
}

/** 谱面库里的一项：仓库自带的（构建期扫描 charts/）+ 导入后保存下来的 */
interface LibraryEntry {
  name: string;
  url: string;
  /** 是导入保存下来的，可以在详情页里删掉 */
  saved?: boolean;
}

let library: LibraryEntry[] = chartLibrary.map((entry) => ({ name: entry.name, url: entry.url }));

/** 重新读一遍「导入保存的谱面」，和仓库自带的一起组成谱面库 */
async function refreshLibrary(): Promise<void> {
  try {
    const saved = await listSavedCharts();
    library = [
      ...chartLibrary.map((entry) => ({ name: entry.name, url: entry.url })),
      ...saved.map((entry) => ({ name: entry.name, url: entry.url, saved: true })),
    ];
  } catch (err) {
    console.warn('[hyw] 读取已保存的谱面失败：', err);
  }
  renderChartList();
}

function renderChartList(): void {
  const list = $('chart-list');
  list.innerHTML = '';
  if (library.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.textContent = '谱面库是空的。把 .pez 拖进来，或者复制进项目的 charts/ 目录再刷新页面。';
    list.appendChild(empty);
    return;
  }

  for (const entry of library) {
    const record = bestForSource(entry.name);
    const meta = record ? `最好 ${record.score} · ${record.rank}` : '点击查看';
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'chart-row';
    row.innerHTML =
      `<span class="name">${escapeHtml(entry.name)}${entry.saved ? '<span class="tag">已导入</span>' : ''}</span>` +
      `<span class="meta">${escapeHtml(meta)}</span>`;
    row.addEventListener('click', () => void openChartDetail(entry));
    list.appendChild(row);
  }
}

// —————————————— 谱面详情 ——————————————

/** 详情页正在显示的那一项（删除按钮要用） */
let detailEntry: LibraryEntry | null = null;
/** 连续点两张谱面时，只让最后一次打开的请求提交结果 */
let chartDetailRequest = 0;

function factRow(label: string, value: string): string {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

/**
 * 打开详情页：先把 .pez 解出来（解包 / 解析 / 贴图 / 曲绘），**不解音频** ——
 * 曲绘和信息先出来，按下「开始」再解码，详情页才不会卡一下。
 */
async function openChartDetail(entry: LibraryEntry): Promise<void> {
  const requestId = ++chartDetailRequest;
  detailEntry = entry;
  showScreen('chart');

  const cover = $<HTMLImageElement>('chart-cover-img');
  const coverEmpty = $('chart-cover-empty');
  $('chart-name').textContent = entry.name;
  $('chart-sub').textContent = '';
  $('chart-facts').innerHTML = '';
  $('chart-best').textContent = '';
  $('chart-detail-status').textContent = '正在读取谱面…';
  $<HTMLButtonElement>('chart-start').disabled = true;
  $('chart-delete').hidden = !entry.saved;
  cover.hidden = true;
  cover.removeAttribute('src');
  coverEmpty.hidden = false;
  coverEmpty.textContent = '正在读取曲绘…';

  try {
    const res = await fetch(entry.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (requestId !== chartDetailRequest) return;
    const committed = await prepareChartBuffer(
      await res.arrayBuffer(),
      `${entry.name}.pez`,
      () => requestId === chartDetailRequest,
    );
    if (!committed) return;
  } catch (err) {
    if (requestId !== chartDetailRequest) return;
    $('chart-detail-status').textContent = `读取失败：${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  if (!chart) return;

  $('chart-name').textContent = chart.meta.name;
  $('chart-sub').textContent = `${chart.meta.level} · ${chart.meta.charter} · ${chart.meta.composer}`;
  const totalSeconds = Math.max(0, Math.round(chart.durationSeconds));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  $('chart-facts').innerHTML = [
    factRow('难度', chart.meta.level),
    factRow('谱师', chart.meta.charter),
    factRow('作曲', chart.meta.composer),
    factRow('音符', String(chart.totalNotes)),
    factRow('最大连击', String(chart.maxCombo)),
    factRow('时长', `${minutes}:${String(seconds).padStart(2, '0')}`),
    factRow('BPM', String(chart.time.segments[0]?.bpm ?? 0)),
    factRow('判定线', String(chart.lines.length)),
  ].join('');

  const best = bestRecord(chartIdOf(chart));
  $('chart-best').textContent = best
    ? `本机最好：${best.score} · ${best.rank}（${new Date(best.playedAt).toLocaleDateString()}）`
    : '还没有成绩';

  if (artUrl) {
    cover.src = artUrl;
    cover.hidden = false;
    coverEmpty.hidden = true;
  } else {
    coverEmpty.textContent = '这个谱面包里没有曲绘';
  }

  $('chart-detail-status').textContent = pendingAudio
    ? settings.demoMode
      ? '现在开着演示模式（Auto Play）：开始之后自动演奏并出结算，但不计入成绩。'
      : ''
    : '这个谱面包里没有音频，无法播放。';
  $<HTMLButtonElement>('chart-start').disabled = !pendingAudio;
}

// —————————————— 加载谱面 ——————————————

/** 重开一局。任何倒着移动时间轴的操作都要调它，否则判定状态会乱。 */
function restartSession(): void {
  session.reset();
  input.reset();
  resultShown = false;
  renderGameHud(true);
}

/** 当前谱面的音频字节；按「开始」时才解码 */
let pendingAudio: ArrayBuffer | null = null;
/** 已经解好音频的谱面名，换谱面要重新解 */
let audioDecodedFor: string | null = null;

/** 解包 + 解析 + 贴图 + 曲绘。不解音频（那是 startPlaying 的事）。 */
async function prepareChartBuffer(
  buffer: ArrayBuffer,
  sourceName: string,
  isCurrent?: () => boolean,
): Promise<boolean> {
  if (!isPez(buffer)) throw new Error('这不是 .pez 文件（ZIP 头不对）');

  const pkg = loadPez(buffer);

  // 谱面包里带了宽高比就用它，否则按 RPE 的设计画布 1.5
  const declaredAspect = Number(pkg.info.aspectRatio ?? pkg.info.AspectRatio);
  const nextAspect =
    Number.isFinite(declaredAspect) && declaredAspect > 0.5 && declaredAspect < 4
      ? declaredAspect
      : DEFAULT_PLAYFIELD_ASPECT;
  const parsed = parseChart(pkg.chart);

  // 判定线贴图：自制谱大量用图片当判定线，不加载的话全都会变成白条
  const textures = await loadLineTextures(parsed, pkg.files);
  if (isCurrent && !isCurrent()) {
    disposeLineTextures(textures);
    return false;
  }
  playfieldAspect = nextAspect;
  if (lineTextures) disposeLineTextures(lineTextures);
  lineTextures = textures;

  chart = parsed;
  chartName = sourceName;
  renderer.setChart(parsed, textures);
  session.setChart(parsed);
  field.setChart(parsed);

  clock.stop();
  input.reset();
  clock.pause();

  const audioView = pkg.audioName ? pkg.files.get(pkg.audioName) : undefined;
  const audioBytes = audioView
    ? (audioView.buffer.slice(
        audioView.byteOffset,
        audioView.byteOffset + audioView.byteLength,
      ) as ArrayBuffer)
    : null;
  pendingAudio = audioBytes;
  audioDecodedFor = null;

  if (artUrl) URL.revokeObjectURL(artUrl);
  artUrl = null;
  if (pkg.imageName) {
    const data = pkg.files.get(pkg.imageName)!;
    artUrl = URL.createObjectURL(new Blob([data as BlobPart]));
    document.body.style.backgroundImage = `url(${artUrl})`;
  } else {
    document.body.style.backgroundImage = '';
  }

  updateLayout();
  updateChartInfo();
  renderGameHud(true);
  return true;
}

/** 拖进来 / 选进来的谱面：先存进谱面库，再打开详情页（点「开始」才进游戏） */
async function importChartFile(file: File): Promise<void> {
  // 用户激活是有时限的，唤醒音频上下文要趁这会儿还热乎
  void clock.resume();
  setStatus(`正在保存 ${file.name} …`);
  try {
    const bytes = await file.arrayBuffer();
    if (!isPez(bytes)) throw new Error('这不是 .pez 文件（ZIP 头不对）');

    const before = new Set(library.filter((entry) => entry.saved).map((entry) => entry.name));
    const saved = await saveChart(normalizeName(file.name), bytes);
    // 桌面版遇到重名会加 -2 后缀，所以取「存完之后多出来的那一个」
    const added = saved.find((entry) => !before.has(entry.name)) ?? saved[saved.length - 1];
    await refreshLibrary();

    setStatus(`已保存到谱面库：${added.name}`, 'info', 2600);

    const entry =
      library.find((item) => item.saved && item.name === added?.name) ??
      (added ? { name: added.name, url: added.url, saved: true } : null);
    if (entry) await openChartDetail(entry);
  } catch (err) {
    setStatus(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

/** 从详情页（或重打）开始：这时候才解码音频，然后切到游玩画面 */
async function startPlaying(): Promise<void> {
  if (!chart) return;
  // 点击「开始」本身就是用户激活：在 await 解码音频之前先唤醒音频上下文，
  // 不然 iOS / Android WebView 可能在解码完成后认为手势已过期，第一次播放没声音
  void clock.resume();
  if (!pendingAudio) {
    setStatus('这个谱面包里没有音频，无法播放', 'error');
    $('chart-detail-status').textContent = '这个谱面包里没有音频，无法播放。';
    return;
  }
  if (audioDecodedFor !== chartName) {
    setStatus('正在解码音频…');
    try {
      await clock.decode(pendingAudio);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setStatus(`音频解码失败：${reason}`, 'error');
      $('chart-detail-status').textContent = `音频解码失败：${reason}`;
      return;
    }
    audioDecodedFor = chartName;
  }
  setStatus('');

  applyPlayMode();
  paused = false;
  showScreen('play');
  restartSession();
  clock.seek(0);
  // 先把音源排上再请求 resume：即使 AudioContext 还没恢复（或 resume 失败），
  // 也不会像以前那样卡在“已经进入游玩画面但时间不走”的状态
  clock.play(0);
  syncPauseUi();
  requestAudioResume();
}

/**
 * 请求恢复 AudioContext，并处理失败 / 一直起不来的情况。
 *
 * 旧写法把 clock.play() 放在 resume().then 里：某些设备 / WebView 连续玩几局或切后台之后
 * resume() 可能 reject 或一直 pending，于是画面停在游玩界面、时间不走，看起来就是「打不了了」。
 */
function requestAudioResume(): void {
  void clock.resume().catch((err) => {
    console.warn('[hyw] 音频上下文恢复失败：', err);
    const reason = err instanceof Error ? err.message : String(err);
    setStatus(`音频启动失败：${reason}`, 'error', 5000);
    if (screen === 'play' && clock.isPlaying && !resultShown) pauseGame();
  });

  // 兜底：1.5 秒后音频上下文还没跑起来，就退回暂停界面，让玩家点「继续」再试一次
  window.setTimeout(() => {
    if (
      screen === 'play' &&
      clock.isPlaying &&
      !resultShown &&
      !paused &&
      clock.context.state !== 'running'
    ) {
      setStatus('音频还没启动，点了「继续」再试一次', 'error', 5000);
      pauseGame();
    }
  }, 1500);
}

/** 调试用：载入一张谱面并直接从开头开打 */
async function openAndPlay(url: string, name: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await prepareChartBuffer(await res.arrayBuffer(), `${name}.pez`);
  await startPlaying();
}

// —————————————— 游玩 HUD ——————————————

const lastHudPaint = { score: -1, combo: -1, counts: '', grade: '', rank: '', acc: '' };
/** 连击停了一会儿就淡掉（原版也是这样），免得它一直杵在画面中间 */
let comboChangedAt = 0;
const COMBO_IDLE_MS = 1800;

/** 左下角歌名、右下角难度。信息框里不再重复这两样，所以它俩一直挂着。 */
function updatePlayLabels(): void {
  const nameEl = $('play-name');
  const levelEl = $('play-level');
  if (!chart) {
    nameEl.hidden = true;
    levelEl.hidden = true;
    return;
  }
  nameEl.textContent = chart.meta.name;
  levelEl.textContent = chart.meta.level;
  nameEl.hidden = false;
  levelEl.hidden = false;
}

function renderGameHud(force = false): void {
  const hud = $('hud');
  const comboEl = $('combo');
  const judgeEl = $('judge-text');
  const inPlay = chart !== null && screen === 'play' && clock.isPlaying === true;
  if (!inPlay) {
    hud.hidden = true;
    comboEl.hidden = true;
    judgeEl.hidden = true;
    return;
  }

  const s = session.stats;
  const auto = !playMode;

  if (auto) {
    // 演示模式（Auto Play）：不显示分数 HUD，但保留连击和判定文字
    hud.hidden = true;
  } else {
    hud.hidden = false;
    if (force || s.score !== lastHudPaint.score) {
      $('score').textContent = String(s.score).padStart(7, '0');
      lastHudPaint.score = s.score;
    }
    if (force || s.rank !== lastHudPaint.rank) {
      $('rank').textContent = s.rank;
      lastHudPaint.rank = s.rank;
    }
    const acc = `${(s.accuracy * 100).toFixed(2)}%`;
    if (force || acc !== lastHudPaint.acc) {
      $('acc').textContent = acc;
      lastHudPaint.acc = acc;
    }
  }

  const comboLabel = $('combo-label');
  if (comboLabel.textContent !== '连击') comboLabel.textContent = '连击';

  const combo = auto ? s.combo : s.combo >= 2 ? s.combo : 0;
  if (force || combo !== lastHudPaint.combo) {
    comboEl.hidden = auto ? false : combo === 0;
    if (combo > 0 || auto) $('combo-num').textContent = String(combo);
    if (combo > 0) {
      comboEl.dataset.bump = '1';
      window.setTimeout(() => {
        comboEl.dataset.bump = '0';
      }, 200);
    }
    lastHudPaint.combo = combo;
    comboChangedAt = performance.now();
  }
  if (auto) {
    comboEl.hidden = false;
    const text = String(combo);
    if ($('combo-num').textContent !== text) $('combo-num').textContent = text;
  }
  const idle = auto ? false : combo === 0 || performance.now() - comboChangedAt > COMBO_IDLE_MS;
  const idleValue = idle ? '1' : '0';
  if (comboEl.dataset.idle !== idleValue) comboEl.dataset.idle = idleValue;

  // 判定文字：游玩和 Auto Play 都显示（Auto Play 每次命中都会闪 Perfect）
  // 演示模式不再显示 Auto Play 字样，连击位置直接显示连击数
  const age = chartSeconds() - session.lastGradeAt;
  const label =
    session.lastGrade !== null && age >= 0 && age < 0.45 ? GRADE_LABEL[session.lastGrade] : '';
  if (force || label !== lastHudPaint.grade) {
    judgeEl.hidden = label === '';
    judgeEl.textContent = label;
    if (label) judgeEl.dataset.grade = String(session.lastGrade as Grade);
    lastHudPaint.grade = label;
  }
}

// —————————————— 暂停 ——————————————

function syncPauseUi(): void {
  const playing = clock.isPlaying;
  $('pause-btn').hidden = chart === null || screen !== 'play' || !playing;
  // 暂停浮层就是「继续」的入口，只要停在游玩画面上就该在（结算页除外）
  const showOverlay = chart !== null && screen === 'play' && paused && !resultShown;
  $('pause-overlay').hidden = !showOverlay;
  if (showOverlay) {
    // 别让上一个点过的按钮留着焦点：那样敲回车/空格会直接点到它（曾经这样误触过返回主菜单）
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) active.blur();
  }
}

/**
 * 是不是停在游玩画面上（暂停浮层据此显示）。
 * 不用 clock.isPlaying 反推：刚进谱面时解码音频那一下也「没在放」，
 * 直接反推会闪一下暂停菜单。
 */
let paused = false;

function pauseGame(): void {
  if (!chart || !clock.isPlaying) return;
  clock.pause();
  // 暂停时把残留的触点 / 按键清掉，继续之后不会凭空按住长条或误判 Drag
  input.reset();
  paused = true;
  $('pause-note').textContent = `${chart.meta.name} · ${chart.meta.level}`;
  syncPauseUi();
  updateChartInfo();
  renderGameHud(true);
}

async function resumeGame(): Promise<void> {
  if (!chart) return;
  paused = false;
  $('pause-overlay').hidden = true;
  const end = songEndSeconds();
  if (clock.seconds >= end - 0.05) {
    // 打完之后再按继续就从头来
    clock.seek(0);
    restartSession();
  }
  // 和 startPlaying 一样：先排音源，再异步恢复音频上下文
  clock.play();
  syncPauseUi();
  updateChartInfo();
  renderGameHud(true);
  requestAudioResume();
}

/**
 * 手机切后台 / 最小化时自动暂停，回到前台后保持暂停界面。
 * 不这样做的话 WebView 会冻结 rAF / AudioContext，回来后时间轴已跳走并卡死。
 */
function suspendForBackground(): void {
  // 后台可能收不到 pointercancel，把残留触点清掉，回来不会一直当作手指按着
  input.reset();
  if (screen !== 'play' || resultShown) return;
  if (clock.isPlaying) {
    pauseGame();
    return;
  }
  if (!paused) {
    paused = true;
    $('pause-note').textContent = chart ? `${chart.meta.name} · ${chart.meta.level}` : '';
    syncPauseUi();
    renderGameHud(true);
  }
}

function syncAfterForeground(): void {
  if (screen === 'play' && paused && !resultShown) {
    $('pause-note').textContent = chart ? `${chart.meta.name} · ${chart.meta.level}` : '';
    syncPauseUi();
    updateChartInfo();
    renderGameHud(true);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspendForBackground();
  else syncAfterForeground();
});
window.addEventListener('pagehide', suspendForBackground);
window.addEventListener('pageshow', syncAfterForeground);
if (mobileApp) {
  window.addEventListener('blur', () => {
    if (screen === 'play' && clock.isPlaying) suspendForBackground();
  });
  window.addEventListener('focus', syncAfterForeground);
}

// —————————————— 结算 ——————————————

function finishSong(): void {
  if (!chart || resultShown) return;
  resultShown = true;
  clock.pause();
  input.reset();
  syncPauseUi();

  const s = session.stats;
  const autoPlay = !playMode || session.usedAutoPlay;
  const record: ScoreRecord = {
    chartId: chartIdOf(chart),
    name: chart.meta.name,
    level: chart.meta.level,
    charter: chart.meta.charter,
    score: s.score,
    accuracy: s.accuracy,
    rank: s.rank,
    maxCombo: s.maxCombo,
    perfect: s.perfect,
    good: s.good,
    miss: s.miss,
    total: s.total,
    playedAt: Date.now(),
    // 存不带扩展名的名字，和谱面库列表里的写法一致
    source: chartName.replace(/\.pez$/i, ''),
  };
  const prev = bestRecord(record.chartId);
  let best = prev;
  let isBest = false;
  if (!autoPlay) {
    const saved = saveRecord(record);
    best = saved.best;
    isBest = saved.isBest;
  }

  $('result-name').textContent = record.name;
  $('result-meta').textContent = `${record.level} · ${record.charter} · ${record.total} 音符`;
  $('result-rank').textContent = record.rank;
  $('result-rank').dataset.rank = record.rank;
  $('result-score').textContent = String(record.score).padStart(7, '0');
  $('result-acc').textContent = `${(record.accuracy * 100).toFixed(2)}%`;
  $('result-combo').textContent = String(record.maxCombo);
  $('result-perfect').textContent = String(record.perfect);
  $('result-good').textContent = String(record.good);
  $('result-miss').textContent = String(record.miss);
  $('result-best').textContent = autoPlay
    ? '不计入'
    : prev && !isBest
      ? `${best?.score ?? ''} · ${best?.rank ?? ''}`
      : isBest
        ? '这一局'
        : '—';
  $('result-badge').textContent = autoPlay ? 'Auto Play' : '新纪录';
  $('result-badge').hidden = autoPlay ? false : !isBest;
  $('result-sync').textContent = autoPlay
    ? 'Auto Play 演示不计入成绩，不会保存到本机或上传。'
    : '';

  renderChartList();
  showScreen('result');
  if (!autoPlay) void uploadResult(record);
}

async function uploadResult(record: ScoreRecord): Promise<void> {
  const el = $('result-sync');
  if (!account.loggedIn) {
    el.textContent = '成绩存在本机。去「设置 → 账号」登录后可以同步到云端，三端互通。';
    return;
  }
  el.textContent = '正在同步到云端…';
  try {
    const res = await account.uploadScore(record.chartId, record);
    el.textContent = res.isBest ? '已同步到云端，云端纪录刷新了。' : '已同步；云端纪录比这次更好，保持不变。';
  } catch (err) {
    el.textContent = `同步失败：${err instanceof Error ? err.message : String(err)}（成绩已存在本机）`;
  }
}

/** 双向同步：先把云端比本机好的拉下来，再把本机比云端好的推上去 */
async function syncScores(): Promise<string> {
  const remote = await account.scores();
  const merged = mergeRecords(remote);
  let uploaded = 0;
  for (const record of Object.values(allRecords())) {
    const remoteRecord = remote[record.chartId];
    if (remoteRecord && !isBetterRecord(record, remoteRecord)) continue;
    try {
      await account.uploadScore(record.chartId, record);
      uploaded++;
    } catch {
      // 单条失败不影响其它，最后汇总也没必要报得那么细
    }
  }
  renderChartList();
  updateChartInfo();
  return `云端合入 ${merged} 条，本机上传 ${uploaded} 条。`;
}

// —————————————— 设置 ——————————————

const calibration = new LatencyCalibration(clock.context);
let lastCalibrationMs: number | null = null;

/** 校准时的节拍指示 */
function pulseCalibration(): void {
  const el = $('calib-pulse');
  el.hidden = false;
  el.dataset.hit = '1';
  window.setTimeout(() => {
    if (el.dataset.hit === '1') el.dataset.hit = '0';
  }, 300);
}

calibration.onChange = () => {
  const status = $('calib-status');
  if (calibration.phase === 'running') {
    const taps = calibration.deltas.length;
    status.textContent =
      taps === 0
        ? `准备…听到「滴」就点屏幕，一共 ${CALIBRATION_TAPS} 下`
        : `已点 ${taps} / ${CALIBRATION_TAPS} 下` +
          (taps > 0 ? `（最近这次 ${(calibration.deltas[taps - 1] * 1000).toFixed(0)} ms）` : '');
    pulseCalibration();
    $('calib-start').hidden = true;
    $('calib-apply').hidden = true;
    $('calib-again').hidden = true;
    return;
  }

  $('calib-pulse').hidden = true;
  $('calib-start').hidden = false;
  if (calibration.phase === 'done' && calibration.mean !== null) {
    const ms = calibration.mean * 1000;
    status.textContent =
      `你这 ${calibration.deltas.length} 下平均晚 ${ms.toFixed(0)} ms` +
      `（每下：${calibration.deltas.map((d) => (d * 1000).toFixed(0)).join(' / ')} ms）。` +
      '应用后判定会把这段延迟补掉。';
    lastCalibrationMs = ms;
    $('calib-apply').hidden = false;
    $('calib-again').hidden = false;
  } else if (calibration.phase === 'failed') {
    status.textContent = `只认到 ${calibration.deltas.length} 下有效点击，太少了，再来一次吧。`;
    lastCalibrationMs = null;
    $('calib-apply').hidden = true;
    $('calib-again').hidden = true;
  }
};

function applyOffset(seconds: number): void {
  settings.offset = Math.min(0.5, Math.max(-0.5, Math.round(seconds * 1000) / 1000));
  clock.offset = settings.offset;
  saveSettings();
  $<HTMLInputElement>('offset-input').value = String(Math.round(settings.offset * 1000));
  updateChartInfo();
}

function refreshSettingsUi(): void {
  $('charts-note').textContent = chartStorageHint();
  $('charts-reveal').hidden = !desktopCharts();
  $<HTMLInputElement>('offset-input').value = String(Math.round(settings.offset * 1000));
  $<HTMLInputElement>('demo-mode').checked = settings.demoMode;
  $<HTMLInputElement>('server-url').value = settings.serverUrl;
  $('account-server').textContent = apiBase();
  $('settings-account-note').textContent = account.loggedIn
    ? `已登录：${accountLabel()}。成绩会同步到 ${apiBase()}，三端（电脑 / 手机 / 网页）互通。`
    : `未登录。登录后成绩存在服务器上，三端互通；不登录也能玩，成绩只存本机。服务器：${apiBase()}`;
}

$('offset-minus').addEventListener('click', () => applyOffset(settings.offset - 0.005));
$('offset-plus').addEventListener('click', () => applyOffset(settings.offset + 0.005));
$('offset-reset').addEventListener('click', () => applyOffset(0));
$<HTMLInputElement>('offset-input').addEventListener('change', (event) => {
  const ms = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(ms)) applyOffset(Math.min(500, Math.max(-500, ms)) / 1000);
  else $<HTMLInputElement>('offset-input').value = String(Math.round(settings.offset * 1000));
});

$<HTMLInputElement>('demo-mode').addEventListener('change', (event) => {
  settings.demoMode = (event.target as HTMLInputElement).checked;
  saveSettings();
  // 已经载着谱面时也要立刻生效（比如中途进设置拨开关，再回去继续）
  applyPlayMode();
  renderGameHud(true);
  syncPauseUi();
  setStatus(
    settings.demoMode
      ? 'Auto Play 演示模式：自动演奏并出结算，不计入成绩'
      : '游玩模式：有判定和结算',
    'info',
    2600,
  );
});

$('calib-start').addEventListener('click', () => {
  void clock.resume();
  calibration.start();
});
$('calib-again').addEventListener('click', () => calibration.start());
$('calib-apply').addEventListener('click', () => {
  if (lastCalibrationMs === null) return;
  const before = settings.offset * 1000;
  applyOffset(settings.offset + lastCalibrationMs / 1000);
  $('calib-status').textContent =
    `已把偏移从 ${before.toFixed(0)} ms 调到 ${(settings.offset * 1000).toFixed(0)} ms。`;
  $('calib-apply').hidden = true;
});
/**
 * 输入事件发生时的 AudioContext 时刻（扣掉主线程处理延迟）。
 * 校准用事件时间戳对齐声音，而不是用处理函数执行时的 currentTime ——
 * 手机 / 掉帧时事件可能晚几十毫秒才跑到，不然会以为玩家点晚了。
 */
function eventAudioTime(event: { timeStamp?: number }): number {
  const now = clock.context.currentTime;
  const ts = event.timeStamp;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    const delay = (performance.now() - ts) / 1000;
    if (delay > 0.0005 && delay < 0.75) return now - delay;
  }
  return now;
}

// 校准过程中点画面任意位置都算一下（别点到按钮上，那些是控件）
$('screen-settings').addEventListener('pointerdown', (event) => {
  if (calibration.phase !== 'running') return;
  if ((event.target as HTMLElement).closest('button, input, a')) return;
  calibration.tap(eventAudioTime(event));
});
// 校准中按空格也算一下，桌面上不用老挪鼠标
window.addEventListener('keydown', (event) => {
  if (mobileApp || isEditableEvent(event)) return;
  if (screen === 'settings' && event.code === 'Space' && calibration.phase === 'running') {
    event.preventDefault();
    calibration.tap(eventAudioTime(event));
  }
});

$('server-url-save').addEventListener('click', () => {
  saveSettings({ serverUrl: $<HTMLInputElement>('server-url').value.trim() });
  refreshSettingsUi();
  void testServer();
});

async function testServer(): Promise<void> {
  const el = $('server-url-status');
  el.textContent = `正在测试 ${apiBase()} …`;
  try {
    const res = await fetch(`${apiBase()}/health`, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    let data: { version?: string; users?: number };
    try {
      data = JSON.parse(text) as { version?: string; users?: number };
    } catch {
      // 多半是地址指向了网页服务器（SPA 兜底会回 HTML），说清楚比丢一句解析错误强
      throw new Error(`拿到的不是接口数据（${apiBase()}）—— 确认地址指向成绩服务，别指向网页`);
    }
    el.textContent = `连上了：服务版本 ${data.version ?? '?'}，服务器上有 ${data.users ?? 0} 个账号。`;
  } catch (err) {
    el.textContent = `连不上：${err instanceof Error ? err.message : String(err)}`;
  }
}

$('settings-clear-records').addEventListener('click', () => {
  if (!window.confirm('清空本机成绩？云端的成绩不会被删。')) return;
  clearRecords();
  renderChartList();
  updateChartInfo();
  $('server-url-status').textContent = '本机成绩已清空。';
});

/**
 * 桌面版的「窗口分辨率」块。
 * 网页版和手机版没有 preload 桥，整块藏起来（判断依据只有打包版才有，见 ui/windowSize.ts）。
 */
let lastWindowSize: WindowSizeState | null = null;

async function initWindowSizeSettings(): Promise<void> {
  const bridge = desktopWindow();
  const block = $('setting-window');
  if (!bridge) {
    block.hidden = true;
    return;
  }
  block.hidden = false;

  const row = $('window-presets');
  const note = $('window-size-note');
  let fullButton: HTMLButtonElement | null = null;

  const paint = (state: WindowSizeState): void => {
    lastWindowSize = state;
    note.textContent = state.fullScreen
      ? '现在是全屏（F11 也能切）'
      : state.maximized
        ? `现在是最大化（${state.width} × ${state.height}）`
        : `现在是 ${state.width} × ${state.height}`;
    for (const button of row.querySelectorAll<HTMLButtonElement>('button[data-size]')) {
      const [w, h] = (button.dataset.size ?? '').split('x').map(Number);
      button.classList.toggle(
        'active',
        !state.fullScreen &&
          !state.maximized &&
          Math.abs(w - state.width) <= 1 &&
          Math.abs(h - state.height) <= 1,
      );
    }
    if (fullButton) fullButton.textContent = state.fullScreen ? '退出全屏' : '全屏（F11）';
  };

  const state = await bridge.windowSize();
  // 档位由主进程给（加一档只用改 electron/main.cjs 里的 PRESETS）
  for (const preset of state.presets ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.size = `${preset.width}x${preset.height}`;
    button.textContent = `${preset.width} × ${preset.height}`;
    button.addEventListener('click', () => {
      void bridge.setWindowSize(preset.width, preset.height).then(paint);
    });
    row.appendChild(button);
  }

  fullButton = document.createElement('button');
  fullButton.type = 'button';
  fullButton.addEventListener('click', () => {
    void (async () => {
      const now = await bridge.windowSize();
      paint(await bridge.setFullScreen(!now.fullScreen));
    })();
  });
  row.appendChild(fullButton);

  bridge.onWindowChange(paint);
  paint(state);
}

// —————————————— 自动更新 ——————————————

/** 桌面版自动更新桥（网页版 / 手机版没有） */
let updaterBridge: DesktopUpdatesBridge | null = null;
let updateViewState: UpdateState | null = null;

function paintUpdateUi(state: UpdateState): void {
  updateViewState = state;
  const block = $('setting-update');
  const banner = $<HTMLButtonElement>('update-banner');
  if (!updaterBridge) {
    block.hidden = true;
    banner.hidden = true;
    return;
  }
  block.hidden = false;

  const version = `v${state.current.replace(/^v/i, '')}`;
  const latest = state.latest ? state.latest.replace(/^v/i, 'v') : '';
  const statusEl = $('update-status');
  const checkBtn = $<HTMLButtonElement>('update-check');
  const installBtn = $<HTMLButtonElement>('update-install');

  let text = '';
  let bannerText = '';
  let showInstall = false;
  let installLabel = '立即更新';

  switch (state.status) {
    case 'idle':
      text = `当前版本 ${version}`;
      break;
    case 'checking':
      text = `当前版本 ${version} · 正在检查更新…`;
      break;
    case 'up-to-date':
      text = `当前已是最新版本 ${version}`;
      break;
    case 'available':
      text = latest ? `发现新版本 ${latest}，正在准备下载…` : '发现新版本，正在准备下载…';
      bannerText = latest ? `发现新版本 ${latest}` : '发现新版本';
      break;
    case 'downloading': {
      const pct = state.progress !== null ? ` ${state.progress}%` : '';
      text = `当前版本 ${version} · 正在下载 ${latest}${pct}`;
      bannerText = `正在下载 ${latest}${pct}…`;
      break;
    }
    case 'ready':
      text = `新版本 ${latest} 已下载，${state.platform === 'linux' ? '点「打开安装包」完成安装' : '点「立即更新」后会自动重启安装'}`;
      bannerText = `新版本 ${latest} 已就绪 · ${state.platform === 'linux' ? '打开安装包' : '立即更新'}`;
      showInstall = true;
      installLabel = state.platform === 'linux' ? '打开安装包' : '立即更新';
      break;
    case 'error':
      text = `更新失败：${state.error ?? '未知错误'}`;
      break;
  }

  statusEl.textContent = text;
  // 检查中也可以再点：updater 会复用同一个检查 Promise，手动点也能拿到结果反馈
  checkBtn.disabled = false;
  checkBtn.hidden = state.status === 'downloading' || state.status === 'available';
  installBtn.hidden = !showInstall;
  installBtn.disabled = !state.canInstall;
  installBtn.textContent = installLabel;

  if (state.status === 'ready' || state.status === 'downloading' || state.status === 'available') {
    banner.hidden = false;
    banner.dataset.status = state.status;
    banner.disabled = state.status !== 'ready';
    banner.textContent = bannerText;
  } else {
    banner.hidden = true;
  }
}

async function initUpdater(): Promise<void> {
  const bridge = desktopWindow()?.updates;
  if (!bridge) {
    $('setting-update').hidden = true;
    $('update-banner').hidden = true;
    return;
  }
  updaterBridge = bridge;
  $('setting-update').hidden = false;

  const checkBtn = $<HTMLButtonElement>('update-check');
  const installBtn = $<HTMLButtonElement>('update-install');
  const banner = $<HTMLButtonElement>('update-banner');

  const doCheck = async (): Promise<void> => {
    try {
      const state = await bridge.check();
      paintUpdateUi(state);
      // 手动点了按钮就一定要给出明确反馈（哪怕结果还是“已是最新版本”）
      if (state.status === 'up-to-date') {
        setStatus(`检查完成：当前已是最新版本 v${state.current}`, 'info', 2600);
      } else if (state.status === 'error') {
        setStatus(`检查更新失败：${state.error ?? '未知错误'}`, 'error', 4500);
      } else if (state.status === 'ready') {
        setStatus(`新版本 ${state.latest ?? ''} 已下载，可以点「立即更新」`, 'info', 3000);
      } else if (state.hasUpdate) {
        setStatus(`发现新版本 ${state.latest ?? ''}，正在后台下载…`, 'info', 3000);
      }
    } catch (err) {
      setStatus(`检查更新失败：${err instanceof Error ? err.message : String(err)}`, 'error', 4000);
    }
  };
  const doInstall = async (): Promise<void> => {
    try {
      const result = await bridge.install();
      if (!result.ok && result.error) setStatus(result.error, 'error', 5000);
    } catch (err) {
      setStatus(`更新失败：${err instanceof Error ? err.message : String(err)}`, 'error', 5000);
    }
  };

  checkBtn.addEventListener('click', () => void doCheck());
  installBtn.addEventListener('click', () => void doInstall());
  banner.addEventListener('click', () => {
    if (updateViewState?.status === 'ready') void doInstall();
  });
  bridge.onState((state) => paintUpdateUi(state));
  try {
    paintUpdateUi(await bridge.state());
  } catch {
    // 更新桥出错不影响正常游玩
  }
}

// —————————————— 账号 ——————————————

let accountMode: 'login' | 'register' = 'login';

/** 显示用的登录名：新账号是邮箱；还没绑邮箱的老账号显示原来的用户名 */
function accountLabel(): string {
  return account.user?.email ?? account.user?.username ?? '';
}

function setAccountMode(mode: 'login' | 'register'): void {
  accountMode = mode;
  $('tab-login').classList.toggle('active', mode === 'login');
  $('tab-register').classList.toggle('active', mode === 'register');
  $('account-submit').textContent = mode === 'login' ? '登录' : '注册';
  $('account-identifier-label').textContent =
    mode === 'login' ? '邮箱（旧账号可填用户名）' : '邮箱';
  $('account-forgot').hidden = mode !== 'login';
  $<HTMLInputElement>('account-email').autocomplete = mode === 'login' ? 'username' : 'email';
  $<HTMLInputElement>('account-password').autocomplete =
    mode === 'login' ? 'current-password' : 'new-password';
  $('account-code-row').hidden = mode !== 'register';
  if (mode !== 'register') $<HTMLInputElement>('account-code').value = '';
  setAccountMessage('');
}

function setAccountMessage(text: string, kind: 'error' | 'ok' = 'error'): void {
  const el = $('account-message');
  el.textContent = text;
  el.dataset.kind = kind;
}

function refreshAccountUi(): void {
  $('account-logged-out').hidden = account.loggedIn;
  $('account-logged-in').hidden = !account.loggedIn;
  $('account-server').textContent = apiBase();
  if (account.loggedIn) $('account-name').textContent = accountLabel();
  // 只有还没绑邮箱的老账号才显示绑定表单
  const canBind = account.loggedIn && !account.user?.email;
  $('account-bind').hidden = !canBind;
  if (!canBind) setBindMessage('');
  // 删除账号：登录后显示；没绑邮箱的账号先提示去绑定
  const canDelete = account.loggedIn && !!account.user?.email;
  $('account-danger').hidden = !account.loggedIn;
  $('account-delete-send').hidden = !canDelete;
  $('account-delete-form').hidden = true;
  $('account-delete-note').textContent = canDelete
    ? `删除账号会清空云端成绩和登录状态，不能恢复。验证码会发到 ${account.user?.email}。`
    : '账号还没绑定邮箱，先绑定邮箱才能删除。';
  setDeleteMessage('');
  refreshSettingsUi();
}

/** 首页那个「账号」入口和设置里的提示跟着登录状态走 */
function updateAccountUi(): void {
  $('go-account-quick').textContent = account.loggedIn ? `账号：${accountLabel()}` : '账号';
}

$('tab-login').addEventListener('click', () => setAccountMode('login'));
$('tab-register').addEventListener('click', () => setAccountMode('register'));

$('account-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void submitAccount();
});

async function submitAccount(): Promise<void> {
  const identifier = $<HTMLInputElement>('account-email').value.trim();
  const password = $<HTMLInputElement>('account-password').value;
  const code = $<HTMLInputElement>('account-code').value.trim();
  const action = accountMode === 'login' ? '登录' : '注册';
  if (identifier === '' || password === '') {
    setAccountMessage(accountMode === 'login' ? '邮箱（或旧用户名）和密码都要填。' : '邮箱和密码都要填。');
    return;
  }
  if (accountMode === 'register') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(identifier)) {
      setAccountMessage('注册要填邮箱，例如 name@example.com。');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setAccountMessage('先点「发送验证码」，把邮箱收到的 6 位验证码填上。');
      return;
    }
  }
  setAccountMessage(`正在${action}…`, 'ok');
  try {
    if (accountMode === 'login') await account.login(identifier, password);
    else await account.register(identifier, password, code);
    $<HTMLInputElement>('account-code').value = '';
    // 密码不需要留在页面里（尤其是公用设备上登出后）
    $<HTMLInputElement>('account-password').value = '';
    setAccountMessage(`${action}成功，正在同步成绩…`, 'ok');
    refreshAccountUi();
    updateAccountUi();
    try {
      const summary = await syncScores();
      setAccountMessage(`${action}成功，${summary}`, 'ok');
    } catch (err) {
      const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
      setAccountMessage(`${action}成功，但同步失败：${message}`, 'error');
    }
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setAccountMessage(`${action}失败：${message}`);
  }
}

$('account-send-code').addEventListener('click', () => {
  void sendRegisterCode();
});

async function sendRegisterCode(): Promise<void> {
  const email = $<HTMLInputElement>('account-email').value.trim();
  if (email === '') {
    setAccountMessage('先填邮箱。');
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    setAccountMessage('邮箱格式不对，例如 name@example.com。');
    return;
  }
  setAccountMessage('正在发送验证码…', 'ok');
  try {
    setAccountMessage(await account.sendRegisterCode(email), 'ok');
    $<HTMLInputElement>('account-code').focus();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setAccountMessage(`发送失败：${message}`);
  }
}

function setResetMessage(text: string, kind: 'error' | 'ok' = 'error'): void {
  const el = $('reset-message');
  el.textContent = text;
  el.dataset.kind = kind;
}

function showReset(on: boolean): void {
  $('account-tabs').hidden = on;
  $('account-form').hidden = on;
  $('account-forgot').hidden = on || accountMode !== 'login';
  $('account-reset').hidden = !on;
  if (on) {
    $<HTMLInputElement>('reset-email').value = $<HTMLInputElement>('account-email').value.trim();
    $<HTMLInputElement>('reset-code').value = '';
    $<HTMLInputElement>('reset-password').value = '';
    setResetMessage('');
    $<HTMLInputElement>('reset-email').focus();
  } else {
    setResetMessage('');
    if (accountMode === 'login') $<HTMLInputElement>('account-email').focus();
  }
}

$('account-forgot').addEventListener('click', () => {
  setAccountMode('login');
  showReset(true);
});

$('reset-cancel').addEventListener('click', () => showReset(false));

$('reset-send').addEventListener('click', () => {
  void sendResetCode();
});

$('account-reset-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void resetPassword();
});

async function sendResetCode(): Promise<void> {
  const email = $<HTMLInputElement>('reset-email').value.trim();
  if (email === '') {
    setResetMessage('先填注册邮箱。');
    return;
  }
  setResetMessage('正在发送…', 'ok');
  try {
    setResetMessage(await account.forgotPassword(email), 'ok');
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setResetMessage(`发送失败：${message}`);
  }
}

async function resetPassword(): Promise<void> {
  const email = $<HTMLInputElement>('reset-email').value.trim();
  const code = $<HTMLInputElement>('reset-code').value.trim();
  const password = $<HTMLInputElement>('reset-password').value;
  if (email === '' || code === '' || password === '') {
    setResetMessage('邮箱、验证码和新密码都要填。');
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    setResetMessage('验证码是 6 位数字。');
    return;
  }
  if (password.length < 6) {
    setResetMessage('新密码至少 6 个字符。');
    return;
  }
  setResetMessage('正在重置…', 'ok');
  try {
    const message = await account.resetPassword(email, code, password);
    setAccountMode('login');
    showReset(false);
    $<HTMLInputElement>('account-email').value = email;
    $<HTMLInputElement>('account-password').value = '';
    setAccountMessage(message, 'ok');
  } catch (err) {
    const text = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setResetMessage(`重置失败：${text}`);
  }
}

function setBindMessage(text: string, kind: 'error' | 'ok' = 'error'): void {
  const el = $('account-bind-message');
  el.textContent = text;
  el.dataset.kind = kind;
}

$('account-bind-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void submitBindEmail();
});

$('account-bind-send').addEventListener('click', () => {
  void sendBindCode();
});

async function sendBindCode(): Promise<void> {
  const email = $<HTMLInputElement>('account-bind-email').value.trim();
  const password = $<HTMLInputElement>('account-bind-password').value;
  if (email === '' || password === '') {
    setBindMessage('先填邮箱和密码。');
    return;
  }
  setBindMessage('正在发送验证码…', 'ok');
  try {
    setBindMessage(await account.sendBindCode(email, password), 'ok');
    $<HTMLInputElement>('account-bind-code').focus();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setBindMessage(`发送失败：${message}`);
  }
}

async function submitBindEmail(): Promise<void> {
  const email = $<HTMLInputElement>('account-bind-email').value.trim();
  const password = $<HTMLInputElement>('account-bind-password').value;
  const code = $<HTMLInputElement>('account-bind-code').value.trim();
  if (email === '' || password === '' || code === '') {
    setBindMessage('邮箱、密码和验证码都要填。');
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    setBindMessage('验证码是 6 位数字。');
    return;
  }
  setBindMessage('正在绑定…', 'ok');
  try {
    await account.bindEmail(email, password, code);
    refreshAccountUi();
    updateAccountUi();
    $('account-status').textContent = '邮箱绑定成功，以后可以用邮箱登录。';
    $<HTMLInputElement>('account-bind-email').value = '';
    $<HTMLInputElement>('account-bind-password').value = '';
    $<HTMLInputElement>('account-bind-code').value = '';
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setBindMessage(`绑定失败：${message}`);
  }
}

// —————————————— 删除账号 ——————————————

function setDeleteMessage(text: string, kind: 'error' | 'ok' = 'error'): void {
  const el = $('account-delete-message');
  el.textContent = text;
  el.dataset.kind = kind;
}

$('account-delete-send').addEventListener('click', () => {
  void sendDeleteCode();
});

async function sendDeleteCode(): Promise<void> {
  setDeleteMessage('正在发送验证码…', 'ok');
  try {
    setDeleteMessage(await account.sendDeleteCode(), 'ok');
    $('account-delete-form').hidden = false;
    $<HTMLInputElement>('account-delete-code').focus();
  } catch (err) {
    const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setDeleteMessage(`发送失败：${message}`);
  }
}

$('account-delete-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void submitDeleteAccount();
});

async function submitDeleteAccount(): Promise<void> {
  const code = $<HTMLInputElement>('account-delete-code').value.trim();
  if (!/^\d{6}$/.test(code)) {
    setDeleteMessage('验证码是 6 位数字。');
    return;
  }
  if (!window.confirm('确认删除账号？云端成绩和登录状态都会被清掉，不能恢复。')) return;
  setDeleteMessage('正在删除…', 'ok');
  try {
    const message = await account.deleteAccount(code);
    $<HTMLInputElement>('account-delete-code').value = '';
    showReset(false);
    setAccountMode('login');
    setAccountMessage(message, 'ok');
    refreshAccountUi();
    updateAccountUi();
  } catch (err) {
    const text = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
    setDeleteMessage(`删除失败：${text}`);
  }
}

$('account-sync').addEventListener('click', () => {
  void (async () => {
    const el = $('account-status');
    el.textContent = '正在同步…';
    try {
      el.textContent = await syncScores();
    } catch (err) {
      el.textContent = `同步失败：${err instanceof Error ? err.message : String(err)}`;
    }
  })();
});

$('account-logout').addEventListener('click', () => {
  void (async () => {
    await account.logout();
    showReset(false);
    setAccountMessage('已登出。本机成绩还在，重新登录后可以再同步。', 'ok');
    refreshAccountUi();
    updateAccountUi();
  })();
});

account.onChange = () => {
  refreshAccountUi();
  updateAccountUi();
};

/** 启动时如果本机存着 token，悄悄换回用户信息并把云端成绩合进来 */
async function restoreAccount(): Promise<void> {
  if (!account.token) return;
  try {
    const { scores } = await account.me();
    mergeRecords(scores);
    renderChartList();
    updateAccountUi();
  } catch {
    // 服务器没开、token 过期都无所谓，本地照常用
  }
}

// —————————————— 交互 ——————————————

$('go-import').addEventListener('click', () => showScreen('import'));
$('go-tutorial').addEventListener('click', () => showScreen('tutorial'));
$('go-settings').addEventListener('click', () => openSettings('home'));
$('go-account-quick').addEventListener('click', () => openAccount('home'));
$('go-account').addEventListener('click', () => openAccount('settings'));
$('import-back').addEventListener('click', () => showScreen('home'));
$('tutorial-back').addEventListener('click', () => showScreen('home'));
$('chart-back').addEventListener('click', () => showScreen('import'));
$('chart-start').addEventListener('click', () => void startPlaying());
$('chart-delete').addEventListener('click', () => {
  void (async () => {
    if (!detailEntry?.saved) return;
    if (!window.confirm(`删除本机保存的谱面「${detailEntry.name}」？云端的成绩不会被删。`)) return;
    await removeSavedChart(detailEntry.name);
    await refreshLibrary();
    showScreen('import');
  })();
});
$('charts-reveal').addEventListener('click', () => {
  void desktopCharts()?.reveal();
});
$('tutorial-play').addEventListener('click', () => showScreen('import'));
$('settings-back').addEventListener('click', () => showScreen(settingsReturn));
$('account-back').addEventListener('click', () => showScreen(accountReturn));
$('go-resume').addEventListener('click', () => {
  if (!chart) return;
  // 继续游玩也要按当前的演示模式设置走，不能沿用上一局的状态
  applyPlayMode();
  paused = true;
  // 上一局已经结算过的话，resultShown 还是 true；不清掉的话暂停浮层会被
  // 「结算页不显示暂停层」的判断藏起来，只剩一个停住的画面。清掉后点「继续」
  // 会命中 resumeGame 里的「已经到结尾就从头来」分支。
  resultShown = false;
  showScreen('play');
  $('pause-note').textContent = `${chart.meta.name} · ${chart.meta.level}`;
  updateChartInfo();
  renderGameHud(true);
  syncPauseUi();
});

$('pause-btn').addEventListener('click', pauseGame);
$('pause-resume').addEventListener('click', () => void resumeGame());
$('pause-restart').addEventListener('click', () => {
  restartSession();
  clock.seek(0);
  void resumeGame();
});
$('pause-home').addEventListener('click', () => {
  $('pause-overlay').hidden = true;
  leavePlay('暂停菜单里点了返回主菜单');
});

$('result-retry').addEventListener('click', () => void startPlaying());
$('result-settings').addEventListener('click', () => openSettings('result'));
$('result-back').addEventListener('click', () => leavePlay('结算页点了返回主菜单'));

$('file').addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (file) void importChartFile(file);
  // 清掉选择，才能再次选同一个文件触发 change（比如改完谱面重新导入）
  target.value = '';
});

/**
 * 把判定窗口、分数公式这些数字填进教程，数值直接来自判定层，改参数不会和教程脱节 */
function fillTutorial(): void {
  $('tut-grace').textContent = String(JUDGMENT.holdGrace);
  $('tut-tail').textContent = String(JUDGMENT.holdTail);
  const flickRule =
    platform === 'mobile'
      ? 'Flick 到判定线时要在音符的判定带里朝任意方向快速划一下才会命中（点一下不算，按住长条时慢慢漂移不会误触发）；' +
        '提前划进判定窗口也算，命中后会走到判定线再消失；一根手指减速或停一下可以连续划。'
      : platform === 'desktop'
        ? 'Flick 和 Drag 一样：到判定线时按住鼠标左键、任意字母键，或在音符判定带里按住触屏，就自动 Perfect，不需要划。'
        : 'Flick 可以朝任意方向划一下，也可以像 Drag 一样到判定线时按住自动 Perfect（两种都行）；触屏操作同样要落在音符的判定带里。';
  $('tut-judge').textContent =
    `Tap / Hold 头部的时机误差在 ±${JUDGMENT.perfect} 秒内是 Perfect，±${JUDGMENT.good} 秒内是 Good，再晚就算 Miss；` +
    `Flick 和 Drag 没有 Good 档，在 ±${JUDGMENT.good} 秒窗口内判上就是 Perfect（金色）。` +
    `Hold 要在头部按下，按到尾巴附近：末尾 ${JUDGMENT.holdTail} 秒内提前松手也算通过，` +
    `中途松手有 ${JUDGMENT.holdGrace} 秒宽限，超过就断成 Miss。` +
    `触屏采用 Phigros 的垂直判定：触点要落在音符沿判定线方向的判定带里（半宽 ${JUDGMENT.touchBandHalf}，` +
    '随判定线移动 / 旋转），垂直于判定线的方向不限；鼠标 / 键盘没有落点，仍是全屏判定。' +
    'Drag 到判定线时判定带上有手指 / 按键按着就自动 Perfect（不会提前判掉）；' +
    'Drag 和提前命中的 Flick 都会继续走到判定线再消失，打击特效在音符自己的时刻才播；' +
    flickRule +
    (platform === 'mobile'
      ? ''
      : ' 键盘上同刻出现 3 个及以上 Tap / Hold 时，按一个键会把整组一起判掉（键盘和弦辅助）。');
  $('tut-score').textContent =
    '得分 = 90 万 × 准确率 + 10 万 × 最大连击占比，满分 1000000。' +
    `准确率里 Perfect 算 100%、Good 算 ${GOOD_ACCURACY_PERCENT}%、Miss 算 0；` +
    '长条在尾巴走完时结算分数和连击，断掉的长条按 Miss 计。';
  $('tut-ranks').innerHTML = RANKS.map((rank, index) => {
    const range =
      index === 0
        ? '1000000（满分）'
        : rank.min <= 0
          ? `低于 ${RANKS[index - 1].min}`
          : `≥ ${rank.min}`;
    return `<tr><td>${escapeHtml(rank.label)}</td><td>${escapeHtml(range)}</td></tr>`;
  }).join('');
}

/**
 * 按平台调整教程 / 首页说明：
 * - 手机 App 去掉键盘等电脑端功能与文案，只留触屏说明
 * - 电脑端 / 网页端保留键盘提示，Flick 规则按平台写清楚
 */
function applyPlatformHints(): void {
  if (mobileApp) {
    // 手机 App 没有拖放和键盘，首页 / 导入页文案只留触屏操作。
    // Android / iOS 的文件选择器对未知扩展名 `.pez` 支持不一致（很多文件管理器会把它标成
    // application/octet-stream，写 accept=".pez" 时直接变成灰色选不了）；手机端去掉 accept，
    // 选到的文件由 isPez 校验，桌面端仍保留 .pez 过滤。
    $('file').removeAttribute('accept');
    $('import-note').textContent = '选择 .pez 文件，会存进谱面库';
    $('drop-title').innerHTML = '选择 <code>.pez</code> 文件';
    $('tut-flick-desc').textContent =
      '粉色带白尖角。到判定线时在音符的判定带里朝任意方向快速划一下（点一下不算，提前划进判定窗口也算）；命中后会走到判定线再消失，一根手指减速或停一下可以连续划。';
    $('tut-pointer-row').innerHTML =
      '<td>触屏</td><td>手机按官方全屏布局（1350×900 铺满整块屏幕），手指落在音符沿判定线方向的判定带里：点一下 = Tap；按住不放 = Hold；在判定带里朝任意方向快速划一下 = Flick。判定带会跟着判定线移动 / 旋转，垂直于判定线的方向不限。</td>';
    return;
  }

  $('foot-keys').textContent = input.fullKeyboard
    ? 'A–Z 全是点按键 · R 不会暂停'
    : 'D F J K 也可以当点按用';

  if (platform === 'desktop') {
    $('tut-flick-desc').textContent =
      '粉色带白尖角。鼠标 / 键盘和 Drag 一样：到判定线时按住就自动 Perfect，不需要划；触屏则在音符的判定带里任意方向划一下。';
    $('tut-pointer-row').innerHTML =
      '<td>鼠标左键 / 触屏</td><td>鼠标是全屏判定：点画面任意位置 = Tap，按住不放 = Hold，到判定线时按住即可打 Flick（和 Drag 一样）。触屏是垂直判定：手指要落在音符沿判定线方向的判定带里。鼠标右键不会触发判定。</td>';
  } else {
    $('tut-flick-desc').textContent =
      '粉色带白尖角。可以朝任意方向划一下，也可以像 Drag 一样到判定线时按住自动 Perfect（两种都行）；触屏操作要落在音符的判定带里。';
    $('tut-pointer-row').innerHTML =
      '<td>鼠标左键 / 触屏</td><td>鼠标 / 键盘是全屏判定：点任意位置 = Tap，按住不放 = Hold，按住后拖动超过一小段 = Flick（也可以像 Drag 一样按住等判定线）。触屏是垂直判定：手指要落在音符沿判定线方向的判定带里，在带里任意方向滑动 = Flick。鼠标右键不会触发判定。</td>';
  }

  if (!input.fullKeyboard) return;
  $('tut-key-row').innerHTML =
    '<td><kbd>A</kbd>–<kbd>Z</kbd></td><td>整个键盘的字母都是点按键（一只手能盖的范围比 D F J K 大得多）；' +
    'Flick 和 Drag 一样，到判定线时按住任意键就自动 Perfect，不需要卡点</td>';
  $('tut-restart-row').innerHTML =
    '<td><kbd>R</kbd></td><td>只是普通点按键：不会暂停，也不会从头重来；重来请走暂停菜单</td>';
}

// 拖放：在任何画面都能用，松手就直接开始
document.body.addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('dragging');
  $('drop-zone').classList.add('hot');
});
for (const type of ['dragleave', 'dragend'] as const) {
  document.body.addEventListener(type, () => {
    document.body.classList.remove('dragging');
    $('drop-zone').classList.remove('hot');
  });
}
document.body.addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dragging');
  $('drop-zone').classList.remove('hot');
  const file = event.dataTransfer?.files?.[0];
  if (file) void importChartFile(file);
});

// 游玩时禁止页面手势 / 滚动 / 下拉刷新：手机浏览器把触摸当成拖动会触发 pointercancel，导致漏判
document.addEventListener('touchmove', (event) => {
  if (screen === 'play') event.preventDefault();
}, { passive: false });
document.addEventListener('gesturestart', (event) => {
  if (screen === 'play') event.preventDefault();
});

window.addEventListener('keydown', (event) => {
  if (mobileApp || isEditableEvent(event)) return;
  if (event.code === 'Space' && screen !== 'settings') {
    event.preventDefault();
    if (screen === 'play') {
      if (clock.isPlaying) pauseGame();
      else void resumeGame();
    } else if (screen === 'import' || screen === 'tutorial') {
      showScreen('home');
    }
    return;
  }
  if (screen !== 'play') return;
  // R 是普通的点按键（整个键盘都参与判定），不会暂停也不会重来；重来走暂停菜单
  if (event.key === 'Escape') {
    // Esc 只管暂停 / 继续：打歌时误触一下就把整首丢掉太伤了，
    // 回主菜单改成必须点暂停菜单里的「返回主菜单」
    if (clock.isPlaying) pauseGame();
    else void resumeGame();
  } else if (event.key === 'ArrowLeft' && !clock.isPlaying) {
    // 检查谱面用：界面上没有进度条了，键盘还留着跳时间的口子
    clock.seek(clock.rawSeconds - 5);
    restartSession();
    updateChartInfo();
  } else if (event.key === 'ArrowRight' && !clock.isPlaying) {
    clock.seek(clock.rawSeconds + 5);
    restartSession();
    updateChartInfo();
  }
});

// —————————————— 渲染循环 ——————————————

let lastHudAt = 0;
app.ticker.add(() => {
  if (!chart) return;
  const seconds = chartSeconds();

  // 输入要在本帧推进之前处理，而且用的是事件发生时的时刻
  if (clock.isPlaying) {
    if (playMode) {
      const usedFlickPointers = new Set<number>();
      for (const event of input.poll()) {
        if (
          event.kind === 'flick' &&
          event.pointerId !== undefined &&
          usedFlickPointers.has(event.pointerId)
        ) {
          continue;
        }
        const hit = session.handleInput(event);
        if (hit && event.kind === 'flick' && event.pointerId !== undefined) {
          usedFlickPointers.add(event.pointerId);
          input.consumeFlick(event.pointerId);
        }
      }
      session.update(seconds, input.pointersDown, input.keysDown, input.frameTouches());
    } else {
      // 演示模式（Auto Play）：忽略输入，由 session.update 自动把音符判成 Perfect
      input.poll();
      session.update(seconds, 0, 0);
    }
  } else {
    input.poll();
  }

  renderer.render(chart, seconds, session);

  // 一首歌放完了就出结算（演示模式也出，但不计入成绩）；按谱面结束算，不等音频尾奏
  if (clock.isPlaying && !resultShown) {
    const end = songEndSeconds();
    if (end > 0 && clock.seconds >= end) finishSong();
  }

  const now = performance.now();
  if (now - lastHudAt < 50) return;
  lastHudAt = now;

  updateInfoFade();
  renderGameHud();
});

declare global {
  interface Window {
    /**
     * 调试钩子。浏览器在标签页不可见时会停掉 requestAnimationFrame，
     * 于是 Pixi 的 ticker 不再运行、画面既不会更新也不会出帧。
     * 这个方法手动完成「更新 + 出帧」，自动化截图和排查渲染问题都靠它。
     */
    hyw?: {
      renderAt(seconds: number): Record<string, unknown> | null;
      info(): Record<string, unknown> | null;
      /** 判定状态，自动化测试和调难度时用得上 */
      game(): Record<string, unknown> | null;
      setMode(mode: 'play' | 'watch'): void;
      screen(): string;
      go(next: string): void;
      open(url: string, name?: string): Promise<void>;
      /** 按「导入」的完整流程走一遍：抓一个 .pez、存进谱面库、打开详情页 */
      import(url: string, name: string): Promise<void>;
      /** 详情页上按「开始」 */
      start(): Promise<void>;
      /** 跳时间：界面上没有进度条了，检查谱面时用这个 */
      seek(seconds: number): void;
      /** 直接跳到曲子末尾出结算，用来验证结算页 */
      finish(): void;
      /** 某个版本（默认本机）的成绩记录 */
      records(): Record<string, unknown>;
      /** 账号状态与同步，自动化测试用 */
      account(): Record<string, unknown>;
      /** 桌面版的窗口尺寸状态；网页版里是 null */
      desktop(): WindowSizeState | null;
      sync(): Promise<string>;
      signOut(): Promise<void>;
      /** 某条判定线当前的渲染参数，排查贴图尺寸/位置用 */
      lineInfo(index: number): Record<string, unknown> | null;
      /**
       * 谱面可以用 visibleTime<0 / alpha=0 把音符藏起来（上隐、全隐玩法）。
       * 打开这个开关后这些音符也会画出来，用来核对谱面里到底有什么。
       */
      showAllNotes(on?: boolean): boolean;
      /**
       * 把当前画面导出成 PNG 的 base64。
       * 用 Pixi 自己的离屏导出，**不经过浏览器合成器** ——
       * 标签页不可见时截图会失败，但这个方法照样能拿到画面。
       */
      snapshot(): Promise<string>;
      readonly settings: typeof settings;
      readonly library: readonly { name: string; url: string }[];
      readonly clock: SongClock;
      readonly session: PlaySession;
      readonly input: InputTracker;
      readonly field: Playfield;
      readonly calibration: LatencyCalibration;
    };
  }
}

window.hyw = {
  renderAt(seconds: number): Record<string, unknown> | null {
    if (!chart) return null;
    renderer.render(chart, seconds - chart.meta.offset, session);
    // ticker 停摆时 Pixi 不会自己出帧，这里显式渲染一次
    app.render();
    return { ...renderer.lastFrame };
  },
  info(): Record<string, unknown> | null {
    if (!chart) return null;
    return {
      name: chart.meta.name,
      lines: chart.lines.length,
      notes: chart.totalNotes,
      maxCombo: chart.maxCombo,
      durationSeconds: Number(chart.durationSeconds.toFixed(3)),
      audioSeconds: Number(clock.duration.toFixed(3)),
      playing: clock.isPlaying,
      mode: playMode ? 'play' : 'watch',
      autoPlay: !playMode,
      screen,
      seconds: Number(chartSeconds().toFixed(3)),
      offsetMs: Math.round(settings.offset * 1000),
      demoMode: settings.demoMode,
      /** 上一次离开游玩画面的原因（排查「打着打着回主菜单」这类问题用） */
      lastExitReason,
      lineTextures: lineTextures ? lineTextures.map.size : 0,
      missingTextures: lineTextures ? lineTextures.missing : [],
      texturedLines: renderer.lastFrame.texturedLines,
      best: chart ? bestRecord(chartIdOf(chart)) : null,
    };
  },
  game(): Record<string, unknown> | null {
    if (!chart) return null;
    const upcoming = session.judgeNotes
      .filter((n) => !n.resolved && !n.holding)
      .slice(0, 6)
      .map((n) => ({
        type: n.note.type,
        at: Number(n.hitSeconds.toFixed(4)),
        x: n.note.positionX,
      }));
    return {
      mode: playMode ? 'play' : 'watch',
      seconds: Number(chartSeconds().toFixed(4)),
      pointers: input.pointersDown,
      stats: session.stats,
      lastGrade: session.lastGrade,
      resultShown,
      upcoming,
    };
  },
  setMode(mode: 'play' | 'watch'): void {
    playMode = mode === 'play';
    session.autoPlay = !playMode;
    restartSession();
    updateChartInfo();
    renderGameHud(true);
    syncPauseUi();
  },
  screen: () => screen,
  go(next: string): void {
    showScreen(next as Screen);
  },
  open: (url: string, name = 'chart') => openAndPlay(url, name),
  import: async (url: string, name: string) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await importChartFile(new File([await res.arrayBuffer()], `${name}.pez`));
  },
  start: () => startPlaying(),
  seek(seconds: number): void {
    // 调试接口里的秒数按歌曲时间算（和 renderAt 一致），seek 内部用的是原始音频位置
    clock.seek(seconds + clock.offset);
    restartSession();
    updateChartInfo();
  },
  finish(): void {
    if (!chart) return;
    resultShown = false;
    clock.seek(songEndSeconds() + clock.offset);
    renderGameHud(true);
    finishSong();
  },
  records: () => allRecords(),
  desktop: () => lastWindowSize,
  account: () => ({
    loggedIn: account.loggedIn,
    user: account.user,
    baseUrl: apiBase(),
    serverUrlSetting: settings.serverUrl,
    defaultServerUrl: defaultServerUrl(),
  }),
  sync: () => syncScores(),
  signOut: () => account.logout(),
  lineInfo: (index: number) => renderer.describeLine(index),
  showAllNotes(on = true): boolean {
    renderer.showAllNotes = on;
    if (chart) {
      // 立刻按当前时刻重画一帧，暂停中也能看到效果
      renderer.render(chart, chartSeconds(), session);
      app.render();
    }
    return renderer.showAllNotes;
  },
  snapshot: () => {
    // 先把画面渲染一次，保证导出的内容和刚才定位的时刻一致
    app.render();
    // 必须显式给 frame：不给的话 Pixi 会按整个 stage 的包围盒去算，
    // 遇到尺寸离谱的判定线会申请几个 G 的缓冲直接崩掉
    return app.renderer
      .extract.base64({
        target: app.stage,
        frame: new Rectangle(0, 0, app.screen.width, app.screen.height),
      })
      // Pixi 返回的是完整 data URL，这里只留纯 base64 ——
      // 直接拿带前缀的串去 base64 解码会字节错位，解出来不是 PNG
      .then((url) => url.slice(url.indexOf(',') + 1));
  },
  settings,
  get library() {
    return library;
  },
  clock,
  session,
  input,
  field,
  calibration,
};

/**
 * 手机竖屏时的提示。
 * 打包的 App 已经锁成横屏了（见 tools/patch-mobile-orientation.mjs），
 * 但用手机浏览器打开网页版时没法强制转屏，只能提示一下；不想看可以关掉。
 *
 * 判断条件是「触屏为主」的设备：只看 maxTouchPoints 的话，带触摸屏的笔记本
 * （鼠标才是主力）也会被当成手机，窗口一竖起来就弹这个挡住画面。
 */
let rotateHintDismissed = false;

function updateOrientationHint(): void {
  const portrait = window.innerHeight > window.innerWidth;
  const touchPrimary = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  $('rotate-hint').hidden = !(portrait && touchPrimary) || rotateHintDismissed;
}

$('rotate-dismiss').addEventListener('click', () => {
  rotateHintDismissed = true;
  updateOrientationHint();
});

window.addEventListener('resize', () => {
  syncRendererResolution();
  updateLayout();
  // 留白宽度变了可能要在紧凑/完整两种信息版式之间切换
  updateChartInfo();
  updateOrientationHint();
});

// —————————————— 启动 ——————————————

renderChartList(); // 先渲染仓库自带的那几张，导入保存的随后异步合进来
void refreshLibrary();
updateLayout();
fillTutorial();
applyPlatformHints();
watchDpr();
setAccountMode('login');
void initWindowSizeSettings();
void initUpdater();
updateOrientationHint();
showScreen('home');
// ticker 在菜单画面不需要跑，进游玩画面时再启
app.ticker.stop();
void restoreAccount();
