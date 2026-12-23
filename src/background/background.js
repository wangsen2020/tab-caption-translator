import { setLocale, t } from '../core/i18n.js';
import { clearTimeline, readTimeline, writeTimeline } from './video-timeline-store.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';
import { isActiveTabError } from '../core/overlay-layout.js';
import { ChromeStorageCacheStore, TranslationService } from '../core/translator.js';

const CONFIG_STORAGE_KEY = 'tct_config_v1';
const SESSION_STORAGE_KEY = 'tct_session_v1';
const OFFSCREEN_PATH = 'offscreen.html';

const cacheStore = new ChromeStorageCacheStore({
  storageArea: chrome.storage.local,
  maxSize: 2000,
  flushDelayMs: 500
});
const translator = new TranslationService({ cacheStore });

let cacheLoadPromise = cacheStore.load();
let cachedConfig = null;
let creatingOffscreen = null;
let pendingAutoStartTabId = null;
let nativeCaptureMode = false;
let selectedMediaId = '';
let captureMode = ''; // '' | 'native' | 'element' | 'tab'
let idleUnloadTimer = null;
const overlayTabIds = new Set();

function persistSessionState() {
  if (!chrome.storage?.session) return;
  chrome.storage.session
    .set({
      [SESSION_STORAGE_KEY]: {
        capturing: Boolean(runtimeState.capturing),
        activeTabId: runtimeState.activeTabId,
        mediaId: selectedMediaId,
        captureMode
      }
    })
    .catch(() => {});
}

async function restoreSessionState() {
  if (!chrome.storage?.session) return;
  try {
    const obj = await chrome.storage.session.get(SESSION_STORAGE_KEY);
    const s = obj?.[SESSION_STORAGE_KEY];
    if (s && s.capturing && s.activeTabId) {
      runtimeState.capturing = true;
      runtimeState.activeTabId = s.activeTabId;
      captureMode = s.captureMode || '';
      selectedMediaId = s.mediaId || '';
      nativeCaptureMode = captureMode === 'native';
      if (runtimeState.state === 'idle') {
        runtimeState.state = 'listening';
        runtimeState.message = t('listening');
      }
    }
  } catch {
    // ignore
  }
}

const sessionRestorePromise = restoreSessionState();
let runtimeState = {
  capturing: false,
  activeTabId: null,
  state: 'idle', // 'idle' | 'loading_model' | 'listening' | 'error'
  message: t('inactive'),
  deviceUsed: '',
  modelId: DEFAULT_CONFIG.modelId,
  rms: 0,
  speaking: false,
  progress: null
};

async function ensureCacheLoaded() {
  await cacheLoadPromise;
}

async function getConfig() {
  if (cachedConfig) return cachedConfig;
  const obj = await chrome.storage.local.get(CONFIG_STORAGE_KEY);
  cachedConfig = normalizeConfig(obj?.[CONFIG_STORAGE_KEY]);
  setLocale(cachedConfig.uiLang);
  return cachedConfig;
}

async function updateConfig(patch) {
  const cur = await getConfig();
  const next = normalizeConfig({ ...cur, ...(patch || {}) });
  if (cur.targetLang !== next.targetLang || cur.sourceLang !== next.sourceLang) captureEpoch++;
  setLocale(next.uiLang);
  cachedConfig = next;
  await chrome.storage.local.set({ [CONFIG_STORAGE_KEY]: next });
  sendToExistingOffscreen('OFFSCREEN_UPDATE_CONFIG', next).catch(() => {});
  if (runtimeState.activeTabId !== null) {
    chrome.tabs.sendMessage(runtimeState.activeTabId, { type: 'TCT_CONFIG', config: next }).catch(() => {});
  }
  broadcastRuntime();
  return next;
}

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  if (contexts.length > 0) return;

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['USER_MEDIA'],
      justification: 'Capture active tab audio and run local WebGPU speech recognition'
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
}

async function sendToExistingOffscreen(type, payload = {}) {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  if (contexts.length === 0) return null;
  return chrome.runtime.sendMessage({
    target: 'offscreen',
    type,
    payload
  });
}

async function sendToOffscreen(type, payload = {}) {
  await ensureOffscreenDocument();
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type,
    payload
  });
  if (!res || !res.ok) {
    throw new Error(res?.error || t('serviceError'));
  }
  return res;
}

