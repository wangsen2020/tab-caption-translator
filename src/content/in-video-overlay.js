export const IN_VIDEO_HOST_ATTR = 'data-captrans-in-video-host';

const CC_OVERLAY_SELECTORS = ['.vjs-text-track-display', '[data-testid="videoPlayer"] [role="status"]'];

const IN_VIDEO_STYLES = `
  * { box-sizing: border-box; }
  .captrans-stage {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: var(--captrans-bottom, 52px);
    max-width: 94%;
    width: max-content;
    pointer-events: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    transition: bottom 0.16s ease;
  }
  .captrans-stage.is-hidden {
    display: none;
  }
  .captrans-card {
    padding: 6px 12px;
    border-radius: 8px;
    background: rgba(12, 18, 30, var(--captrans-bg-opacity, 0.58));
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
    font-family: 'Microsoft YaHei UI', 'Segoe UI', system-ui, sans-serif;
    max-width: 100%;
    word-break: break-word;
    text-wrap: balance;
  }
  .captrans-card.is-caption {
    background: rgba(8, 12, 20, var(--captrans-bg-opacity, 0.58));
    padding: 7px 16px;
    min-width: min(74%, 430px);
    box-shadow: none;
  }
  .captrans-card.is-empty {
    display: none;
  }
  .captrans-status {
    font-size: clamp(11px, 1.9cqw, 14px);
    color: #7dd3fc;
    line-height: 1.3;
    margin-bottom: 2px;
  }
  .captrans-status.is-empty {
    display: none;
  }
  .captrans-orig,
  .captrans-trans {
    font-size: var(--captrans-font-size, 18px);
  }
  .captrans-orig {
    line-height: 1.3;
    color: rgba(226, 232, 240, 0.92);
    text-shadow: -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000;
    margin-bottom: 2px;
  }
  .captrans-orig.is-empty {
    display: none;
  }
  .captrans-trans {
    font-weight: 700;
    line-height: 1.35;
    color: #ffffff;
    text-shadow:
      -1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
       1.5px -1.5px 0 rgba(5, 10, 20, 0.95),
      -1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
       1.5px  1.5px 0 rgba(5, 10, 20, 0.95),
       0 2px 8px rgba(0, 0, 0, 0.55);
  }
  .captrans-trans.is-empty {
    display: none;
  }
  .captrans-stage.mode-bilingual .duplicate,
  .captrans-stage.mode-translated .captrans-orig {
    display: none;
  }
  .captrans-stage.mode-original .captrans-trans {
    display: none;
  }
`;

export class InVideoOverlay {
  constructor() {
    /** @type {WeakMap<HTMLElement, { host: HTMLElement, prevPosition: string, modifiedPosition: boolean }>} */
    this._containerMeta = new WeakMap();
    /** @type {HTMLVideoElement | null} */
    this._video = null;
    /** @type {HTMLElement | null} */
    this._container = null;
    /** @type {HTMLElement | null} */
    this._host = null;
    /** @type {ResizeObserver | null} */
    this._resizeObserver = null;
    this._bottomOffset = 52;
    this._displayMode = 'bilingual';
    this._bgOpacity = 0.58;
    this._fontSize = 18;
    this._scaleFullscreen = false;
    this._inlineSizes = new WeakMap();
    this._scale = 1;
    this._visible = true;
    this._lastOriginal = '';
    this._lastTranslated = '';
    this._statusText = '';
    /** @type {TextTrack[]} */
    this._suppressedTracks = [];
    /** @type {Array<{ el: HTMLElement, prevOpacity: string }>} */
    this._suppressedCcNodes = [];

    this._initDom();
  }

  _suppressNativeSubtitles(video, container) {
    this._restoreNativeSubtitles();

    if (video?.textTracks) {
      for (const track of video.textTracks) {
        if (!track || track.label === 'CapTrans') continue;
        if (track.mode === 'showing') {
          try {
            track.mode = 'hidden';
            this._suppressedTracks.push(track);
          } catch {
            // ignore
          }
        }
      }
    }

    if (container && typeof container.querySelectorAll === 'function') {
      for (const sel of CC_OVERLAY_SELECTORS) {
        const nodes = container.querySelectorAll(sel);
        for (const el of nodes || []) {
          if (!el?.style) continue;
          this._suppressedCcNodes.push({ el, prevOpacity: el.style.opacity || '' });
          el.style.opacity = '0';
        }
      }
    }
  }

  _restoreNativeSubtitles() {
    for (const track of this._suppressedTracks) {
      try {
        track.mode = 'showing';
      } catch {
        // ignore
      }
    }
    this._suppressedTracks = [];

    for (const entry of this._suppressedCcNodes) {
      try {
        entry.el.style.opacity = entry.prevOpacity;
      } catch {
        // ignore
      }
    }
    this._suppressedCcNodes = [];
  }

