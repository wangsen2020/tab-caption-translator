import { extractVideoNativeTrack, findVideoContainer, selectActiveVideo } from './types.js';

const LINKEDIN_HOST_RE = /^(?:[a-z0-9-]+\.)?linkedin\.com$/i;
const LINKEDIN_CC_SELECTORS = ['.vjs-text-track-display', '.vjs-text-track-cue'];

/** @type {import('./types.js').VideoPlatformAdapter} */
export const linkedinVideoAdapter = {
  id: 'linkedin',

  match(loc = globalThis.location) {
    return LINKEDIN_HOST_RE.test(loc?.hostname || '');
  },

  findActiveVideo(root = document, options = {}) {
    const videos = root?.querySelectorAll?.('video') || [];
    return selectActiveVideo(videos, options);
  },

  getContainer: findVideoContainer,

  getBottomOffset(_video, { isFullscreen = false, controlsVisible = true, containerRect = null } = {}) {
    // LinkedIn can keep its controls visible after fullscreen exit without a pointer event.
    if (!controlsVisible) return isFullscreen ? 52 : 46;
    if (isFullscreen) return 88;
    const h = Number(containerRect?.height);
    if (Number.isFinite(h) && h > 0 && h < 260) {
      return Math.max(36, Math.round(h * 0.18));
    }
    return 58;
  },

  getNativeTrack(video) {
    return extractVideoNativeTrack(video, LINKEDIN_CC_SELECTORS, 'linkedin-native');
  }
};
