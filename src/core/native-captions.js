function collectTexts(elements) {
  if (!elements) return '';
  const parts = [];
  for (const el of elements) {
    const t = String(el?.textContent || '').replace(/\s+/g, ' ').trim();
    if (t) parts.push(t);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function extractNativeCaptionText(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return { text: '', source: '' };
  }

  const ytSegments = doc.querySelectorAll('.ytp-caption-segment');
  if (ytSegments && ytSegments.length > 0) {
    const text = collectTexts(ytSegments);
    if (text) return { text, source: 'youtube' };
  }

  const biliSegments = doc.querySelectorAll(
    '.bpx-player-subtitle-panel-text, .bili-subtitle-x-subtitle-panel-text'
  );
  if (biliSegments && biliSegments.length > 0) {
    const text = collectTexts(biliSegments);
    if (text) return { text, source: 'bilibili' };
  }

  const videos = doc.querySelectorAll('video');
  if (videos && videos.length > 0) {
    for (const video of videos) {
      const tracks = video?.textTracks;
      if (!tracks) continue;
      for (const track of tracks) {
        if (track && track.label === 'CapTrans') continue;
        if (track && track.mode === 'showing' && track.activeCues && track.activeCues.length > 0) {
          const cues = [];
          for (const cue of track.activeCues) {
            const ct = String(cue?.text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            if (ct) cues.push(ct);
          }
          const text = cues.join(' ').trim();
          if (text) return { text, source: 'textTrack' };
        }
      }
    }
  }

  return { text: '', source: '' };
}

export function hasNativeCaptionSource(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return false;
  const extracted = extractNativeCaptionText(doc);
  if (extracted.text) return true;

  const ytWindow = doc.querySelector?.('.ytp-caption-window-container .caption-window');
  if (ytWindow) return true;

  const biliWrap = doc.querySelector?.('.bpx-player-subtitle-wrap');
  if (biliWrap && String(biliWrap.textContent || '').trim()) return true;

  const videos = doc.querySelectorAll('video');
  if (videos && videos.length > 0) {
    for (const video of videos) {
      const tracks = video?.textTracks;
      if (!tracks) continue;
      for (const track of tracks) {
        if (track && track.label === 'CapTrans') continue;
        if (track && track.mode === 'showing') return true;
      }
    }
  }
  return false;
}

export class NativeCaptionTracker {
  constructor() {
    this.lastText = '';
  }

  reset() {
    this.lastText = '';
  }

  accept(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean === this.lastText) return null;
    this.lastText = clean;
    return clean;
  }
}
