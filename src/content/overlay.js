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
    .tct-video-badge.is-visible {
      opacity: 0.86;
      pointer-events: auto;
    }
    .tct-video-badge.is-visible:hover {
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
    .tct-lines.mode-original .tct-trans { display: none; }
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
  resizeTop.title = '上下拖动调整字幕高度';

  const resizeBottom = document.createElement('div');
  resizeBottom.className = 'tct-resize-bottom';
  resizeBottom.title = '上下拖动调整字幕高度';

  const controls = document.createElement('div');
  controls.className = 'tct-controls';

  const btnMode = document.createElement('button');
  btnMode.className = 'tct-btn';
  btnMode.type = 'button';
  btnMode.title = '切换双语 / 仅译文 / 仅原文';
  btnMode.textContent = '语';

  const btnLock = document.createElement('button');
  btnLock.className = 'tct-btn';
  btnLock.type = 'button';
  btnLock.title = '锁定鼠标穿透';
  btnLock.textContent = '锁';

  const btnClose = document.createElement('button');
  btnClose.className = 'tct-btn';
  btnClose.type = 'button';
  btnClose.title = '隐藏字幕';
  btnClose.textContent = '×';

  controls.append(btnMode, btnLock, btnClose);

  const statusBar = document.createElement('div');
  statusBar.className = 'tct-status';
  statusBar.textContent = 'WebGPU 实时字幕就绪';

  const scrollEl = document.createElement('div');
  scrollEl.className = 'tct-scroll';

  const linesEl = document.createElement('div');
  linesEl.className = 'tct-lines mode-bilingual';

  const placeholder = document.createElement('div');
  placeholder.className = 'tct-line';
  placeholder.innerHTML =
    '<div class="tct-orig">Listening to tab audio via local WebGPU ASR…</div>' +
    '<div class="tct-trans">正在监听当前网页音频（本地 WebGPU 识别中），播放视频语音即出字幕</div>';
  linesEl.appendChild(placeholder);
  scrollEl.appendChild(linesEl);

  box.append(resizeTop, resizeBottom, controls, statusBar, scrollEl);

  const unlockPill = document.createElement('button');
  unlockPill.className = 'tct-unlock-pill';
  unlockPill.type = 'button';
  unlockPill.textContent = '解锁字幕';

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

  function mountToFullscreenSafeRoot() {
    const parent = document.fullscreenElement || document.documentElement || document.body;
    if (parent && host.parentElement !== parent) {
      parent.appendChild(host);
    }
    if (!document.fullscreenElement) {
      fsPointerActive = false;
      if (fsIdleTimer) {
        clearTimeout(fsIdleTimer);
        fsIdleTimer = null;
      }
    }
    clampBoxIntoViewport();
    requestAnimationFrame(() => clampBoxIntoViewport());
    scheduleSyncBadges();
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

  function applyBadgeVisual(btn) {
    btn.classList.toggle('is-active', badgeCapturing);
    btn.classList.toggle('is-pending', !badgeCapturing && badgePendingAuth);
    if (badgeCapturing) {
      btn.title = '实时翻译字幕监听中（点击停止）';
    } else if (badgePendingAuth) {
      btn.title = '首次监听需授权：请点击浏览器右上角插件图标或按 Alt+Shift+T';
    } else {
      btn.title = '开启实时翻译字幕';
    }
  }

  function updateBadgesAppearance() {
    for (const btn of badgeMap.values()) {
      applyBadgeVisual(btn);
    }
  }

  function createBadgeButton(video) {
    const btn = document.createElement('button');
    btn.className = 'tct-video-badge';
    btn.type = 'button';
    btn.innerHTML = BADGE_SVG;
    applyBadgeVisual(btn);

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
      chrome.runtime.sendMessage({ type: 'BG_VIDEO_ICON_TOGGLE' }, (res) => {
        if (chrome.runtime.lastError) return;
        if (!res) return;
        if (!res.ok && res.code === 'NEEDS_ACTIVE_TAB') {
          badgeCapturing = false;
          badgePendingAuth = true;
          box.classList.remove('is-hidden');
          clampBoxIntoViewport();
          statusBar.classList.remove('is-empty');
          statusBar.textContent = res.error || '首次监听此页需授权：请点右上角插件图标或按 Alt+Shift+T';
          updateBadgesAppearance();
        } else if (res.ok) {
          badgePendingAuth = false;
          badgeCapturing = Boolean(res.state?.capturing);
          if (res.action === 'stopped') {
            statusBar.classList.remove('is-empty');
            statusBar.textContent = '已停止监听';
          }
          updateBadgesAppearance();
        } else if (res.error) {
          box.classList.remove('is-hidden');
          clampBoxIntoViewport();
          statusBar.classList.remove('is-empty');
          statusBar.textContent = `异常: ${res.error}`;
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
    const fsEl = document.fullscreenElement || null;
    const videos = Array.from(document.querySelectorAll('video'));
    const seen = new Set();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (const video of videos) {
      if (!isVideoAllowedInFullscreen(video, fsEl)) continue;
      if (!isVideoVisibleStyle(video)) continue;
      const rect = video.getBoundingClientRect();
      if (!isEligibleVideoRect(rect, vw, vh)) continue;

      seen.add(video);
      let btn = badgeMap.get(video);
      if (!btn) {
        btn = createBadgeButton(video);
        badgeMap.set(video, btn);
        badgesLayer.appendChild(btn);
      }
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
  document.addEventListener('fullscreenchange', mountToFullscreenSafeRoot);
  document.addEventListener('scroll', scheduleSyncBadges, { capture: true, passive: true });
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

  function checkAndEmitNativeCaption() {
    if (!nativeWatchActive) return;
    const extracted = extractNativeCaptionText(document);
    const accepted = nativeTracker.accept(extracted.text);
    if (accepted) {
      chrome.runtime
        .sendMessage({
          type: 'BG_NATIVE_CAPTION',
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
    if (!badgeCapturing || nativeWatchActive) return;
    const state = computePagePlaybackState(document.querySelectorAll('video'));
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
    if (nativeWatchActive) {
      checkAndEmitNativeCaption();
    }
  });
  if (document.documentElement) {
    domObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  const onVideoMediaEvent = (e) => {
    if (e.target && e.target.tagName === 'VIDEO') {
      schedulePlaybackSync();
    }
  };
  for (const evt of ['play', 'playing', 'pause', 'ended', 'volumechange']) {
    document.addEventListener(evt, onVideoMediaEvent, true);
  }
  setInterval(syncVideoBadges, 1000);
  syncVideoBadges();

  chrome.runtime?.sendMessage?.({ type: 'BG_GET_TAB_STATUS' }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) return;
    badgeCapturing = Boolean(res.capturing);
    updateBadgesAppearance();
  });

  function applyConfig(cfg) {
    if (!cfg) return;
    currentConfig = { ...currentConfig, ...cfg, maxLines: Math.max(currentConfig.maxLines || 20, cfg.maxLines || 20) };
    box.style.setProperty('--tct-font-size', `${currentConfig.fontSize || 18}px`);
    box.style.setProperty('--tct-bg-opacity', String(currentConfig.bgOpacity ?? 0.58));
    linesEl.className = `tct-lines mode-${currentConfig.displayMode || 'bilingual'}`;
    box.classList.toggle('is-locked', Boolean(currentConfig.locked));
    unlockPill.classList.toggle('is-visible', Boolean(currentConfig.locked) && !box.classList.contains('is-hidden'));
    trimItems();
    scheduleAutoFade();
  }

  function clearLines() {
    items.length = 0;
    renderLines();
  }

  function hideAndClear() {
    stopNativeWatch();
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
      trans.className = 'tct-trans';
      trans.textContent = item.translated || '';
      row.append(orig, trans);
      linesEl.appendChild(row);
    }
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function applyStatus(st) {
    if (!st) return;
    if (st.state === 'loading_model' && st.progress) {
      badgeCapturing = true;
      badgePendingAuth = false;
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
      statusBar.classList.remove('is-empty');
      statusBar.textContent = `加载 ${st.progress.device?.toUpperCase() || 'WebGPU'} 模型：${st.progress.percent || 0}%`;
      revealAndResetFade();
    } else if (st.state === 'loading_model') {
      badgeCapturing = true;
      badgePendingAuth = false;
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
      statusBar.classList.remove('is-empty');
      statusBar.textContent = st.message || '正在加载 WebGPU 模型…';
      revealAndResetFade();
    } else if (st.state === 'listening') {
      badgeCapturing = true;
      badgePendingAuth = false;
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
      statusBar.classList.remove('is-empty');
      statusBar.textContent =
        st.deviceUsed === 'native'
          ? '原生字幕直译中 (零GPU)'
          : `本地 ${String(st.deviceUsed || 'webgpu').toUpperCase()} 识别中`;
      revealAndResetFade();
    } else if (st.state === 'error') {
      badgeCapturing = false;
      lastSentPaused = null;
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
      statusBar.classList.remove('is-empty');
      statusBar.textContent = `异常: ${st.message || ''}`;
      revealAndResetFade();
    } else if (st.state === 'idle') {
      badgeCapturing = false;
      lastSentPaused = null;
      stopNativeWatch();
      statusBar.classList.remove('is-empty');
      statusBar.textContent = st.message || '已停止监听';
      box.classList.remove('is-faded');
      if (fadeTimer) {
        clearTimeout(fadeTimer);
        fadeTimer = null;
      }
    }
    updateBadgesAppearance();
  }

  function addCaption(cap) {
    if (!cap || !cap.original) return;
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
      const extracted = extractNativeCaptionText(document);
      sendResponse({
        ok: true,
        available: hasNativeCaptionSource(document),
        text: extracted.text,
        source: extracted.source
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
    if (msg.type === 'TCT_INIT') {
      if (msg.reset) {
        clearLines();
      }
      badgePendingAuth = false;
      badgeCapturing = Boolean(msg.state?.capturing);
      lastSentPaused = null;
      box.classList.remove('is-hidden');
      clampBoxIntoViewport();
      revealAndResetFade();
      applyConfig(msg.config);
      applyStatus(msg.state);
      updateBadgesAppearance();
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
