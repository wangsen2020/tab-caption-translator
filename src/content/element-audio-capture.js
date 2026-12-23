import { VadSegmenter } from '../core/vad-segmenter.js';

export const TARGET_SAMPLE_RATE = 16000;

/**
 * Check whether a <video> element exposes captureStream()/mozCaptureStream().
 */
export function canCaptureVideoElement(video) {
  return Boolean(
    video &&
      (typeof video.captureStream === 'function' || typeof video.mozCaptureStream === 'function')
  );
}

/**
 * Linearly resample mono Float32 PCM from inputSampleRate to 16kHz.
 */
export function resampleMonoTo16k(inputFloat32, inputSampleRate) {
  if (!inputFloat32 || inputFloat32.length === 0) return new Float32Array(0);
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0 || inputSampleRate === TARGET_SAMPLE_RATE) {
    return inputFloat32 instanceof Float32Array ? inputFloat32 : new Float32Array(inputFloat32);
  }
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(inputFloat32.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(inputFloat32.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = inputFloat32[i0] * (1 - frac) + inputFloat32[i1] * frac;
  }
  return out;
}

/**
 * Encode Float32 PCM [-1, 1] into compact Int16 base64 string for fast runtime IPC.
 */
export function encodeFloat32ToInt16Base64(float32) {
  if (!float32 || float32.length === 0) return '';
  const int16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Decode Int16 base64 string back into Float32 PCM [-1, 1].
 */
export function decodeInt16Base64ToFloat32(b64) {
  if (!b64 || typeof b64 !== 'string') return new Float32Array(0);
  const binary = atob(b64);
  const byteLen = binary.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(byteLen / 2);
  const view = new DataView(bytes.buffer, 0, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const v = view.getInt16(i * 2, true);
    out[i] = v / 0x8000;
  }
  return out;
}

/**
 * Captures audio directly from a <video> element via captureStream() inside the content script.
 * Works with ZERO activeTab grant and even while video.muted === true.
 */
export class ElementAudioCapturer {
  constructor({ onRms = null, onSegment = null, cachedAt = null } = {}) {
    this.cachedAt = cachedAt;
    this.onRms = onRms;
    this.onSegment = onSegment;
    this._active = false;
    this._video = null;
    this._config = null;
    this._audioCtx = null;
    this._sourceNode = null;
    this._workletNode = null;
    this._processorNode = null;
    this._muteGain = null;
    this._vad = new VadSegmenter({
      ...this._buildVadSettings(),
      preRollMs: 120,
      minSpeechMs: 260,
      overlapMs: 180
    });
    this._lastRmsAt = 0;
    this._retryTimer = null;
    this._retryAttempts = 0;
    this._onMediaReady = null;
  }

  _buildVadSettings(cfg) {
    return {
      threshold: !cfg?.vadThreshold || cfg.vadThreshold === 0.012 ? 0.007 : Number(cfg.vadThreshold),
      silenceMs: Math.min(Number(cfg?.silenceMs) || 260, 260),
      // Sentence mode needs a little more context for names and words spanning a cut.
      maxSegmentMs: Math.min(Number(cfg?.maxSegmentMs) || 2400, cfg?.sentenceMode === 'sentence' ? 2400 : 1800)
    };
  }

  updateConfig(cfg) {
    this._config = cfg || this._config;
    this._vad.updateSettings(this._buildVadSettings(this._config));
  }

  _clearRetry() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._video && this._onMediaReady) {
      this._video.removeEventListener('loadeddata', this._onMediaReady);
      this._video.removeEventListener('playing', this._onMediaReady);
      this._onMediaReady = null;
    }
    this._retryAttempts = 0;
  }

  _handlePcm16k(video, pcm16k) {
    if (!this._active || this._video !== video) return;
    if (video.paused || video.ended || video.seeking) return;
    if (!pcm16k || pcm16k.length === 0) return;

    const hit = this.cachedAt?.(video.currentTime);
    if (hit) {
      // Preserve uncached speech immediately before a cached interval.
      const tail = this._vad.flush();
      if (tail) this.onSegment?.(tail, hit.start);
      return;
    }

    const res = this._vad.push(pcm16k);

    const now = performance.now();
    if (typeof this.onRms === 'function' && now - this._lastRmsAt >= 250) {
      this._lastRmsAt = now;
      this.onRms({ rms: res.rms, speaking: res.speaking });
    }

    if (typeof this.onSegment === 'function' && res.segments && res.segments.length > 0) {
      for (const seg of res.segments) {
        this.onSegment(seg);
      }
    }
  }

  _attachScriptProcessor(video, audioCtx, sourceNode, muteGain) {
    if (typeof audioCtx.createScriptProcessor !== 'function') return false;
    const processorNode = audioCtx.createScriptProcessor(2048, 1, 1);
    processorNode.onaudioprocess = (ev) => {
      if (!this._active || this._video !== video) return;
      if (video.paused || video.ended || video.seeking) return;
      const input = ev.inputBuffer;
      const chCount = input.numberOfChannels || 1;
      const len = input.length;
      let mono;
      if (chCount === 1) {
        mono = input.getChannelData(0);
      } else {
        mono = new Float32Array(len);
        for (let c = 0; c < chCount; c++) {
          const ch = input.getChannelData(c);
          for (let i = 0; i < len; i++) mono[i] += ch[i];
        }
        for (let i = 0; i < len; i++) mono[i] /= chCount;
      }
      const pcm16k = resampleMonoTo16k(mono, audioCtx.sampleRate || 48000);
      this._handlePcm16k(video, pcm16k);
    };
    sourceNode.connect(processorNode);
    processorNode.connect(muteGain);
    muteGain.connect(audioCtx.destination);
    this._processorNode = processorNode;
    return true;
  }

  _connectStream(video) {
    if (this._retryTimer) clearTimeout(this._retryTimer);
    this._retryTimer = null;
    const captureFn =
      typeof video.captureStream === 'function'
        ? video.captureStream.bind(video)
        : typeof video.mozCaptureStream === 'function'
          ? video.mozCaptureStream.bind(video)
          : null;
    if (!captureFn) return false;

    let stream = null;
    try {
      stream = captureFn();
    } catch {
      return false;
    }
    if (!stream) return false;

    const audioTracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
    if (audioTracks.length === 0) {
      if (this._retryAttempts < 10) {
        this._retryAttempts++;
        if (!this._onMediaReady) {
          this._onMediaReady = () => {
            if (!this._active || this._video !== video || this._audioCtx) return;
            this._connectStream(video);
          };
          video.addEventListener('loadeddata', this._onMediaReady, { once: true });
          video.addEventListener('playing', this._onMediaReady, { once: true });
        }
        this._retryTimer = setTimeout(() => {
          this._retryTimer = null;
          if (this._active && this._video === video && !this._audioCtx) {
            this._connectStream(video);
          }
        }, 300);
      }
      return false;
    }

    this._clearRetry();

    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return false;

    const audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      audioCtx.resume().catch(() => {});
    }

    const sourceNode = audioCtx.createMediaStreamSource(stream);
    const muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;

    this._track = audioTracks[0];
    this._onTrackEnded = () => {
      if (this._video !== video || !this._active) return;
      this.detachVideo(false);
      this.attachVideo(video);
    };
    this._track.addEventListener('ended', this._onTrackEnded, { once: true });
    this._audioCtx = audioCtx;
    this._sourceNode = sourceNode;
    this._muteGain = muteGain;

    const canUseWorklet = Boolean(
      audioCtx.audioWorklet &&
        typeof audioCtx.audioWorklet.addModule === 'function' &&
        typeof globalThis.AudioWorkletNode === 'function' &&
        typeof chrome !== 'undefined' &&
        chrome.runtime?.getURL
    );

    if (canUseWorklet) {
      const workletUrl = chrome.runtime.getURL('audio-processor.js');
      audioCtx.audioWorklet
        .addModule(workletUrl)
        .then(() => {
          if (!this._active || this._video !== video || this._audioCtx !== audioCtx) return;
          const workletNode = new globalThis.AudioWorkletNode(audioCtx, 'pcm-capture-processor');
          workletNode.port.onmessage = (ev) => {
            this._handlePcm16k(video, ev.data);
          };
          sourceNode.connect(workletNode);
          workletNode.connect(muteGain);
          muteGain.connect(audioCtx.destination);
          this._workletNode = workletNode;
        })
        .catch(() => {
          if (!this._active || this._video !== video || this._audioCtx !== audioCtx) return;
          this._attachScriptProcessor(video, audioCtx, sourceNode, muteGain);
        });
      return true;
    }

    return this._attachScriptProcessor(video, audioCtx, sourceNode, muteGain);
  }

  resetSegment() {
    this._vad.reset();
  }

  resumeIfSuspended() {
    if (this._audioCtx?.state === 'suspended') this._audioCtx.resume().catch(() => {});
  }

  attachVideo(video, config = null) {
    if (!canCaptureVideoElement(video)) return false;
    if (config) this.updateConfig(config);

    if (this._active && this._video === video && this._retryTimer) return false;
    if (this._active && this._video === video && this._audioCtx && this._track?.readyState !== 'ended') {
      this.resumeIfSuspended();
      return true;
    }

    this.detachVideo(false);
    this._active = true;
    this._video = video;
    this._vad.reset();
    return this._connectStream(video);
  }

  detachVideo(flush = true) {
    this._clearRetry();
    this._track?.removeEventListener('ended', this._onTrackEnded);
    this._track = null;
    this._onTrackEnded = null;
    if (flush && typeof this.onSegment === 'function') {
      const rem = this._vad.flush();
      if (rem) this.onSegment(rem);
    }
    this._vad.reset();

    if (this._workletNode) {
      try {
        this._workletNode.port.onmessage = null;
        this._workletNode.disconnect();
      } catch {}
      this._workletNode = null;
    }
    if (this._processorNode) {
      try {
        this._processorNode.onaudioprocess = null;
        this._processorNode.disconnect();
      } catch {}
      this._processorNode = null;
    }
    if (this._muteGain) {
      try {
        this._muteGain.disconnect();
      } catch {}
      this._muteGain = null;
    }
    if (this._sourceNode) {
      try {
        this._sourceNode.disconnect();
      } catch {}
      this._sourceNode = null;
    }
    if (this._audioCtx) {
      try {
        this._audioCtx.close().catch(() => {});
      } catch {}
      this._audioCtx = null;
    }
    this._video = null;
  }

  stop() {
    this._active = false;
    this.detachVideo(false);
  }

  isConnectedTo(video) {
    return this._active && this._video === video && this._audioCtx?.state === 'running' &&
      this._track?.readyState === 'live' && !this._track.muted;
  }

  isActive() {
    return this._active;
  }

  getAttachedVideo() {
    return this._video;
  }
}
