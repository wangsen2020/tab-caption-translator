import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';
import { VadSegmenter } from '../core/vad-segmenter.js';
import { TranscriptDeduplicator } from '../core/dedup.js';
import { SentenceBuffer } from '../core/sentence-buffer.js';
import { AsrEngine } from './asr-engine.js';

const asrEngine = new AsrEngine();
const dedup = new TranscriptDeduplicator({ windowSize: 20 });
const sentenceBuffer = new SentenceBuffer({ pauseFlushMs: 1500, maxChars: 130 });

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
      payload
    })
    .catch(() => {});
}

async function processAudioSegment(float32Audio) {
  if (!modelReady) return;
  try {
    const asrRes = await asrEngine.transcribe(float32Audio, {
      modelId: activeConfig.modelId,
      devicePreference: activeConfig.devicePreference,
      whisperLanguage: activeConfig.whisperLanguage,
      onProgress: (p) => sendStatus({ state: 'loading_model', progress: p })
    });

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

    const sentences = sentenceBuffer.push(dedupRes.text, Date.now());
    for (const sentence of sentences) {
      sendTranscript({
        tabId: currentTabId,
        original: sentence,
        isRevision: false,
        previousText: null,
        deviceUsed: asrRes.deviceUsed,
        modelId: asrRes.modelId,
        asrMs: asrRes.durationMs,
        ts: Date.now()
      });
    }
  } catch (err) {
    sendStatus({
      state: 'error',
      message: err?.message || 'Speech recognition error'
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
      deviceUsed: lastAsrMeta.deviceUsed || asrEngine.loadedDevice || activeConfig.devicePreference,
      modelId: lastAsrMeta.modelId || activeConfig.modelId,
      asrMs: lastAsrMeta.asrMs || 0,
      ts: Date.now()
    });
  }
}

async function stopCapture() {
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
  sendStatus({ state: 'idle', message: '监听已停止', rms: 0 });
}

async function startCapture({ streamId, tabId, config }) {
  await stopCapture();

  activeConfig = normalizeConfig(config);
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
    sentenceFlushTimer = setInterval(() => {
      if (capturing && modelReady && activeConfig.sentenceMode !== 'realtime') {
        flushBufferedSentences(false);
      }
    }, 400);

    sendStatus({ state: 'loading_model', message: '已接通音频，正在加载本地 WebGPU 语音模型…' });
    const loadInfo = await asrEngine.ensureLoaded(
      activeConfig.modelId,
      activeConfig.devicePreference,
      (p) => sendStatus({ state: 'loading_model', progress: p })
    );
    modelReady = true;

    sendStatus({
      state: 'listening',
      message: `正在监听 (${loadInfo.deviceUsed.toUpperCase()})`,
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

  sendStatus({ state: 'loading_model', message: '正在加载本地 WebGPU 模型用于实测…' });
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
    asrMs: asrRes.durationMs
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  (async () => {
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
      sendResponse({ ok: true });
    } else if (msg.type === 'OFFSCREEN_TEST_ASR') {
      const result = await runAsrTest(msg.payload || {});
      sendResponse({ ok: true, result });
    } else if (msg.type === 'OFFSCREEN_PROBE') {
      sendResponse({
        ok: true,
        capturing,
        modelReady,
        loadedModelId: asrEngine.loadedModelId,
        loadedDevice: asrEngine.loadedDevice
      });
    } else {
      sendResponse({ ok: false, error: `Unknown offscreen message: ${msg.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
