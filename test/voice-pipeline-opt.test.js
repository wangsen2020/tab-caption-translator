import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveWasmThreadConfig, WasmThreadCalibrator } from '../src/core/wasm-threads.js';
import { MemoryGuard } from '../src/core/memory-guard.js';
import { computeSignalStats, SileroVadFilter } from '../src/offscreen/silero-vad.js';
import { ElementAudioCapturer } from '../src/content/element-audio-capture.js';

test('resolveWasmThreadConfig unlocks multi-threading only with COOP/COEP and SharedArrayBuffer', () => {
  assert.deepEqual(
    resolveWasmThreadConfig({ crossOriginIsolated: false, hasSharedArrayBuffer: true, hardwareConcurrency: 12 }),
    { numThreads: 1, candidates: [1], isolated: false }
  );
  assert.deepEqual(
    resolveWasmThreadConfig({ crossOriginIsolated: true, hasSharedArrayBuffer: false, hardwareConcurrency: 12 }),
    { numThreads: 1, candidates: [1], isolated: false }
  );
  assert.deepEqual(
    resolveWasmThreadConfig({ crossOriginIsolated: true, hasSharedArrayBuffer: true, hardwareConcurrency: 1 }),
    { numThreads: 1, candidates: [1], isolated: false }
  );

  const isolated12 = resolveWasmThreadConfig({
    crossOriginIsolated: true,
    hasSharedArrayBuffer: true,
    hardwareConcurrency: 12
  });
  assert.equal(isolated12.isolated, true);
  assert.equal(isolated12.numThreads, 4);
  assert.deepEqual(isolated12.candidates, [2, 4, 6]);
});

test('WasmThreadCalibrator picks faster thread count only when beating margin', () => {
  const cal = new WasmThreadCalibrator([2, 4], { runsPerCandidate: 2, pickMargin: 1.08, minAudioSeconds: 2 });
  assert.deepEqual(cal.nextThreadCount(1), { threads: 2, trial: false });
  assert.deepEqual(cal.nextThreadCount(3), { threads: 2, trial: true });
  cal.record(2, 1.0);
  cal.record(2, 1.0);
  assert.deepEqual(cal.nextThreadCount(3), { threads: 4, trial: true });
  cal.record(4, 1.3);
  const picked = cal.record(4, 1.35);
  assert.equal(picked, 4);
  assert.deepEqual(cal.nextThreadCount(3), { threads: 4, trial: false });
});

test('MemoryGuard triggers recycle after sustained heap pressure or segment cap with cooldown', () => {
  const guard = new MemoryGuard({
    jsHeapLimitBytes: 100,
    sustainMs: 1000,
    cooldownMs: 5000,
    maxSegments: 3
  });
  assert.equal(guard.sample({ usedJSHeapSize: 120, now: 100 }).shouldRecycle, false);
  assert.equal(guard.sample({ usedJSHeapSize: 120, now: 600 }).shouldRecycle, false);
  const hit = guard.sample({ usedJSHeapSize: 120, now: 1200 });
  assert.equal(hit.shouldRecycle, true);
  assert.equal(hit.reason, 'heap_sustained');

  guard.markRecycled(1200);
  assert.equal(guard.getStats().recycleCount, 1);
  // Inside cooldown: even sustained high heap does not re-trigger
  assert.equal(guard.sample({ usedJSHeapSize: 150, now: 2000 }).shouldRecycle, false);
  assert.equal(guard.sample({ usedJSHeapSize: 150, now: 4000 }).shouldRecycle, false);

  // After cooldown: segment cap triggers cleanly
  const guard2 = new MemoryGuard({ jsHeapLimitBytes: 1000, sustainMs: 1000, cooldownMs: 100, maxSegments: 2 });
  assert.equal(guard2.sample({ usedJSHeapSize: 10, now: 100 }).shouldRecycle, false);
  const segHit = guard2.sample({ usedJSHeapSize: 10, now: 200 });
  assert.equal(segHit.shouldRecycle, true);
  assert.equal(segHit.reason, 'segment_cap');
});

