import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';
import { VadSegmenter } from '../core/vad-segmenter.js';
import { TranscriptDeduplicator } from '../core/dedup.js';
import { ChromeStorageCacheStore, TranslationService } from '../core/translator.js';
import { AsrEngine } from './asr-engine.js';

const asrEngine = new AsrEngine();
const cacheStore = new ChromeStorageCacheStore({
  storageArea: typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null,
  maxSize: 2000,
  flushDelayMs: 600
});
const translator = new TranslationService({ cacheStore });
const dedup = new TranscriptDeduplicator({ windowSize: 20 });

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
let currentTabId = null;
let lastRmsEmitAt = 0;

const cacheReadyPromise = cacheStore.load();

function sendStatus(payload) {
  chrome.runtime.sendMessage({
    target: 'background',
    type: 'OFFSCREEN_STATUS',
    payload
  }).catch(() => {});
}

function sendCaption(payload) {
  chrome.runtime.sendMessage({
    target: 'background',
    type: 'OFFSCREEN_CAPTION',
    payload
  }).catch(() => {});
}

async function processAudioSegment(float32Audio) {
  try {
    const asrRes = await asrEngine.transcribe(float32Audio, {
      modelId: activeConfig.modelId,
      devicePreference: activeConfig.devicePreference,
      whisperLanguage: activeConfig.whisperLanguage,
      onProgress: (p) => sendStatus({ state: 'loading_model', progress: p })
    });

    const dedupRes = dedup.accept(asrRes.text);
    if (!dedupRes) return;

    let translatedText = '';
    let providerUsed = 'none';
    let cached = false;
    let translateMs = 0;

    if (activeConfig.displayMode !== 'original') {
      const t0 = performance.now();
      const trRes = await translator.translate(dedupRes.text, activeConfig);
      translateMs = Math.round(performance.now() - t0);
      translatedText = trRes.text;
      providerUsed = trRes.providerUsed;
      cached = trRes.cached;
    }

    sendCaption({
      tabId: currentTabId,
      original: dedupRes.text,
      translated: translatedText,
      isRevision: dedupRes.isRevision,
      previousText: dedupRes.previousText,
      deviceUsed: asrRes.deviceUsed,
      modelId: asrRes.modelId,
      asrMs: asrRes.durationMs,
      translateMs,
      providerUsed,
      cached,
      ts: Date.now()
    });
  } catch (err) {
    sendStatus({
      state: 'error',
      message: err?.message || 'Speech recognition / translation error'
    });
  }
}

async function stopCapture() {
  capturing = false;
  try {
    const remainder = vad.flush();
    if (remainder) {
      await processAudioSegment(remainder);
    }
  } catch {
    // ignore flush error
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
  currentTabId = null;
  sendStatus({ state: 'idle', message: '监听已停止', rms: 0 });
}

async function startCapture({ streamId, tabId, config }) {
  await stopCapture();
  await cacheReadyPromise;

  activeConfig = normalizeConfig(config);
  vad = new VadSegmenter({
    threshold: activeConfig.vadThreshold,
    silenceMs: activeConfig.silenceMs,
    maxSegmentMs: activeConfig.maxSegmentMs
  });
  currentTabId = tabId;

  sendStatus({ state: 'loading_model', message: '正在初始化本地 WebGPU 语音模型…' });
  const loadInfo = await asrEngine.ensureLoaded(
    activeConfig.modelId,
    activeConfig.devicePreference,
    (p) => sendStatus({ state: 'loading_model', progress: p })
  );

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
  // Keep tab audio audible to the user while capturing frames
  sourceNode.connect(audioCtx.destination);

  workletNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
  muteGain = audioCtx.createGain();
  muteGain.gain.value = 0;

  workletNode.port.onmessage = (ev) => {
    if (!capturing) return;
    const chunk = ev.data;
    const res = vad.push(chunk);

    const now = performance.now();
    if (now - lastRmsEmitAt >= 120) {
      lastRmsEmitAt = now;
      sendStatus({
        state: 'listening',
        rms: res.rms,
        speaking: res.speaking,
        deviceUsed: loadInfo.deviceUsed,
        modelId: loadInfo.modelId
      });
    }

    for (const seg of res.segments) {
      processAudioSegment(seg);
    }
  };

  sourceNode.connect(workletNode);
  workletNode.connect(muteGain);
  muteGain.connect(audioCtx.destination);

  capturing = true;
  sendStatus({
    state: 'listening',
    message: `正在监听 (${loadInfo.deviceUsed.toUpperCase()})`,
    deviceUsed: loadInfo.deviceUsed,
    modelId: loadInfo.modelId,
    webgpuInfo: loadInfo.webgpuInfo
  });

  return loadInfo;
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
  await cacheReadyPromise;
  activeConfig = normalizeConfig(config || activeConfig);

  sendStatus({ state: 'loading_model', message: '正在加载本地 WebGPU 模型用于实测…' });
  const loadInfo = await asrEngine.ensureLoaded(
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
      throw new Error(`Test audio download HTTP ${resp.status}`);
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
    whisperLanguage: activeConfig.whisperLanguage
  });

  const t0 = performance.now();
  const trRes = await translator.translate(asrRes.text, activeConfig);
  const translateMs = Math.round(performance.now() - t0);

  if (!capturing) {
    sendStatus({
      state: 'idle',
      message: `实测就绪 (${String(asrRes.deviceUsed).toUpperCase()})`,
      deviceUsed: asrRes.deviceUsed,
      modelId: asrRes.modelId
    });
  }

  return {
    deviceUsed: asrRes.deviceUsed,
    webgpuInfo: asrRes.webgpuInfo,
    modelId: asrRes.modelId,
    original: asrRes.text,
    translated: trRes.text,
    providerUsed: trRes.providerUsed,
    cached: trRes.cached,
    asrMs: asrRes.durationMs,
    translateMs,
    cacheStats: translator.getCacheStats()
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  (async () => {
    await cacheReadyPromise;
    if (msg.type === 'OFFSCREEN_START_CAPTURE') {
      const info = await startCapture(msg.payload);
      sendResponse({ ok: true, info });
    } else if (msg.type === 'OFFSCREEN_STOP_CAPTURE') {
      await stopCapture();
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_UPDATE_CONFIG') {
      activeConfig = normalizeConfig(msg.payload);
      vad.updateSettings({
        threshold: activeConfig.vadThreshold,
        silenceMs: activeConfig.silenceMs,
        maxSegmentMs: activeConfig.maxSegmentMs
      });
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_TEST_ASR') {
      const result = await runAsrTest(msg.payload || {});
      sendResponse({ ok: true, result });
    } else if (msg.type === 'OFFSCREEN_GET_CACHE_STATS') {
      sendResponse({ ok: true, stats: translator.getCacheStats() });
    } else if (msg.type === 'OFFSCREEN_CLEAR_CACHE') {
      const stats = await translator.clearCache();
      sendResponse({ ok: true, stats });
    } else {
      sendResponse({ ok: false, error: `Unknown offscreen message: ${msg.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