function clearIdleUnloadTimer() {
  if (idleUnloadTimer) {
    clearTimeout(idleUnloadTimer);
    idleUnloadTimer = null;
  }
}

async function unloadOffscreenModel() {
  clearIdleUnloadTimer();
  if (runtimeState.capturing) return false;
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
    });
    if (contexts.length > 0) {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_DISPOSE_MODEL', payload: {} }).catch(() => {});
      if (chrome.offscreen && typeof chrome.offscreen.closeDocument === 'function') {
        await chrome.offscreen.closeDocument().catch(() => {});
      }
    }
    return true;
  } catch {
    return false;
  }
}

function scheduleIdleUnload(cfg) {
  clearIdleUnloadTimer();
  const ms = cfg?.idleUnloadMs ?? 180000;
  if (!ms || ms <= 0) return;
  idleUnloadTimer = setTimeout(() => {
    idleUnloadTimer = null;
    if (!runtimeState.capturing) {
      unloadOffscreenModel().catch(() => {});
    }
  }, ms);
}

function broadcastRuntime() {
  chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_STATE', state: runtimeState }).catch(() => {});
  if (runtimeState.activeTabId !== null) {
    chrome.tabs.sendMessage(runtimeState.activeTabId, { type: 'TCT_STATUS', state: runtimeState }).catch(() => {});
  }
}

async function ensureContentScriptInjected(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'TCT_PING' }).catch(() => null);
    if (!ping || !ping.ok) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-overlay.js']
      });
    }
    overlayTabIds.add(tabId);
    return true;
  } catch {
    return false;
  }
}

async function ensureContentOverlay(tabId, config, options = {}) {
  try {
    const injected = await ensureContentScriptInjected(tabId);
    if (!injected) return;
    await chrome.tabs
      .sendMessage(tabId, {
        type: 'TCT_INIT',
        config,
        state: runtimeState,
        reset: Boolean(options.reset)
      })
      .catch(() => {});
  } catch {
    // Restricted pages like chrome:// cannot be injected
  }
}

async function clearOtherOverlays(keepTabId) {
  for (const oldTabId of Array.from(overlayTabIds)) {
    if (oldTabId === keepTabId) continue;
    await chrome.tabs.sendMessage(oldTabId, { type: 'TCT_HIDE_AND_CLEAR' }).catch(() => {});
    overlayTabIds.delete(oldTabId);
  }
}

