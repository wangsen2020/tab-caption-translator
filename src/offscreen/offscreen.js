import { setLocale, t } from '../core/i18n.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';
import { VadSegmenter } from '../core/vad-segmenter.js';
import { TranscriptDeduplicator } from '../core/dedup.js';
import { SentenceBuffer } from '../core/sentence-buffer.js';
import { decodeInt16Base64ToFloat32 } from '../content/element-audio-capture.js';
import { MemoryGuard } from '../core/memory-guard.js';
import { AsrEngine } from './asr-engine.js';
import { SileroVadFilter } from './silero-vad.js';

const asrEngine = new AsrEngine();
const sileroVad = new SileroVadFilter();
const memoryGuard = new MemoryGuard();
const dedup = new TranscriptDeduplicator({ windowSize: 20 });
const sentenceBuffer = new SentenceBuffer({ pauseFlushMs: 900, maxChars: 90 });
let vadSkippedCount = 0;
let vadPassedCount = 0;

let activeConfig = normalizeConfig(DEFAULT_CONFIG);
let vad = new VadSegmenter({
  threshold: activeConfig.vadThreshold,
  silenceMs: activeConfig.silenceMs,
  maxSegmentMs: activeConfig.maxSegmentMs
});

let mediaStream = null;
let audioCtx = null;
let sourceNode = null;
let workletNode = null;
let muteGain = null;
let capturing = false;
let modelReady = false;
let mediaPaused = false;
let currentTabId = null;
let elementPlaybackId = 0;
let pendingRange = null;
let lastRmsEmitAt = 0;
let sentenceFlushTimer = null;
let lastAsrMeta = { deviceUsed: '', modelId: '', asrMs: 0 };

function sendStatus(payload) {
  chrome.runtime
    .sendMessage({
      target: 'background',
      type: 'OFFSCREEN_STATUS',
      payload
    })
    .catch(() => {});
}

function sendTranscript(payload) {
  chrome.runtime
    .sendMessage({
      target: 'background',
      type: 'OFFSCREEN_TRANSCRIPT',
      payload: { ...payload, playbackId: elementPlaybackId }
    })
    .catch(() => {});
}

async function processAudioSegment(float32Audio, timeline = null) {
  if (!modelReady) return;
  const playbackId = elementPlaybackId;
  try {
    const vadRes = await sileroVad.analyzeSpeech(float32Audio);
    if (playbackId !== elementPlaybackId) return;
    if (!vadRes.hasSpeech) {
      vadSkippedCount++;
      return;
    }
    vadPassedCount++;

    const asrRes = await asrEngine.transcribe(vadRes.trimmedAudio || float32Audio, {
      modelId: activeConfig.modelId,
      devicePreference: activeConfig.devicePreference,
      whisperLanguage: activeConfig.whisperLanguage,
      onProgress: (p) => sendStatus({ state: 'loading_model', progress: p })
    });

    const memCheck = memoryGuard.sample({
      usedJSHeapSize: globalThis.performance?.memory?.usedJSHeapSize || 0
    });
    if (memCheck.shouldRecycle && capturing) {
      console.info('[CapTrans] MemoryGuard recycling offscreen ASR session:', memCheck.reason);
      await asrEngine.dispose();
      await sileroVad.dispose();
      memoryGuard.markRecycled();
    }

    if (playbackId !== elementPlaybackId) return;
    const dedupRes = dedup.accept(asrRes.text);
    if (!dedupRes) return;

    lastAsrMeta = {
      deviceUsed: asrRes.deviceUsed,
      modelId: asrRes.modelId,
      asrMs: asrRes.durationMs
    };

    if (activeConfig.sentenceMode === 'realtime') {
      sendTranscript({
        tabId: currentTabId,
        timeline,
        original: dedupRes.text,
        isRevision: dedupRes.isRevision,
        previousText: dedupRes.previousText,
        deviceUsed: asrRes.deviceUsed,
        modelId: asrRes.modelId,
        asrMs: asrRes.durationMs,
        ts: Date.now()
      });
      return;
    }

    if (pendingRange && (!timeline || pendingRange.key !== timeline.key || timeline.start > pendingRange.end + 0.5)) {
      flushBufferedSentences(true);
    }
    const sentences = sentenceBuffer.push(dedupRes.text, Date.now());
    // A single ASR chunk can produce multiple sentences. Estimate boundaries by
    // relative text length, reserving the tail for the next idle flush.
    let start = pendingRange?.start ?? timeline?.start;
    let remaining = sentences.reduce((n, s) => n + s.length, sentenceBuffer.pending.length);
    for (const sentence of sentences) {
      const end = timeline && start + (timeline.end - start) * sentence.length / remaining;
      sendTranscript({
        timeline: timeline && { ...timeline, start, end },
        tabId: currentTabId,
        original: sentence,
        isRevision: false,
        previousText: null,
        deviceUsed: asrRes.deviceUsed,
        modelId: asrRes.modelId,
        asrMs: asrRes.durationMs,
        ts: Date.now()
      });
      start = end;
      remaining -= sentence.length;
    }
    pendingRange = timeline && sentenceBuffer.pending ? { ...timeline, start } : null;
  } catch (err) {
    sendStatus({
      state: 'error',
      message: err?.message || t('speechFailed')
    });
  }
}

