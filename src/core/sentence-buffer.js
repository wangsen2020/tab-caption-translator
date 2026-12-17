const ABBREV_RE = /(?:^|[\s(\["'])(?:mr|mrs|ms|dr|prof|u\.s|u\.k|e\.g|i\.e|vs|etc|st|jr|sr)$/i;
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

function joinChunks(pending, incoming) {
  if (!pending) return incoming;
  if (!incoming) return pending;

  const pWords = pending.split(' ');
  const iWords = incoming.split(' ');
  const maxOverlap = Math.min(12, pWords.length, iWords.length);

  for (let k = maxOverlap; k >= 1; k--) {
    let match = true;
    for (let j = 0; j < k; j++) {
      const a = pWords[pWords.length - k + j].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      const b = iWords[j].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (!a || a !== b) {
        match = false;
        break;
      }
    }
    if (match) {
      const rest = iWords.slice(k).join(' ').trim();
      return rest ? `${pending} ${rest}`.trim() : pending;
    }
  }

  const lastChar = pending[pending.length - 1];
  const firstChar = incoming[0];
  if (CJK_CHAR_RE.test(lastChar) && CJK_CHAR_RE.test(firstChar)) {
    return `${pending}${incoming}`;
  }
  return `${pending} ${incoming}`;
}

function findNextSentenceEnd(text) {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (ch === '。' || ch === '？' || ch === '！') {
      let end = i + 1;
      while (end < len && (text[end] === '"' || text[end] === "'" || text[end] === '”' || text[end] === '’' || text[end] === '）' || text[end] === ')')) {
        end++;
      }
      return end;
    }
    if (ch === '.' || ch === '?' || ch === '!') {
      const prev = i > 0 ? text[i - 1] : '';
      const next = i + 1 < len ? text[i + 1] : '';
      // Skip decimals (e.g., 3.5) and ellipsis mid-token
      if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) {
        continue;
      }
      if (ch === '.' && next === '.') {
        while (i + 1 < len && text[i + 1] === '.') i++;
        continue;
      }
      // Require whitespace, closing quote/paren, or end-of-string after ASCII terminal punctuation
      let end = i + 1;
      while (end < len && (text[end] === '"' || text[end] === "'" || text[end] === ')' || text[end] === ']')) {
        end++;
      }
      const after = end < len ? text[end] : '';
      if (after && !/\s/.test(after)) {
        continue;
      }
      if (ch === '.') {
        const prefix = text.slice(0, i);
        if (ABBREV_RE.test(prefix)) {
          continue;
        }
      }
      return end;
    }
  }
  return -1;
}

export class SentenceBuffer {
  constructor(options = {}) {
    this.pauseFlushMs = options.pauseFlushMs !== undefined ? options.pauseFlushMs : 1500;
    this.maxChars = options.maxChars !== undefined ? options.maxChars : 130;
    this.reset();
  }

  reset() {
    this.pending = '';
    this.lastPushAt = 0;
  }

  push(chunk, now = Date.now()) {
    const clean = String(chunk || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];

    this.pending = joinChunks(this.pending, clean);
    this.lastPushAt = now;

    const emitted = [];
    while (this.pending) {
      const endIdx = findNextSentenceEnd(this.pending);
      if (endIdx > 0) {
        const sentence = this.pending.slice(0, endIdx).trim();
        this.pending = this.pending.slice(endIdx).trim();
        if (sentence) emitted.push(sentence);
      } else {
        break;
      }
    }

    while (this.pending.length >= this.maxChars) {
      const windowSlice = this.pending.slice(0, this.maxChars);
      let splitIdx = -1;
      for (const delim of [',', '，', ';', '；', '—']) {
        const idx = windowSlice.lastIndexOf(delim);
        if (idx >= 15 && idx + 1 > splitIdx) {
          splitIdx = idx + 1;
        }
      }
      if (splitIdx < 0) {
        const spaceIdx = windowSlice.lastIndexOf(' ');
        splitIdx = spaceIdx >= 15 ? spaceIdx : this.maxChars;
      }
      const part = this.pending.slice(0, splitIdx).trim();
      this.pending = this.pending.slice(splitIdx).trim();
      if (part) emitted.push(part);
      else break;
    }

    return emitted;
  }

  flushIfIdle(now = Date.now()) {
    if (!this.pending || !this.lastPushAt) return [];
    if (now - this.lastPushAt < this.pauseFlushMs) return [];
    return this.flushAll();
  }

  flushAll() {
    if (!this.pending) return [];
    const out = this.pending.trim();
    this.reset();
    return out ? [out] : [];
  }
}