// Assign order before any await. The clock also advances across worker restarts.
let lastSequence = 0;
let captureEpoch = 0;
let timelineEpoch = 0;
async function handleOffscreenTranscript(msgPayload) {
  const epoch = captureEpoch;
  const cacheEpoch = timelineEpoch;
  lastSequence = Math.max(Date.now() * 1000, lastSequence + 1);
  const sequence = lastSequence;
  await ensureCacheLoaded();
  await sessionRestorePromise;
  const cfg = await getConfig();
  const original = String(msgPayload?.original || '').trim();
  if (!original || epoch !== captureEpoch) return;

  const targetTabId = msgPayload.tabId || runtimeState.activeTabId;
  const baseCaption = {
    playbackId: msgPayload.playbackId,
    sequence,
    tabId: targetTabId,
    original,
    isRevision: Boolean(msgPayload.isRevision),
    previousText: msgPayload.previousText || null,
    deviceUsed: msgPayload.deviceUsed || '',
    modelId: msgPayload.modelId || cfg.modelId,
    asrMs: msgPayload.asrMs || 0,
    ts: Date.now()
  };

  let emittedInterim = false;
  if (cfg.displayMode === 'bilingual' && (captureMode === 'element' || cfg.translatorProvider === 'ollama') && targetTabId !== null) {
    emittedInterim = true;
    const interim = {
      ...baseCaption,
      translated: '',
      providerUsed: 'pending',
      cached: false,
      translateMs: 0,
      isInterim: true
    };
    chrome.tabs.sendMessage(targetTabId, { type: 'TCT_CAPTION', caption: interim }).catch(() => {});
  }

  let translated = '';
  let providerUsed = 'none';
  let cached = false;
  let translateMs = 0;

  if (cfg.displayMode !== 'original') {
    const t0 = Date.now();
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    let lastDeltaSentAt = 0;
    const translateOpts =
      cfg.translatorProvider === 'ollama' && targetTabId !== null
        ? {
            signal: ac?.signal,
            onPartial: (partialText) => {
              if (epoch !== captureEpoch) {
                ac?.abort();
                return;
              }
              const now = Date.now();
              if (lastDeltaSentAt > 0 && now - lastDeltaSentAt < 60) return;
              lastDeltaSentAt = now;
              const deltaCaption = {
                ...baseCaption,
                translated: partialText,
                providerUsed: 'ollama',
                cached: false,
                translateMs: now - t0,
                isInterim: true,
                isStreamingDelta: true,
                isRevision: emittedInterim,
                previousText: emittedInterim ? original : baseCaption.previousText
              };
              emittedInterim = true;
              chrome.tabs.sendMessage(targetTabId, { type: 'TCT_CAPTION', caption: deltaCaption }).catch(() => {});
            }
          }
        : undefined;
    try {
      const tr = await translator.translate(original, cfg, translateOpts);
      translated = tr.text;
      providerUsed = tr.providerUsed;
      cached = tr.cached;
      translateMs = Date.now() - t0;
    } catch (err) {
      if (err?.name === 'AbortError' || epoch !== captureEpoch) return;
      translated = '[' + t('translationFailed', /failed to fetch/i.test(err?.message) ? t('networkError') : err?.message || err) + ']';
      providerUsed = 'error';
    }
  }

  if (epoch !== captureEpoch) return;
  const caption = {
    ...baseCaption,
    translated,
    isRevision: emittedInterim ? true : baseCaption.isRevision,
    previousText: emittedInterim ? original : baseCaption.previousText,
    translateMs,
    providerUsed,
    cached,
    ts: Date.now()
  };

  if (msgPayload.timeline && cacheEpoch === timelineEpoch && providerUsed !== 'error' &&
      (translated || cfg.displayMode === 'original')) {
    // A storage failure must never prevent live playback.
    writeTimeline(msgPayload.timeline, caption)?.catch(() => {});
  }
  if (caption.tabId !== null) {
    chrome.tabs.sendMessage(caption.tabId, { type: 'TCT_CAPTION', caption }).catch(() => {});
  }
  chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_CAPTION', caption }).catch(() => {});
}

async function probeTabNativeCaptions(tabId, config) {
  if (!config?.preferNativeCaptions || !tabId) {
    return { available: false, source: '' };
  }
  await ensureContentScriptInjected(tabId);
  const probe = await chrome.tabs
    .sendMessage(tabId, { type: 'TCT_PROBE_NATIVE_CAPTIONS' })
    .catch(() => null);
  return {
    available: Boolean(probe?.available),
    source: probe?.source || ''
  };
}

