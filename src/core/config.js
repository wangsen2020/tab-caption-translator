export const MODEL_CATALOG = [
  {
    id: 'onnx-community/moonshine-tiny-ONNX',
    label: 'Moonshine Tiny (英文 · 约50MB · 极速推荐)',
    multilingual: false,
    dtypeWebgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    dtypeWasm: 'q8'
  },
  {
    id: 'onnx-community/moonshine-base-ONNX',
    label: 'Moonshine Base (英文 · 约120MB · 更高精度)',
    multilingual: false,
    dtypeWebgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    dtypeWasm: 'q8'
  },
  {
    id: 'onnx-community/whisper-tiny.en',
    label: 'Whisper Tiny EN (英文 · 约65MB)',
    multilingual: false,
    dtypeWebgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    dtypeWasm: 'q8'
  },
  {
    id: 'onnx-community/whisper-base',
    label: 'Whisper Base 多语言 (支持英/日/韩等 · 约150MB)',
    multilingual: true,
    dtypeWebgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    dtypeWasm: 'q8'
  }
];

export const SOURCE_LANG_OPTIONS = [
  { code: 'auto', label: '自动检测', whisperLang: 'auto', googleSl: 'auto', edgeFrom: '' },
  { code: 'en', label: '英语', whisperLang: 'english', googleSl: 'en', edgeFrom: 'en' },
  { code: 'ja', label: '日语', whisperLang: 'japanese', googleSl: 'ja', edgeFrom: 'ja' },
  { code: 'ko', label: '韩语', whisperLang: 'korean', googleSl: 'ko', edgeFrom: 'ko' },
  { code: 'es', label: '西班牙语', whisperLang: 'spanish', googleSl: 'es', edgeFrom: 'es' },
  { code: 'fr', label: '法语', whisperLang: 'french', googleSl: 'fr', edgeFrom: 'fr' },
  { code: 'de', label: '德语', whisperLang: 'german', googleSl: 'de', edgeFrom: 'de' }
];

export const VALID_MODELS = new Set(MODEL_CATALOG.map((m) => m.id));
export const VALID_DEVICES = new Set(['webgpu', 'wasm']);
export const VALID_PROVIDERS = new Set(['auto', 'google', 'edge', 'ollama']);
export const VALID_DISPLAY_MODES = new Set(['bilingual', 'translated', 'original']);
export const VALID_SOURCE_LANGS = new Set(SOURCE_LANG_OPTIONS.map((s) => s.code));
export const VALID_SENTENCE_MODES = new Set(['sentence', 'realtime']);

export const DEFAULT_CONFIG = Object.freeze({
  modelId: 'onnx-community/moonshine-tiny-ONNX',
  devicePreference: 'webgpu',
  sourceLang: 'auto',
  whisperLanguage: 'english',
  sentenceMode: 'sentence',
  preferNativeCaptions: true,
  autoFadeSec: 6,
  idleUnloadMs: 180000,
  translatorProvider: 'auto',
  targetLang: 'zh-Hans',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen3:8b-local',
  displayMode: 'bilingual',
  fontSize: 18,
  bgOpacity: 0.58,
  locked: false,
  maxLines: 6,
  vadThreshold: 0.012,
  silenceMs: 550,
  maxSegmentMs: 6500
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function getModelSpec(modelId) {
  return MODEL_CATALOG.find((m) => m.id === modelId) || MODEL_CATALOG[0];
}

export function resolveSourceLangSpec(code) {
  return SOURCE_LANG_OPTIONS.find((s) => s.code === code) || SOURCE_LANG_OPTIONS[0];
}

export function autoSelectModelForSourceLang(modelId, sourceLang) {
  if (sourceLang && sourceLang !== 'auto' && sourceLang !== 'en') {
    const spec = getModelSpec(modelId);
    if (!spec.multilingual) {
      return 'onnx-community/whisper-base';
    }
  }
  return modelId;
}

export function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return cfg;

  if (VALID_MODELS.has(raw.modelId)) cfg.modelId = raw.modelId;
  if (VALID_DEVICES.has(raw.devicePreference)) cfg.devicePreference = raw.devicePreference;
  if (typeof raw.whisperLanguage === 'string' && raw.whisperLanguage.trim()) {
    cfg.whisperLanguage = raw.whisperLanguage.trim();
  }
  if (VALID_SOURCE_LANGS.has(raw.sourceLang)) {
    cfg.sourceLang = raw.sourceLang;
    cfg.whisperLanguage = resolveSourceLangSpec(cfg.sourceLang).whisperLang;
  }
  if (VALID_SENTENCE_MODES.has(raw.sentenceMode)) cfg.sentenceMode = raw.sentenceMode;
  if (typeof raw.preferNativeCaptions === 'boolean') cfg.preferNativeCaptions = raw.preferNativeCaptions;
  if (VALID_PROVIDERS.has(raw.translatorProvider)) cfg.translatorProvider = raw.translatorProvider;
  if (typeof raw.targetLang === 'string' && raw.targetLang.trim()) cfg.targetLang = raw.targetLang.trim();
  if (typeof raw.ollamaBaseUrl === 'string' && raw.ollamaBaseUrl.trim()) {
    cfg.ollamaBaseUrl = raw.ollamaBaseUrl.trim().replace(/\/+$/, '');
  }
  if (typeof raw.ollamaModel === 'string' && raw.ollamaModel.trim()) {
    cfg.ollamaModel = raw.ollamaModel.trim();
  }
  if (VALID_DISPLAY_MODES.has(raw.displayMode)) cfg.displayMode = raw.displayMode;

  cfg.fontSize = Math.round(clampNum(raw.fontSize, 13, 36, DEFAULT_CONFIG.fontSize));
  cfg.bgOpacity = Number(clampNum(raw.bgOpacity, 0, 0.9, DEFAULT_CONFIG.bgOpacity).toFixed(2));
  cfg.autoFadeSec = Math.round(clampNum(raw.autoFadeSec, 0, 30, DEFAULT_CONFIG.autoFadeSec));
  cfg.idleUnloadMs = Math.round(clampNum(raw.idleUnloadMs, 0, 1800000, DEFAULT_CONFIG.idleUnloadMs));
  cfg.locked = Boolean(raw.locked);
  cfg.maxLines = Math.round(clampNum(raw.maxLines, 2, 12, DEFAULT_CONFIG.maxLines));
  cfg.vadThreshold = Number(clampNum(raw.vadThreshold, 0.003, 0.08, DEFAULT_CONFIG.vadThreshold).toFixed(4));
  cfg.silenceMs = Math.round(clampNum(raw.silenceMs, 250, 2000, DEFAULT_CONFIG.silenceMs));
  cfg.maxSegmentMs = Math.round(clampNum(raw.maxSegmentMs, 2500, 15000, DEFAULT_CONFIG.maxSegmentMs));

  return cfg;
}
