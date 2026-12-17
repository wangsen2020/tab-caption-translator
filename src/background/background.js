import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';
import { isActiveTabError } from '../core/overlay-layout.js';
import { ChromeStorageCacheStore, TranslationService } from '../core/translator.js';

const CONFIG_STORAGE_KEY = 'tct_config_v1';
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
let idleUnloadTimer = null;
const overlayTabIds = new Set();
let runtimeState = {
  capturing: false,
  activeTabId: null,
  state: 'idle', // 'idle' | 'loading_model' | 'listening' | 'error'
  message: '未开启监听',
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
  return cachedConfig;
}

async function updateConfig(patch) {
  const cur = await getConfig();
  const next = normalizeConfig({ ...cur, ...(patch || {}) });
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
    throw new Error(res?.error || `Offscreen error for ${type}`);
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

async function ensureContentOverlay(tabId, config, options = {}) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'TCT_PING' }).catch(() => null);
    if (!ping || !ping.ok) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-overlay.js']
      });
    }
    overlayTabIds.add(tabId);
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

async function handleOffscreenTranscript(msgPayload) {
  await ensureCacheLoaded();
  const cfg = await getConfig();
  const original = String(msgPayload?.original || '').trim();
  if (!original) return;

  let translated = '';
  let providerUsed = 'none';
  let cached = false;
  let translateMs = 0;

  if (cfg.displayMode !== 'original') {
    const t0 = Date.now();
    try {
      const tr = await translator.translate(original, cfg);
      translated = tr.text;
      providerUsed = tr.providerUsed;
      cached = tr.cached;
      translateMs = Date.now() - t0;
    } catch (err) {
      translated = `[翻译失败: ${err?.message || err}]`;
      providerUsed = 'error';
    }
  }

  const caption = {
    tabId: msgPayload.tabId || runtimeState.activeTabId,
    original,
    translated,
    isRevision: Boolean(msgPayload.isRevision),
    previousText: msgPayload.previousText || null,
    deviceUsed: msgPayload.deviceUsed || '',
    modelId: msgPayload.modelId || cfg.modelId,
    asrMs: msgPayload.asrMs || 0,
    translateMs,
    providerUsed,
    cached,
    ts: Date.now()
  };

  if (caption.tabId !== null) {
    chrome.tabs.sendMessage(caption.tabId, { type: 'TCT_CAPTION', caption }).catch(() => {});
  }
  chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_CAPTION', caption }).catch(() => {});
}

async function probeTabNativeCaptions(tabId, config) {
  if (!config?.preferNativeCaptions || !tabId) {
    return { available: false, source: '' };
  }
  await ensureContentOverlay(tabId, config, { reset: false });
  const probe = await chrome.tabs
    .sendMessage(tabId, { type: 'TCT_PROBE_NATIVE_CAPTIONS' })
    .catch(() => null);
  return {
    available: Boolean(probe?.available),
    source: probe?.source || ''
  };
}

async function startTabCapture(tabId, preAcquiredStreamId = '') {
  clearIdleUnloadTimer();
  await ensureCacheLoaded();
  const cfg = await getConfig();
  let targetTabId = tabId;
  if (!targetTabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error('未找到当前活动标签页');
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || '')) {
      throw new Error('当前系统页面不支持音频采集，请先切到视频网页');
    }
    targetTabId = tab.id;
  }

  if (runtimeState.capturing && runtimeState.activeTabId && runtimeState.activeTabId !== targetTabId) {
    await stopTabCapture();
    clearIdleUnloadTimer();
  }

  // Clear stale overlays on other tabs and reset the target tab's overlay before starting new capture
  await clearOtherOverlays(targetTabId);
  await ensureContentOverlay(targetTabId, cfg, { reset: true });

  // Prefer native captions on YouTube/Bilibili/HTML5 <track> (zero-GPU fast-path)
  if (cfg.preferNativeCaptions && !preAcquiredStreamId) {
    const probe = await chrome.tabs
      .sendMessage(targetTabId, { type: 'TCT_PROBE_NATIVE_CAPTIONS' })
      .catch(() => null);
    if (probe?.available) {
      nativeCaptureMode = true;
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
        message: '原生字幕直译中 (零GPU占用)',
        rms: 0,
        speaking: false,
        progress: null
      };
      await chrome.tabs.sendMessage(targetTabId, { type: 'TCT_START_NATIVE_WATCH' }).catch(() => {});
      broadcastRuntime();
      return runtimeState;
    }
  }

  nativeCaptureMode = false;
  await ensureOffscreenDocument();

  const streamId =
    preAcquiredStreamId ||
    (await new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || '无法获取标签页音频流'));
        } else {
          resolve(id);
        }
      });
    }));

  if (pendingAutoStartTabId === targetTabId) {
    pendingAutoStartTabId = null;
  }

  runtimeState = {
    ...runtimeState,
    capturing: true,
    activeTabId: targetTabId,
    state: 'loading_model',
    message: '正在接通标签页音频并加载模型…',
    modelId: cfg.modelId
  };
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
    message: `正在监听 (${String(res.info?.deviceUsed || 'webgpu').toUpperCase()})`,
    deviceUsed: res.info?.deviceUsed || '',
    modelId: res.info?.modelId || cfg.modelId
  };
  broadcastRuntime();
  return runtimeState;
}

async function stopTabCapture() {
  const prevTabId = runtimeState.activeTabId;
  const wasNative = nativeCaptureMode;
  nativeCaptureMode = false;

  if (wasNative && prevTabId !== null) {
    await chrome.tabs.sendMessage(prevTabId, { type: 'TCT_STOP_NATIVE_WATCH' }).catch(() => {});
  } else {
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
    message: '已停止监听',
    rms: 0,
    speaking: false,
    progress: null
  };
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
        state: runtimeState
      });
    } else if (msg.type === 'BG_VIDEO_ICON_TOGGLE') {
      const tabId = sender?.tab?.id;
      if (!tabId) {
        sendResponse({ ok: false, error: '未识别当前标签页' });
        return;
      }
      if (runtimeState.capturing && runtimeState.activeTabId === tabId) {
        const st = await stopTabCapture();
        sendResponse({ ok: true, action: 'stopped', state: st });
        return;
      }
      try {
        const st = await startTabCapture(tabId);
        sendResponse({ ok: true, action: 'started', state: st });
      } catch (err) {
        if (isActiveTabError(err)) {
          pendingAutoStartTabId = tabId;
          try {
            if (chrome.action && typeof chrome.action.openPopup === 'function') {
              await chrome.action.openPopup().catch(() => {});
            }
          } catch {
            // openPopup may require toolbar gesture in Chrome
          }
          sendResponse({
            ok: false,
            code: 'NEEDS_ACTIVE_TAB',
            error: '首次监听此页需授权：请点右上角插件图标或按 Alt+Shift+T（将自动开启）'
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
        original: msg.original,
        deviceUsed: 'native',
        modelId: msg.source || 'native',
        asrMs: 0
      });
      sendResponse({ ok: true });
    } else if (msg.type === 'BG_VIDEO_PLAYBACK_STATE') {
      if (runtimeState.capturing && !nativeCaptureMode && sender?.tab?.id === runtimeState.activeTabId) {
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
      const tr = await translator.translate(res.result.original, cfg);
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
