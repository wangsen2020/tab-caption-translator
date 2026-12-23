import { CAPTRANS_TRACK_LABEL } from './video-adapters/types.js';

function formatCueText(original, translated, displayMode) {
  const orig = String(original || '').trim();
  const trans = String(translated || '').trim();
  if (displayMode === 'original') return orig;
  if (displayMode === 'translated') return trans || orig;
  if (orig && trans && orig !== trans) return `${orig}\n${trans}`;
  return trans || orig;
}

function clearTrackCues(track) {
  if (!track || !track.cues || typeof track.removeCue !== 'function') return;
  const cues = Array.from(track.cues);
  for (const cue of cues) {
    try {
      track.removeCue(cue);
    } catch {
      // Ignore cue removal errors
    }
  }
}

export class TextTrackFallback {
  constructor() {
    /** @type {WeakMap<HTMLVideoElement, TextTrack>} */
    this._tracks = new WeakMap();
    /** @type {HTMLVideoElement | null} */
    this._video = null;
    /** @type {TextTrack | null} */
    this._track = null;
  }

  getOrCreateTrack(video, lang = 'zh-CN') {
    if (!video) return null;

    const cached = this._tracks.get(video);
    if (cached?.language === lang) return cached;

    if (video.textTracks) {
      for (const existing of video.textTracks) {
        if (existing && existing.label === CAPTRANS_TRACK_LABEL && existing.language === lang) {
          this._tracks.set(video, existing);
          return existing;
        }
      }
    }

    if (typeof video.addTextTrack !== 'function') return null;
    const track = video.addTextTrack('subtitles', CAPTRANS_TRACK_LABEL, lang);
    if (track) {
      this._tracks.set(video, track);
    }
    return track || null;
  }

  attach(video, lang = 'zh-CN') {
    if (!video) return null;
    if (this._video && (this._video !== video || this._track?.language !== lang)) {
      this.detach();
    }
    const track = this.getOrCreateTrack(video, lang);
    if (!track) return null;

    track.mode = 'showing';
    this._video = video;
    this._track = track;
    return track;
  }

  pushCaption({ original = '', translated = '', displayMode = 'bilingual', durationSec = 5 } = {}) {
    if (!this._video || !this._track) return false;
    const text = formatCueText(original, translated, displayMode);
    if (!text) return false;

    clearTrackCues(this._track);

    const start = Math.max(0, Number.isFinite(this._video.currentTime) ? this._video.currentTime : 0);
    const dur = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(durationSec) : 5;
    const end = start + dur;

    if (typeof globalThis.VTTCue !== 'function' || typeof this._track.addCue !== 'function') {
      return false;
    }

    try {
      const cue = new globalThis.VTTCue(start, end, text);
      this._track.addCue(cue);
      this._track.mode = 'showing';
      return true;
    } catch {
      return false;
    }
  }

  clear() {
    clearTrackCues(this._track);
  }

  detach() {
    if (this._track) {
      clearTrackCues(this._track);
      try {
        this._track.mode = 'hidden';
      } catch {
        // Ignore mode errors on mock tracks
      }
    }
    this._video = null;
    this._track = null;
  }

  isActive() {
    return Boolean(this._video && this._track);
  }

  getAttachedVideo() {
    return this._video;
  }
}
