/**
 * Runtime memory monitor for long-running offscreen ASR sessions.
 * Triggers safe dispose-and-reload self-healing when JS heap stays elevated
 * or after a bounded number of processed segments, without losing capture state.
 */
export class MemoryGuard {
  constructor({
    jsHeapLimitBytes = 512 * 1024 * 1024,
    sustainMs = 60_000,
    cooldownMs = 180_000,
    maxSegments = 1200
  } = {}) {
    this.jsHeapLimitBytes = jsHeapLimitBytes;
    this.sustainMs = sustainMs;
    this.cooldownMs = cooldownMs;
    this.maxSegments = maxSegments;
    this.aboveSince = null;
    this.lastRecycledAt = 0;
    this.segmentCount = 0;
    this.recycleCount = 0;
    this.lastHeapBytes = 0;
  }

  sample({ usedJSHeapSize = 0, now = Date.now() } = {}) {
    const heap = Number(usedJSHeapSize) || 0;
    this.lastHeapBytes = heap;
    this.segmentCount++;

    const inCooldown = this.lastRecycledAt > 0 && now - this.lastRecycledAt < this.cooldownMs;

    if (heap > 0 && heap >= this.jsHeapLimitBytes) {
      if (this.aboveSince === null) {
        this.aboveSince = now;
      }
      const aboveSinceMs = Math.max(0, now - this.aboveSince);
      if (!inCooldown && aboveSinceMs >= this.sustainMs) {
        return { shouldRecycle: true, reason: 'heap_sustained', aboveSinceMs };
      }
      return { shouldRecycle: false, reason: '', aboveSinceMs };
    }

    this.aboveSince = null;
    if (!inCooldown && this.maxSegments > 0 && this.segmentCount >= this.maxSegments) {
      return { shouldRecycle: true, reason: 'segment_cap', aboveSinceMs: 0 };
    }
    return { shouldRecycle: false, reason: '', aboveSinceMs: 0 };
  }

  markRecycled(now = Date.now()) {
    this.aboveSince = null;
    this.segmentCount = 0;
    this.lastRecycledAt = now;
    this.recycleCount++;
  }

  getStats() {
    return {
      recycleCount: this.recycleCount,
      segmentCount: this.segmentCount,
      aboveSince: this.aboveSince,
      lastRecycledAt: this.lastRecycledAt,
      lastHeapBytes: this.lastHeapBytes
    };
  }
}
