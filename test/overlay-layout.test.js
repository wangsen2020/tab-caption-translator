import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BADGE_INSET,
  BADGE_SIZE,
  DEFAULT_BOX_HEIGHT,
  MIN_BOX_HEIGHT,
  clampOverlayHeight,
  clampOverlayPosition,
  computeVerticalResize,
  computeVideoBadgeRect,
  isActiveTabError,
  isEligibleVideoRect,
  isPointInRect,
  isVideoAllowedInFullscreen
} from '../src/core/overlay-layout.js';

test('clampOverlayHeight enforces [60px, 75% viewport]', () => {
  assert.equal(clampOverlayHeight(undefined, 800), DEFAULT_BOX_HEIGHT);
  assert.equal(clampOverlayHeight(20, 800), MIN_BOX_HEIGHT);
  assert.equal(clampOverlayHeight(750, 800), 600);
  assert.equal(clampOverlayHeight(220, 800), 220);
});

test('computeVerticalResize adjusts height on bottom edge without changing top or width', () => {
  const res = computeVerticalResize({
    edge: 'bottom',
    origTop: 300,
    origHeight: 116,
    deltaY: 64,
    viewportHeight: 900
  });
  assert.deepEqual(res, { top: 300, height: 180 });
  assert.equal(Object.hasOwn(res, 'width'), false);

  const shrunk = computeVerticalResize({
    edge: 'bottom',
    origTop: 300,
    origHeight: 116,
    deltaY: -90,
    viewportHeight: 900
  });
  assert.deepEqual(shrunk, { top: 300, height: MIN_BOX_HEIGHT });
});

test('computeVerticalResize anchors bottom edge when dragging top border', () => {
  const res = computeVerticalResize({
    edge: 'top',
    origTop: 400,
    origHeight: 116,
    deltaY: -50,
    viewportHeight: 900
  });
  assert.deepEqual(res, { top: 350, height: 166 });
  assert.equal(res.top + res.height, 516);

  const clampedTop = computeVerticalResize({
    edge: 'top',
    origTop: 20,
    origHeight: 116,
    deltaY: -40,
    viewportHeight: 900
  });
  assert.equal(clampedTop.top, 8);
  assert.equal(clampedTop.top + clampedTop.height, 136);
});

test('isEligibleVideoRect filters small or offscreen videos and computeVideoBadgeRect anchors top-right', () => {
  assert.equal(isEligibleVideoRect({ left: 10, top: 10, right: 110, bottom: 110, width: 100, height: 100 }, 1280, 720), false);
  assert.equal(isEligibleVideoRect({ left: 10, top: -300, right: 510, bottom: -10, width: 500, height: 290 }, 1280, 720), false);

  const rect = { left: 100, top: 120, right: 740, bottom: 480, width: 640, height: 360 };
  assert.equal(isEligibleVideoRect(rect, 1280, 720), true);
  assert.deepEqual(computeVideoBadgeRect(rect, 1280, 720), {
    left: rect.right - BADGE_SIZE - BADGE_INSET,
    top: rect.top + BADGE_INSET
  });
});

test('isActiveTabError matches Chrome activeTab invocation errors', () => {
  assert.equal(isActiveTabError(new Error('Extension has not been invoked for the current page (see activeTab permission).')), true);
  assert.equal(isActiveTabError('Cannot capture a tab with an active stream'), false);
});

test('clampOverlayPosition keeps box inside viewport including fullscreen-to-windowed shrink', () => {
  assert.deepEqual(
    clampOverlayPosition({
      left: 499,
      top: 932,
      width: 760,
      height: 96,
      viewportWidth: 1920,
      viewportHeight: 911
    }),
    { left: 499, top: 807 }
  );
  assert.deepEqual(
    clampOverlayPosition({
      left: -50,
      top: -20,
      width: 760,
      height: 96,
      viewportWidth: 1280,
      viewportHeight: 720
    }),
    { left: 8, top: 8 }
  );
  assert.deepEqual(
    clampOverlayPosition({
      left: 1500,
      top: 800,
      width: 760,
      height: 96,
      viewportWidth: 1280,
      viewportHeight: 720
    }),
    { left: 512, top: 616 }
  );
});

test('isPointInRect validates pointer coordinates against DOMRect-like bounds', () => {
  const rect = { left: 100, right: 618, top: 200, bottom: 491 };
  assert.equal(isPointInRect(300, 300, rect), true);
  assert.equal(isPointInRect(100, 200, rect), true);
  assert.equal(isPointInRect(618, 491, rect), true);
  assert.equal(isPointInRect(99, 300, rect), false);
  assert.equal(isPointInRect(300, 492, rect), false);
  assert.equal(isPointInRect(Number.NaN, 300, rect), false);
  assert.equal(isPointInRect(300, 300, null), false);
});

test('isVideoAllowedInFullscreen isolates videos outside the fullscreenElement', () => {
  const video1 = { id: 'v1' };
  const video2 = { id: 'v2' };
  const wrapper = { contains: (node) => node === video1 };

  assert.equal(isVideoAllowedInFullscreen(video1, null), true);
  assert.equal(isVideoAllowedInFullscreen(video2, null), true);
  assert.equal(isVideoAllowedInFullscreen(video1, wrapper), true);
  assert.equal(isVideoAllowedInFullscreen(video2, wrapper), false);
  assert.equal(isVideoAllowedInFullscreen(video1, video1), true);
  assert.equal(isVideoAllowedInFullscreen(video2, video1), false);
});
