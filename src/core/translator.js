import { t } from './i18n.js';
import { resolveSourceLangSpec } from './config.js';

export function mapGoogleTargetLang(targetLang) {
  const lower = String(targetLang || 'zh-Hans').toLowerCase();
  if (lower === 'zh-hans' || lower === 'zh-cn' || lower === 'zh') return 'zh-CN';
  if (lower === 'zh-hant' || lower === 'zh-tw') return 'zh-TW';
  return targetLang || 'zh-CN';
}

export function languageDisplayName(targetLang) {
  const lower = String(targetLang || 'zh-Hans').toLowerCase();
  if (lower === 'zh-hans' || lower === 'zh-cn' || lower === 'zh') return 'Simplified Chinese';
  if (lower === 'zh-hant' || lower === 'zh-tw') return 'Traditional Chinese';
  if (lower.startsWith('ja')) return 'Japanese';
  if (lower.startsWith('ko')) return 'Korean';
  if (lower.startsWith('es')) return 'Spanish';
  if (lower.startsWith('en')) return 'English';
  return targetLang || 'Simplified Chinese';
}

export function stripThinkTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

export function stripPartialThinkTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .trim();
}

export function resolveOllamaChatUrl(baseUrl) {
  const clean = String(baseUrl || 'http://127.0.0.1:11434')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1\/chat\/completions$/i, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v1$/i, '')
    .replace(/\/api\/chat$/i, '');
  return `${clean}/api/chat`;
}

export class MemoryCacheStore {
  constructor(maxSize = 2000) {
    this.maxSize = maxSize;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.map.has(key)) {
      this.misses++;
      return undefined;
    }
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    this.hits++;
    return val;
  }

  set(key, val) {
    if (!key || !val || !val.text) return;
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, val);
  }

  clear() {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
  }

  getStats() {
    return {
      size: this.map.size,
      hits: this.hits,
      misses: this.misses,
      maxSize: this.maxSize
    };
  }
}

export class ChromeStorageCacheStore extends MemoryCacheStore {
  constructor(options = {}) {
    super(options.maxSize || 2000);
    this.storageKey = options.storageKey || 'tct_translation_cache_v1';
    this.storageArea = options.storageArea || null;
    this.flushDelayMs = options.flushDelayMs !== undefined ? options.flushDelayMs : 800;
    this.dirty = false;
    this.flushTimer = null;
  }

  async load() {
    if (!this.storageArea) return 0;
    try {
      const obj = await this.storageArea.get(this.storageKey);
      const entries = obj && Array.isArray(obj[this.storageKey]) ? obj[this.storageKey] : [];
      this.map.clear();
      const start = Math.max(0, entries.length - this.maxSize);
      for (let i = start; i < entries.length; i++) {
        const pair = entries[i];
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [k, v] = pair;
        if (typeof k === 'string' && v && typeof v.text === 'string' && v.text) {
          this.map.set(k, v);
        }
      }
      return this.map.size;
    } catch {
      return 0;
    }
  }

  set(key, val) {
    super.set(key, val);
    this.dirty = true;
    this._scheduleFlush();
  }

  _scheduleFlush() {
    if (!this.storageArea || this.flushTimer) return;
    if (this.flushDelayMs <= 0) {
      this.flushNow();
      return;
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, this.flushDelayMs);
  }

  async flushNow() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.storageArea || !this.dirty) return false;
    try {
      await this.storageArea.set({ [this.storageKey]: Array.from(this.map.entries()) });
      this.dirty = false;
      return true;
    } catch {
      return false;
    }
  }

  async clear() {
    super.clear();
    this.dirty = true;
    await this.flushNow();
  }
}

