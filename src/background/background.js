import { DEFAULT_CONFIG, normalizeConfig } from '../core/config.js';

const CONFIG_STORAGE_KEY = 'tct_config_v1';
const OFFSCREEN_PATH = 'offscreen.html';

let cachedConfig = null;
let creatingOffscreen = null;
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
  sendToOffscreen('OFFSCREEN_UPDATE_CONFIG', next).catch(() => {});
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

function broadcastRuntime() {
  chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_STATE', state: runtimeState }).catch(() => {});
  if (runtimeState.activeTabId !== null) {
    chrome.tabs.sendMessage(runtimeState.activeTabId, { type: 'TCT_STATUS', state: runtimeState }).catch(() => {});
  }
}

async function ensureContentOverlay(tabId, config) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'TCT_PING' }).catch(() => null);
    if (!ping || !ping.ok) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content-overlay.js']
      });
    }
    await chrome.tabs.sendMessage(tabId, {
      type: 'TCT_INIT',
      config,
      state: runtimeState
    }).catch(() => {});
  } catch {
    // Restricted pages like chrome:// cannot be injected
  }
}

async function startTabCapture(tabId) {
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

  runtimeState = {
    ...runtimeState,
    capturing: true,
    activeTabId: targetTabId,
    state: 'loading_model',
    message: '正在请求标签页音频权限并初始化模型…',
    modelId: cfg.modelId
  };
  broadcastRuntime();

  await ensureContentOverlay(targetTabId, cfg);

  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId }, (id) => {
      if (chrome.runtime.lastError || !id) {
        reject(new Error(chrome.runtime.lastError?.message || '无法获取标签页音频流'));
      } else {
        resolve(id);
      }
    });
  });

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
  return runtimeState;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (runtimeState.capturing && runtimeState.activeTabId === tabId) {
    stopTabCapture().catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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

    if (msg.type === 'OFFSCREEN_CAPTION') {
      const cap = msg.payload || {};
      const tabId = cap.tabId || runtimeState.activeTabId;
      if (tabId !== null) {
        chrome.tabs.sendMessage(tabId, { type: 'TCT_CAPTION', caption: cap }).catch(() => {});
      }
      chrome.runtime.sendMessage({ target: 'popup', type: 'POPUP_CAPTION', caption: cap }).catch(() => {});
      return false;
    }
  }

  (async () => {
    if (msg.type === 'BG_GET_STATE') {
      const cfg = await getConfig();
      let cacheStats = { size: 0, hits: 0, misses: 0, maxSize: 2000 };
      try {
        const contexts = await chrome.runtime.getContexts({
          contextTypes: ['OFFSCREEN_DOCUMENT'],
          documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
        });
        if (contexts.length > 0) {
          const r = await sendToOffscreen('OFFSCREEN_GET_CACHE_STATS');
          cacheStats = r.stats;
        }
      } catch {}
      sendResponse({ ok: true, config: cfg, state: runtimeState, cacheStats });
    } else if (msg.type === 'BG_UPDATE_CONFIG') {
      const updated = await updateConfig(msg.patch);
      sendResponse({ ok: true, config: updated, state: runtimeState });
    } else if (msg.type === 'BG_START_CAPTURE') {
      const st = await startTabCapture(msg.tabId || null);
      sendResponse({ ok: true, state: st });
    } else if (msg.type === 'BG_STOP_CAPTURE') {
      const st = await stopTabCapture();
      sendResponse({ ok: true, state: st });
    } else if (msg.type === 'BG_TEST_ASR') {
      const cfg = await getConfig();
      const res = await sendToOffscreen('OFFSCREEN_TEST_ASR', {
        audioUrl: msg.audioUrl,
        pcmSamples: msg.pcmSamples,
        config: cfg
      });
      sendResponse({ ok: true, result: res.result });
    } else if (msg.type === 'BG_CLEAR_CACHE') {
      const r = await sendToOffscreen('OFFSCREEN_CLEAR_CACHE');
      sendResponse({ ok: true, stats: r.stats });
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