function flushBufferedSentences(forceAll = false) {
  if (!currentTabId) return;
  const items = forceAll ? sentenceBuffer.flushAll() : sentenceBuffer.flushIfIdle(Date.now());
  for (const sentence of items) {
    sendTranscript({
      tabId: currentTabId,
      original: sentence,
      isRevision: false,
      previousText: null,
      timeline: pendingRange,
      deviceUsed: lastAsrMeta.deviceUsed || asrEngine.loadedDevice || activeConfig.devicePreference,
      modelId: lastAsrMeta.modelId || activeConfig.modelId,
      asrMs: lastAsrMeta.asrMs || 0,
      ts: Date.now()
    });
  }
  if (items.length) pendingRange = null;
}

async function stopCapture({ notifyIdle = true } = {}) {
  capturing = false;
  mediaPaused = false;
  if (sentenceFlushTimer) {
    clearInterval(sentenceFlushTimer);
    sentenceFlushTimer = null;
  }
  const shouldFlush = modelReady;
  modelReady = false;

  if (shouldFlush) {
    try {
      const remainder = vad.flush();
      if (remainder) {
        modelReady = true;
        await processAudioSegment(remainder);
        modelReady = false;
      }
      flushBufferedSentences(true);
    } catch {
      // ignore flush error
    }
  }

  if (workletNode) {
    try {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    } catch {}
    workletNode = null;
  }
  if (muteGain) {
    try {
      muteGain.disconnect();
    } catch {}
    muteGain = null;
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {}
    sourceNode = null;
  }
  if (audioCtx) {
    try {
      await audioCtx.close();
    } catch {}
    audioCtx = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {}
    }
    mediaStream = null;
  }

  vad.reset();
  dedup.reset();
  sentenceBuffer.reset();
  lastAsrMeta = { deviceUsed: '', modelId: '', asrMs: 0 };
  currentTabId = null;
  elementPlaybackId = 0;
  pendingRange = null;
  if (notifyIdle) sendStatus({ state: 'idle', message: t('stopped'), rms: 0 });
}

async function startCapture({ streamId, tabId, config }) {
  await stopCapture();

  activeConfig = normalizeConfig(config);
  setLocale(activeConfig.uiLang);
  vad = new VadSegmenter({
    threshold: activeConfig.vadThreshold,
    silenceMs: activeConfig.silenceMs,
    maxSegmentMs: activeConfig.maxSegmentMs
  });
  currentTabId = tabId;

  try {
    // CRITICAL: consume chrome.tabCapture streamId IMMEDIATELY before model download/init
    // so the short-lived streamId token never expires and audio passthrough starts at once.
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      },
      video: false
    });

    audioCtx = new AudioContext();
    await audioCtx.audioWorklet.addModule(chrome.runtime.getURL('audio-processor.js'));

    sourceNode = audioCtx.createMediaStreamSource(mediaStream);
    // Keep tab audio audible to the user with zero interruption
    sourceNode.connect(audioCtx.destination);

    workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
    muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;

    workletNode.port.onmessage = (ev) => {
      if (!capturing || mediaPaused) return;
      const chunk = ev.data;
      const res = vad.push(chunk);

      const now = performance.now();
      if (now - lastRmsEmitAt >= 120) {
        lastRmsEmitAt = now;
        sendStatus({
          state: modelReady ? 'listening' : 'loading_model',
          rms: res.rms,
          speaking: res.speaking,
          deviceUsed: asrEngine.loadedDevice || activeConfig.devicePreference,
          modelId: activeConfig.modelId
        });
      }

      if (modelReady) {
        for (const seg of res.segments) {
          processAudioSegment(seg);
        }
      }
    };

    sourceNode.connect(workletNode);
    workletNode.connect(muteGain);
    muteGain.connect(audioCtx.destination);
    capturing = true;
    mediaPaused = false;
    sentenceBuffer.reset();
    sentenceBuffer.pauseFlushMs = 900;
    sentenceBuffer.maxChars = 90;
    sentenceFlushTimer = setInterval(() => {
      if (capturing && modelReady && activeConfig.sentenceMode !== 'realtime') {
        flushBufferedSentences(false);
      }
    }, 250);

    sendStatus({ state: 'loading_model', message: t('modelLoading') });
    const loadInfo = await asrEngine.ensureLoaded(
      activeConfig.modelId,
      activeConfig.devicePreference,
      (p) => sendStatus({ state: 'loading_model', progress: p })
    );
    modelReady = true;

    sendStatus({
      state: 'listening',
      message: t('live', loadInfo.deviceUsed.toUpperCase()),
      deviceUsed: loadInfo.deviceUsed,
      modelId: loadInfo.modelId,
      webgpuInfo: loadInfo.webgpuInfo
    });

    return loadInfo;
  } catch (err) {
    await stopCapture();
    throw err;
  }
}

