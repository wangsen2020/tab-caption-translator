import {
  MODEL_CATALOG,
  SOURCE_LANG_OPTIONS,
  autoSelectModelForSourceLang
} from '../core/config.js';

const statusBadge = document.getElementById('status-badge');
const btnToggleCapture = document.getElementById('btn-toggle-capture');
const capSpinner = document.getElementById('cap-spinner');
const capBtnText = document.getElementById('cap-btn-text');
const btnToggleLock = document.getElementById('btn-toggle-lock');
const rmsFill = document.getElementById('rms-fill');
const deviceTag = document.getElementById('device-tag');
const statusText = document.getElementById('status-text');

const selModel = document.getElementById('sel-model');
const selSourceLang = document.getElementById('sel-source-lang');
const selSentenceMode = document.getElementById('sel-sentence-mode');
const selDevice = document.getElementById('sel-device');
const selMode = document.getElementById('sel-mode');
const selNativeMode = document.getElementById('sel-native-mode');
const selAutofade = document.getElementById('sel-autofade');
const selProvider = document.getElementById('sel-provider');
const rngFont = document.getElementById('rng-font');
const valFont = document.getElementById('val-font');
const rngOpacity = document.getElementById('rng-opacity');
const valOpacity = document.getElementById('val-opacity');
const ollamaRow = document.getElementById('ollama-row');
const inpOllamaModel = document.getElementById('inp-ollama-model');

const btnTestAsr = document.getElementById('btn-test-asr');
const testSpinner = document.getElementById('test-spinner');
const testBtnText = document.getElementById('test-btn-text');
const btnClearCache = document.getElementById('btn-clear-cache');
const cacheStatsEl = document.getElementById('cache-stats');
const testResultEl = document.getElementById('test-result');

let currentConfig = null;
let currentState = null;

for (const m of MODEL_CATALOG) {
  const opt = document.createElement('option');
  opt.value = m.id;
  opt.textContent = m.label;
  selModel.appendChild(opt);
}

for (const lang of SOURCE_LANG_OPTIONS) {
  const opt = document.createElement('option');
  opt.value = lang.code;
  opt.textContent = lang.label;
  selSourceLang.appendChild(opt);
}

function sendBg(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function applyConfig(cfg) {
  if (!cfg) return;
  currentConfig = cfg;
  selModel.value = cfg.modelId;
  selSourceLang.value = cfg.sourceLang || 'auto';
  selSentenceMode.value = cfg.sentenceMode || 'sentence';
  selDevice.value = cfg.devicePreference;
  selMode.value = cfg.displayMode;
  selNativeMode.value = cfg.preferNativeCaptions !== false ? 'native' : 'asr';
  selAutofade.value = String(cfg.autoFadeSec ?? 6);
  selProvider.value = cfg.translatorProvider;
  rngFont.value = String(cfg.fontSize);
  valFont.textContent = `${cfg.fontSize}px`;
  const opacityPct = Math.round((cfg.bgOpacity ?? 0.58) * 100);
  rngOpacity.value = String(opacityPct);
  valOpacity.textContent = `${opacityPct}%`;
  inpOllamaModel.value = cfg.ollamaModel || 'qwen3:8b-local';
  ollamaRow.classList.toggle('hidden', cfg.translatorProvider !== 'ollama');
  btnToggleLock.textContent = cfg.locked ? '解锁穿透' : '锁定穿透';
}

function setStatusText(text) {
  const clean = String(text || '');
  statusText.textContent = clean;
  statusText.title = clean;
}

function applyState(st) {
  if (!st) return;
  currentState = st;

  statusBadge.classList.remove('is-live', 'is-loading', 'is-error');
  if (st.state === 'listening') {
    statusBadge.textContent = '监听中';
    statusBadge.classList.add('is-live');
  } else if (st.state === 'loading_model') {
    statusBadge.textContent = '加载模型中';
    statusBadge.classList.add('is-loading');
  } else if (st.state === 'error') {
    statusBadge.textContent = '异常';
    statusBadge.classList.add('is-error');
  } else {
    statusBadge.textContent = '待机中';
  }

  btnToggleCapture.classList.toggle('is-active', Boolean(st.capturing));
  capBtnText.textContent = st.capturing ? '停止本页字幕' : '开启本页实时字幕';

  const rmsPct = Math.min(100, Math.round((st.rms || 0) * 800));
  rmsFill.style.width = `${rmsPct}%`;
  deviceTag.textContent = String(st.deviceUsed || currentConfig?.devicePreference || 'WEBGPU').toUpperCase();

  if (st.state === 'loading_model' && st.progress) {
    const fileNote = st.progress.file ? ` (${st.progress.file.split('/').pop()})` : '';
    setStatusText(`正在加载 ${String(st.progress.device || 'webgpu').toUpperCase()} 模型：${st.progress.percent || 0}%${fileNote}`);
  } else if (st.message) {
    setStatusText(st.message);
  }
}

function applyCacheStats(stats) {
  if (!stats) return;
  cacheStatsEl.textContent = `本地翻译缓存：${stats.size || 0} 条 · 命中 ${stats.hits || 0} 次`;
}

async function patchConfig(patch) {
  const res = await sendBg('BG_UPDATE_CONFIG', { patch });
  if (res?.ok) {
    applyConfig(res.config);
    applyState(res.state);
  }
}

btnToggleCapture.addEventListener('click', async () => {
  if (btnToggleCapture.disabled) return;
  btnToggleCapture.disabled = true;
  capSpinner.classList.remove('hidden');
  try {
    if (currentState?.capturing) {
      const res = await sendBg('BG_STOP_CAPTURE');
      if (!res?.ok) {
        setStatusText(`停止失败：${res?.error || '未知错误'}`);
      } else {
        applyState(res.state);
      }
      return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      setStatusText('启动失败：未找到当前活动标签页');
      return;
    }
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || '')) {
      setStatusText('启动失败：系统内部页面不支持音频采集，请切到视频网页');
      return;
    }

    const probe = await sendBg('BG_PROBE_NATIVE', { tabId: tab.id }).catch(() => null);
    let streamId = '';
    if (!probe?.available) {
      // Prepare offscreen first so streamId is consumed immediately on receipt
      await sendBg('BG_PREPARE_OFFSCREEN');
      if (chrome.tabCapture && typeof chrome.tabCapture.getMediaStreamId === 'function') {
        streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
            if (chrome.runtime.lastError || !id) {
              reject(new Error(chrome.runtime.lastError?.message || '无法获取标签页音频流'));
            } else {
              resolve(id);
            }
          });
        });
      }
    }

    const res = await sendBg('BG_START_CAPTURE', { tabId: tab.id, streamId });
    if (!res?.ok) {
      setStatusText(`启动失败：${res?.error || '未知错误'}`);
    } else {
      applyState(res.state);
    }
  } catch (err) {
    setStatusText(`操作失败：${err?.message || err}`);
  } finally {
    btnToggleCapture.disabled = false;
    capSpinner.classList.add('hidden');
  }
});

