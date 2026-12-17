import test from 'node:test';
import assert from 'node:assert/strict';
import { VadSegmenter } from '../src/core/vad-segmenter.js';

function makeTone(samples, amp = 0.08) {
  const buf = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    buf[i] = Math.sin(i * 0.25) * amp;
  }
  return buf;
}

function makeSilence(samples) {
  return new Float32Array(samples);
}

test('VadSegmenter ignores pure silence and emits speech segment with pre-roll after silence tail', () => {
  const vad = new VadSegmenter({
    sampleRate: 16000,
    threshold: 0.012,
    preRollMs: 200,
    minSpeechMs: 400,
    silenceMs: 400,
    maxSegmentMs: 5000
  });

  // Push 500ms silence -> no emission
  for (let i = 0; i < 5; i++) {
    const r = vad.push(makeSilence(1600));
    assert.equal(r.segments.length, 0);
    assert.equal(r.speaking, false);
  }

  // Push 600ms speech -> speaking = true
  for (let i = 0; i < 6; i++) {
    const r = vad.push(makeTone(1600));
    assert.equal(r.speaking, true);
  }

  // Push 400ms silence -> emits 1 segment containing pre-roll + speech + tail
  let emitted = [];
  for (let i = 0; i < 4; i++) {
    const r = vad.push(makeSilence(1600));
    emitted.push(...r.segments);
  }
  assert.equal(emitted.length, 1);
  assert.ok(emitted[0].length >= 1600 * 10);
});

test('VadSegmenter splits continuous speech cleanly at maxSegmentMs keeping overlap', () => {
  const vad = new VadSegmenter({
    sampleRate: 16000,
    threshold: 0.01,
    preRollMs: 0,
    minSpeechMs: 300,
    silenceMs: 500,
    maxSegmentMs: 1000,
    overlapMs: 200
  });

  const emitted = [];
  for (let i = 0; i < 15; i++) {
    const r = vad.push(makeTone(1600));
    emitted.push(...r.segments);
  }
  assert.ok(emitted.length >= 1);
  assert.equal(emitted[0].length, 16000);
  const tail = vad.flush();
  assert.ok(tail && tail.length > 0);
});
