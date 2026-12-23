import { setLocale, statusMessage, t } from '../core/i18n.js';
import {
  MODEL_CATALOG,
  SOURCE_LANG_OPTIONS,
  autoSelectModelForSourceLang
} from '../core/config.js';
import { isActiveTabError } from '../core/overlay-layout.js';

const statusBadge = document.getElementById('status-badge');
const btnToggleCapture = document.getElementById('btn-toggle-capture');
const capSpinner = document.getElementById('cap-spinner');
const capBtnText = document.getElementById('cap-btn-text');
const btnToggleLock = document.getElementById('btn-toggle-lock');
const rmsFill = document.getElementById('rms-fill');
const deviceTag = document.getElementById('device-tag');
const statusText = document.getElementById('status-text');

const selUi = document.getElementById('sel-ui-lang');
const selTarget = document.getElementById('sel-target-lang');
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
const chkScaleFullscreen = document.getElementById('chk-scale-fullscreen');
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
  opt.dataset.i18n = m.labelKey;
  selModel.appendChild(opt);
}

for (const lang of SOURCE_LANG_OPTIONS) {
  const opt = document.createElement('option');
  opt.value = lang.code;
  opt.dataset.i18n = lang.code;
  selSourceLang.appendChild(opt);
}

let cacheStats;
function localize(preference) {
  const lang = setLocale(preference);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
  document.documentElement.dir = 'ltr';
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n, el.value);
  }
  for (const attr of ['title', 'aria-label']) {
    for (const el of document.querySelectorAll('[data-i18n-' + attr + ']')) {
      el.setAttribute(attr, t(el.getAttribute('data-i18n-' + attr)));
    }
  }
  if (cacheStats) applyCacheStats(cacheStats);
  testResultEl.classList.add('hidden');
  if (btnTestAsr.disabled) testBtnText.textContent = t('testing');
}
localize('auto');

function sendBg(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
}

function showTransparency(percent) {
  rngOpacity.value = String(percent);
  rngOpacity.setAttribute('aria-valuetext', t('percent', percent));
  valOpacity.textContent = percent + '%';
}

function applyConfig(cfg) {
  if (!cfg) return;
  if (currentConfig?.uiLang !== cfg.uiLang) localize(cfg.uiLang);
  currentConfig = cfg;
  selUi.value = cfg.uiLang;
  selTarget.value = cfg.targetLang;
  selTarget.disabled = cfg.displayMode === 'original';
  for (const opt of selModel.options) {
    opt.disabled = autoSelectModelForSourceLang(opt.value, cfg.sourceLang) !== opt.value;
  }
  selModel.value = cfg.modelId;
  selSourceLang.value = cfg.sourceLang || 'auto';
  selSentenceMode.value = cfg.sentenceMode || 'sentence';
  selDevice.value = cfg.devicePreference;
  selMode.value = cfg.displayMode;
  selNativeMode.value = cfg.preferNativeCaptions !== false ? 'native' : 'asr';
  const fade = String(cfg.autoFadeSec ?? 6);
  if (![...selAutofade.options].some(opt => opt.value === fade)) {
    const opt = new Option(t('seconds', fade), fade);
    opt.dataset.i18n = 'seconds';
    selAutofade.prepend(opt);
  }
  selAutofade.value = fade;
  selProvider.value = cfg.translatorProvider;
  chkScaleFullscreen.checked = cfg.scaleFullscreen === true;
  rngFont.value = String(cfg.fontSize);
  valFont.textContent = `${cfg.fontSize}px`;
  showTransparency(100 - Math.round((cfg.bgOpacity ?? 0.58) * 100));
  inpOllamaModel.value = cfg.ollamaModel || 'qwen3:8b-local';
  ollamaRow.classList.toggle('hidden', cfg.translatorProvider !== 'ollama');
  btnToggleLock.textContent = cfg.locked ? t('unlock') : t('lock');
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
    statusBadge.textContent = t('listening');
    statusBadge.classList.add('is-live');
  } else if (st.state === 'loading_model') {
    statusBadge.textContent = t('loading');
    statusBadge.classList.add('is-loading');
  } else if (st.state === 'error') {
    statusBadge.textContent = t('error');
    statusBadge.classList.add('is-error');
  } else {
    statusBadge.textContent = t('idle');
  }

  btnToggleCapture.classList.toggle('is-active', Boolean(st.capturing));
  capBtnText.textContent = st.capturing ? t('stop') : t('start');

  const rmsPct = Math.min(100, Math.round((st.rms || 0) * 800));
  rmsFill.style.width = `${rmsPct}%`;
  deviceTag.textContent = st.deviceUsed === 'native' ? 'CC' : String(st.deviceUsed || currentConfig?.devicePreference || 'WEBGPU').toUpperCase();

  const message = statusMessage(st);
  if (statusText.textContent !== message) setStatusText(message);
}

