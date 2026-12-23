import test from 'node:test';
import { normalizeConfig } from '../src/core/config.js';
import assert from 'node:assert/strict';
import { mediaIdentity, timelineKey, cueAt, TimelineReader } from '../src/core/video-timeline.js';

test('same X and LinkedIn media survive URL rotation, unrelated videos and translations stay isolated', () => {
  const x = mediaIdentity({ poster: 'https://pbs.twimg.com/amplify_video_thumb/123/img/a.jpg' }, 'x');
  assert.equal(x, 'x:media:123');
  assert.equal(mediaIdentity({ currentSrc: 'https://video.twimg.com/amplify_video/123/vid/b.mp4' }, 'x'), x);
  const li = (id, token) => mediaIdentity({ currentSrc: 'blob:temp', parentElement: {
    querySelector: () => ({ src: `https://dms.licdn.com/playlist/vid/v2/${id}/thumbnail?a=${token}` })
  } }, 'linkedin');
  assert.equal(li('A', 1), 'linkedin:media:A');
  assert.equal(li('A', 1), li('A', 2));
  assert.notEqual(li('A', 1), li('B', 1));
  assert.equal(mediaIdentity({ currentSrc: 'blob:temp' }, 'linkedin', '/feed/'), '');
  assert.equal(timelineKey('', {}), '');
  assert.notEqual(timelineKey(x, { targetLang: 'zh' }), timelineKey(x, { targetLang: 'fr' }));
  assert.notEqual(timelineKey(x, { translatorProvider: 'auto' }), timelineKey(x, { translatorProvider: 'ollama' }));
});

