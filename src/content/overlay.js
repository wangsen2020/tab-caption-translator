import { setLocale, t, statusMessage } from '../core/i18n.js';
import {
  BADGE_SIZE,
  DEFAULT_BOX_HEIGHT,
  MIN_BOX_HEIGHT,
  clampOverlayHeight,
  clampOverlayPosition,
  computePagePlaybackState,
  computeVerticalResize,
  computeVideoBadgeRect,
  isEligibleVideoRect,
  isPointInRect,
  isVideoAllowedInFullscreen
} from '../core/overlay-layout.js';
import {
  NativeCaptionTracker,
  extractNativeCaptionText,
  hasNativeCaptionSource
} from '../core/native-captions.js';
import { TimelineReader, cueAt, mediaIdentity, timelineKey } from '../core/video-timeline.js';
import { resolveSelectedVideo, videoScope } from './video-adapters/types.js';
import { getPlatformAdapter } from './video-adapters/index.js';
import { InVideoOverlay } from './in-video-overlay.js';
import { TextTrackFallback } from './text-track-fallback.js';
import {
  ElementAudioCapturer,
  canCaptureVideoElement,
  encodeFloat32ToInt16Base64
} from './element-audio-capture.js';

(() => {
  if (globalThis.__TCT_OVERLAY_INSTALLED__) return;
  globalThis.__TCT_OVERLAY_INSTALLED__ = true;

  const POS_KEY = 'tct_overlay_pos_v1';
  const HEIGHT_KEY = 'tct_overlay_height_v1';
  const HOST_ID = 'tct-overlay-host';

  const existing = document.getElementById(HOST_ID);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    .tct-video-badges {
      position: fixed;
      inset: 0;
      pointer-events: none;
    }
    .tct-video-badge {
      position: fixed;
      width: ${BADGE_SIZE}px;
      height: ${BADGE_SIZE}px;
      padding: 0;
      margin: 0;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.28);
      background: rgba(15, 23, 42, 0.68);
      color: #f8fafc;
      pointer-events: none;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      backdrop-filter: blur(6px);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
      transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.14s ease, opacity 0.16s ease;
      opacity: 0;
    }
    .tct-video-badge:focus-visible,
    .tct-video-badge.is-visible {
      opacity: 0.86;
      pointer-events: auto;
    }
    .tct-video-badge.is-visible:hover:not(.is-active):not(.is-pending) {
      opacity: 1;
      background: rgba(15, 23, 42, 0.9);
      border-color: rgba(56, 189, 248, 0.85);
      transform: scale(1.05);
    }
    .tct-video-badge.is-active {
      background: rgba(16, 185, 129, 0.88);
      border-color: rgba(167, 243, 208, 0.95);
      color: #ffffff;
    }
    .tct-video-badge.is-pending {
      background: rgba(245, 158, 11, 0.88);
      border-color: rgba(253, 230, 138, 0.95);
      color: #ffffff;
    }
    .tct-video-badge.is-visible.is-active,
    .tct-video-badge.is-visible.is-pending {
      opacity: 1;
    }
    .tct-video-badge svg {
      width: 17px;
      height: 17px;
      display: block;
      pointer-events: none;
    }
    .tct-box {
      position: fixed;
      left: 50%;
      bottom: 64px;
      transform: translateX(-50%);
      width: min(760px, 88vw);
      height: ${DEFAULT_BOX_HEIGHT}px;
      min-height: ${MIN_BOX_HEIGHT}px;
      max-height: 75vh;
      padding: 10px 42px 10px 14px;
      border-radius: 12px;
      background: rgba(12, 18, 30, var(--tct-bg-opacity, 0.58));
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      font-family: 'Microsoft YaHei UI', 'Segoe UI', system-ui, sans-serif;
      color: #ffffff;
      pointer-events: auto;
      cursor: move;
      user-select: none;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      transition: opacity 0.35s ease, background-color 0.2s ease;
    }
    .tct-box.is-faded {
      opacity: 0;
    }
    .tct-box:hover {
      opacity: 1 !important;
    }
    .tct-box.is-locked {
      pointer-events: none;
      cursor: default;
      border-color: transparent;
      box-shadow: none;
    }
    .tct-box.is-hidden {
      display: none !important;
    }
    .tct-resize-top,
    .tct-resize-bottom {
      position: absolute;
      left: 12px;
      right: 12px;
      height: 7px;
      cursor: ns-resize;
      z-index: 4;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .tct-resize-top { top: 0; }
    .tct-resize-bottom { bottom: 0; }
    .tct-resize-top::after,
    .tct-resize-bottom::after {
      content: '';
      width: 44px;
      height: 2px;
      border-radius: 2px;
      background: rgba(148, 163, 184, 0.65);
      opacity: 0;
      transition: opacity 0.15s ease, background-color 0.15s ease;
    }
    .tct-resize-top:hover::after,
    .tct-resize-bottom:hover::after,
    .tct-resize-top.is-resizing::after,
    .tct-resize-bottom.is-resizing::after {
      opacity: 1;
      background: rgba(56, 189, 248, 0.9);
    }
    .tct-box.is-locked .tct-resize-top,
    .tct-box.is-locked .tct-resize-bottom {
      display: none;
    }
    .tct-controls {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 5;
      display: flex;
      align-items: center;
      opacity: 0;
      transition: opacity 0.18s ease;
    }
    .tct-box:hover .tct-controls {
      opacity: 1;
    }
    .tct-box.is-locked .tct-controls {
      display: none;
    }
    .tct-btn {
      width: 24px;
      height: 24px;
      margin-left: 6px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.2);
      background: rgba(15, 23, 42, 0.78);
      color: #e2e8f0;
      font-size: 11px;
      line-height: 1;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0;
    }
    .tct-btn:hover {
      background: rgba(30, 41, 59, 0.95);
      border-color: rgba(56, 189, 248, 0.7);
    }
    .tct-status {
      flex-shrink: 0;
      font-size: 12px;
      line-height: 1.3;
      color: #7dd3fc;
      margin-bottom: 4px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .tct-status.is-empty {
      display: none;
    }
    .tct-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: rgba(148, 163, 184, 0.35) transparent;
    }
    .tct-lines {
      display: flex;
      flex-direction: column;
    }
    .tct-line {
      margin-bottom: 6px;
    }
    .tct-line:last-child {
      margin-bottom: 0;
    }
    .tct-orig {
      font-size: max(12px, calc(var(--tct-font-size, 18px) - 4px));
      line-height: 1.35;
      color: rgba(226, 232, 240, 0.92);
      text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;
      margin-bottom: 2px;
    }
    .tct-trans {
      font-size: var(--tct-font-size, 18px);
      font-weight: 700;
      line-height: 1.36;
      color: #ffffff;
      text-shadow:
        -1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
         1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
        -1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
         1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
         0 2px 10px rgba(56, 189, 248, 0.45);
    }
    .tct-lines.mode-translated .tct-orig { display: none; }
    .tct-lines.mode-bilingual .duplicate, .tct-lines.mode-original .tct-trans { display: none; }
    .tct-unlock-pill {
      position: fixed;
      right: 14px;
      bottom: 14px;
      height: 28px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      background: rgba(15, 23, 42, 0.72);
      color: #e2e8f0;
      font-size: 12px;
      cursor: pointer;
      pointer-events: auto;
      display: none;
    }
    .tct-unlock-pill.is-visible {
      display: inline-flex;
      align-items: center;
    }
  `;

  const badgesLayer = document.createElement('div');
  badgesLayer.className = 'tct-video-badges';

  const box = document.createElement('div');
  box.className = 'tct-box is-hidden';

  const resizeTop = document.createElement('div');
  resizeTop.className = 'tct-resize-top';

  const resizeBottom = document.createElement('div');
  resizeBottom.className = 'tct-resize-bottom';

  const controls = document.createElement('div');
  controls.className = 'tct-controls';

  const btnMode = document.createElement('button');
  btnMode.className = 'tct-btn';
  btnMode.type = 'button';
  btnMode.textContent = 'CC';

  const btnLock = document.createElement('button');
  btnLock.className = 'tct-btn';
  btnLock.type = 'button';
  btnLock.textContent = '🔒';

  const btnClose = document.createElement('button');
  btnClose.className = 'tct-btn';
  btnClose.type = 'button';
  btnClose.textContent = '×';

  controls.append(btnMode, btnLock, btnClose);

  const statusBar = document.createElement('div');
  statusBar.className = 'tct-status';
  statusBar.textContent = t('inactive');

  const scrollEl = document.createElement('div');
  scrollEl.className = 'tct-scroll';

  const linesEl = document.createElement('div');
  linesEl.className = 'tct-lines mode-bilingual';

  const placeholder = document.createElement('div');
  placeholder.className = 'tct-line';
  const promptLine = document.createElement('div');
  promptLine.className = 'tct-trans';
  placeholder.appendChild(promptLine);
  linesEl.appendChild(placeholder);
  scrollEl.appendChild(linesEl);

  box.append(resizeTop, resizeBottom, controls, statusBar, scrollEl);

  const unlockPill = document.createElement('button');
  unlockPill.className = 'tct-unlock-pill';
  unlockPill.type = 'button';
  function localizeOverlay(preference) {
    host.lang = setLocale(preference);
    for (const [el, key] of [[resizeTop, 'resize'], [resizeBottom, 'resize'], [btnMode, 'cycle'],
      [btnLock, 'lockTip'], [btnClose, 'hide'], [unlockPill, 'unlock']]) {
      el.title = t(key);
      el.setAttribute('aria-label', el.title);
    }
    unlockPill.textContent = t('unlock');
    promptLine.textContent = t('placeholder');
  }
  localizeOverlay('auto');

  shadow.append(style, badgesLayer, box, unlockPill);

  let savedBoxPos = null;
  let savedBoxHeight = null;

  function clampBoxIntoViewport() {
    if (Number.isFinite(savedBoxHeight)) {
      box.style.height = `${clampOverlayHeight(savedBoxHeight, window.innerHeight)}px`;
    } else if (box.style.height) {
      const parsedH = parseFloat(box.style.height);
      if (Number.isFinite(parsedH)) {
        box.style.height = `${clampOverlayHeight(parsedH, window.innerHeight)}px`;
      }
    }

    const hasCustomPos = savedBoxPos !== null || (box.style.top && box.style.top !== 'auto');
    if (!hasCustomPos) return;

    const boxWidth = box.offsetWidth || Math.min(760, Math.round(window.innerWidth * 0.88));
    const boxHeight =
      box.offsetHeight ||
      (Number.isFinite(savedBoxHeight) ? clampOverlayHeight(savedBoxHeight, window.innerHeight) : null) ||
      parseFloat(box.style.height) ||
      DEFAULT_BOX_HEIGHT;
    const rawLeft = savedBoxPos ? savedBoxPos.left : parseFloat(box.style.left);
    const rawTop = savedBoxPos ? savedBoxPos.top : parseFloat(box.style.top);
    const clamped = clampOverlayPosition({
      left: rawLeft,
      top: rawTop,
      width: boxWidth,
      height: boxHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    });
    box.style.left = `${clamped.left}px`;
    box.style.top = `${clamped.top}px`;
    box.style.bottom = 'auto';
    box.style.transform = 'none';
  }

  function getFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function getVideoRoot() {
    return platformAdapter && !getFullscreenElement() ? videoScope(document) : document;
  }

  function mountToFullscreenSafeRoot() {
    const fsEl = getFullscreenElement();
    const parent = fsEl || document.documentElement || document.body;
    if (parent && host.parentElement !== parent) {
      parent.appendChild(host);
    }
    if (!fsEl) {
      fsPointerActive = false;
      if (fsIdleTimer) {
        clearTimeout(fsIdleTimer);
        fsIdleTimer = null;
      }
    }
    clampBoxIntoViewport();
    requestAnimationFrame(() => clampBoxIntoViewport());
    scheduleSyncBadges();
    if (typeof reconcileActiveVideo === 'function') {
      reconcileActiveVideo();
    }
  }

  let currentConfig = {
    displayMode: 'bilingual',
    fontSize: 18,
    bgOpacity: 0.58,
    autoFadeSec: 6,
    locked: false,
    maxLines: 20
  };
  const items = []; // [{ original, translated, meta }]
  let badgeCapturing = false;
  let badgePendingAuth = false;
  let isHoveringBox = false;
  let fadeTimer = null;
  let nativeWatchActive = false;
  let nativePollTimer = null;
  const nativeTracker = new NativeCaptionTracker();
  let lastSentPaused = null;
  let playbackSyncTimer = null;

  // In-video subtitle controller (active only on X / LinkedIn)
  const platformAdapter = getPlatformAdapter(window.location);
  const inVideoOverlay = platformAdapter ? new InVideoOverlay() : null;
  const textTrackFallback = platformAdapter ? new TextTrackFallback() : null;
  let elementCaptureActive = false;
  let playbackId = 0;
  let lastVideoTime = 0;

  const timeline = new TimelineReader(
    range => chrome.runtime.sendMessage({ type: 'BG_TIMELINE_READ', ...range }),
    renderTimeline
  );
  let visibleCue = null;
  let mediaId = '';
  let mediaSrc = '';
  let seekPreview = null;

  function renderTimeline() {
    if (!badgeCapturing || !activeVideo || !timeline.key) return;
    const time = activeVideo.currentTime;
    timeline.refresh(time);
    const cue = cueAt(timeline.cues, time);
    if (cue === visibleCue) return;
    if (!cue) {
      inVideoOverlay.clear();
      textTrackFallback.clear();
    } else if (textTrackFallback.isActive()) {
      textTrackFallback.pushCaption({ ...cue, displayMode: currentConfig.displayMode, durationSec: cue.end - time });
    } else if (inVideoOverlay.isAttached()) {
      inVideoOverlay.setCaption({ ...cue, replay: true });
    } else return;
    visibleCue = cue;
  }

  function beginPlayback(video) {
    visibleCue = null;
    mediaId = mediaIdentity(video, platformAdapter.id);
    mediaSrc = video?.currentSrc || '';
    timeline.reset(timelineKey(mediaId, currentConfig));
    if (video) timeline.refresh(video.currentTime);
    playbackId = Math.max(playbackId + 1, Math.round((performance.timeOrigin + performance.now()) * 1000));
    lastVideoTime = video?.currentTime || 0;
    nativeTracker.reset();
    elementCapturer?.resetSegment();
    inVideoOverlay.clear();
    textTrackFallback.clear();
  }
  const elementCapturer = platformAdapter
    ? new ElementAudioCapturer({
        onRms: ({ rms, speaking }) => {
          chrome.runtime.sendMessage({ type: 'BG_ELEMENT_RMS', rms, speaking }).catch(() => {});
        },
        cachedAt: time => cueAt(timeline.cues, time),
        onSegment: (float32Seg, end = activeVideo?.currentTime) => {
          if (!activeVideo || !Number.isFinite(end)) return;
          const start = Math.max(0, end - float32Seg.length / 16000 * activeVideo.playbackRate);
          const range = timeline.key ? { key: timeline.key, start, end } : null;
          const pcmBase64 = encodeFloat32ToInt16Base64(float32Seg);
          if (!pcmBase64) return;
          chrome.runtime
            .sendMessage({ type: 'BG_ELEMENT_AUDIO_SEGMENT', pcmBase64, playbackId, timeline: range })
            .catch(() => {});
        }
      })
    : null;
  let activeVideo = null;
  let preferredVideo = null;
  let selectedMediaId = '';
  let switchingVideo = false;
  const identifyVideo = video => mediaIdentity(video, platformAdapter?.id);
  function selectVideo(video) {
    preferredVideo = video;
    selectedMediaId = video ? identifyVideo(video) : '';
  }
  let manualSubtitleTrigger = false;
  const visibleRatios = new Map();
  const observedVideos = new Set();
  const videoIntersectionObserver =
    platformAdapter && typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const target = entry.target;
              if (!target || target.tagName !== 'VIDEO') continue;
              visibleRatios.set(target, entry.isIntersecting ? entry.intersectionRatio : 0);
            }
            reconcileActiveVideo();
          },
          { threshold: [0, 0.15, 0.25, 0.5, 0.75, 1] }
        )
      : null;

  function syncObservedVideos() {
    if (!platformAdapter || !videoIntersectionObserver) return;
    const current = new Set(getVideoRoot().querySelectorAll('video'));
    for (const v of current) {
      if (!observedVideos.has(v)) {
        observedVideos.add(v);
        try {
          videoIntersectionObserver.observe(v);
        } catch {
          // ignore
        }
      }
    }
    for (const v of Array.from(observedVideos)) {
      if (!current.has(v) || !v.isConnected) {
        observedVideos.delete(v);
        visibleRatios.delete(v);
        try {
          videoIntersectionObserver.unobserve(v);
        } catch {
          // ignore
        }
      }
    }
  }

  function detachInVideoSubtitles() {
    timeline.reset('');
    visibleCue = null;
    seekPreview = null;
    if (inVideoOverlay) inVideoOverlay.detach();
    if (textTrackFallback) textTrackFallback.detach();
    if (elementCapturer && !elementCaptureActive) elementCapturer.stop();
    else if (elementCapturer) elementCapturer.detachVideo(false);
    activeVideo = null;
  }

  function isControlsVisibleForVideo(video, containerRect) {
    if (!video || video.paused || video.ended) return true;
    if (!pointerPos.inside) return false;
    const rect =
      containerRect ||
      (typeof video.getBoundingClientRect === 'function' ? video.getBoundingClientRect() : null);
    return isPointInRect(pointerPos.x, pointerPos.y, rect);
  }

  function reconcileActiveVideo() {
    if (!platformAdapter || !inVideoOverlay || !textTrackFallback) return;
    if (badgePendingAuth && inVideoOverlay.isAttached()) {
      return;
    }
    if (!badgeCapturing) {
      detachInVideoSubtitles();
      return;
    }

    syncObservedVideos();
    const fsEl = getFullscreenElement();
    const root = getVideoRoot();
    const pinned = Boolean(preferredVideo || selectedMediaId);
    let nextVideo = pinned
      ? resolveSelectedVideo(root, preferredVideo, selectedMediaId, identifyVideo, fsEl)
      : platformAdapter.findActiveVideo(root, {
          manualTrigger: Boolean(badgeCapturing || manualSubtitleTrigger),
          visibleRatios,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          fullscreenElement: fsEl
        });

    if (pinned && nextVideo) {
      preferredVideo = nextVideo;
      if (!selectedMediaId) selectedMediaId = identifyVideo(nextVideo);
      if (!isEligibleVideoRect(nextVideo.getBoundingClientRect(), window.innerWidth, window.innerHeight)) nextVideo = null;
    }
    if (!pinned && !nextVideo && seekPreview?.paused && !seekPreview.ended && root.contains(seekPreview) &&
        isVideoAllowedInFullscreen(seekPreview, fsEl) && isEligibleVideoRect(seekPreview.getBoundingClientRect(),
          window.innerWidth, window.innerHeight)) nextVideo = seekPreview;
    if (nextVideo !== seekPreview || !nextVideo?.paused) seekPreview = null;
    // Popup and keyboard starts also belong to the first selected player.
    if (!pinned && nextVideo) selectVideo(nextVideo);
    if (nextVideo !== activeVideo) {
      inVideoOverlay.detach();
      textTrackFallback.detach();
      if (elementCapturer) elementCapturer.detachVideo(false);
      activeVideo = nextVideo;
      beginPlayback(nextVideo);
      updateBadgesAppearance();
    }

    if (!activeVideo) {
      inVideoOverlay.detach();
      textTrackFallback.detach();
      if (elementCapturer) elementCapturer.detachVideo(false);
      if (!badgePendingAuth) {
        box.classList.add('is-hidden');
        unlockPill.classList.remove('is-visible');
      }
      return;
    }

    if (elementCaptureActive && elementCapturer && !activeVideo.paused) {
      elementCapturer.attachVideo(activeVideo, currentConfig);
    }

    if (fsEl === activeVideo) {
      inVideoOverlay.detach();
      box.classList.add('is-hidden');
      unlockPill.classList.remove('is-visible');
      if (!textTrackFallback.isActive()) visibleCue = null;
      textTrackFallback.attach(activeVideo, currentConfig.targetLang);
      renderTimeline();
      return;
    }

    // X can return a feed ancestor outside the browser's fullscreen top layer.
    const container = fsEl || platformAdapter.getContainer(activeVideo);
    if (container) {
      textTrackFallback.detach();
      const containerRect =
        typeof container.getBoundingClientRect === 'function' ? container.getBoundingClientRect() : null;
      const controlsVisible = isControlsVisibleForVideo(activeVideo, containerRect);
      const bottomOffset = platformAdapter.getBottomOffset(activeVideo, {
        isFullscreen: Boolean(fsEl),
        controlsVisible,
        containerRect
      });
      if (!inVideoOverlay.isAttached()) visibleCue = null;
      inVideoOverlay.attach(activeVideo, container, bottomOffset);
      inVideoOverlay.setConfig(currentConfig);
      inVideoOverlay.setVisible(true);
      renderTimeline();
      box.classList.add('is-hidden');
      unlockPill.classList.remove('is-visible');
    } else {
      inVideoOverlay.detach();
      textTrackFallback.detach();
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
    }
  }

  // Video top-right badge manager (X, LinkedIn, Facebook, and injected pages)
  const badgeMap = new Map();
  let badgeSyncScheduled = false;
  let pointerPos = { x: NaN, y: NaN, inside: false };
  let hoveredBadgeVideo = null;
  let fsPointerActive = false;
  let fsIdleTimer = null;

  const BADGE_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="2" y="4" width="20" height="16" rx="3"></rect>' +
    '<path d="M6 12h4"></path><path d="M14 12h4"></path>' +
    '<path d="M6 16h7"></path><path d="M16 16h2"></path>' +
    '</svg>';

  function ownsBadge(video) {
    return badgeCapturing && video === (preferredVideo || activeVideo) &&
      (!selectedMediaId || identifyVideo(video) === selectedMediaId);
  }

  function applyBadgeVisual(btn, video) {
    const enabled = ownsBadge(video);
    const pending = badgePendingAuth && video === preferredVideo;
    const waiting = enabled && (video.paused || video.ended || (elementCaptureActive &&
      !elementCapturer?.isConnectedTo(video) && !visibleCue));
    btn.classList.toggle('is-active', enabled && !waiting);
    btn.classList.toggle('is-pending', pending || waiting);
    btn.setAttribute('aria-pressed', String(enabled));
    if (waiting) {
      btn.title = video.paused || video.ended ? t('waitPlay') : t('waitAudio');
    } else if (enabled) {
      btn.title = t('badgeOn');
    } else if (pending) {
      btn.title = t('grant');
    } else {
      btn.title = t('badgeOff');
    }
    btn.setAttribute('aria-label', btn.title);
  }

  function updateBadgesAppearance() {
    for (const [video, btn] of badgeMap) {
      applyBadgeVisual(btn, video);
    }
  }

  function isInVideoModeActive() {
    return Boolean(
      platformAdapter &&
        ((inVideoOverlay && inVideoOverlay.isAttached()) || (textTrackFallback && textTrackFallback.isActive()))
    );
  }

  function showInVideoPrompt(video, text) {
    if (!platformAdapter || !inVideoOverlay) return false;
    const targetVideo = video || activeVideo || preferredVideo;
    if (!targetVideo) return false;
    const fsEl = getFullscreenElement();
    if (fsEl === targetVideo || !isVideoAllowedInFullscreen(targetVideo, fsEl)) return false;
    const container = fsEl || platformAdapter.getContainer(targetVideo);
    if (!container) return false;
    const containerRect =
      typeof container.getBoundingClientRect === 'function' ? container.getBoundingClientRect() : null;
    const bottomOffset = platformAdapter.getBottomOffset(targetVideo, {
      isFullscreen: Boolean(fsEl),
      controlsVisible: true,
      containerRect
    });
    inVideoOverlay.attach(targetVideo, container, bottomOffset);
    inVideoOverlay.setConfig(currentConfig);
    inVideoOverlay.setVisible(true);
    inVideoOverlay.setStatus(text);
    box.classList.add('is-hidden');
    unlockPill.classList.remove('is-visible');
    return true;
  }

  function createBadgeButton(video) {
    const btn = document.createElement('button');
    btn.className = 'tct-video-badge';
    btn.type = 'button';
    btn.innerHTML = BADGE_SVG;
    applyBadgeVisual(btn, video);

    btn.addEventListener('mouseenter', () => {
      hoveredBadgeVideo = video;
      btn.classList.add('is-visible');
    });
    btn.addEventListener('mouseleave', () => {
      if (hoveredBadgeVideo === video) {
        hoveredBadgeVideo = null;
      }
      scheduleSyncBadges();
    });

    const stopOnly = (e) => {
      e.stopPropagation();
    };
    btn.addEventListener('pointerdown', stopOnly);
    btn.addEventListener('mousedown', stopOnly);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (switchingVideo) return;
      const stop = ownsBadge(video);
      switchingVideo = true;
      if (!stop) {
        selectVideo(video);
        manualSubtitleTrigger = true;
      }
      chrome.runtime.sendMessage({
        type: 'BG_VIDEO_ICON_TOGGLE', stop, mediaId: selectedMediaId
      }, (res) => {
        switchingVideo = false;
        if (chrome.runtime.lastError) { hideAndClear(); return; }
        if (!res) return;
        if (!res.ok && res.code === 'NEEDS_ACTIVE_TAB') {
          badgeCapturing = false;
          badgePendingAuth = true;
          const prompt = res.error || t('grant');
          if (!showInVideoPrompt(video, prompt)) {
            box.classList.remove('is-hidden');
            clampBoxIntoViewport();
            statusBar.classList.remove('is-empty');
            statusBar.textContent = prompt;
          }
          updateBadgesAppearance();
        } else if (res.ok) {
          badgePendingAuth = false;
          badgeCapturing = Boolean(res.state?.capturing);
          if (res.action === 'stopped') {
            hideAndClear();
            statusBar.classList.remove('is-empty');
            statusBar.textContent = t('stopped');
          }
          updateBadgesAppearance();
        } else if (res.error) {
          const errText = t('failed', res.error);
          if (!showInVideoPrompt(video, errText)) {
            box.classList.remove('is-hidden');
            clampBoxIntoViewport();
            statusBar.classList.remove('is-empty');
            statusBar.textContent = errText;
          }
        }
      });
    });

    return btn;
  }

  function isVideoVisibleStyle(video) {
    if (!video || !video.isConnected) return false;
    const cs = getComputedStyle(video);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
      return false;
    }
    return true;
  }

  function syncVideoBadges() {
    badgeSyncScheduled = false;
    if (!chrome.runtime?.id) {
      // Extension reload invalidates old content scripts; never leave a working-looking badge.
      if (host.isConnected) { hideAndClear(); host.remove(); }
      return;
    }
    const fsEl = getFullscreenElement();
    const root = getVideoRoot();
    const parent = fsEl || (root === document ? document.documentElement : root);
    if (host.parentElement !== parent) parent.appendChild(host);
    const videos = Array.from(root.querySelectorAll('video'));
    const seen = new Set();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (const video of videos) {
      if (!isVideoAllowedInFullscreen(video, fsEl)) continue;
      if (!isVideoVisibleStyle(video)) continue;
      const rect = video.getBoundingClientRect();
      if (!isEligibleVideoRect(rect, vw, vh)) continue;

      if (!fsEl) inVideoOverlay?.rememberInlineSize(video, rect);
      seen.add(video);
      let btn = badgeMap.get(video);
      if (!btn) {
        btn = createBadgeButton(video);
        badgeMap.set(video, btn);
        badgesLayer.appendChild(btn);
      }
      applyBadgeVisual(btn, video);
      const pos = computeVideoBadgeRect(rect, vw, vh);
      btn.style.left = `${pos.left}px`;
      btn.style.top = `${pos.top}px`;

      const pointerOverVideo = pointerPos.inside && isPointInRect(pointerPos.x, pointerPos.y, rect);
      const hoveringBadge = hoveredBadgeVideo === video;
      const visible = fsEl
        ? hoveringBadge || (pointerOverVideo && fsPointerActive)
        : hoveringBadge || pointerOverVideo;
      btn.classList.toggle('is-visible', visible);
    }

    for (const [video, btn] of badgeMap.entries()) {
      if (!seen.has(video)) {
        if (hoveredBadgeVideo === video) {
          hoveredBadgeVideo = null;
        }
        btn.remove();
        badgeMap.delete(video);
      }
    }
  }

  function scheduleSyncBadges() {
    if (badgeSyncScheduled) return;
    badgeSyncScheduled = true;
    requestAnimationFrame(syncVideoBadges);
  }

  mountToFullscreenSafeRoot();
  if (elementCapturer) {
    const resumeAudio = () => elementCapturer.resumeIfSuspended();
    document.addEventListener('pointerdown', resumeAudio, { capture: true, passive: true });
    document.addEventListener('keydown', resumeAudio, true);
  }
  document.addEventListener('fullscreenchange', mountToFullscreenSafeRoot);
  document.addEventListener('webkitfullscreenchange', mountToFullscreenSafeRoot);
  document.addEventListener(
    'scroll',
    () => {
      scheduleSyncBadges();
      if (platformAdapter) reconcileActiveVideo();
    },
    { capture: true, passive: true }
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      pointerPos = { x: e.clientX, y: e.clientY, inside: true };
      if (document.fullscreenElement) {
        fsPointerActive = true;
        if (fsIdleTimer) clearTimeout(fsIdleTimer);
        fsIdleTimer = setTimeout(() => {
          fsIdleTimer = null;
          fsPointerActive = false;
          scheduleSyncBadges();
        }, 2500);
      }
      scheduleSyncBadges();
      if (platformAdapter && badgeCapturing && inVideoOverlay?.isAttached()) {
        const container = inVideoOverlay.getAttachedContainer();
        const cRect =
          container && typeof container.getBoundingClientRect === 'function'
            ? container.getBoundingClientRect()
            : null;
        inVideoOverlay.setBottomOffset(
          platformAdapter.getBottomOffset(activeVideo, {
            isFullscreen: Boolean(getFullscreenElement()),
            controlsVisible: isControlsVisibleForVideo(activeVideo, cRect),
            containerRect: cRect
          })
        );
      }
    },
    { capture: true, passive: true }
  );
  document.addEventListener('mouseleave', () => {
    pointerPos.inside = false;
    hoveredBadgeVideo = null;
    fsPointerActive = false;
    if (fsIdleTimer) {
      clearTimeout(fsIdleTimer);
      fsIdleTimer = null;
    }
    scheduleSyncBadges();
    if (platformAdapter && badgeCapturing && inVideoOverlay?.isAttached()) {
      const container = inVideoOverlay.getAttachedContainer();
      const cRect =
        container && typeof container.getBoundingClientRect === 'function'
          ? container.getBoundingClientRect()
          : null;
      inVideoOverlay.setBottomOffset(
        platformAdapter.getBottomOffset(activeVideo, {
          isFullscreen: Boolean(getFullscreenElement()),
          controlsVisible: isControlsVisibleForVideo(activeVideo, cRect),
          containerRect: cRect
        })
      );
    }
  });
  window.addEventListener('blur', () => {
    pointerPos.inside = false;
    hoveredBadgeVideo = null;
    fsPointerActive = false;
    if (fsIdleTimer) {
      clearTimeout(fsIdleTimer);
      fsIdleTimer = null;
    }
    scheduleSyncBadges();
  });
  window.addEventListener(
    'resize',
    () => {
      clampBoxIntoViewport();
      scheduleSyncBadges();
      if (platformAdapter && inVideoOverlay?.isAttached()) {
        reconcileActiveVideo();
      }
    },
    { passive: true }
  );

  function scheduleAutoFade() {
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    const fadeSec = Number(currentConfig.autoFadeSec ?? 6);
    if (!fadeSec || fadeSec <= 0 || !badgeCapturing || isHoveringBox || box.classList.contains('is-hidden')) {
      box.classList.remove('is-faded');
      return;
    }
    fadeTimer = setTimeout(() => {
      fadeTimer = null;
      if (badgeCapturing && !isHoveringBox && !box.classList.contains('is-hidden')) {
        box.classList.add('is-faded');
      }
    }, fadeSec * 1000);
  }

  function revealAndResetFade() {
    box.classList.remove('is-faded');
    scheduleAutoFade();
  }

  function probeNativeCaptionState() {
    if (platformAdapter && typeof platformAdapter.getNativeTrack === 'function') {
      const targetVideo =
        preferredVideo || activeVideo ||
        platformAdapter.findActiveVideo(getVideoRoot(), {
          manualTrigger: true,
          preferredVideo,
          visibleRatios,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          fullscreenElement: getFullscreenElement()
        });
      if (targetVideo) {
        const res = platformAdapter.getNativeTrack(targetVideo);
        return res;
      }
      return { available: false };
    }
    const extracted = extractNativeCaptionText(getVideoRoot());
    return {
      available: hasNativeCaptionSource(getVideoRoot()),
      track: null,
      text: extracted.text,
      source: extracted.source
    };
  }

  function checkAndEmitNativeCaption() {
    if (!nativeWatchActive || (activeVideo && cueAt(timeline.cues, activeVideo.currentTime))) return;
    let range = null;
    let extracted = { text: '', source: '' };
    if (platformAdapter && typeof platformAdapter.getNativeTrack === 'function' && activeVideo) {
      const trackRes = platformAdapter.getNativeTrack(activeVideo);
      if (trackRes?.text) {
        extracted = { text: trackRes.text, source: trackRes.source || 'native' };
        const cue = trackRes.track?.activeCues?.[0];
        if (cue && timeline.key) range = { key: timeline.key, start: cue.startTime, end: cue.endTime };
      }
    }
    if (!extracted.text && !platformAdapter) {
      extracted = extractNativeCaptionText(getVideoRoot());
    }
    const accepted = nativeTracker.accept(extracted.text);
    if (accepted) {
      chrome.runtime
        .sendMessage({
          type: 'BG_NATIVE_CAPTION',
          timeline: range,
          playbackId,
          original: accepted,
          source: extracted.source || 'native'
        })
        .catch(() => {});
    }
  }

  function startNativeWatch() {
    stopNativeWatch();
    nativeWatchActive = true;
    nativeTracker.reset();
    checkAndEmitNativeCaption();
    nativePollTimer = setInterval(checkAndEmitNativeCaption, 250);
  }

  function stopNativeWatch() {
    nativeWatchActive = false;
    if (nativePollTimer) {
      clearInterval(nativePollTimer);
      nativePollTimer = null;
    }
    nativeTracker.reset();
  }

  function syncPagePlayback() {
    playbackSyncTimer = null;
    if (!badgeCapturing || nativeWatchActive || elementCaptureActive) return;
    const state = computePagePlaybackState(getVideoRoot().querySelectorAll('video'));
    const paused = state.hasVideos ? !state.anyAudiblePlaying : false;
    if (paused !== lastSentPaused) {
      lastSentPaused = paused;
      chrome.runtime.sendMessage({ type: 'BG_VIDEO_PLAYBACK_STATE', paused }).catch(() => {});
    }
  }

  function schedulePlaybackSync() {
    if (playbackSyncTimer) clearTimeout(playbackSyncTimer);
    playbackSyncTimer = setTimeout(syncPagePlayback, 150);
  }

  const domObserver = new MutationObserver(() => {
    scheduleSyncBadges();
    if (platformAdapter) {
      syncObservedVideos();
      reconcileActiveVideo();
    }
    if (nativeWatchActive) {
      checkAndEmitNativeCaption();
    }
  });
  if (document.documentElement) {
    domObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  if (platformAdapter) {
    // Native loop does not emit ended. Some MSE players rewind without seeking.
    const trackPlayback = ({ target, type }) => {
      if (!badgeCapturing || target.tagName !== 'VIDEO') return;
      if ((type === 'seeking' || type === 'seeked') && target.paused) {
        seekPreview = target;
        reconcileActiveVideo();
      }
      if (target !== activeVideo) return;
      if (type === 'seeking' || type === 'emptied' || target.currentTime < lastVideoTime - 0.15 ||
          mediaSrc !== target.currentSrc || (!mediaId && type === 'loadedmetadata')) {
        beginPlayback(target);
      }
      lastVideoTime = target.currentTime;
      renderTimeline();
    };
    for (const event of ['seeking', 'seeked', 'emptied', 'loadedmetadata', 'timeupdate']) {
      document.addEventListener(event, trackPlayback, true);
    }
  }
  const onVideoMediaEvent = (e) => {
    if (e.target && e.target.tagName === 'VIDEO') {
      schedulePlaybackSync();
      if (platformAdapter) {
        reconcileActiveVideo();
      }
    }
  };
  for (const evt of ['play', 'playing', 'pause', 'ended', 'volumechange']) {
    document.addEventListener(evt, onVideoMediaEvent, true);
  }
  setInterval(syncVideoBadges, 1000);
  syncVideoBadges();
  if (platformAdapter) {
    syncObservedVideos();
  }

  chrome.runtime?.sendMessage?.({ type: 'BG_GET_TAB_STATUS' }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) return;
    if (badgeCapturing || switchingVideo) return;
    if (!res.capturing) {
      localizeOverlay(res.config?.uiLang);
      updateBadgesAppearance();
      return;
    }
    selectedMediaId = res.mediaId || '';
    badgeCapturing = true;
    applyConfig(res.config);
    elementCaptureActive = res.captureMode === 'element';
    reconcileActiveVideo();
    if (res.captureMode === 'native') startNativeWatch();
    updateBadgesAppearance();
  });

  chrome.storage?.onChanged?.addListener((changes, area) => {
    const changed = changes.tct_config_v1;
    if (area === 'local' && changed && changed.oldValue?.uiLang !== changed.newValue?.uiLang) {
      localizeOverlay(changed.newValue?.uiLang);
      updateBadgesAppearance();
    }
  });

  function applyConfig(cfg) {
    if (!cfg) return;
    if (cfg.uiLang !== currentConfig.uiLang) {
      localizeOverlay(cfg.uiLang);
      updateBadgesAppearance();
    }
    if (cfg.targetLang !== currentConfig.targetLang || cfg.sourceLang !== currentConfig.sourceLang) clearLines();
    currentConfig = { ...currentConfig, ...cfg, maxLines: Math.max(currentConfig.maxLines || 20, cfg.maxLines || 20) };
    box.style.setProperty('--tct-font-size', `${currentConfig.fontSize || 18}px`);
    box.style.setProperty('--tct-bg-opacity', String(currentConfig.bgOpacity ?? 0.58));
    linesEl.className = `tct-lines mode-${currentConfig.displayMode || 'bilingual'}`;
    box.classList.toggle('is-locked', Boolean(currentConfig.locked));
    unlockPill.classList.toggle(
      'is-visible',
      Boolean(currentConfig.locked) && !box.classList.contains('is-hidden') && !isInVideoModeActive()
    );
    if (inVideoOverlay) {
      inVideoOverlay.setConfig(currentConfig);
    }
    if (textTrackFallback?.isActive() && activeVideo) textTrackFallback.attach(activeVideo, currentConfig.targetLang);
    if (elementCapturer) {
      elementCapturer.updateConfig(currentConfig);
    }
    if (activeVideo && timelineKey(mediaId, currentConfig) !== timeline.key) beginPlayback(activeVideo);
    trimItems();
    scheduleAutoFade();
  }

  function clearLines() {
    items.length = 0;
    renderLines();
    if (inVideoOverlay) inVideoOverlay.clear();
    if (textTrackFallback) textTrackFallback.clear();
  }

  function hideAndClear() {
    stopNativeWatch();
    selectVideo(null);
    elementCaptureActive = false;
    if (elementCapturer) elementCapturer.stop();
    manualSubtitleTrigger = false;
    detachInVideoSubtitles();
    lastSentPaused = null;
    if (fadeTimer) {
      clearTimeout(fadeTimer);
      fadeTimer = null;
    }
    clearLines();
    box.classList.remove('is-faded');
    box.classList.add('is-hidden');
    unlockPill.classList.remove('is-visible');
    badgeCapturing = false;
    badgePendingAuth = false;
    updateBadgesAppearance();
  }

  function trimItems() {
    const cap = currentConfig.maxLines || 20;
    while (items.length > cap) {
      items.shift();
    }
    renderLines();
  }

  function renderLines() {
    if (items.length === 0) {
      linesEl.innerHTML = '';
      linesEl.appendChild(placeholder);
      return;
    }
    linesEl.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'tct-line';
      const orig = document.createElement('div');
      orig.className = 'tct-orig';
      orig.textContent = item.original || '';
      const trans = document.createElement('div');
      trans.className = item.translated === item.original ? 'tct-trans duplicate' : 'tct-trans';
      trans.textContent = item.translated || '';
      row.append(orig, trans);
      linesEl.appendChild(row);
    }
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function applyStatus(st) {
    if (!st) return;
    if (visibleCue && (st.state === 'loading_model' || st.state === 'listening')) return;
    if (st.state === 'loading_model' || st.state === 'listening') {
      badgeCapturing = true;
      badgePendingAuth = false;
      if (platformAdapter) reconcileActiveVideo();
      if (platformAdapter && !activeVideo && (preferredVideo || selectedMediaId)) return updateBadgesAppearance();
    }
    if (st.state === 'loading_model' || st.state === 'listening') {
      const statusText = statusMessage(st);
      if (inVideoOverlay?.isAttached()) {
        box.classList.add('is-hidden');
        if (st.state === 'loading_model') inVideoOverlay.setStatus(statusText);
        else inVideoOverlay.showListening(statusText);
      } else if (textTrackFallback?.isActive()) {
        box.classList.add('is-hidden');
      } else {
        box.classList.remove('is-hidden');
        clampBoxIntoViewport();
        statusBar.classList.remove('is-empty');
        statusBar.textContent = statusText;
        revealAndResetFade();
      }
    } else if (st.state === 'error') {
      badgeCapturing = false;
      lastSentPaused = null;
      const statusText = statusMessage(st);
      if (inVideoOverlay?.isAttached()) {
        box.classList.add('is-hidden');
        inVideoOverlay.setStatus(statusText);
      } else if (!showInVideoPrompt(activeVideo || preferredVideo, statusText)) {
        detachInVideoSubtitles();
        box.classList.remove('is-hidden');
        clampBoxIntoViewport();
        statusBar.classList.remove('is-empty');
        statusBar.textContent = statusText;
        revealAndResetFade();
      }
    } else if (st.state === 'idle') {
      if (!switchingVideo) selectVideo(null);
      badgeCapturing = false;
      elementCaptureActive = false;
      if (elementCapturer) elementCapturer.stop();
      manualSubtitleTrigger = false;
      lastSentPaused = null;
      stopNativeWatch();
      detachInVideoSubtitles();
      statusBar.classList.remove('is-empty');
      statusBar.textContent = t('stopped');
      box.classList.remove('is-faded');
      if (platformAdapter) {
        box.classList.add('is-hidden');
        unlockPill.classList.remove('is-visible');
      }
      if (fadeTimer) {
        clearTimeout(fadeTimer);
        fadeTimer = null;
      }
    }
    updateBadgesAppearance();
  }

  let latestSequence = 0;
  let latestFinalSequence = 0;
  function addCaption(cap) {
    if (!cap || !cap.original) return;
    if (platformAdapter) {
      if (cap.playbackId && cap.playbackId !== playbackId) return;
      if (activeVideo && cueAt(timeline.cues, activeVideo.currentTime)) return;
      if (!badgeCapturing || (cap.isInterim && !cap.translated && currentConfig.displayMode === 'translated')) return;
      if (Number.isFinite(cap.sequence)) {
        if (cap.sequence < latestSequence) return;
        if (cap.sequence === latestSequence) {
          if (latestFinalSequence === cap.sequence) return;
          if (cap.isInterim && !cap.isStreamingDelta) return;
        }
        latestSequence = cap.sequence;
        if (!cap.isInterim) latestFinalSequence = cap.sequence;
      }
      reconcileActiveVideo();
      if (!activeVideo || (cap.playbackId && cap.playbackId !== playbackId)) return;
      if (textTrackFallback?.isActive()) {
        textTrackFallback.pushCaption({
          original: cap.original,
          translated: cap.translated || '',
          displayMode: currentConfig.displayMode || 'bilingual'
        });
        return;
      }
      if (inVideoOverlay?.isAttached()) {
        inVideoOverlay.setCaption({
          original: cap.original,
          translated: cap.translated || '',
          isRevision: cap.isRevision,
          previousText: cap.previousText
        });
        return;
      }
    }
    box.classList.remove('is-hidden');
    clampBoxIntoViewport();
    revealAndResetFade();
    if (cap.isRevision && cap.previousText) {
      const idx = items.findIndex((it) => it.original === cap.previousText);
      if (idx >= 0) {
        items[idx] = { original: cap.original, translated: cap.translated || '' };
        renderLines();
        return;
      }
    }
    items.push({ original: cap.original, translated: cap.translated || '' });
    trimItems();
  }

  // Restore persisted coordinates and vertical height
  chrome.storage?.local.get([POS_KEY, HEIGHT_KEY], (obj) => {
    const savedHeight = obj?.[HEIGHT_KEY];
    if (Number.isFinite(savedHeight)) {
      savedBoxHeight = savedHeight;
      box.style.height = `${clampOverlayHeight(savedHeight, window.innerHeight)}px`;
    }
    const pos = obj?.[POS_KEY];
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      savedBoxPos = { left: pos.left, top: pos.top };
      clampBoxIntoViewport();
    }
  });

  // Dragging to move & vertical-only border resizing (width stays fixed)
  let dragState = null;
  let resizeState = null;

  function startResize(edge, e) {
    if (currentConfig.locked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = box.getBoundingClientRect();
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.bottom = 'auto';
    box.style.transform = 'none';
    resizeState = {
      edge,
      startY: e.clientY,
      origTop: rect.top,
      origHeight: rect.height
    };
    (edge === 'top' ? resizeTop : resizeBottom).classList.add('is-resizing');
  }

  box.addEventListener('mouseenter', () => {
    isHoveringBox = true;
    revealAndResetFade();
  });

  box.addEventListener('mouseleave', () => {
    isHoveringBox = false;
    scheduleAutoFade();
  });

  resizeTop.addEventListener('mousedown', (e) => startResize('top', e));
  resizeBottom.addEventListener('mousedown', (e) => startResize('bottom', e));

  box.addEventListener('mousedown', (e) => {
    if (currentConfig.locked || e.button !== 0) return;
    const path = e.composedPath();
    if (path.some((el) => el === controls || el === resizeTop || el === resizeBottom)) return;
    const rect = box.getBoundingClientRect();
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.bottom = 'auto';
    box.style.transform = 'none';
    dragState = {
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top
    };
  });

  window.addEventListener('mousemove', (e) => {
    if (resizeState) {
      const next = computeVerticalResize({
        edge: resizeState.edge,
        origTop: resizeState.origTop,
        origHeight: resizeState.origHeight,
        deltaY: e.clientY - resizeState.startY,
        viewportHeight: window.innerHeight
      });
      box.style.height = `${next.height}px`;
      if (resizeState.edge === 'top') {
        box.style.top = `${next.top}px`;
      }
      scrollEl.scrollTop = scrollEl.scrollHeight;
      return;
    }
    if (!dragState) return;
    const left = Math.max(8, Math.min(window.innerWidth - box.offsetWidth - 8, dragState.origLeft + (e.clientX - dragState.startX)));
    const top = Math.max(8, Math.min(window.innerHeight - box.offsetHeight - 8, dragState.origTop + (e.clientY - dragState.startY)));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
  });

  window.addEventListener('mouseup', () => {
    if (resizeState) {
      const rect = box.getBoundingClientRect();
      const wasTop = resizeState.edge === 'top';
      resizeTop.classList.remove('is-resizing');
      resizeBottom.classList.remove('is-resizing');
      resizeState = null;
      savedBoxHeight = Math.round(rect.height);
      const toSave = { [HEIGHT_KEY]: savedBoxHeight };
      if (wasTop) {
        savedBoxPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
        toSave[POS_KEY] = savedBoxPos;
      }
      chrome.storage?.local.set(toSave);
      return;
    }
    if (!dragState) return;
    const rect = box.getBoundingClientRect();
    dragState = null;
    savedBoxPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
    chrome.storage?.local.set({ [POS_KEY]: savedBoxPos });
  });

  btnMode.addEventListener('click', (e) => {
    e.stopPropagation();
    const order = ['bilingual', 'translated', 'original'];
    const next = order[(order.indexOf(currentConfig.displayMode) + 1) % order.length];
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { displayMode: next } });
  });

  btnLock.addEventListener('click', (e) => {
    e.stopPropagation();
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { locked: true } });
  });

  unlockPill.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'BG_UPDATE_CONFIG', patch: { locked: false } });
  });

  btnClose.addEventListener('click', (e) => {
    e.stopPropagation();
    box.classList.add('is-hidden');
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.type === 'TCT_PING') {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'TCT_PROBE_NATIVE_CAPTIONS') {
      const probe = probeNativeCaptionState();
      sendResponse({
        ok: true,
        available: Boolean(probe.available),
        text: probe.text,
        source: probe.source
      });
      return false;
    }
    if (msg.type === 'TCT_START_NATIVE_WATCH') {
      startNativeWatch();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'TCT_STOP_NATIVE_WATCH') {
      stopNativeWatch();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'TCT_CAN_ELEMENT_CAPTURE') {
      const target =
        preferredVideo ||
        activeVideo ||
        (platformAdapter
          ? platformAdapter.findActiveVideo(getVideoRoot(), {
              manualTrigger: true,
              preferredVideo,
              visibleRatios,
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              fullscreenElement: getFullscreenElement()
            })
          : null) ||
        getVideoRoot().querySelector('video');
      sendResponse({
        ok: true,
        available: Boolean(platformAdapter && elementCapturer && canCaptureVideoElement(target))
      });
      return false;
    }
    if (msg.type === 'TCT_START_ELEMENT_CAPTURE') {
      if (msg.config) applyConfig(msg.config);
      elementCaptureActive = true;
      badgePendingAuth = false;
      badgeCapturing = true;
      manualSubtitleTrigger = true;
      reconcileActiveVideo();
      sendResponse({ ok: true, attached: Boolean(elementCapturer?.getAttachedVideo()) });
      return false;
    }
    if (msg.type === 'TCT_STOP_ELEMENT_CAPTURE') {
      elementCaptureActive = false;
      if (elementCapturer) elementCapturer.stop();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'TCT_INIT') {
      if (msg.reset) {
        clearLines();
      }
      badgePendingAuth = false;
      badgeCapturing = Boolean(msg.state?.capturing);
      lastSentPaused = null;
      if (platformAdapter) {
        if (badgeCapturing) {
          manualSubtitleTrigger = true;
          reconcileActiveVideo();
        }
      }
      if (!isInVideoModeActive() && (!platformAdapter || (badgeCapturing && activeVideo))) {
        box.classList.remove('is-hidden');
        clampBoxIntoViewport();
        revealAndResetFade();
      }
      applyConfig(msg.config);
      applyStatus(msg.state);
      updateBadgesAppearance();
    } else if (msg.type === 'TCT_CLEAR_TIMELINE') {
      if (platformAdapter) beginPlayback(activeVideo);
      sendResponse({ ok: true });
    } else if (msg.type === 'TCT_CLEAR') {
      clearLines();
    } else if (msg.type === 'TCT_HIDE_AND_CLEAR') {
      hideAndClear();
    } else if (msg.type === 'TCT_CONFIG') {
      applyConfig(msg.config);
    } else if (msg.type === 'TCT_STATUS') {
      applyStatus(msg.state);
    } else if (msg.type === 'TCT_CAPTION') {
      addCaption(msg.caption);
    }
    return false;
  });
})();
