/**
 * Converts Web Audio microphone input to transferable mono PCM chunks at 16 kHz.
 * 将 Web Audio 麦克风输入转换为可转移的 16 kHz 单声道 PCM 数据块。
 */
class ReachyMicPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samplesPerChunk = 1024;
    this.chunk = new Int16Array(this.samplesPerChunk);
    this.chunkOffset = 0;
    this.sourceFrame = 0;
    this.nextOutputFrame = 0;
    this.previousSample = null;
    this.step = sampleRate / 16000;
  }

  /** Mixes input channels, resamples audio, emits PCM chunks, and outputs silence locally.
   * 混合输入声道、重采样并输出 PCM 数据块，同时在本机监听端输出静音。
   */
  process(inputs, outputs) {
    const channels = inputs[0];
    if (channels && channels.length > 0) {
      const frameCount = channels[0].length;
      for (let frame = 0; frame < frameCount; frame += 1) {
        let mono = 0;
        for (const channel of channels) mono += channel[frame] ?? 0;
        mono /= channels.length;
        this.resampleSample(mono);
      }
    }

    // Keep the Web Audio graph alive without monitoring the robot mic locally.
    for (const channel of outputs[0] ?? []) channel.fill(0);
    return true;
  }

  /** Linearly resamples one input sample onto the 16 kHz output timeline.
   * 将一个输入采样点线性重采样到 16 kHz 输出时间轴。
   */
  resampleSample(sample) {
    if (this.previousSample === null) {
      this.writeSample(sample);
      this.nextOutputFrame = this.step;
    } else {
      while (this.nextOutputFrame <= this.sourceFrame) {
        const fraction = this.nextOutputFrame - (this.sourceFrame - 1);
        const interpolated = this.previousSample + (sample - this.previousSample) * fraction;
        this.writeSample(interpolated);
        this.nextOutputFrame += this.step;
      }
    }

    this.previousSample = sample;
    this.sourceFrame += 1;
  }

  /** Clamps a sample, converts it to signed 16-bit PCM, and posts complete chunks.
   * 限制采样幅度、转换为有符号 16 位 PCM，并发送已填满的数据块。
   */
  writeSample(sample) {
    const clipped = Math.max(-1, Math.min(1, sample));
    this.chunk[this.chunkOffset] = clipped < 0
      ? Math.round(clipped * 32768)
      : Math.round(clipped * 32767);
    this.chunkOffset += 1;

    if (this.chunkOffset === this.samplesPerChunk) {
      const buffer = this.chunk.buffer;
      this.port.postMessage(buffer, [buffer]);
      this.chunk = new Int16Array(this.samplesPerChunk);
      this.chunkOffset = 0;
    }
  }
}

registerProcessor('reachy-mic-pcm', ReachyMicPcmProcessor);
