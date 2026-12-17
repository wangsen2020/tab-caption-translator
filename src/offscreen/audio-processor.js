class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.buffer = [];
    this.frameSize = 1024; // ~64ms at 16kHz
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) {
      return true;
    }

    const chCount = input.length;
    const len = input[0].length;
    const mono = new Float32Array(len);

    if (chCount === 1) {
      mono.set(input[0]);
    } else {
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let c = 0; c < chCount; c++) {
          sum += input[c][i];
        }
        mono[i] = sum / chCount;
      }
    }

    if (sampleRate === this.targetRate) {
      for (let i = 0; i < mono.length; i++) {
        this.buffer.push(mono[i]);
      }
    } else {
      const ratio = sampleRate / this.targetRate;
      const outLen = Math.max(1, Math.floor(mono.length / ratio));
      for (let i = 0; i < outLen; i++) {
        const srcIdx = i * ratio;
        const idx0 = Math.floor(srcIdx);
        const idx1 = Math.min(mono.length - 1, idx0 + 1);
        const frac = srcIdx - idx0;
        this.buffer.push(mono[idx0] * (1 - frac) + mono[idx1] * frac);
      }
    }

    while (this.buffer.length >= this.frameSize) {
      const chunk = new Float32Array(this.buffer.splice(0, this.frameSize));
      this.port.postMessage(chunk, [chunk.buffer]);
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
