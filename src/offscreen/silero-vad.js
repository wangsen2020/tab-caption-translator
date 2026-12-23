import * as ort from 'onnxruntime-web';

const SAMPLE_RATE = 16000;
const WINDOW_SAMPLES = 512;
const CONTEXT_SAMPLES = 64;
const STATE_SIZE = 2 * 1 * 128;

/**
 * Compute lightweight signal energy and estimated SNR stats for fast pre-filtering.
 */
export function computeSignalStats(float32Audio, frameSize = WINDOW_SAMPLES) {
  if (!float32Audio || float32Audio.length === 0) {
    return { rms: 0, peak: 0, snrDb: 0, activeFrameRatio: 0 };
  }
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < float32Audio.length; i++) {
    const s = float32Audio[i];
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / float32Audio.length);

  const frameRms = [];
  for (let offset = 0; offset + frameSize <= float32Audio.length; offset += frameSize) {
    let fSum = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = float32Audio[offset + i];
      fSum += s * s;
    }
    frameRms.push(Math.sqrt(fSum / frameSize));
  }
  if (frameRms.length === 0) {
    return { rms, peak, snrDb: 0, activeFrameRatio: rms >= 0.005 ? 1 : 0 };
  }
  const sorted = [...frameRms].sort((a, b) => a - b);
  const noiseFloor = Math.max(1e-6, sorted[Math.floor(sorted.length * 0.15)] || 1e-6);
  const speechPeak = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] || noiseFloor;
  const snrDb = Math.max(0, 20 * Math.log10(speechPeak / noiseFloor));
  const activeFrameRatio = frameRms.filter((v) => v >= Math.max(0.004, noiseFloor * 1.6)).length / frameRms.length;
  return { rms, peak, snrDb, activeFrameRatio };
}

/**
 * Pre-ASR Silero VAD v5 filter running on onnxruntime-web WASM.
 * Skips pure silence / non-speech BGM before invoking Whisper/Moonshine to eliminate hallucinations.
 * Fails open if model loading or inference errors occur.
 */
export class SileroVadFilter {
  constructor({ sessionFactory = null, modelUrl = '' } = {}) {
    this.sessionFactory = sessionFactory;
    this.modelUrl = modelUrl;
    this.session = null;
    this.loadingPromise = null;
    this.disabled = false;
    this._loggedError = false;
    this._tensorFactory = (type, data, dims) => new ort.Tensor(type, data, dims);
  }

