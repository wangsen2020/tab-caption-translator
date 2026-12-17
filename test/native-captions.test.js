import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NativeCaptionTracker,
  extractNativeCaptionText,
  hasNativeCaptionSource
} from '../src/core/native-captions.js';
import { computePagePlaybackState } from '../src/core/overlay-layout.js';
import { autoSelectModelForSourceLang, normalizeConfig } from '../src/core/config.js';

function makeMockDoc({ yt = [], bili = [], videos = [], selectors = {} } = {}) {
  return {
    querySelectorAll(sel) {
      if (sel.includes('ytp-caption-segment')) return yt.map((textContent) => ({ textContent }));
      if (sel.includes('bpx-player-subtitle-panel-text')) return bili.map((textContent) => ({ textContent }));
      if (sel === 'video') return videos;
      return [];
    },
    querySelector(sel) {
      return selectors[sel] || null;
    }
  };
}

test('extractNativeCaptionText extracts YouTube, Bilibili, and HTML5 textTracks', () => {
  const ytDoc = makeMockDoc({ yt: ['Hello', 'world from YouTube'] });
  assert.deepEqual(extractNativeCaptionText(ytDoc), { text: 'Hello world from YouTube', source: 'youtube' });
  assert.equal(hasNativeCaptionSource(ytDoc), true);

  const biliDoc = makeMockDoc({ bili: ['哔哩哔哩原生字幕'] });
  assert.deepEqual(extractNativeCaptionText(biliDoc), { text: '哔哩哔哩原生字幕', source: 'bilibili' });

  const trackDoc = makeMockDoc({
    videos: [{ textTracks: [{ mode: 'showing', activeCues: [{ text: '<i>Track cue</i> one' }] }] }]
  });
  assert.deepEqual(extractNativeCaptionText(trackDoc), { text: 'Track cue one', source: 'textTrack' });

  const emptyDoc = makeMockDoc();
  assert.equal(hasNativeCaptionSource(emptyDoc), false);
});

test('NativeCaptionTracker suppresses duplicate native lines', () => {
  const tracker = new NativeCaptionTracker();
  assert.equal(tracker.accept('Hello world'), 'Hello world');
  assert.equal(tracker.accept('  Hello   world '), null);
  assert.equal(tracker.accept('Next line'), 'Next line');
  tracker.reset();
  assert.equal(tracker.accept('Next line'), 'Next line');
});

test('computePagePlaybackState detects paused or muted video states accurately', () => {
  assert.deepEqual(computePagePlaybackState([]), { hasVideos: false, anyAudiblePlaying: false });
  assert.deepEqual(computePagePlaybackState([{ paused: true, ended: false, muted: false, volume: 1, readyState: 4 }]), {
    hasVideos: true,
    anyAudiblePlaying: false
  });
  assert.deepEqual(computePagePlaybackState([{ paused: false, ended: false, muted: true, volume: 1, readyState: 4 }]), {
    hasVideos: true,
    anyAudiblePlaying: false
  });
  assert.deepEqual(computePagePlaybackState([{ paused: false, ended: false, muted: false, volume: 0.8, readyState: 4 }]), {
    hasVideos: true,
    anyAudiblePlaying: true
  });
});

test('autoSelectModelForSourceLang and normalizeConfig handle multilingual models and new v0.3 options', () => {
  assert.equal(autoSelectModelForSourceLang('onnx-community/moonshine-tiny-ONNX', 'ja'), 'onnx-community/whisper-base');
  assert.equal(autoSelectModelForSourceLang('onnx-community/moonshine-tiny-ONNX', 'en'), 'onnx-community/moonshine-tiny-ONNX');

  const cfg = normalizeConfig({ sourceLang: 'ja', sentenceMode: 'realtime', autoFadeSec: 10, preferNativeCaptions: false });
  assert.equal(cfg.sourceLang, 'ja');
  assert.equal(cfg.whisperLanguage, 'japanese');
  assert.equal(cfg.sentenceMode, 'realtime');
  assert.equal(cfg.autoFadeSec, 10);
  assert.equal(cfg.preferNativeCaptions, false);
});