test('seek discards stale reads, reuses covered spans and leaves gaps available to recognition', async () => {
  const pending = [];
  let ready = 0;
  const reader = new TimelineReader(() => new Promise(resolve => pending.push(resolve)), () => ready++);
  reader.reset('x');
  reader.refresh(42);
  reader.reset('x');
  reader.refresh(0);
  reader.refresh(0.1);
  assert.equal(pending.length, 2);
  const cues = [{ start: 0, end: 2 }, { start: 3, end: 5 }];
  pending[1]({ cues, until: 20 });
  pending[0]({ cues: [], until: 62 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, 1);
  assert.equal(cueAt(reader.cues, 0), cues[0]);
  assert.equal(cueAt(reader.cues, 2), null);
  assert.equal(cueAt(reader.cues, 3.5), cues[1]);
  assert.equal(cueAt(reader.cues, 5), null);
  reader.refresh(16);
  assert.equal(pending.length, 2);
  reader.refresh(18);
  assert.equal(pending.length, 3);
  reader.reset('');
  assert.equal(cueAt(reader.cues, 0), null);
});
import {
  CAPTRANS_TRACK_LABEL,
  computeVisibleArea,
  computeVisibleRatio,
  videoScope,
  extractVideoNativeTrack,
  resolveSelectedVideo,
  selectActiveVideo
} from '../src/content/video-adapters/types.js';

test('a badge stays with its media across paused players, node reuse and fullscreen', () => {
  const selected = { id: 'long', paused: true, muted: true };
  const nearby = { id: 'short', paused: false, muted: false };
  const videos = [nearby, selected];
  const root = { contains: node => videos.includes(node), querySelectorAll: () => videos };
  const resolve = fs => resolveSelectedVideo(root, selected, 'long', v => v.id, fs);
  assert.equal(resolve(), selected);
  assert.equal(resolve(nearby), null);
  selected.id = 'replacement';
  assert.equal(resolve(), null);
  const moved = { id: 'long' };
  videos.push(moved);
  assert.equal(resolve(moved), moved);
  videos.splice(1);
  assert.equal(resolve(), null);
});
import { xVideoAdapter } from '../src/content/video-adapters/x.js';
import { linkedinVideoAdapter } from '../src/content/video-adapters/linkedin.js';
import { getPlatformAdapter } from '../src/content/video-adapters/index.js';
import { IN_VIDEO_HOST_ATTR, InVideoOverlay } from '../src/content/in-video-overlay.js';
import { TextTrackFallback } from '../src/content/text-track-fallback.js';
import {
  ElementAudioCapturer,
  canCaptureVideoElement,
  decodeInt16Base64ToFloat32,
  encodeFloat32ToInt16Base64
} from '../src/content/element-audio-capture.js';
import { extractNativeCaptionText, hasNativeCaptionSource } from '../src/core/native-captions.js';

function makeMockElement(tagName, attrs = {}) {
  const classes = new Set();
  const children = [];
  let _textContent = '';
  const styleProps = {};

  const el = {
    tagName: tagName.toUpperCase(),
    attributes: { ...attrs },
    parentElement: null,
    children,
    style: new Proxy(styleProps, {
      get(target, prop) {
        if (prop === 'setProperty') {
          return (k, v) => {
            target[k] = String(v);
          };
        }
        if (prop === 'getPropertyValue') {
          return (k) => target[k] || '';
        }
        return target[prop] || '';
      },
      set(target, prop, value) {
        if (prop === 'cssText') {
          for (const part of String(value).split(';')) {
            const idx = part.indexOf(':');
            if (idx > 0) {
              target[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
            }
          }
          return true;
        }
        target[prop] = value;
        return true;
      }
    }),
    classList: {
      add(...names) {
        for (const n of names) if (n) classes.add(n);
      },
      remove(...names) {
        for (const n of names) classes.delete(n);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) {
        return classes.has(name);
      }
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(val) {
      classes.clear();
      for (const n of String(val || '').split(/\s+/)) {
        if (n) classes.add(n);
      }
    },
    get textContent() {
      return _textContent;
    },
    set textContent(val) {
      _textContent = String(val ?? '');
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    appendChild(child) {
      if (child.parentElement && child.parentElement !== this) {
        child.remove();
      }
      child.parentElement = this;
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    querySelectorAll(selector) {
      const m = selector.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
      if (!m) return [];
      const [, attr, val] = m;
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (ch.attributes?.[attr] === val) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    attachShadow() {
      const shadowRoot = makeMockElement('shadow-root');
      this.shadowRoot = shadowRoot;
      return shadowRoot;
    },
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
    },
    isConnected: true
  };
  return el;
}

function withMockDom(fn) {
  const prevDoc = globalThis.document;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevVTTCue = globalThis.VTTCue;

  const observerInstances = [];

  globalThis.document = {
    body: makeMockElement('body'),
    createElement: (tag) => makeMockElement(tag)
  };
  globalThis.getComputedStyle = (el) => el._computedStyle || { position: 'static', display: 'block', visibility: 'visible', opacity: '1', overflow: 'visible', overflowY: 'visible' };
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      observerInstances.push(this);
    }
    observe(target) {
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this.cb();
    }
  };
  globalThis.VTTCue = class MockVTTCue {
    constructor(startTime, endTime, text) {
      this.startTime = startTime;
      this.endTime = endTime;
      this.text = text;
    }
  };

  try {
    return fn({ observerInstances });
  } finally {
    globalThis.document = prevDoc;
    globalThis.getComputedStyle = prevGetComputedStyle;
    globalThis.ResizeObserver = prevResizeObserver;
    globalThis.VTTCue = prevVTTCue;
  }
}

test('platform adapter matching resolves X, Twitter, LinkedIn, and returns null elsewhere', () => {
  assert.equal(getPlatformAdapter({ hostname: 'x.com' }), xVideoAdapter);
  assert.equal(getPlatformAdapter({ hostname: 'twitter.com' }), xVideoAdapter);
  assert.equal(getPlatformAdapter({ hostname: 'mobile.x.com' }), xVideoAdapter);
  assert.equal(getPlatformAdapter({ hostname: 'www.linkedin.com' }), linkedinVideoAdapter);
  assert.equal(getPlatformAdapter({ hostname: 'linkedin.com' }), linkedinVideoAdapter);
  assert.equal(getPlatformAdapter({ hostname: 'www.youtube.com' }), null);
  assert.equal(getPlatformAdapter({ hostname: 'www.bilibili.com' }), null);
});

test('a visible media dialog isolates the feed until it closes', () => {
  const dialog = { closest: () => null, getClientRects: () => [{}], querySelector: () => ({}) };
  const root = { querySelectorAll: () => [dialog] };
  assert.equal(videoScope(root), dialog);
  dialog.closest = () => ({ inert: true });
  assert.equal(videoScope(root), root);
  dialog.closest = () => null;
  dialog.getClientRects = () => [];
  assert.equal(videoScope(root), root);
});

test('xVideoAdapter and linkedinVideoAdapter resolve containers and bottom offsets', () => {
  withMockDom(() => {
    const xPlayer = makeMockElement('div');
    xPlayer._rect = { left: 0, top: 0, right: 600, bottom: 340, width: 600, height: 340 };
    const xComponent = makeMockElement('div');
    xComponent._rect = { left: 0, top: 0, right: 600, bottom: 340, width: 600, height: 340 };
    const xVideo = makeMockElement('video');
    xVideo._rect = { left: 0, top: 0, right: 600, bottom: 340, width: 600, height: 340 };
    xPlayer.appendChild(xVideo);
    assert.equal(xVideoAdapter.getContainer(xVideo), xPlayer);
    assert.equal(xVideoAdapter.getBottomOffset(xVideo, { isFullscreen: false, containerRect: { height: 340 } }), 52);
    assert.equal(xVideoAdapter.getBottomOffset(xVideo, { isFullscreen: true, containerRect: { height: 1080 } }), 84);
    assert.equal(xVideoAdapter.getBottomOffset(xVideo, { isFullscreen: false, containerRect: { height: 200 } }), 32);
    assert.equal(xVideoAdapter.getBottomOffset(xVideo, { isFullscreen: false, controlsVisible: false, containerRect: { height: 340 } }), 12);
    assert.equal(xVideoAdapter.getBottomOffset(xVideo, { isFullscreen: true, controlsVisible: false, containerRect: { height: 1080 } }), 28);

    // Clipped overflow:hidden wrapper shorter than video should walk up to parent
    const clipped = makeMockElement('div');
    clipped._computedStyle = { overflow: 'hidden', overflowY: 'hidden', position: 'relative' };
    clipped._rect = { left: 0, top: 0, right: 600, bottom: 200, width: 600, height: 200 };
    xComponent.appendChild(clipped);
    clipped.appendChild(xVideo);
    xVideo.closest = (sel) => (sel === '[data-testid="videoPlayer"]' ? clipped : sel === '[data-testid="videoComponent"]' ? xComponent : null);
    assert.equal(xVideoAdapter.getContainer(xVideo), xComponent);

    const liContainer = makeMockElement('div');
    const liVideo = makeMockElement('video');
    liContainer._rect = liVideo._rect = xVideo._rect;
    liContainer.appendChild(liVideo);
    liVideo.closest = (sel) => (sel === '.feed-shared-update-v2__content' ? liContainer : null);
    assert.equal(linkedinVideoAdapter.getContainer(liVideo), liContainer);
    assert.equal(linkedinVideoAdapter.getBottomOffset(liVideo, { isFullscreen: false, containerRect: { height: 400 } }), 58);
    assert.equal(linkedinVideoAdapter.getBottomOffset(liVideo, { isFullscreen: true, containerRect: { height: 1080 } }), 88);
    assert.equal(linkedinVideoAdapter.getBottomOffset(liVideo, { isFullscreen: false, containerRect: { height: 200 } }), 36);
    assert.equal(linkedinVideoAdapter.getBottomOffset(liVideo, { isFullscreen: false, controlsVisible: false, containerRect: { height: 400 } }), 46);
    assert.equal(linkedinVideoAdapter.getBottomOffset(liVideo, { isFullscreen: true, controlsVisible: false, containerRect: { height: 1080 } }), 52);
  });
});

test('selectActiveVideo enforces audible priority, manualTrigger fallback, and viewport/fullscreen rules', () => {
  const makeVid = ({ paused = false, ended = false, muted = false, volume = 1, rect }) => ({
    paused,
    ended,
    muted,
    volume,
    isConnected: true,
    getBoundingClientRect: () => rect
  });

  const smallAudible = makeVid({
    muted: false,
    rect: { left: 10, top: 10, right: 310, bottom: 210, width: 300, height: 200 }
  });
  const bigMuted = makeVid({
    muted: true,
    rect: { left: 10, top: 220, right: 610, bottom: 620, width: 600, height: 400 }
  });
  const offscreenAudible = makeVid({
    muted: false,
    rect: { left: 10, top: -800, right: 610, bottom: -400, width: 600, height: 400 }
  });
  const pausedAudible = makeVid({
    paused: true,
    muted: false,
    rect: { left: 10, top: 10, right: 810, bottom: 510, width: 800, height: 500 }
  });

  assert.equal(computeVisibleArea(offscreenAudible.getBoundingClientRect(), 1280, 720), 0);
  assert.equal(computeVisibleRatio(smallAudible.getBoundingClientRect(), 1280, 720), 1);

  // Audible playing video wins over larger muted video
  assert.equal(
    selectActiveVideo([pausedAudible, offscreenAudible, bigMuted, smallAudible], {
      viewportWidth: 1280,
      viewportHeight: 720
    }),
    smallAudible
  );

  // When all playing videos are muted: returns null without manualTrigger, picks largest with manualTrigger
  assert.equal(
    selectActiveVideo([bigMuted], { manualTrigger: false, viewportWidth: 1280, viewportHeight: 720 }),
    null
  );
  assert.equal(
    selectActiveVideo([bigMuted], { manualTrigger: true, viewportWidth: 1280, viewportHeight: 720 }),
    bigMuted
  );

  // Offscreen video must return null even if IntersectionObserver map holds a stale ratio
  const staleRatios = new Map([[offscreenAudible, 1]]);
  assert.equal(
    selectActiveVideo([offscreenAudible], {
      manualTrigger: true,
      visibleRatios: staleRatios,
      viewportWidth: 1280,
      viewportHeight: 720
    }),
    null
  );

  // Fullscreen isolation
  const wrapper = { contains: (node) => node === bigMuted };
  assert.equal(
    selectActiveVideo([smallAudible, bigMuted], {
      manualTrigger: true,
      fullscreenElement: wrapper,
      viewportWidth: 1280,
      viewportHeight: 720
    }),
    bigMuted
  );
});

test('InVideoOverlay mounts Shadow DOM, avoids duplicates, restores position, and disconnects ResizeObserver', () => {
  withMockDom(({ observerInstances }) => {
    const overlay = new InVideoOverlay();
    const container1 = makeMockElement('div');
    container1._computedStyle = { position: 'static' };
    container1._rect = { left: 100, top: 100, right: 700, bottom: 440, width: 600, height: 340 };
    const video1 = makeMockElement('video');
    video1._rect = { left: 120, top: 100, right: 680, bottom: 440, width: 560, height: 340 };

    overlay.attach(video1, container1, 52);
    assert.equal(overlay.isAttached(), true);
    assert.equal(container1.style.position, 'relative');
    assert.equal(container1.querySelectorAll(`[${IN_VIDEO_HOST_ATTR}="true"]`).length, 1);

    // Both lines use the user's fixed font size even when the player enters fullscreen.
    const styleNode = overlay._host.shadowRoot.children[0];
    assert.equal(overlay._host.style.getPropertyValue('container-type'), 'size');
    assert.match(styleNode.textContent, /\.captrans-orig,\s*\.captrans-trans\s*\{\s*font-size:\s*var\(--captrans-font-size, 18px\)/);
    overlay.setConfig({ fontSize: 21 });

    // Aligns host to video rect relative to container
    assert.equal(overlay._host.style.left, '20px');
    assert.equal(overlay._host.style.width, '560px');

    // Re-attaching to same video/container does not duplicate host or create a second observer
    overlay.attach(video1, container1, 64);
    assert.equal(container1.querySelectorAll(`[${IN_VIDEO_HOST_ATTR}="true"]`).length, 1);
    assert.equal(observerInstances.length, 1);
    assert.equal(overlay._stage.style.getPropertyValue('--captrans-bottom'), '64px');

    overlay._host.remove();
    overlay.attach(video1, container1, 64);
    assert.equal(overlay._host.parentElement, container1);
    assert.equal(observerInstances.length, 1);

    // Caption & displayMode toggling
    overlay.setCaption({ original: 'Hello', translated: '你好' });
    assert.equal(overlay._origEl.textContent, 'Hello');
    assert.equal(overlay._transEl.textContent, '你好');
    const captionStyle = styleNode.textContent.match(/\.captrans-card\.is-caption\s*\{([^}]+)\}/)[1];
    assert.match(captionStyle, /background: rgba\(8, 12, 20, var\(--captrans-bg-opacity, 0\.58\)\)/);
    assert.doesNotMatch(captionStyle, /backdrop-filter/);
    for (const bgOpacity of [0, 0.35, 0.58, 0.9, 1]) {
      overlay.setConfig({ bgOpacity });
      assert.equal(overlay._stage.style.getPropertyValue('--captrans-bg-opacity'), String(bgOpacity));
    }
    const fullscreen = makeMockElement('div');
    fullscreen._rect = container1._rect;
    const inlineRect = video1._rect;
    document.fullscreenElement = fullscreen;
    video1._rect = { ...inlineRect, width: inlineRect.width * 3, height: inlineRect.height * 2 };
    assert.equal(normalizeConfig({}).scaleFullscreen, false);
    overlay.attach(video1, fullscreen, 84);
    assert.equal(overlay._host.parentElement, fullscreen);
    assert.equal(overlay._stage.style.getPropertyValue('--captrans-font-size'), '21px');
    assert.equal(overlay._origEl.textContent, 'Hello');
    const size = () => overlay._stage.style.getPropertyValue('--captrans-font-size');
    overlay.setConfig(normalizeConfig({ fontSize: 21, scaleFullscreen: true }));
    assert.equal(size(), '42px');
    overlay.setConfig({ scaleFullscreen: false });
    assert.equal(size(), '21px');
    overlay.setConfig({ scaleFullscreen: true });
    document.fullscreenElement = null;
    video1._rect = inlineRect;
    overlay.attach(video1, container1, 52);
    assert.equal(size(), '21px');
    assert.equal(overlay._host.parentElement, container1);
    assert.equal(overlay._transEl.textContent, '你好');
    overlay.setConfig({ displayMode: 'translated' });
    assert.equal(overlay._stage.classList.contains('mode-translated'), true);

    // Detach restores container position, clears text, and disconnects ResizeObserver
    overlay.detach();
    assert.equal(overlay.isAttached(), false);
    assert.equal(container1.style.position, '');
    assert.equal(observerInstances[0].disconnected, true);
    assert.equal(overlay._origEl.textContent, '');
    assert.equal(overlay._transEl.textContent, '');
  });
});

test('TextTrackFallback reuses one CapTrans TextTrack and native-captions skips it', () => {
  withMockDom(() => {
    const cues = [];
    const addedTracks = [];
    const video = {
      currentTime: 12,
      textTracks: addedTracks,
      addTextTrack(kind, label, language) {
        const track = {
          kind,
          label,
          language,
          mode: 'disabled',
          cues,
          activeCues: cues,
          addCue(cue) {
            cues.push(cue);
          },
          removeCue(cue) {
            const idx = cues.indexOf(cue);
            if (idx >= 0) cues.splice(idx, 1);
          }
        };
        addedTracks.push(track);
        return track;
      }
    };

    const fallback = new TextTrackFallback();
    fallback.attach(video, 'zh-CN');
    assert.equal(addedTracks.length, 1);
    assert.equal(addedTracks[0].label, CAPTRANS_TRACK_LABEL);
    assert.equal(addedTracks[0].mode, 'showing');

    assert.equal(fallback.pushCaption({ original: 'Hi', translated: '你好', displayMode: 'bilingual' }), true);
    assert.equal(cues.length, 1);
    assert.equal(cues[0].text, 'Hi\n你好');
    assert.equal(cues[0].startTime, 12);
    assert.equal(cues[0].endTime, 17);

    // Re-attaching reuses existing track
    fallback.attach(video, 'zh-CN');
    assert.equal(addedTracks.length, 1);

    // Self-feedback guard: extractVideoNativeTrack and native-captions MUST ignore CapTrans track
    const mockDoc = {
      querySelectorAll(sel) {
        return sel === 'video' ? [video] : [];
      }
    };
    assert.deepEqual(extractNativeCaptionText(mockDoc), { text: '', source: '' });
    assert.equal(hasNativeCaptionSource(mockDoc), false);
    assert.equal(extractVideoNativeTrack(video).available, false);

    // Real native track on same video IS extracted
    addedTracks.push({
      kind: 'captions',
      label: 'English',
      mode: 'showing',
      activeCues: [{ text: '<i>Real</i> caption' }]
    });
    assert.deepEqual(extractVideoNativeTrack(video, [], 'x-native').text, 'Real caption');
    assert.deepEqual(extractNativeCaptionText(mockDoc), { text: 'Real caption', source: 'textTrack' });

    fallback.detach();
    assert.equal(cues.length, 0);
    assert.equal(addedTracks[0].mode, 'hidden');
    assert.equal(fallback.isActive(), false);
  });
});

test('InVideoOverlay suppresses native showing textTracks on attach and restores on detach', () => {
  withMockDom(() => {
    const nativeTrack = { kind: 'captions', label: 'English', mode: 'showing' };
    const capTransTrack = { kind: 'subtitles', label: CAPTRANS_TRACK_LABEL, mode: 'showing' };
    const container = makeMockElement('div');
    const video = makeMockElement('video');
    video.textTracks = [nativeTrack, capTransTrack];

    const overlay = new InVideoOverlay();
    overlay.attach(video, container, 12);
    assert.equal(nativeTrack.mode, 'hidden');
    assert.equal(capTransTrack.mode, 'showing');

    overlay.setCaption({ original: 'Hello', translated: '你好' });
    assert.equal(overlay._card.classList.contains('is-caption'), true);

    overlay.detach();
    assert.equal(nativeTrack.mode, 'showing');
    assert.equal(overlay._card.classList.contains('is-caption'), false);
  });
});

test('element audio capture helpers round-trip Int16 base64 PCM and detect captureStream', () => {
  assert.equal(canCaptureVideoElement({ captureStream: () => ({}) }), true);
  assert.equal(canCaptureVideoElement({ mozCaptureStream: () => ({}) }), true);
  assert.equal(canCaptureVideoElement({}), false);

  const src = new Float32Array([0, 0.25, -0.5, 0.9, -0.9]);
  const b64 = encodeFloat32ToInt16Base64(src);
  assert.ok(b64.length > 0);
  const decoded = decodeInt16Base64ToFloat32(b64);
  assert.equal(decoded.length, src.length);
  for (let i = 0; i < src.length; i++) {
    assert.ok(Math.abs(decoded[i] - src[i]) < 0.001, `index ${i}: ${decoded[i]} vs ${src[i]}`);
  }
});

test('direct video capture keeps a pending track retry and segments quiet speech and continuous audio', () => {
  const capture = new ElementAudioCapturer();
  let connections = 0;
  const video = Object.assign(new EventTarget(), {
    captureStream() {
      connections++;
      return { getAudioTracks: () => [] };
    }
  });
  try {
    for (let i = 0; i < 10; i++) capture.attachVideo(video, { vadThreshold: 0.012, maxSegmentMs: 6500 });
    assert.equal(connections, 1);
    const feed = (level, frames) => Array.from({ length: frames }, () =>
      capture._vad.push(new Float32Array(640).fill(level)).segments
    ).flat();
    assert.equal(feed(0, 10).length, 0);
    feed(0.009, 9);
    assert.equal(feed(0, 8).length, 1);
    assert.equal(feed(0.05, 55).length, 1);
  } finally {
    capture.stop();
  }
  assert.equal(capture._retryTimer, null);
});

test('direct capture isolates replay deduplication and only notifies idle on explicit stop', async () => {
  const { build } = await import('esbuild');
  const { runInNewContext } = await import('node:vm');
  const result = await build({
    entryPoints: ['src/offscreen/offscreen.js'],
    bundle: true,
    write: false,
    plugins: [{
      name: 'mock-local-asr',
      setup(builder) {
        builder.onLoad({ filter: /asr-engine\.js$/ }, () => ({
          contents: "export class AsrEngine { async ensureLoaded() { return {deviceUsed:'webgpu'} } async transcribe() { return {text:'Same sentence.'} } async dispose() {} }"
        }));
        builder.onLoad({ filter: /silero-vad\.js$/ }, () => ({
          contents: "export class SileroVadFilter { isLoaded() { return false; } async analyzeSpeech(a) { return { hasSpeech: true, trimmedAudio: a }; } async dispose() {} }"
        }));
      }
    }]
  });
  let receive;
  const states = [];
  const transcripts = [];
  runInNewContext(result.outputFiles[0].text, {
    setInterval, clearInterval, atob,
    chrome: { runtime: {
      onMessage: { addListener(fn) { receive = fn; } },
      async sendMessage(msg) {
        if (msg.type === 'OFFSCREEN_TRANSCRIPT') transcripts.push(msg.payload.playbackId);
        else states.push(msg.payload.state);
      }
    } }
  });
  const send = (type, data = {}) => new Promise(resolve => receive({
    type, target: 'offscreen', payload: { tabId: 1, config: {}, ...data }
  }, {}, resolve));
  try {
    assert.equal((await send('OFFSCREEN_START_ELEMENT_SESSION')).ok, true);
    assert.deepEqual(states, ['loading_model', 'listening']);
    const pcmBase64 = encodeFloat32ToInt16Base64(new Float32Array(3200));
    for (const playbackId of [1, 1, 2, 1, 2, 3]) {
      assert.equal((await send('OFFSCREEN_TRANSCRIBE_SEGMENT', { pcmBase64, playbackId })).ok, true);
    }
    assert.deepEqual(transcripts, [1, 2, 3]);
  } finally {
    await send('OFFSCREEN_STOP_CAPTURE');
  }
  assert.equal(states.at(-1), 'idle');
});