function applyCacheStats(stats) {
  if (!stats) return;
  cacheStats = stats;
  cacheStatsEl.textContent = t('stats', stats.size || 0, stats.hits || 0);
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
        setStatusText(t('stopFailed', res?.error || t('unknown')));
      } else {
        applyState(res.state);
      }
      return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      setStatusText(t('noTab'));
      return;
    }
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || '')) {
      setStatusText(t('unsupported'));
      return;
    }

    // Try zero-auth direct path (native captions or <video>.captureStream()) first.
    let res = await sendBg('BG_START_CAPTURE', { tabId: tab.id }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
    if (!res?.ok && isActiveTabError(res?.error || '')) {
      // Fallback for sites needing popup-acquired tabCapture streamId
      await sendBg('BG_PREPARE_OFFSCREEN');
      if (chrome.tabCapture && typeof chrome.tabCapture.getMediaStreamId === 'function') {
        const streamId = await new Promise((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
            if (chrome.runtime.lastError || !id) {
              reject(new Error(chrome.runtime.lastError?.message || t('noAudio')));
            } else {
              resolve(id);
            }
          });
        });
        res = await sendBg('BG_START_CAPTURE', { tabId: tab.id, streamId });
      }
    }

    if (!res?.ok) {
      if (isActiveTabError(res?.error || '')) {
        setStatusText(t('grant'));
      } else {
        setStatusText(t('startFailed', res?.error || t('unknown')));
      }
    } else {
      applyState(res.state);
    }
  } catch (err) {
    if (isActiveTabError(err)) {
      setStatusText(t('grant'));
    } else {
      setStatusText(t('failed', err?.message || err));
    }
  } finally {
    btnToggleCapture.disabled = false;
    capSpinner.classList.add('hidden');
  }
});

btnToggleLock.addEventListener('click', () => {
  patchConfig({ locked: !(currentConfig?.locked) });
});

selUi.addEventListener('change', () => patchConfig({ uiLang: selUi.value }));
selTarget.addEventListener('change', () => patchConfig({ targetLang: selTarget.value }));
selModel.addEventListener('change', () => patchConfig({ modelId: selModel.value }));
selSourceLang.addEventListener('change', async () => {
  const sourceLang = selSourceLang.value;
  const curModel = selModel.value;
  const nextModel = autoSelectModelForSourceLang(curModel, sourceLang);
  const patch = nextModel !== curModel ? { sourceLang, modelId: nextModel } : { sourceLang };
  await patchConfig(patch);
  if (nextModel !== curModel) {
    setStatusText(t('autoModel'));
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
chkScaleFullscreen.addEventListener('change', () => patchConfig({ scaleFullscreen: chkScaleFullscreen.checked }));
rngFont.addEventListener('input', () => {
  const val = Number(rngFont.value);
  valFont.textContent = `${val}px`;
  patchConfig({ fontSize: val });
});
rngOpacity.addEventListener('input', () => {
  const pct = Number(rngOpacity.value);
  showTransparency(pct);
  patchConfig({ bgOpacity: (100 - pct) / 100 });
});

btnTestAsr.addEventListener('click', async () => {
  if (btnTestAsr.disabled) return;
  btnTestAsr.disabled = true;
  testSpinner.classList.remove('hidden');
  testBtnText.textContent = t('testing');
  testResultEl.classList.remove('hidden');
  testResultEl.textContent = t('testHint');
  try {
    const res = await sendBg('BG_TEST_ASR');
    if (!res?.ok) {
      testResultEl.textContent = t('testFailed', res?.error || t('unknown'));
    } else {
      const r = res.result;
      testResultEl.textContent = t('testResult', String(r.deviceUsed).toUpperCase(), r.asrMs, r.translateMs, r.cached ? ' · ' + t('cached') : '', r.original, r.translated);
      applyCacheStats(r.cacheStats);
    }
  } catch (err) {
    testResultEl.textContent = t('testFailed', err?.message || err);
  } finally {
    btnTestAsr.disabled = false;
    testSpinner.classList.add('hidden');
    testBtnText.textContent = t('test');
  }
});

btnClearCache.addEventListener('click', async () => {
  const res = await sendBg('BG_CLEAR_CACHE');
  if (res?.ok) {
    applyCacheStats(res.stats);
  } else {
    setStatusText(res?.error || t('clearFailed'));
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'popup') return;
  if (msg.type === 'POPUP_STATE') {
    applyState(msg.state);
  } else if (msg.type === 'POPUP_CAPTION' && msg.caption) {
    setStatusText(t('latest', msg.caption.original));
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