export class EdgeTranslator {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.nowFn = options.nowFn || Date.now;
    this.token = '';
    this.tokenExpiresAt = 0;
  }

  async getToken() {
    const now = this.nowFn();
    if (this.token && now < this.tokenExpiresAt) return this.token;
    const res = await this.fetchImpl('https://edge.microsoft.com/translate/auth', { method: 'GET' });
    if (!res.ok) throw new Error(`Edge HTTP ${res.status}`);
    const jwt = (await res.text()).trim();
    if (!jwt) throw new Error(t('providerAuth', 'Edge'));
    this.token = jwt;
    this.tokenExpiresAt = now + 8 * 60 * 1000;
    return jwt;
  }

  async translate(text, targetLang, sourceLang = 'auto') {
    const jwt = await this.getToken();
    const to = encodeURIComponent(targetLang || 'zh-Hans');
    const from = encodeURIComponent(resolveSourceLangSpec(sourceLang).edgeFrom || '');
    const url = `https://api-edge.cognitive.microsofttranslator.com/translate?from=${from}&to=${to}&api-version=3.0&includeSentenceLength=true`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`
      },
      body: JSON.stringify([{ Text: text }])
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        this.token = '';
        this.tokenExpiresAt = 0;
      }
      throw new Error(`Edge HTTP ${res.status}`);
    }
    const data = await res.json();
    const out = data?.[0]?.translations?.[0]?.text;
    if (!out) throw new Error(t('providerError', 'Edge'));
    return out.trim();
  }
}

export class GoogleTranslator {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  async translate(text, targetLang, sourceLang = 'auto') {
    const sl = encodeURIComponent(resolveSourceLangSpec(sourceLang).googleSl || 'auto');
    const tl = encodeURIComponent(mapGoogleTargetLang(targetLang));
    const q = encodeURIComponent(text);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${q}`;
    const res = await this.fetchImpl(url, { method: 'GET' });
    if (!res.ok) throw new Error(`Google HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error(t('providerError', 'Google'));
    const combined = data[0].map((seg) => (Array.isArray(seg) ? seg[0] : '')).join('').trim();
    if (!combined) throw new Error(t('providerError', 'Google'));
    return combined;
  }
}

export class OllamaTranslator {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
  }

  async translate(text, targetLang, cfg = {}, options = {}) {
    const endpoint = resolveOllamaChatUrl(cfg.ollamaBaseUrl || 'http://127.0.0.1:11434');
    const model = cfg.ollamaModel || 'qwen3:8b-local';
    const langLabel = languageDisplayName(targetLang);
    const useStream = typeof options?.onPartial === 'function';

    const fetchInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: useStream,
        think: false,
        keep_alive: '30m',
        options: { temperature: 0.1, num_predict: 256 },
        messages: [
          {
            role: 'system',
            content: `You are a concise real-time subtitle translator. Translate the speech into natural ${langLabel}. Output ONLY the translation without quotes.`
          },
          { role: 'user', content: text }
        ]
      })
    };
    if (options?.signal) {
      fetchInit.signal = options.signal;
    }

    const res = await this.fetchImpl(endpoint, fetchInit);
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);

    if (useStream && res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let raw = '';
      let lastEmitted = '';

      const processLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          return;
        }
        const delta = parsed?.message?.content;
        if (typeof delta === 'string' && delta) {
          raw += delta;
          const cleaned = stripPartialThinkTags(raw);
          if (cleaned && cleaned !== lastEmitted) {
            lastEmitted = cleaned;
            options.onPartial(cleaned);
          }
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            processLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer);
        }
      } catch (err) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw err;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }

      const cleaned = stripThinkTags(raw);
      if (!cleaned) throw new Error(t('providerError', 'Ollama'));
      return cleaned;
    }

    const data = await res.json();
    const cleaned = stripThinkTags(data?.message?.content);
    if (!cleaned) throw new Error(t('providerError', 'Ollama'));
    return cleaned;
  }
}

export class TranslationService {
  constructor(options = {}) {
    this.nowFn = options.nowFn || Date.now;
    this.google = new GoogleTranslator(options);
    this.edge = new EdgeTranslator(options);
    this.ollama = new OllamaTranslator(options);
    this.cache = options.cacheStore || new MemoryCacheStore(options.maxCacheSize || 2000);
    this.cooldownMs = options.cooldownMs !== undefined ? options.cooldownMs : 5 * 60 * 1000;
    this.cooldowns = new Map();
  }

  buildKey(text, cfg = {}) {
    const provider = cfg.translatorProvider || 'auto';
    const sourceLang = cfg.sourceLang || 'auto';
    const targetLang = cfg.targetLang || 'zh-Hans';
    const extra = provider === 'ollama' ? `${cfg.ollamaBaseUrl || ''}|${cfg.ollamaModel || ''}` : '';
    const norm = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return `${provider}::${sourceLang}::${targetLang}::${extra}::${norm}`;
  }

  isCoolingDown(name) {
    const until = this.cooldowns.get(name);
    if (!until) return false;
    if (this.nowFn() >= until) {
      this.cooldowns.delete(name);
      return false;
    }
    return true;
  }

  async translate(text, cfg = {}, options = {}) {
    const clean = String(text || '').trim();
    if (!clean) return { text: '', providerUsed: 'none', cached: false };

    // Avoid paraphrasing text already in the explicitly selected language.
    if (cfg.sourceLang && cfg.sourceLang === (cfg.targetLang || 'zh-Hans').split('-')[0]) {
      return { text: clean, providerUsed: 'none', cached: false };
    }
    const key = this.buildKey(clean, cfg);
    const hit = this.cache.get(key);
    if (hit) {
      return { text: hit.text, providerUsed: hit.providerUsed, cached: true };
    }

    const provider = cfg.translatorProvider || 'auto';
    const sourceLang = cfg.sourceLang || 'auto';
    const targetLang = cfg.targetLang || 'zh-Hans';
    let translated = '';
    let providerUsed = provider;

    if (provider === 'google') {
      translated = await this.google.translate(clean, targetLang, sourceLang);
    } else if (provider === 'edge') {
      translated = await this.edge.translate(clean, targetLang, sourceLang);
    } else if (provider === 'ollama') {
      translated = await this.ollama.translate(clean, targetLang, cfg, options);
    } else {
      const candidates = [
        { name: 'google', impl: this.google },
        { name: 'edge', impl: this.edge }
      ];
      const available = candidates.filter((c) => !this.isCoolingDown(c.name));
      const list = available.length > 0 ? available : candidates;
      const errors = [];
      for (const candidate of list) {
        try {
          translated = await candidate.impl.translate(clean, targetLang, sourceLang);
          providerUsed = candidate.name;
          this.cooldowns.delete(candidate.name);
          break;
        } catch (err) {
          if (this.cooldownMs > 0) {
            this.cooldowns.set(candidate.name, this.nowFn() + this.cooldownMs);
          }
          errors.push(`${candidate.name}: ${err.message}`);
        }
      }
      if (!translated) {
        throw new Error(errors.join(' · '));
      }
    }

    this.cache.set(key, { text: translated, providerUsed, updatedAt: this.nowFn() });
    return { text: translated, providerUsed, cached: false };
  }

  getCacheStats() {
    return this.cache.getStats();
  }

  async clearCache() {
    await this.cache.clear();
    return this.getCacheStats();
  }
}
