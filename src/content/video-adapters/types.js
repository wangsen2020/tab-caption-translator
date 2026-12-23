import { isVideoAllowedInFullscreen } from '../../core/overlay-layout.js';

export const CAPTRANS_TRACK_LABEL = 'CapTrans';
export const MIN_ACTIVE_VIDEO_WIDTH = 120;
export const MIN_ACTIVE_VIDEO_HEIGHT = 80;
export const MIN_VISIBLE_RATIO = 0.15;

// Never let feed autoplay take over an explicit selection. A new player node
// may inherit it only when the same media moved (e.g. into a dialog).
export function resolveSelectedVideo(root, selected, id, identify, fullscreen) {
  const allowed = video => video && root.contains(video) && isVideoAllowedInFullscreen(video, fullscreen);
  if (allowed(selected)) {
    const current = identify(selected);
    if (!id || current === id) return selected;
  }
  if (!id) return null;
  for (const video of root.querySelectorAll('video')) {
    if (allowed(video) && identify(video) === id) return video;
  }
  return null;
}

// A media dialog may leave a second copy of the same player in the feed.
export function videoScope(root) {
  const dialogs = root.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]');
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const dialog = dialogs[i];
    if (!dialog.closest('[inert], [aria-hidden="true"]') && dialog.getClientRects().length &&
        dialog.querySelector('video')) return dialog;
  }
  return root;
}

// Prefer the nearest player-sized box. Skip layout-only wrappers and avoid
// mounting inside an ancestor that clips part of the video.
export function findVideoContainer(video) {
  const rect = video?.getBoundingClientRect?.();
  if (!rect?.width || !rect.height) return null;
  const tolerance = 4; // player borders and fractional overscan
  let fallback = null;
  for (let el = video.parentElement; el && el !== video.ownerDocument?.body; el = el.parentElement) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const style = globalThis.getComputedStyle?.(el);
    if (style?.display === 'contents' || style?.visibility === 'hidden') continue;
    const fitsX = box.left <= rect.left + tolerance && box.right >= rect.right - tolerance;
    const fitsY = box.top <= rect.top + tolerance && box.bottom >= rect.bottom - tolerance;
    if (fitsX && fitsY) return el;
    if ((!fitsX && (style?.overflowX ?? style?.overflow) !== 'visible') ||
        (!fitsY && (style?.overflowY ?? style?.overflow) !== 'visible')) continue;
    fallback ??= el;
  }
  return fallback;
}

/**
 * @typedef {Object} NativeTrackResult
 * @property {boolean} available
 * @property {TextTrack | null} track
 * @property {string} text
 * @property {string} source
 */

/**
 * @typedef {Object} ActiveVideoOptions
 * @property {boolean} [manualTrigger]
 * @property {HTMLVideoElement | null} [preferredVideo]
 * @property {Map<HTMLVideoElement, number> | null} [visibleRatios]
 * @property {number} [viewportWidth]
 * @property {number} [viewportHeight]
 * @property {Element | null} [fullscreenElement]
 */

/**
 * @typedef {Object} BottomOffsetContext
 * @property {boolean} [isFullscreen]
 * @property {DOMRect | { width: number, height: number } | null} [containerRect]
 */

/**
 * @typedef {Object} VideoPlatformAdapter
 * @property {string} id
 * @property {(loc?: Location | { hostname?: string }) => boolean} match
 * @property {(root?: Document | Element, options?: ActiveVideoOptions) => HTMLVideoElement | null} findActiveVideo
 * @property {(video: HTMLVideoElement) => HTMLElement | null} getContainer
 * @property {(video: HTMLVideoElement, ctx?: BottomOffsetContext) => number} getBottomOffset
 * @property {(video: HTMLVideoElement) => NativeTrackResult} [getNativeTrack]
 */

/**
 * Compute visible intersection area (px^2) of a DOMRect-like box with the viewport.
 */
export function computeVisibleArea(rect, viewportWidth = 1280, viewportHeight = 720) {
  if (!rect) return 0;
  const left = Number(rect.left);
  const top = Number(rect.top);
  const right = Number(rect.right);
  const bottom = Number(rect.bottom);
  const vw = Number(viewportWidth);
  const vh = Number(viewportHeight);
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom) ||
    !Number.isFinite(vw) ||
    !Number.isFinite(vh)
  ) {
    return 0;
  }
  const ix = Math.max(0, Math.min(right, vw) - Math.max(left, 0));
  const iy = Math.max(0, Math.min(bottom, vh) - Math.max(top, 0));
  return ix * iy;
}

/**
 * Compute visible ratio in [0, 1] of a DOMRect-like box inside the viewport.
 */
export function computeVisibleRatio(rect, viewportWidth = 1280, viewportHeight = 720) {
  if (!rect) return 0;
  const w = Number(rect.width);
  const h = Number(rect.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0;
  const totalArea = w * h;
  const visibleArea = computeVisibleArea(rect, viewportWidth, viewportHeight);
  return Math.max(0, Math.min(1, visibleArea / totalArea));
}

/**
 * Check whether a <video> element is connected and visually displayed.
 */
export function isVideoElementVisible(video) {
  if (!video || video.isConnected === false) return false;
  if (typeof globalThis.getComputedStyle === 'function') {
    try {
      const cs = globalThis.getComputedStyle(video);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
        return false;
      }
    } catch {
      // Ignore style read errors on detached/mock nodes
    }
  }
  return true;
}