test('computeSignalStats and SileroVadFilter skip silence/noise, pass+trim speech, and fail open on error', async () => {
  const silence = new Float32Array(2048);
  const stats = computeSignalStats(silence);
  assert.equal(stats.rms, 0);
  assert.equal(stats.peak, 0);

  const mockTensor = (type, data, dims) => ({ type, data, dims });

  // 1. Silence skipped without calling session
  let called = 0;
  const vadSilence = new SileroVadFilter({
    sessionFactory: async () => {
      called++;
      return {
        inputNames: ['input', 'state', 'sr'],
        outputNames: ['output', 'stateN'],
        run: async () => ({ output: { data: [0.9] }, stateN: { data: new Float32Array(256) } })
      };
    }
  });
  vadSilence._tensorFactory = mockTensor;
  const silenceRes = await vadSilence.analyzeSpeech(silence);
  assert.equal(silenceRes.hasSpeech, false);
  assert.equal(silenceRes.skippedReason, 'silence');
  assert.equal(called, 0);

  // 2. Non-speech BGM (low probabilities) skipped
  const loud = new Float32Array(512 * 6).fill(0.05);
  const vadBgm = new SileroVadFilter({
    sessionFactory: async () => ({
      inputNames: ['input', 'state', 'sr'],
      outputNames: ['output', 'stateN'],
      run: async () => ({ output: { data: [0.12] }, stateN: { data: new Float32Array(256) } })
    })
  });
  vadBgm._tensorFactory = mockTensor;
  const bgmRes = await vadBgm.analyzeSpeech(loud);
  assert.equal(bgmRes.hasSpeech, false);
  assert.equal(bgmRes.skippedReason, 'non_speech_bgm');

  // 3. Speech passes and trims leading/trailing silence outside padFrames
  const probs = [0.05, 0.05, 0.05, 0.05, 0.85, 0.9, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05];
  let idx = 0;
  const speechAudio = new Float32Array(512 * probs.length).fill(0.05);
  const vadSpeech = new SileroVadFilter({
    sessionFactory: async () => ({
      inputNames: ['input', 'state', 'sr'],
      outputNames: ['output', 'stateN'],
      run: async () => ({ output: { data: [probs[idx++] ?? 0] }, stateN: { data: new Float32Array(256) } })
    })
  });
  vadSpeech._tensorFactory = mockTensor;
  const speechRes = await vadSpeech.analyzeSpeech(speechAudio, { padFrames: 1 });
  assert.equal(speechRes.hasSpeech, true);
  assert.equal(speechRes.speechFrames, 2);
  assert.equal(speechRes.trimmedAudio.length, 4 * 512);

  // 4. Fail-open when model fails to load
  const vadFail = new SileroVadFilter({
    sessionFactory: async () => {
      throw new Error('boom');
    }
  });
  const failRes = await vadFail.analyzeSpeech(loud);
  assert.equal(failRes.hasSpeech, true);
  assert.equal(failRes.skippedReason, 'vad_unavailable_failopen');
});

test('ElementAudioCapturer prefers AudioWorkletNode over deprecated ScriptProcessorNode', async () => {
  const prevAudioCtx = globalThis.AudioContext;
  const prevWorklet = globalThis.AudioWorkletNode;
  const prevChrome = globalThis.chrome;

  let scriptProcessorCalls = 0;
  let loadedModuleUrl = '';
  let capturedPort = null;
  let workletDisconnected = false;

  globalThis.chrome = {
    runtime: { getURL: (p) => `chrome-extension://test/${p}` }
  };
  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = 48000;
      this.destination = {};
      this.audioWorklet = {
        addModule: async (url) => {
          loadedModuleUrl = url;
        }
      };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    createScriptProcessor() {
      scriptProcessorCalls++;
      return { connect() {}, disconnect() {} };
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  };
  globalThis.AudioWorkletNode = class MockAudioWorkletNode {
    constructor(_ctx, name) {
      assert.equal(name, 'pcm-capture-processor');
      this.port = { onmessage: null };
      capturedPort = this.port;
    }
    connect() {}
    disconnect() {
      workletDisconnected = true;
    }
  };

  try {
    const rmsValues = [];
    const capturer = new ElementAudioCapturer({
      onRms: ({ rms }) => rmsValues.push(rms)
    });
    const track = { readyState: 'live', muted: false, addEventListener() {}, removeEventListener() {} };
    const video = {
      paused: false,
      ended: false,
      seeking: false,
      currentTime: 1,
      captureStream: () => ({ getAudioTracks: () => [track] })
    };

    assert.equal(capturer.attachVideo(video), true);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(scriptProcessorCalls, 0);
    assert.equal(loadedModuleUrl, 'chrome-extension://test/audio-processor.js');
    assert.ok(capturedPort?.onmessage);

    capturedPort.onmessage({ data: new Float32Array(1024).fill(0.1) });
    assert.equal(capturer._vad.speaking, true);
    capturer._lastRmsAt = -300;
    capturedPort.onmessage({ data: new Float32Array(1024).fill(0.1) });
    assert.ok(rmsValues.length > 0 && rmsValues[0] > 0.09);

    capturer.stop();
    assert.equal(workletDisconnected, true);
  } finally {
    globalThis.AudioContext = prevAudioCtx;
    globalThis.AudioWorkletNode = prevWorklet;
    globalThis.chrome = prevChrome;
  }
});

test('ElementAudioCapturer uses tightened VAD limits for sentence and realtime modes', () => {
  const capturer = new ElementAudioCapturer();
  const sentenceCfg = capturer._buildVadSettings({ sentenceMode: 'sentence', silenceMs: 550, maxSegmentMs: 6500 });
  assert.equal(sentenceCfg.silenceMs, 260);
  assert.equal(sentenceCfg.maxSegmentMs, 2400);

  const realtimeCfg = capturer._buildVadSettings({ sentenceMode: 'realtime', silenceMs: 550, maxSegmentMs: 6500 });
  assert.equal(realtimeCfg.silenceMs, 260);
  assert.equal(realtimeCfg.maxSegmentMs, 1800);
});