function resampleTo16k(float32, fromRate) {
  const targetRate = 16000;
  if (fromRate === targetRate) return float32;
  const ratio = fromRate / targetRate;
  const outLen = Math.max(1, Math.floor(float32.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(float32.length - 1, i0 + 1);
    const frac = srcIdx - i0;
    out[i] = float32[i0] * (1 - frac) + float32[i1] * frac;
  }
  return out;
}

async function runAsrTest({ audioUrl, pcmSamples, config }) {
  activeConfig = normalizeConfig(config || activeConfig);
  setLocale(activeConfig.uiLang);

  sendStatus({ state: 'loading_model', message: t('testing') });
  await asrEngine.ensureLoaded(
    activeConfig.modelId,
    activeConfig.devicePreference,
    (p) => sendStatus({ state: 'loading_model', progress: p })
  );

  let audioFloat32 = null;
  if (Array.isArray(pcmSamples) && pcmSamples.length > 0) {
    audioFloat32 = new Float32Array(pcmSamples);
  } else {
    const targetUrl =
      audioUrl || 'https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav';
    const resp = await fetch(targetUrl);
    if (!resp.ok) {
      throw new Error(t('audioDownload', resp.status));
    }
    const buf = await resp.arrayBuffer();
    const decodeCtx = new AudioContext({ sampleRate: 16000 });
    try {
      const audioBuf = await decodeCtx.decodeAudioData(buf);
      audioFloat32 = resampleTo16k(audioBuf.getChannelData(0), audioBuf.sampleRate);
    } finally {
      await decodeCtx.close().catch(() => {});
    }
  }

  const asrRes = await asrEngine.transcribe(audioFloat32, {
    modelId: activeConfig.modelId,
    devicePreference: activeConfig.devicePreference,
    whisperLanguage: audioUrl || pcmSamples ? activeConfig.whisperLanguage : 'english'
  });

  if (!capturing) {
    sendStatus({
      state: 'idle',
      message: t('idle'),
      deviceUsed: asrRes.deviceUsed,
      modelId: asrRes.modelId
    });
  }

  return {
    deviceUsed: asrRes.deviceUsed,
    webgpuInfo: asrRes.webgpuInfo,
    modelId: asrRes.modelId,
    original: asrRes.text,
    asrMs: asrRes.durationMs
  };
}

async function startElementSession({ tabId, config }) {
  // The content script already started the new stream. An idle broadcast tears it down.
  await stopCapture({ notifyIdle: false });
  activeConfig = normalizeConfig(config);
  setLocale(activeConfig.uiLang);
  currentTabId = tabId;
  capturing = true;
  mediaPaused = false;
  dedup.reset();
  sentenceBuffer.reset();
  sentenceBuffer.pauseFlushMs = 300;
  sentenceBuffer.maxChars = 85;
  sentenceFlushTimer = setInterval(() => {
    if (capturing && modelReady && activeConfig.sentenceMode !== 'realtime') {
      flushBufferedSentences(false);
    }
  }, 200);

  sendStatus({ state: 'loading_model', message: t('modelLoading') });
  const loadInfo = await asrEngine.ensureLoaded(
    activeConfig.modelId,
    activeConfig.devicePreference,
    (p) => sendStatus({ state: 'loading_model', progress: p })
  );
  modelReady = true;

  sendStatus({
    state: 'listening',
    message: t('live', loadInfo.deviceUsed.toUpperCase()),
    deviceUsed: loadInfo.deviceUsed,
    modelId: loadInfo.modelId,
    webgpuInfo: loadInfo.webgpuInfo
  });
  return loadInfo;
}

async function transcribeElementSegment({ tabId, pcmBase64, config, playbackId = 0, timeline = null }) {
  if (playbackId < elementPlaybackId) return;
  if (playbackId !== elementPlaybackId) {
    elementPlaybackId = playbackId;
    pendingRange = null;
    dedup.reset();
    sentenceBuffer.reset();
  }
  if (config) {
    activeConfig = normalizeConfig(config);
    setLocale(activeConfig.uiLang);
  }
  if (tabId) currentTabId = tabId;
  if (!capturing) {
    capturing = true;
    mediaPaused = false;
    sentenceBuffer.pauseFlushMs = 300;
    sentenceBuffer.maxChars = 85;
    if (!sentenceFlushTimer) {
      sentenceFlushTimer = setInterval(() => {
        if (capturing && modelReady && activeConfig.sentenceMode !== 'realtime') {
          flushBufferedSentences(false);
        }
      }, 200);
    }
  }
  if (!modelReady) {
    await asrEngine.ensureLoaded(
      activeConfig.modelId,
      activeConfig.devicePreference,
      (p) => sendStatus({ state: 'loading_model', progress: p })
    );
    modelReady = true;
  }
  if (playbackId !== elementPlaybackId) return;
  const float32Audio = decodeInt16Base64ToFloat32(pcmBase64);
  if (!float32Audio || float32Audio.length < 1600) return;
  await processAudioSegment(float32Audio, timeline);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  (async () => {
    if (msg.type === 'OFFSCREEN_START_CAPTURE') {
      const info = await startCapture(msg.payload);
      sendResponse({ ok: true, info });
    } else if (msg.type === 'OFFSCREEN_START_ELEMENT_SESSION') {
      const info = await startElementSession(msg.payload || {});
      sendResponse({ ok: true, info });
    } else if (msg.type === 'OFFSCREEN_TRANSCRIBE_SEGMENT') {
      await transcribeElementSegment(msg.payload || {});
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_STOP_CAPTURE') {
      await stopCapture();
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_UPDATE_CONFIG') {
      activeConfig = normalizeConfig(msg.payload);
      setLocale(activeConfig.uiLang);
      vad.updateSettings({
        threshold: activeConfig.vadThreshold,
        silenceMs: activeConfig.silenceMs,
        maxSegmentMs: activeConfig.maxSegmentMs
      });
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_SET_PAUSED') {
      const nextPaused = Boolean(msg.payload?.paused);
      if (nextPaused && !mediaPaused) {
        flushBufferedSentences(true);
        vad.reset();
      }
      mediaPaused = nextPaused;
      sendResponse({ ok: true, paused: mediaPaused });
    } else if (msg.type === 'OFFSCREEN_DISPOSE_MODEL') {
      await asrEngine.dispose();
      await sileroVad.dispose();
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_TEST_ASR') {
      const result = await runAsrTest(msg.payload || {});
      sendResponse({ ok: true, result });
    } else if (msg.type === 'OFFSCREEN_TEST_VAD') {
      const pcm = Array.isArray(msg.payload?.pcmSamples)
        ? new Float32Array(msg.payload.pcmSamples)
        : new Float32Array(16000);
      const t0 = performance.now();
      const vadRes = await sileroVad.analyzeSpeech(pcm);
      sendResponse({
        ok: true,
        result: {
          hasSpeech: vadRes.hasSpeech,
          maxProb: vadRes.maxProb,
          speechFrames: vadRes.speechFrames,
          totalFrames: vadRes.totalFrames,
          skippedReason: vadRes.skippedReason,
          snrDb: vadRes.snrDb,
          vadMs: Math.round(performance.now() - t0)
        }
      });
    } else if (msg.type === 'OFFSCREEN_PROBE') {
      sendResponse({
        ok: true,
        capturing,
        modelReady,
        loadedModelId: asrEngine.loadedModelId,
        loadedDevice: asrEngine.loadedDevice,
        crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
        hasSharedArrayBuffer: typeof SharedArrayBuffer === 'function',
        wasmThreads: asrEngine.wasmThreads,
        vadLoaded: sileroVad.isLoaded(),
        vadSkippedCount,
        vadPassedCount,
        usedJSHeapSize: globalThis.performance?.memory?.usedJSHeapSize || 0,
        memoryStats: memoryGuard.getStats()
      });
    } else {
      sendResponse({ ok: false, error: t('serviceError') });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
