import test from 'node:test';
import assert from 'node:assert/strict';
import { SentenceBuffer } from '../src/core/sentence-buffer.js';

test('SentenceBuffer holds partial clauses and emits complete sentences ignoring abbreviations and decimals', () => {
  const buf = new SentenceBuffer({ pauseFlushMs: 1500, maxChars: 130 });

  assert.deepEqual(buf.push('Dr. Smith visited the U.S.', 100), []);
  assert.deepEqual(buf.push('economy grew 3.5 percent today.', 200), [
    'Dr. Smith visited the U.S. economy grew 3.5 percent today.'
  ]);

  assert.deepEqual(buf.push('First sentence! Second one?', 300), [
    'First sentence!',
    'Second one?'
  ]);
});

test('SentenceBuffer avoids duplicate overlapping boundary words and flushes idle pause', () => {
  const buf = new SentenceBuffer({ pauseFlushMs: 1200, maxChars: 130 });
  assert.deepEqual(buf.push('We are building a local', 1000), []);
  assert.deepEqual(buf.push('a local speech translator', 1400), []);
  assert.deepEqual(buf.flushIfIdle(2000), []);
  assert.deepEqual(buf.flushIfIdle(2600), ['We are building a local speech translator']);
  assert.deepEqual(buf.flushIfIdle(4000), []);
});

test('SentenceBuffer splits overly long unpunctuated run-on text cleanly on clause boundary', () => {
  const buf = new SentenceBuffer({ pauseFlushMs: 1500, maxChars: 60 });
  const emitted = buf.push(
    'When a speaker talks very quickly without any period, the buffer splits right here',
    100
  );
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0], 'When a speaker talks very quickly without any period,');
  assert.deepEqual(buf.flushAll(), ['the buffer splits right here']);
});