  _initDom() {
    const host = document.createElement('div');
    host.setAttribute(IN_VIDEO_HOST_ATTR, 'true');
    host.style.cssText = 'position:absolute;pointer-events:none;z-index:20;overflow:visible;container-type:size;';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = IN_VIDEO_STYLES;

    const stage = document.createElement('div');
    stage.className = 'captrans-stage mode-bilingual';

    const card = document.createElement('div');
    card.className = 'captrans-card is-empty';

    const statusEl = document.createElement('div');
    statusEl.className = 'captrans-status is-empty';

    const origEl = document.createElement('div');
    origEl.className = 'captrans-orig is-empty';

    const transEl = document.createElement('div');
    transEl.className = 'captrans-trans is-empty';

    card.append(statusEl, origEl, transEl);
    stage.appendChild(card);
    shadow.append(style, stage);

    this._host = host;
    this._stage = stage;
    this._card = card;
    this._statusEl = statusEl;
    this._origEl = origEl;
    this._transEl = transEl;
  }

  attach(video, container, bottomOffset = 52) {
    if (!video || !container) return;

    if (this._video === video && this._container === container) {
      // A framework may reconcile the player children without replacing the video.
      if (this._host.parentElement !== container) container.appendChild(this._host);
      this.setBottomOffset(bottomOffset);
      this.syncLayout();
      return;
    }

    this.detach({ preserveCaption: this._video === video });

    const meta = this._containerMeta.get(container) || {
      host: this._host,
      prevPosition: container.style?.position || '',
      modifiedPosition: false
    };

    if (typeof globalThis.getComputedStyle === 'function') {
      try {
        const cs = globalThis.getComputedStyle(container);
        if (cs && cs.position === 'static') {
          meta.prevPosition = container.style?.position || '';
          container.style.position = 'relative';
          meta.modifiedPosition = true;
        }
      } catch {
        // Ignore style read errors
      }
    }
    meta.host = this._host;
    this._containerMeta.set(container, meta);

    if (typeof container.querySelectorAll === 'function') {
      const staleHosts = container.querySelectorAll(`[${IN_VIDEO_HOST_ATTR}="true"]`);
      for (const stale of staleHosts) {
        if (stale !== this._host && typeof stale.remove === 'function') {
          stale.remove();
        }
      }
    }

    if (this._host.parentElement !== container && typeof container.appendChild === 'function') {
      container.appendChild(this._host);
    }

    this._video = video;
    this._container = container;
    this._suppressNativeSubtitles(video, container);
    this.setBottomOffset(bottomOffset);
    this._applyConfigStyles();
    this.syncLayout();

    if (typeof globalThis.ResizeObserver === 'function') {
      this._resizeObserver = new globalThis.ResizeObserver(() => {
        this.syncLayout();
      });
      try {
        this._resizeObserver.observe(video);
        this._resizeObserver.observe(container);
      } catch {
        // Ignore observe errors on mock nodes
      }
    }
  }

