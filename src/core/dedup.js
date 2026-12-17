const HALLUCINATION_RE =
  /^\s*(?:\[(?:blank_audio|music|applause|laughter|silence|noise|inaudible)\]|\((?:music|applause|laughter|silence|sighs?)\)|thanks?\s+for\s+watching\.?|thank\s+you\s+for\s+watching\.?|you)\s*$/i;

export function cleanTranscript(raw) {
  let text = String(raw || '')
    .replace(/\[[^\]]*(?:blank_audio|music|applause|silence|inaudible)[^\]]*\]/gi, ' ')
    .replace(/\([^\)]*(?:music|applause|silence|laughter)[^\)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';
  if (HALLUCINATION_RE.test(text)) return '';
  if (/^[\p{P}\p{S}\s]+$/u.test(text)) return '';
  if (text.length < 2) return '';
  return text;
}

export function normalizeFingerprint(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function isSimilarTranscript(fpA, fpB) {
  if (!fpA || !fpB) return false;
  if (fpA === fpB) return true;
  if ((fpA.startsWith(fpB) || fpB.startsWith(fpA)) && Math.min(fpA.length, fpB.length) >= 6) {
    return true;
  }
  const wordsA = fpA.split(' ').filter(Boolean);
  const wordsB = fpB.split(' ').filter(Boolean);
  const minWords = Math.min(wordsA.length, wordsB.length);
  if (minWords < 3) return false;
  const setA = new Set(wordsA);
  let overlap = 0;
  for (const w of wordsB) {
    if (setA.has(w)) overlap++;
  }
  return overlap / minWords >= 0.65;
}

export class TranscriptDeduplicator {
  constructor(options = {}) {
    this.windowSize = options.windowSize || 20;
    this.recent = []; // [{ text, fp }]
  }

  reset() {
    this.recent = [];
  }

  accept(rawText) {
    const clean = cleanTranscript(rawText);
    if (!clean) return null;
    const fp = normalizeFingerprint(clean);
    if (!fp) return null;

    for (let i = this.recent.length - 1; i >= 0; i--) {
      if (this.recent[i].fp === fp) {
        return null;
      }
    }

    for (let i = this.recent.length - 1; i >= 0; i--) {
      const prev = this.recent[i];
      if (isSimilarTranscript(prev.fp, fp)) {
        const isTail = i >= this.recent.length - 2;
        if (isTail && clean.length > prev.text.length) {
          const previousText = prev.text;
          prev.text = clean;
          prev.fp = fp;
          return { text: clean, isRevision: true, previousText };
        }
        return null;
      }
    }

    this.recent.push({ text: clean, fp });
    if (this.recent.length > this.windowSize) {
      this.recent.shift();
    }
    return { text: clean, isRevision: false, previousText: null };
  }
}
