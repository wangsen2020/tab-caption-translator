/** Only stable media identifiers, never a blob URL, signed query or feed position. */
export function mediaIdentity(video, platform, path = globalThis.location?.pathname || '') {
  if (!video || video.srcObject || video.duration === Infinity) return '';
  const sources = [video.poster, video.currentSrc];
  for (let el = video.parentElement, depth = 0; el && depth < 3; el = el.parentElement, depth++) {
    if (el.querySelectorAll?.('video').length > 1) break;
    const img = el.querySelector?.('img[src*="twimg.com/"], img[src*="licdn.com/playlist/vid"]');
    if (img) sources.push(img.currentSrc || img.src);
  }
  for (const src of sources) {
    if (!src) continue;
    if (platform === 'x') {
      const match = src.match(/^https:\/\/(?:pbs|video)\.twimg\.com\/(?:amplify_video|ext_tw_video|tweet_video)(?:_thumb)?\/([\w-]+)(?:\/|\.)/);
      if (match) return 'x:media:' + match[1];
    }
    if (platform === 'linkedin') {
      const match = src.match(/^https:\/\/[\w.-]+\.licdn\.com\/playlist\/vid\/v\d+\/([\w-]+)\//);
      if (match) return 'linkedin:media:' + match[1];
    }
  }
  if (platform === 'x') {
    const article = video.closest?.('article');
    const post = article?.querySelector('time')?.closest('a')?.pathname?.match(/\/status\/(\d+)/);
    if (post && article.querySelectorAll('video').length === 1) return 'x:post:' + post[1];
    const modal = path.match(/\/status\/(\d+)\/video\/(\d+)/);
    if (modal && video.closest?.('[role="dialog"]')?.querySelector('video') === video) {
      return 'x:post:' + modal[1] + ':' + modal[2];
    }
  }
  if (platform === 'linkedin') {
    const urn = path.match(/^\/feed\/update\/(urn:li:(?:ugcPost|activity|share):\d+)/);
    if (urn && video.ownerDocument?.querySelectorAll('video').length === 1) return urn[1];
  }
  return '';
}

export function timelineKey(id, cfg) {
  if (!id) return '';
  const provider = cfg.displayMode === 'original' ? 'none' : cfg.translatorProvider;
  return JSON.stringify([id, cfg.sourceLang, cfg.targetLang, cfg.modelId, cfg.sentenceMode,
    cfg.preferNativeCaptions, provider, provider === 'ollama' ? cfg.ollamaModel : null]);
}

export const MAX_CUE_SECONDS = 30;
export const WINDOW_SECONDS = 20;

export function cueAt(cues, time) {
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  const cue = cues[lo - 1];
  return cue && time < cue.end ? cue : null;
}

// Keep only the current playback window in memory. Seeks invalidate pending reads.
export class TimelineReader {
  constructor(load, onReady) {
    this.load = load;
    this.onReady = onReady;
    this.reset('');
  }

  reset(key) {
    this.key = key;
    this.pending = null;
    this.cues = [];
    this.until = -1;
  }

  refresh(time) {
    if (!this.key || !Number.isFinite(time) || time < 0 || this.pending || time < this.until - 3) return;
    const request = { key: this.key, time };
    this.pending = request;
    this.load(request).catch(() => null).then(result => {
      if (request !== this.pending) return;
      this.pending = null;
      this.cues = result?.cues || [];
      this.until = result?.until ?? time + 6;
      this.onReady();
    });
  }
}
