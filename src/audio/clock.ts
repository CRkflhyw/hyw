/**
 * 基于 Web Audio 的歌曲时钟。
 *
 * 音游的时钟必须是音频时钟，不能用 performance.now() 或 rAF 的时间戳 ——
 * 后者和实际播放位置会持续漂移，判定就会时早时晚。
 *
 * 另外「你听到的时刻」比音频上下文的处理时刻要晚 outputLatency 秒，
 * 所以画面要按扣掉这段延迟之后的位置来画，否则会整体偏早。
 */
export class SongClock {
  private readonly ctx: AudioContext;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;

  /** 本次播放从歌曲的第几秒开始 */
  private startOffset = 0;
  /** 调用 start() 时音频上下文的时刻 */
  private startCtxTime = 0;

  /** 暂停时停在的位置，秒 */
  private pausedAt = 0;
  private playing = false;

  /**
   * 用户校准偏移，秒。
   * 数值越大，谱面相对音乐越晚（音符看起来来得越晚）。
   */
  offset = 0;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
  }

  get context(): AudioContext {
    return this.ctx;
  }

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  async decode(data: ArrayBuffer): Promise<void> {
    this.stop();
    // decodeAudioData 会「吃掉」传入的 buffer，谱面包里的字节要留着复用所以先复制
    try {
      this.buffer = await this.ctx.decodeAudioData(data.slice(0));
    } catch (err) {
      // 解码失败时别把上一个谱面的音频留着，否则这次「开始」失败还会用到旧歌
      this.buffer = null;
      throw err;
    }
    this.pausedAt = 0;
  }

  /** 音频上下文可能因为浏览器策略处于挂起状态，第一次交互时要唤醒 */
  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  /** 从音频的 `fromSeconds`（原始音频位置，不扣校准偏移）开始播放 */
  play(fromSeconds = this.pausedAt): void {
    if (!this.buffer) return;
    this.stopSource();

    const offset = Math.max(0, Math.min(fromSeconds, this.buffer.duration));
    this.startOffset = offset;
    const now = this.ctx.currentTime;
    this.startCtxTime = Number.isFinite(now) ? now : 0;
    this.pausedAt = offset;

    const source = this.ctx.createBufferSource();
    source.buffer = this.buffer;
    source.connect(this.ctx.destination);
    source.start(0, offset);
    this.source = source;
    this.playing = true;
  }

  pause(): void {
    if (!this.playing) return;
    // 存原始音频位置：若把扣过 offset 的 seconds 存进来，恢复时会再扣一次偏移
    this.pausedAt = this.rawSeconds;
    this.stopSource();
    this.playing = false;
  }

  /** 跳到音频的 `seconds`（原始音频位置，不扣校准偏移） */
  seek(seconds: number): void {
    const wasPlaying = this.playing;
    const target = Math.max(0, Math.min(seconds, this.duration));
    this.stopSource();
    this.pausedAt = target;
    this.playing = false;
    if (wasPlaying) this.play(target);
  }

  stop(): void {
    this.stopSource();
    this.playing = false;
    this.pausedAt = 0;
  }

  private stopSource(): void {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // 已经停过就忽略
      }
      this.source.disconnect();
      this.source = null;
    }
  }

  /** 音频当前所在的原始位置（没有扣掉校准偏移），秒 */
  get rawSeconds(): number {
    if (!this.playing) return this.pausedAt;

    // 输出延迟：从音频被处理到实际发出声音之间的时间。
    // 个别设备 / 驱动会报 NaN 或非有限值，不能让它把歌曲时间变成 NaN 卡死。
    const now = this.ctx.currentTime;
    if (!Number.isFinite(now)) return this.pausedAt;
    const latencyRaw = this.ctx.outputLatency;
    const latency =
      typeof latencyRaw === 'number' && Number.isFinite(latencyRaw) && latencyRaw >= 0
        ? latencyRaw
        : 0;
    const raw = this.startOffset + (now - latency - this.startCtxTime);
    return Number.isFinite(raw) ? raw : this.pausedAt;
  }

  /** 歌曲当前的播放位置，秒（已经扣掉校准偏移；暂停和播放时同一个坐标系） */
  get seconds(): number {
    return this.rawSeconds - this.offset;
  }
}
