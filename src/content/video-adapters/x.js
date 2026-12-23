import { extractVideoNativeTrack, findVideoContainer, selectActiveVideo } from './types.js';

const X_HOST_RE = /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i;
const X_CC_SELECTORS = ['[data-testid="videoPlayer"] [role="status"]', '.vjs-text-track-display'];

/** @type {import('./types.js').VideoPlatformAdapter} */
export const xVideoAdapter = {
  id: 'x',

  match(loc = globalThis.location) {
    return X_HOST_RE.test(loc?.hostname || '');
  },

  findActiveVideo(root = document, options = {}) {
    const videos = root?.querySelectorAll?.('video') || [];
    return selectActiveVideo(videos, options);
  },

  getContainer: findVideoContainer,

  getBottomOffset(_video, { isFullscreen = false, controlsVisible = true, containerRect = null } = {}) {
    if (!controlsVisible) {
      return isFullscreen ? 28 : 12;
    }
    if (isFullscreen) return 84;
    const h = Number(containerRect?.height);
    if (Number.isFinite(h) && h > 0 && h < 260) {
      return Math.max(32, Math.round(h * 0.16));
    }
    return 52;
  },

  getNativeTrack(video) {
    return extractVideoNativeTrack(video, X_CC_SELECTORS, 'x-native');
  }
};
