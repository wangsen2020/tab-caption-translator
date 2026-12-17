import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanTranscript, TranscriptDeduplicator } from '../src/core/dedup.js';

test('cleanTranscript removes Whisper/Moonshine non-speech artifacts', () => {
  assert.equal(cleanTranscript('[BLANK_AUDIO]'), '');
  assert.equal(cleanTranscript('  (music)  '), '');
  assert.equal(cleanTranscript('Thanks for watching.'), '');
  assert.equal(cleanTranscript('Hello everyone [Music] welcome back!'), 'Hello everyone welcome back!');
});

test('TranscriptDeduplicator suppresses exact and near-duplicate overlapping chunks', () => {
  const dedup = new TranscriptDeduplicator({ windowSize: 10 });

  const a = dedup.accept('Artificial intelligence is transforming software.');
  assert.deepEqual(a, {
    text: 'Artificial intelligence is transforming software.',
    isRevision: false,
    previousText: null
  });

  // Tail extension updates in-place as revision
  const b = dedup.accept('Artificial intelligence is transforming software engineering.');
  assert.deepEqual(b, {
    text: 'Artificial intelligence is transforming software engineering.',
    isRevision: true,
    previousText: 'Artificial intelligence is transforming software.'
  });

  // Exact or near-duplicate repeat suppressed
  assert.equal(dedup.accept('artificial intelligence is transforming software engineering.'), null);
  assert.equal(dedup.accept('intelligence is transforming software.'), null);

  // New unrelated sentence passes
  const c = dedup.accept('Let us build a WebGPU subtitle extension.');
  assert.equal(c.isRevision, false);
});