async function startTabCapture(tabId, preAcquiredStreamId = '', mediaId = '') {
  captureEpoch++;
  clearIdleUnloadTimer();
  await ensureCacheLoaded();
  const cfg = await getConfig();
  let targetTabId = tabId;
  if (!targetTabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error(t('noTab'));
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || '')) {
      throw new Error(t('unsupported'));
    }
    targetTabId = tab.id;
  }

  if (runtimeState.capturing && runtimeState.activeTabId && runtimeState.activeTabId !== targetTabId) {
    await stopTabCapture();
    clearIdleUnloadTimer();
  }

  selectedMediaId = mediaId;
  // Prefer native captions on YouTube/Bilibili/HTML5 <track> (zero-GPU fast-path)
  if (cfg.preferNativeCaptions && !preAcquiredStreamId) {
    await ensureContentScriptInjected(targetTabId);
    const probe = await chrome.tabs
      .sendMessage(targetTabId, { type: 'TCT_PROBE_NATIVE_CAPTIONS' })
      .catch(() => null);
    if (probe?.available) {
      nativeCaptureMode = true;
      captureMode = 'native';
      if (pendingAutoStartTabId === targetTabId) {
        pendingAutoStartTabId = null;
      }
      runtimeState = {
        ...runtimeState,
        capturing: true,
        activeTabId: targetTabId,
        state: 'listening',
        deviceUsed: 'native',
        modelId: probe.source || 'native',
        message: t('nativeLive'),
        rms: 0,
        speaking: false,
        progress: null
      };
      persistSessionState();
      await clearOtherOverlays(targetTabId);
      await ensureContentOverlay(targetTabId, cfg, { reset: true });
      await chrome.tabs.sendMessage(targetTabId, { type: 'TCT_START_NATIVE_WATCH' }).catch(() => {});
      broadcastRuntime();
      return runtimeState;
    }
  }

  // Zero-auth direct <video>.captureStream() path (X / LinkedIn, works even while muted!)
  if (!preAcquiredStreamId) {
    await ensureContentScriptInjected(targetTabId);
    const canElem = await chrome.tabs
      .sendMessage(targetTabId, { type: 'TCT_CAN_ELEMENT_CAPTURE' })
      .catch(() => null);
    if (canElem?.available) {
      nativeCaptureMode = false;
      captureMode = 'element';
      if (pendingAutoStartTabId === targetTabId) {
        pendingAutoStartTabId = null;
      }
      runtimeState = {
        ...runtimeState,
        capturing: true,
        activeTabId: targetTabId,
        state: 'loading_model',
        message: t('modelLoading'),
        modelId: cfg.modelId,
        progress: null
      };
      persistSessionState();
      await clearOtherOverlays(targetTabId);
      await ensureContentOverlay(targetTabId, cfg, { reset: true });
      await chrome.tabs.sendMessage(targetTabId, { type: 'TCT_START_ELEMENT_CAPTURE', config: cfg }).catch(() => {});
      broadcastRuntime();

      const res = await sendToOffscreen('OFFSCREEN_START_ELEMENT_SESSION', {
        tabId: targetTabId,
        config: cfg
      });
      runtimeState = {
        ...runtimeState,
        capturing: true,
        activeTabId: targetTabId,
        state: 'listening',
        message: t('live', String(res.info?.deviceUsed || 'webgpu').toUpperCase()),
        deviceUsed: res.info?.deviceUsed || '',
        modelId: res.info?.modelId || cfg.modelId
      };
      persistSessionState();
      broadcastRuntime();
      return runtimeState;
    }
  }

  // Acquire streamId BEFORE touching any overlay or sending TCT_INIT so missing activeTab
  // fails cleanly without flashing a stale global overlay box.
  const streamId =
    preAcquiredStreamId ||
    (await new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || t('noAudio')));
        } else {
          resolve(id);
        }
      });
    }));

  nativeCaptureMode = false;
  captureMode = 'tab';
  await ensureOffscreenDocument();

  if (pendingAutoStartTabId === targetTabId) {
    pendingAutoStartTabId = null;
  }

  runtimeState = {
    ...runtimeState,
    capturing: true,
    activeTabId: targetTabId,
    state: 'loading_model',
    message: t('modelLoading'),
    modelId: cfg.modelId
  };
  persistSessionState();
  await clearOtherOverlays(targetTabId);
  await ensureContentOverlay(targetTabId, cfg, { reset: true });
  broadcastRuntime();

  const res = await sendToOffscreen('OFFSCREEN_START_CAPTURE', {
    streamId,
    tabId: targetTabId,
    config: cfg
  });

  runtimeState = {
    ...runtimeState,
    capturing: true,
    activeTabId: targetTabId,
    state: 'listening',
    message: t('live', String(res.info?.deviceUsed || 'webgpu').toUpperCase()),
    deviceUsed: res.info?.deviceUsed || '',
    modelId: res.info?.modelId || cfg.modelId
  };
  broadcastRuntime();
  return runtimeState;
}

