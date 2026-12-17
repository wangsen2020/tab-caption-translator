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

export const VALID_MODELS = new Set(MODEL_CATALOG.map((m) => m.id));
export const VALID_DEVICES = new Set(['webgpu', 'wasm']);
export const VALID_PROVIDERS = new Set(['auto', 'google', 'edge', 'ollama']);
export const VALID_DISPLAY_MODES = new Set(['bilingual', 'translated', 'original']);

export const DEFAULT_CONFIG = Object.freeze({
  modelId: 'onnx-community/moonshine-tiny-ONNX',
  devicePreference: 'webgpu',
  whisperLanguage: 'english',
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

export function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object') return cfg;

  if (VALID_MODELS.has(raw.modelId)) cfg.modelId = raw.modelId;
  if (VALID_DEVICES.has(raw.devicePreference)) cfg.devicePreference = raw.devicePreference;
  if (typeof raw.whisperLanguage === 'string' && raw.whisperLanguage.trim()) {
    cfg.whisperLanguage = raw.whisperLanguage.trim();
  }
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
  cfg.locked = Boolean(raw.locked);
  cfg.maxLines = Math.round(clampNum(raw.maxLines, 2, 12, DEFAULT_CONFIG.maxLines));
  cfg.vadThreshold = Number(clampNum(raw.vadThreshold, 0.003, 0.08, DEFAULT_CONFIG.vadThreshold).toFixed(4));
  cfg.silenceMs = Math.round(clampNum(raw.silenceMs, 250, 2000, DEFAULT_CONFIG.silenceMs));
  cfg.maxSegmentMs = Math.round(clampNum(raw.maxSegmentMs, 2500, 15000, DEFAULT_CONFIG.maxSegmentMs));

  return cfg;
}
