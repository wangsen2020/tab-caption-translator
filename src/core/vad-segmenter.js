export function computeRms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}

function concatFloat32(chunks) {
  let total = 0;
  for (let i = 0; i < chunks.length; i++) {
    total += chunks[i].length;
  }
  const out = new Float32Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].length;
  }
  return out;
}

export class VadSegmenter {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate || 16000;
    this.threshold = options.threshold !== undefined ? options.threshold : 0.012;
    this.preRollSamples = Math.round(((options.preRollMs !== undefined ? options.preRollMs : 300) / 1000) * this.sampleRate);
    this.minSpeechSamples = Math.round(((options.minSpeechMs !== undefined ? options.minSpeechMs : 450) / 1000) * this.sampleRate);
    this.silenceSamples = Math.round(((options.silenceMs !== undefined ? options.silenceMs : 550) / 1000) * this.sampleRate);
    this.maxSegmentSamples = Math.round(((options.maxSegmentMs !== undefined ? options.maxSegmentMs : 6500) / 1000) * this.sampleRate);
    this.overlapSamples = Math.round(((options.overlapMs !== undefined ? options.overlapMs : 250) / 1000) * this.sampleRate);

    this.reset();
  }

  updateSettings(options = {}) {
    if (options.threshold !== undefined) this.threshold = options.threshold;
    if (options.silenceMs !== undefined) {
      this.silenceSamples = Math.round((options.silenceMs / 1000) * this.sampleRate);
    }
    if (options.maxSegmentMs !== undefined) {
      this.maxSegmentSamples = Math.round((options.maxSegmentMs / 1000) * this.sampleRate);
    }
  }

  reset() {
    this.speaking = false;
    this.preRoll = [];
    this.preRollLen = 0;
    this.speechChunks = [];
    this.speechLen = 0;
    this.trailingSilenceLen = 0;
  }

  _pushPreRoll(chunk) {
    if (this.preRollSamples <= 0) return;
    this.preRoll.push(chunk);
    this.preRollLen += chunk.length;
    while (this.preRollLen > this.preRollSamples && this.preRoll.length > 1) {
      const oldest = this.preRoll.shift();
      this.preRollLen -= oldest.length;
    }
  }

  _emitCurrent(keepOverlap = false) {
    const merged = concatFloat32(this.speechChunks);
    this.speechChunks = [];
    this.speechLen = 0;
    this.trailingSilenceLen = 0;

    if (keepOverlap && this.overlapSamples > 0 && merged.length > this.overlapSamples) {
      const tail = merged.slice(merged.length - this.overlapSamples);
      this.speechChunks = [tail];
      this.speechLen = tail.length;
      this.speaking = true;
    } else {
      this.speaking = false;
    }
    return merged;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) {
      return { rms: 0, speaking: this.speaking, segments: [] };
    }
    const frame = chunk instanceof Float32Array ? chunk : new Float32Array(chunk);
    const rms = computeRms(frame);
    const isVoice = rms >= this.threshold;
    const segments = [];

    if (!this.speaking) {
      if (isVoice) {
        this.speaking = true;
        this.speechChunks = [...this.preRoll, frame];
        this.speechLen = this.preRollLen + frame.length;
        this.preRoll = [];
        this.preRollLen = 0;
        this.trailingSilenceLen = 0;
      } else {
        this._pushPreRoll(frame);
      }
    } else {
      this.speechChunks.push(frame);
      this.speechLen += frame.length;
      if (isVoice) {
        this.trailingSilenceLen = 0;
      } else {
        this.trailingSilenceLen += frame.length;
      }

      if (this.speechLen >= this.maxSegmentSamples) {
        if (this.speechLen >= this.minSpeechSamples) {
          segments.push(this._emitCurrent(true));
        } else {
          this.speechChunks = [];
          this.speechLen = 0;
          this.speaking = false;
          this.trailingSilenceLen = 0;
        }
      } else if (this.trailingSilenceLen >= this.silenceSamples) {
        if (this.speechLen - this.trailingSilenceLen >= this.minSpeechSamples) {
          segments.push(this._emitCurrent(false));
        } else {
          // Too short: likely a brief click/cough
          this.speechChunks = [];
          this.speechLen = 0;
          this.speaking = false;
          this.trailingSilenceLen = 0;
        }
      }
    }

    return { rms, speaking: this.speaking, segments };
  }

  flush() {
    if (!this.speaking || this.speechLen - this.trailingSilenceLen < this.minSpeechSamples) {
      this.reset();
      return null;
    }
    const seg = this._emitCurrent(false);
    this.reset();
    return seg;
  }
}