function isAudibleVideo(video) {
  return !video.muted && (video.volume === undefined || video.volume > 0);
}

/**
 * Select the single active video to attach subtitles to, preventing feed cross-talk.
 *
 * Priority:
 *   1. Playing (!paused && !ended) & audible (!muted && volume > 0) & in viewport -> largest visible area.
 *   2. If none audible and manualTrigger is true -> playing in viewport (prefer preferredVideo, else largest visible area).
 *   3. Otherwise null.
 *
 * @param {Iterable<HTMLVideoElement>} videos
 * @param {ActiveVideoOptions} [options]
 * @returns {HTMLVideoElement | null}
 */
export function selectActiveVideo(videos, options = {}) {
  const {
    manualTrigger = false,
    preferredVideo = null,
    visibleRatios = null,
    viewportWidth = 1280,
    viewportHeight = 720,
    fullscreenElement = null
  } = options;

  const list = videos ? Array.from(videos) : [];
  const playingCandidates = [];

  for (const video of list) {
    if (!video) continue;
    if (video.paused || video.ended) continue;
    if (!isVideoElementVisible(video)) continue;
    if (!isVideoAllowedInFullscreen(video, fullscreenElement)) continue;

    const rect = typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : null;
    if (!rect) continue;
    const width = Number(rect.width);
    const height = Number(rect.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) continue;
    if (width < MIN_ACTIVE_VIDEO_WIDTH || height < MIN_ACTIVE_VIDEO_HEIGHT) continue;

    const visibleArea = computeVisibleArea(rect, viewportWidth, viewportHeight);
    if (visibleArea <= 0) continue;
    const rectRatio = computeVisibleRatio(rect, viewportWidth, viewportHeight);
    const hasObservedRatio = Boolean(visibleRatios && typeof visibleRatios.has === 'function' && visibleRatios.has(video));
    const ratio = hasObservedRatio
      ? Math.min(Number(visibleRatios.get(video)), rectRatio)
      : rectRatio;

    if (!Number.isFinite(ratio) || ratio < MIN_VISIBLE_RATIO) continue;

    playingCandidates.push({
      video,
      audible: isAudibleVideo(video),
      visibleArea
    });
  }

  if (playingCandidates.length === 0) return null;

  const audibleCandidates = playingCandidates.filter((c) => c.audible);
  if (audibleCandidates.length > 0) {
    audibleCandidates.sort((a, b) => {
      if (b.visibleArea !== a.visibleArea) return b.visibleArea - a.visibleArea;
      if (a.video === preferredVideo) return -1;
      if (b.video === preferredVideo) return 1;
      return 0;
    });
    return audibleCandidates[0].video;
  }

  if (!manualTrigger) return null;

  if (preferredVideo && playingCandidates.some((c) => c.video === preferredVideo)) {
    return preferredVideo;
  }

  playingCandidates.sort((a, b) => b.visibleArea - a.visibleArea);
  return playingCandidates[0].video;
}

function stripCueMarkup(raw) {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isCapTransTrack(track) {
  return Boolean(track && track.label === CAPTRANS_TRACK_LABEL);
}

/**
 * Inspect a target <video>'s native textTracks (and optional platform CC DOM selectors).
 * Skips CapTrans's own injected fallback TextTrack to prevent self-feedback loops.
 *
 * @param {HTMLVideoElement | null} video
 * @param {string[]} [domSelectors]
 * @param {string} [sourceName]
 * @returns {NativeTrackResult}
 */
export function extractVideoNativeTrack(video, domSelectors = [], sourceName = 'native') {
  if (!video) {
    return { available: false, track: null, text: '', source: '' };
  }

  const tracks = video.textTracks;
  let candidateTrack = null;

  if (tracks) {
    for (const track of tracks) {
      if (!track || isCapTransTrack(track)) continue;
      const isCaptionKind = !track.kind || track.kind === 'subtitles' || track.kind === 'captions';
      if (!isCaptionKind) continue;

      const hasActiveCues = Boolean(track.activeCues && track.activeCues.length > 0);
      if (track.mode === 'showing' || (track.mode === 'hidden' && hasActiveCues)) {
        if (!candidateTrack) candidateTrack = track;
        if (hasActiveCues) {
          const cues = [];
          for (const cue of track.activeCues) {
            const ct = stripCueMarkup(cue?.text);
            if (ct) cues.push(ct);
          }
          const text = cues.join(' ').trim();
          if (text) {
            return { available: true, track, text, source: sourceName };
          }
        }
      }
    }
  }

  if (domSelectors && domSelectors.length > 0) {
    const scope =
      (typeof video.closest === 'function'
        ? video.closest('[data-testid="videoPlayer"], .video-js, .media-player, [data-test-id="video-player"]')
        : null) || video.parentElement;

    if (scope && typeof scope.querySelectorAll === 'function') {
      for (const selector of domSelectors) {
        const nodes = scope.querySelectorAll(selector);
        if (!nodes || nodes.length === 0) continue;
        const parts = [];
        for (const el of nodes) {
          const t = String(el?.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) parts.push(t);
        }
        const text = parts.join(' ').replace(/\s+/g, ' ').trim();
        if (text) {
          return { available: true, track: candidateTrack, text, source: sourceName };
        }
      }
    }
  }

  if (candidateTrack) {
    return { available: true, track: candidateTrack, text: '', source: sourceName };
  }

  return { available: false, track: null, text: '', source: '' };
}