  detach({ preserveCaption = false } = {}) {
    if (this._resizeObserver) {
      try {
        this._resizeObserver.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this._resizeObserver = null;
    }

    if (!preserveCaption) this.clear();
    this._restoreNativeSubtitles();

    if (this._host && typeof this._host.remove === 'function') {
      this._host.remove();
    }

    if (this._container) {
      const meta = this._containerMeta.get(this._container);
      if (meta?.modifiedPosition && this._container.style) {
        this._container.style.position = meta.prevPosition;
        meta.modifiedPosition = false;
        this._containerMeta.set(this._container, meta);
      }
    }

    this._video = null;
    this._container = null;
  }

  setBottomOffset(px) {
    const val = Number.isFinite(Number(px)) ? Math.max(0, Math.round(Number(px))) : 52;
    this._bottomOffset = val;
    this._stage.style.setProperty('--captrans-bottom', `${val}px`);
  }

  setConfig(cfg) {
    if (!cfg) return;
    if (cfg.displayMode === 'bilingual' || cfg.displayMode === 'translated' || cfg.displayMode === 'original') {
      this._displayMode = cfg.displayMode;
    }
    if (typeof cfg.scaleFullscreen === 'boolean') this._scaleFullscreen = cfg.scaleFullscreen;
    if (Number.isFinite(Number(cfg.fontSize))) {
      this._fontSize = Math.max(13, Math.min(36, Number(cfg.fontSize)));
    }
    if (Number.isFinite(Number(cfg.bgOpacity))) {
      this._bgOpacity = Math.max(0, Math.min(1, Number(cfg.bgOpacity)));
    }
    this._applyConfigStyles();
    this._syncCardEmpty();
  }

  _applyConfigStyles() {
    this._stage.className = `captrans-stage mode-${this._displayMode}${this._visible ? '' : ' is-hidden'}`;
    this._stage.style.setProperty('--captrans-bg-opacity', String(this._bgOpacity));
    this._applyFontSize();
    this._stage.style.setProperty('--captrans-bottom', `${this._bottomOffset}px`);
  }

  _syncCardEmpty() {
    const hasStatus = Boolean(this._statusText);
    const hasOrig = Boolean(this._lastOriginal) && this._displayMode !== 'translated';
    const hasTrans = Boolean(this._lastTranslated) && this._displayMode !== 'original';
    const hasCaption = hasOrig || hasTrans;
    this._card.classList.toggle('is-caption', hasCaption);
    this._card.classList.toggle('is-empty', !hasStatus && !hasCaption);
  }

  setCaption({ original = '', translated = '', replay = false } = {}) {
    this._card.setAttribute('data-source', replay ? 'timeline' : 'live');
    clearTimeout(this._statusTimer);
    this._lastOriginal = String(original || '').trim();
    this._lastTranslated = String(translated || '').trim();
    this._statusText = '';
    this._statusEl.textContent = '';
    this._statusEl.classList.add('is-empty');

    this._origEl.textContent = this._lastOriginal;
    this._origEl.classList.toggle('is-empty', !this._lastOriginal);

    this._transEl.classList.toggle('duplicate', this._lastTranslated === this._lastOriginal);
    this._transEl.textContent = this._lastTranslated;
    this._transEl.classList.toggle('is-empty', !this._lastTranslated);

    this._syncCardEmpty();
  }

  showListening(text) {
    if (this._listeningShown || this._lastOriginal || this._lastTranslated) return;
    this._listeningShown = true;
    this.setStatus(text);
    this._statusTimer = setTimeout(() => this.setStatus(''), 2500);
  }

  setStatus(text) {
    clearTimeout(this._statusTimer);
    this._statusText = String(text || '').trim();
    this._statusEl.textContent = this._statusText;
    this._statusEl.classList.toggle('is-empty', !this._statusText);
    this._syncCardEmpty();
  }

  clear() {
    this._card.removeAttribute?.('data-source');
    clearTimeout(this._statusTimer);
    this._listeningShown = false;
    this._lastOriginal = '';
    this._lastTranslated = '';
    this._statusText = '';
    this._statusEl.textContent = '';
    this._statusEl.classList.add('is-empty');
    this._origEl.textContent = '';
    this._origEl.classList.add('is-empty');
    this._transEl.textContent = '';
    this._transEl.classList.add('is-empty');
    this._card.classList.remove('is-caption');
    this._card.classList.add('is-empty');
  }

  setVisible(visible) {
    this._visible = Boolean(visible);
    this._stage.classList.toggle('is-hidden', !this._visible);
  }

  rememberInlineSize(video, rect) {
    if (rect.width > 0 && rect.height > 0) {
      this._inlineSizes.set(video, { width: rect.width, height: rect.height });
    }
  }

  _applyFontSize() {
    const px = Math.round(this._fontSize * (this._scaleFullscreen ? this._scale : 1));
    this._stage.style.setProperty('--captrans-font-size', px + 'px');
  }

  syncLayout() {
    if (!this._video || !this._container || !this._host) return;
    if (
      typeof this._video.getBoundingClientRect !== 'function' ||
      typeof this._container.getBoundingClientRect !== 'function'
    ) {
      return;
    }
    const vRect = this._video.getBoundingClientRect();
    const cRect = this._container.getBoundingClientRect();
    if (!vRect || !cRect || vRect.width <= 0 || vRect.height <= 0) return;

    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fs) this.rememberInlineSize(this._video, vRect);
    const base = this._inlineSizes.get(this._video);
    // Fit both axes so letterboxing a portrait video does not inflate the text.
    this._scale = fs && (fs === this._container || fs.contains?.(this._video))
      ? Math.max(1, base ? Math.min(vRect.width / base.width, vRect.height / base.height) : vRect.height / 540)
      : 1;
    this._applyFontSize();

    const left = Math.round(vRect.left - cRect.left - (this._container.clientLeft || 0) + (this._container.scrollLeft || 0));
    const top = Math.round(vRect.top - cRect.top - (this._container.clientTop || 0) + (this._container.scrollTop || 0));
    const width = Math.round(vRect.width);
    const height = Math.round(vRect.height);

    this._host.style.left = `${left}px`;
    this._host.style.top = `${top}px`;
    this._host.style.width = `${width}px`;
    this._host.style.height = `${height}px`;
  }

  isAttached() {
    return Boolean(this._video && this._container && this._host?.parentElement);
  }

  getAttachedVideo() {
    return this._video;
  }

  getAttachedContainer() {
    return this._container;
  }
}
