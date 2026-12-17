export const DEFAULT_BOX_HEIGHT = 116;
export const MIN_BOX_HEIGHT = 60;
export const MAX_BOX_HEIGHT_RATIO = 0.75;
export const MIN_VIDEO_WIDTH = 180;
export const MIN_VIDEO_HEIGHT = 120;
export const BADGE_SIZE = 30;
export const BADGE_INSET = 10;

/**
 * Clamp overlay box height within [MIN_BOX_HEIGHT, viewportHeight * MAX_BOX_HEIGHT_RATIO].
 */
export function clampOverlayHeight(height, viewportHeight = 900) {
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const maxHeight = Math.max(MIN_BOX_HEIGHT, Math.round(vh * MAX_BOX_HEIGHT_RATIO));
  if (!Number.isFinite(height)) {
    return Math.min(DEFAULT_BOX_HEIGHT, maxHeight);
  }
  return Math.max(MIN_BOX_HEIGHT, Math.min(maxHeight, Math.round(height)));
}

/**
 * Clamp overlay box coordinates so the entire box stays within the visible viewport.
 */
export function clampOverlayPosition({
  left,
  top,
  width,
  height,
  viewportWidth = 1280,
  viewportHeight = 720,
  margin = 8
}) {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1280;
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 720;
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? Math.round(margin) : 8;
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;

  const maxLeft = Math.max(safeMargin, Math.round(vw - safeW - safeMargin));
  const maxTop = Math.max(safeMargin, Math.round(vh - safeH - safeMargin));

  const rawLeft = Number.isFinite(left) ? Math.round(left) : safeMargin;
  const rawTop = Number.isFinite(top) ? Math.round(top) : safeMargin;

  return {
    left: Math.max(safeMargin, Math.min(maxLeft, rawLeft)),
    top: Math.max(safeMargin, Math.min(maxTop, rawTop))
  };
}

/**
 * Check whether pointer coordinates (x, y) fall inside a DOMRect-like box.
 */
export function isPointInRect(x, y, rect) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !rect) return false;
  const { left, right, top, bottom } = rect;
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(right) ||
    !Number.isFinite(top) ||
    !Number.isFinite(bottom)
  ) {
    return false;
  }
  return x >= left && x <= right && y >= top && y <= bottom;
}

/**
 * Return whether a <video> is allowed to render a trigger badge under the current fullscreen state.
 */
export function isVideoAllowedInFullscreen(video, fullscreenElement) {
  if (!fullscreenElement) return true;
  if (!video) return false;
  return (
    video === fullscreenElement ||
    (typeof fullscreenElement.contains === 'function' && fullscreenElement.contains(video))
  );
}

/**
 * Compute updated top and height when resizing the subtitle box vertically only.
 * Width is intentionally excluded and stays fixed.
 */
export function computeVerticalResize({ edge, origTop, origHeight, deltaY, viewportHeight = 900 }) {
  const safeTop = Number.isFinite(origTop) ? origTop : 8;
  const safeOrigHeight = Number.isFinite(origHeight) ? origHeight : DEFAULT_BOX_HEIGHT;
  const safeDeltaY = Number.isFinite(deltaY) ? deltaY : 0;

  if (edge === 'top') {
    const bottom = safeTop + safeOrigHeight;
    const desiredHeight = clampOverlayHeight(safeOrigHeight - safeDeltaY, viewportHeight);
    const nextTop = Math.max(8, Math.round(bottom - desiredHeight));
    const clampedHeight = Math.max(MIN_BOX_HEIGHT, Math.round(bottom - nextTop));
    return {
      top: nextTop,
      height: clampOverlayHeight(clampedHeight, viewportHeight)
    };
  }

  return {
    top: Math.round(safeTop),
    height: clampOverlayHeight(safeOrigHeight + safeDeltaY, viewportHeight)
  };
}

/**
 * Check if a <video> bounding rect is large enough and intersects the viewport.
 */
export function isEligibleVideoRect(rect, viewportWidth = 1280, viewportHeight = 720) {
  if (!rect) return false;
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width < MIN_VIDEO_WIDTH || height < MIN_VIDEO_HEIGHT) return false;
  return (
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < viewportWidth &&
    rect.top < viewportHeight
  );
}

/**
 * Compute viewport-clamped coordinates for the 30x30 top-right trigger icon on a video.
 */
export function computeVideoBadgeRect(rect, viewportWidth = 1280, viewportHeight = 720) {
  const top = Math.max(
    8,
    Math.min(viewportHeight - BADGE_SIZE - 8, Math.round(rect.top + BADGE_INSET))
  );
  const left = Math.max(
    8,
    Math.min(viewportWidth - BADGE_SIZE - 8, Math.round(rect.right - BADGE_SIZE - BADGE_INSET))
  );
  return { left, top };
}

/**
 * Detect Chrome activeTab invocation errors returned by tabCapture.getMediaStreamId.
 */
export function isActiveTabError(errOrMsg) {
  const msg = typeof errOrMsg === 'string' ? errOrMsg : errOrMsg?.message || String(errOrMsg || '');
  return /has not been invoked|activeTab|permission/i.test(msg);
}

/**
 * Evaluate whether any <video> on the page is actively playing audible media.
 */
export function computePagePlaybackState(videos) {
  const list = videos ? Array.from(videos) : [];
  if (list.length === 0) {
    return { hasVideos: false, anyAudiblePlaying: false };
  }
  const anyAudiblePlaying = list.some((v) => {
    if (!v) return false;
    const playing = !v.paused && !v.ended;
    const audible = !v.muted && (v.volume === undefined || v.volume > 0);
    const ready = v.readyState === undefined || v.readyState >= 2;
    return playing && audible && ready;
  });
  return { hasVideos: true, anyAudiblePlaying };
}