  _resolveModelUrl() {
    if (this.modelUrl) return this.modelUrl;
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      return chrome.runtime.getURL('vad/silero_vad_v5.onnx');
    }
    return '';
  }

  isLoaded() {
    return Boolean(this.session);
  }

  async ensureLoaded() {
    if (this.disabled) return null;
    if (this.session) return this.session;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      try {
        const url = this._resolveModelUrl();
        if (this.sessionFactory) {
          this.session = await this.sessionFactory(url);
          return this.session;
        }
        if (!url) {
          throw new Error('Silero VAD model URL unavailable');
        }
        if (ort.env?.wasm) {
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.proxy = false;
          if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
            ort.env.wasm.wasmPaths = {
              mjs: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
              wasm: chrome.runtime.getURL('ort/ort-wasm-simd-threaded.asyncify.wasm')
            };
          }
        }
        this.session = await ort.InferenceSession.create(url, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all'
        });
        return this.session;
      } catch (err) {
        this.disabled = true;
        if (!this._loggedError) {
          this._loggedError = true;
          console.warn('[CapTrans] Silero VAD v5 unavailable, failing open:', err?.message || err);
        }
        return null;
      } finally {
        this.loadingPromise = null;
      }
    })();

    return this.loadingPromise;
  }

  async analyzeSpeech(
    float32Audio,
    { probThreshold = 0.42, minSpeechFrames = 2, padFrames = 5, energyPeakMin = 0.003, energyRmsMin = 0.0015 } = {}
  ) {
    if (!float32Audio || float32Audio.length < WINDOW_SAMPLES) {
      return {
        hasSpeech: false,
        maxProb: 0,
        speechFrames: 0,
        totalFrames: 0,
        skippedReason: 'too_short',
        trimmedAudio: null
      };
    }

    const stats = computeSignalStats(float32Audio);
    if (stats.peak < energyPeakMin || stats.rms < energyRmsMin) {
      return {
        hasSpeech: false,
        maxProb: 0,
        speechFrames: 0,
        totalFrames: 0,
        skippedReason: 'silence',
        snrDb: stats.snrDb,
        trimmedAudio: null
      };
    }

    const session = await this.ensureLoaded();
    if (!session) {
      return {
        hasSpeech: true,
        maxProb: -1,
        speechFrames: 0,
        totalFrames: 0,
        skippedReason: 'vad_unavailable_failopen',
        snrDb: stats.snrDb,
        trimmedAudio: float32Audio
      };
    }

    try {
      const inputNames = session.inputNames || ['input', 'state', 'sr'];
      const outputNames = session.outputNames || ['output', 'stateN'];
      const inputKey = inputNames.find((n) => n === 'input') || inputNames[0];
      const stateKey = inputNames.find((n) => n.startsWith('state')) || inputNames[1];
      const srKey = inputNames.find((n) => n === 'sr') || inputNames[2];
      const outputKey = outputNames.find((n) => n === 'output') || outputNames[0];
      const nextStateKey = outputNames.find((n) => n.startsWith('state')) || outputNames[1];

      let stateData = new Float32Array(STATE_SIZE);
      let context = new Float32Array(CONTEXT_SAMPLES);
      const srTensor = this._tensorFactory('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), [1]);

      const totalFrames = Math.floor(float32Audio.length / WINDOW_SAMPLES);
      let maxProb = 0;
      let speechFrames = 0;
      let firstSpeechFrame = -1;
      let lastSpeechFrame = -1;

      for (let i = 0; i < totalFrames; i++) {
        const start = i * WINDOW_SAMPLES;
        const frame = float32Audio.subarray(start, start + WINDOW_SAMPLES);
        const windowed = new Float32Array(CONTEXT_SAMPLES + WINDOW_SAMPLES);
        windowed.set(context, 0);
        windowed.set(frame, CONTEXT_SAMPLES);
        context = frame.subarray(WINDOW_SAMPLES - CONTEXT_SAMPLES);

        const feeds = {
          [inputKey]: this._tensorFactory('float32', windowed, [1, CONTEXT_SAMPLES + WINDOW_SAMPLES]),
          [stateKey]: this._tensorFactory('float32', stateData, [2, 1, 128])
        };
        if (srKey) feeds[srKey] = srTensor;

        const out = await session.run(feeds);
        const prob = Number(out?.[outputKey]?.data?.[0] || 0);
        const nextState = out?.[nextStateKey]?.data;
        if (nextState && nextState.length === STATE_SIZE) {
          stateData = Float32Array.from(nextState);
        }

        if (prob > maxProb) maxProb = prob;
        if (prob >= probThreshold) {
          speechFrames++;
          if (firstSpeechFrame < 0) firstSpeechFrame = i;
          lastSpeechFrame = i;
        }
      }

      const hasSpeech =
        (maxProb >= probThreshold && speechFrames >= minSpeechFrames) ||
        (maxProb >= 0.6 && speechFrames >= 1);

      if (!hasSpeech) {
        return {
          hasSpeech: false,
          maxProb: Number(maxProb.toFixed(4)),
          speechFrames,
          totalFrames,
          skippedReason: 'non_speech_bgm',
          snrDb: stats.snrDb,
          trimmedAudio: null
        };
      }

      const trimStart = Math.max(0, (firstSpeechFrame - padFrames) * WINDOW_SAMPLES);
      const trimEnd = Math.min(float32Audio.length, (lastSpeechFrame + padFrames + 1) * WINDOW_SAMPLES);
      const trimmedAudio =
        trimEnd - trimStart >= WINDOW_SAMPLES && (trimStart > 0 || trimEnd < float32Audio.length)
          ? float32Audio.slice(trimStart, trimEnd)
          : float32Audio;

      return {
        hasSpeech: true,
        maxProb: Number(maxProb.toFixed(4)),
        speechFrames,
        totalFrames,
        skippedReason: '',
        snrDb: stats.snrDb,
        trimmedAudio
      };
    } catch (err) {
      if (!this._loggedError) {
        this._loggedError = true;
        console.warn('[CapTrans] Silero VAD inference error, failing open:', err?.message || err);
      }
      return {
        hasSpeech: true,
        maxProb: -1,
        speechFrames: 0,
        totalFrames: 0,
        skippedReason: 'vad_error_failopen',
        snrDb: stats.snrDb,
        trimmedAudio: float32Audio
      };
    }
  }

  async dispose() {
    if (this.session) {
      try {
        await this.session.release?.();
      } catch {}
      this.session = null;
    }
  }
}