btnToggleLock.addEventListener('click', () => {
  patchConfig({ locked: !(currentConfig?.locked) });
});

selModel.addEventListener('change', () => patchConfig({ modelId: selModel.value }));
selSourceLang.addEventListener('change', async () => {
  const sourceLang = selSourceLang.value;
  const curModel = selModel.value;
  const nextModel = autoSelectModelForSourceLang(curModel, sourceLang);
  const patch = nextModel !== curModel ? { sourceLang, modelId: nextModel } : { sourceLang };
  await patchConfig(patch);
  if (nextModel !== curModel) {
    setStatusText('已自动切换多语言模型 Whisper Base');
  }
});
selSentenceMode.addEventListener('change', () => patchConfig({ sentenceMode: selSentenceMode.value }));
selDevice.addEventListener('change', () => patchConfig({ devicePreference: selDevice.value }));
selMode.addEventListener('change', () => patchConfig({ displayMode: selMode.value }));
selNativeMode.addEventListener('change', () =>
  patchConfig({ preferNativeCaptions: selNativeMode.value === 'native' })
);
selAutofade.addEventListener('change', () => patchConfig({ autoFadeSec: Number(selAutofade.value) }));
selProvider.addEventListener('change', () => {
  ollamaRow.classList.toggle('hidden', selProvider.value !== 'ollama');
  patchConfig({ translatorProvider: selProvider.value });
});
inpOllamaModel.addEventListener('change', () => patchConfig({ ollamaModel: inpOllamaModel.value }));
rngFont.addEventListener('input', () => {
  const val = Number(rngFont.value);
  valFont.textContent = `${val}px`;
  patchConfig({ fontSize: val });
});
rngOpacity.addEventListener('input', () => {
  const pct = Number(rngOpacity.value);
  valOpacity.textContent = `${pct}%`;
  patchConfig({ bgOpacity: Number((pct / 100).toFixed(2)) });
});

btnTestAsr.addEventListener('click', async () => {
  if (btnTestAsr.disabled) return;
  btnTestAsr.disabled = true;
  testSpinner.classList.remove('hidden');
  testBtnText.textContent = 'WebGPU 识别测试中…';
  testResultEl.classList.remove('hidden');
  testResultEl.textContent = '正在加载本地 WebGPU 模型并识别示例英文音频，首次需下载权重请稍候…';
  try {
    const res = await sendBg('BG_TEST_ASR');
    if (!res?.ok) {
      testResultEl.textContent = `测试失败：${res?.error || '未知错误'}`;
    } else {
      const r = res.result;
      testResultEl.textContent = `[${String(r.deviceUsed).toUpperCase()} · ASR ${r.asrMs}ms · 译 ${r.translateMs}ms${r.cached ? ' · 缓存' : ''}] 原文：${r.original} ｜ 译文：${r.translated}`;
      applyCacheStats(r.cacheStats);
    }
  } catch (err) {
    testResultEl.textContent = `测试失败：${err?.message || err}`;
  } finally {
    btnTestAsr.disabled = false;
    testSpinner.classList.add('hidden');
    testBtnText.textContent = '测试 WebGPU 模型';
  }
});

btnClearCache.addEventListener('click', async () => {
  const res = await sendBg('BG_CLEAR_CACHE');
  if (res?.ok) {
    applyCacheStats(res.stats);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'popup') return;
  if (msg.type === 'POPUP_STATE') {
    applyState(msg.state);
  } else if (msg.type === 'POPUP_CAPTION' && msg.caption) {
    setStatusText(`最新识别：${msg.caption.original}`);
  }
});

(async function init() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const res = await sendBg('BG_GET_STATE', { tabId: activeTab?.id || null });
  if (res?.ok) {
    applyConfig(res.config);
    applyState(res.state);
    applyCacheStats(res.cacheStats);
    if (res.autoStartPending && !res.state?.capturing) {
      btnToggleCapture.click();
    }
  }
})();