async function stopTabCapture() {
  captureEpoch++;
  selectedMediaId = '';
  const prevTabId = runtimeState.activeTabId;
  const prevMode = captureMode;
  const wasNative = nativeCaptureMode;
  nativeCaptureMode = false;
  captureMode = '';

  if (wasNative && prevTabId !== null) {
    await chrome.tabs.sendMessage(prevTabId, { type: 'TCT_STOP_NATIVE_WATCH' }).catch(() => {});
  } else {
    if (prevMode === 'element' && prevTabId !== null) {
      await chrome.tabs.sendMessage(prevTabId, { type: 'TCT_STOP_ELEMENT_CAPTURE' }).catch(() => {});
    }
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
      });
      if (contexts.length > 0) {
        await chrome.runtime.sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP_CAPTURE', payload: {} });
      }
    } catch {
      // ignore
    }
  }

  await cacheStore.flushNow();

  runtimeState = {
    ...runtimeState,
    capturing: false,
    activeTabId: null,
    state: 'idle',
    message: t('stopped'),
    rms: 0,
    speaking: false,
    progress: null
  };
  persistSessionState();
  if (prevTabId !== null) {
    chrome.tabs.sendMessage(prevTabId, { type: 'TCT_STATUS', state: runtimeState }).catch(() => {});
  }
  broadcastRuntime();
  scheduleIdleUnload(await getConfig());
  return runtimeState;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  overlayTabIds.delete(tabId);
  if (pendingAutoStartTabId === tabId) {
    pendingAutoStartTabId = null;
  }
  if (runtimeState.capturing && runtimeState.activeTabId === tabId) {
    stopTabCapture().catch(() => {});
  }
});

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-capture') return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !tab.id) return;
      if (runtimeState.capturing && runtimeState.activeTabId === tab.id) {
        await stopTabCapture();
      } else {
        pendingAutoStartTabId = null;
        await startTabCapture(tab.id);
      }
    } catch (err) {
      runtimeState = {
        ...runtimeState,
        capturing: false,
        state: 'error',
        message: err?.message || String(err)
      };
      broadcastRuntime();
    }
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'BG_TIMELINE_READ' && sender.tab) {
    readTimeline(msg).then(sendResponse, () => sendResponse(null));
    return true;
  }

  if (msg.target === 'background') {
    if (msg.type === 'OFFSCREEN_STATUS') {
      const p = msg.payload || {};
      runtimeState = {
        ...runtimeState,
        state: p.state || runtimeState.state,
        message: p.message || runtimeState.message,
        deviceUsed: p.deviceUsed || runtimeState.deviceUsed,
        modelId: p.modelId || runtimeState.modelId,
        rms: p.rms !== undefined ? p.rms : runtimeState.rms,
        speaking: p.speaking !== undefined ? p.speaking : runtimeState.speaking,
        progress: p.progress !== undefined ? p.progress : runtimeState.progress
      };
      if (p.state === 'idle') {
        runtimeState.capturing = false;
      }
      broadcastRuntime();
      return false;
    }

    if (msg.type === 'OFFSCREEN_TRANSCRIPT') {
      handleOffscreenTranscript(msg.payload).catch(() => {});
      return false;
    }
  }

  (async () => {
    await ensureCacheLoaded();
    await sessionRestorePromise;
    if (msg.type === 'BG_GET_STATE') {
      const cfg = await getConfig();
      const autoStartPending = Boolean(
        msg.tabId && pendingAutoStartTabId === msg.tabId && !runtimeState.capturing
      );
      if (autoStartPending) {
        pendingAutoStartTabId = null;
      }
      sendResponse({
        ok: true,
        config: cfg,
        state: runtimeState,
        cacheStats: translator.getCacheStats(),
        autoStartPending
      });
    } else if (msg.type === 'BG_GET_TAB_STATUS') {
      const tabId = sender?.tab?.id;
      sendResponse({
        ok: true,
        capturing: Boolean(runtimeState.capturing && tabId && runtimeState.activeTabId === tabId),
        captureMode,
        mediaId: selectedMediaId,
        config: await getConfig(),
        state: runtimeState
      });
    } else if (msg.type === 'BG_VIDEO_ICON_TOGGLE') {
      const tabId = sender?.tab?.id;
      if (!tabId) {
        sendResponse({ ok: false, error: t('noTab') });
        return;
      }
      const sameTab = runtimeState.capturing && runtimeState.activeTabId === tabId;
      if (msg.stop ?? sameTab) {
        if (sameTab) await stopTabCapture();
        sendResponse({ ok: true, action: 'stopped', state: runtimeState });
        return;
      }
      try {
        // Another video in this tab may require a different caption source.
        if (sameTab) await stopTabCapture();
        const st = await startTabCapture(tabId, '', msg.mediaId || '');
        sendResponse({ ok: true, action: 'started', state: st });
      } catch (err) {
        if (isActiveTabError(err)) {
          pendingAutoStartTabId = tabId;
          sendResponse({
            ok: false,
            code: 'NEEDS_ACTIVE_TAB',
            error: t('grant')
          });
          return;
        }
        throw err;
      }
    } else if (msg.type === 'BG_UPDATE_CONFIG') {
      const updated = await updateConfig(msg.patch);
      sendResponse({ ok: true, config: updated, state: runtimeState });
    } else if (msg.type === 'BG_PREPARE_OFFSCREEN') {
      await ensureOffscreenDocument();
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_START_CAPTURE') {
      const st = await startTabCapture(msg.tabId || null, msg.streamId || '');
      sendResponse({ ok: true, state: st });
    } else if (msg.type === 'BG_STOP_CAPTURE') {
      const st = await stopTabCapture();
      sendResponse({ ok: true, state: st });
    } else if (msg.type === 'BG_PROBE_NATIVE') {
      const cfg = await getConfig();
      const probe = await probeTabNativeCaptions(msg.tabId || null, cfg);
      sendResponse({ ok: true, ...probe });
    } else if (msg.type === 'BG_NATIVE_CAPTION') {
      await handleOffscreenTranscript({
        tabId: sender?.tab?.id || runtimeState.activeTabId,
        playbackId: msg.playbackId,
        timeline: msg.timeline,
        original: msg.original,
        deviceUsed: 'native',
        modelId: msg.source || 'native',
        asrMs: 0
      });
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_ELEMENT_RMS') {
      const tabId = sender?.tab?.id;
      if (tabId && captureMode === 'element' && runtimeState.activeTabId === tabId) {
        runtimeState.rms = Number(msg.rms) || 0;
        runtimeState.speaking = Boolean(msg.speaking);
        chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_STATE', state: runtimeState }).catch(() => {});
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_ELEMENT_AUDIO_SEGMENT') {
      const tabId = sender?.tab?.id || runtimeState.activeTabId;
      if (tabId && tabId === runtimeState.activeTabId && captureMode === 'element' && msg.pcmBase64) {
        clearIdleUnloadTimer();
        const cfg = await getConfig();
        sendToOffscreen('OFFSCREEN_TRANSCRIBE_SEGMENT', {
          tabId,
          playbackId: msg.playbackId,
          timeline: msg.timeline,
          pcmBase64: msg.pcmBase64,
          config: cfg
        }).catch(() => {});
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_VIDEO_PLAYBACK_STATE') {
      if (runtimeState.capturing && captureMode === 'tab' && sender?.tab?.id === runtimeState.activeTabId) {
        sendToOffscreen('OFFSCREEN_SET_PAUSED', { paused: Boolean(msg.paused) }).catch(() => {});
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_UNLOAD_MODEL') {
      const unloaded = await unloadOffscreenModel();
      sendResponse({ ok: true, unloaded });
    } else if (msg.type === 'BG_TEST_ASR') {
      clearIdleUnloadTimer();
      const cfg = await getConfig();
      const res = await sendToOffscreen('OFFSCREEN_TEST_ASR', {
        audioUrl: msg.audioUrl,
        pcmSamples: msg.pcmSamples,
        config: cfg
      });
      const t0 = Date.now();
      const tr = cfg.displayMode === 'original' ? { text: '', cached: false } :
        await translator.translate(res.result.original, { ...cfg, sourceLang: msg.pcmSamples || msg.audioUrl ? cfg.sourceLang : 'en' });
      const translateMs = Date.now() - t0;
      await cacheStore.flushNow();
      sendResponse({
        ok: true,
        result: {
          ...res.result,
          translated: tr.text,
          providerUsed: tr.providerUsed,
          cached: tr.cached,
          translateMs,
          cacheStats: translator.getCacheStats()
        }
      });
    } else if (msg.type === 'BG_CLEAR_CACHE') {
      timelineEpoch++;
      try {
        await clearTimeline();
      } catch {
        sendResponse({ ok: false, error: t('clearFailed') });
        return;
      }
      if (runtimeState.activeTabId) {
        await chrome.tabs.sendMessage(runtimeState.activeTabId, { type: 'TCT_CLEAR_TIMELINE' }).catch(() => {});
      }
      const stats = await translator.clearCache();
      sendResponse({ ok: true, stats });
    } else {
      return false;
    }
  })().catch((err) => {
    runtimeState = {
      ...runtimeState,
      capturing: false,
      state: 'error',
      message: err?.message || String(err)
    };
    broadcastRuntime();
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
