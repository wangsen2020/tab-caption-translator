/**
 * Resolve optimal WASM thread configuration based on cross-origin isolation and CPU cores.
 * Falls back cleanly to single-threaded mode when COOP/COEP or SharedArrayBuffer is unavailable.
 */
export function resolveWasmThreadConfig({
  crossOriginIsolated = Boolean(globalThis.crossOriginIsolated),
  hasSharedArrayBuffer = typeof SharedArrayBuffer === 'function',
  hardwareConcurrency = globalThis.navigator?.hardwareConcurrency || 1
} = {}) {
  const cores = Number(hardwareConcurrency);
  if (!crossOriginIsolated || !hasSharedArrayBuffer || !Number.isFinite(cores) || cores < 2) {
    return { numThreads: 1, candidates: [1], isolated: false };
  }
  const intCores = Math.floor(cores);
  const candidates = intCores >= 8 ? [2, 4, 6] : intCores >= 4 ? [2, 4] : [2];
  const numThreads = Math.min(4, Math.max(2, Math.floor(intCores / 2)));
  return { numThreads, candidates, isolated: true };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

/**
 * Lightweight adaptive thread-count calibrator (median throughput with hysteresis margin).
 */
export class WasmThreadCalibrator {
  constructor(candidates = [1], { runsPerCandidate = 3, pickMargin = 1.08, minAudioSeconds = 2 } = {}) {
    const clean = Array.isArray(candidates) && candidates.length > 0
      ? [...new Set(candidates.map((n) => Math.max(1, Math.floor(Number(n) || 1))))]
      : [1];
    this.candidates = clean;
    this.runsPerCandidate = Math.max(1, Math.floor(runsPerCandidate));
    this.pickMargin = Number(pickMargin) > 1 ? Number(pickMargin) : 1.08;
    this.minAudioSeconds = Math.max(0, Number(minAudioSeconds) || 0);
    this.samples = new Map();
    this.pick = this.candidates.length === 1 ? this.candidates[0] : null;
  }

  nextThreadCount(audioSeconds = 0) {
    if (this.pick !== null) return { threads: this.pick, trial: false };
    if (audioSeconds < this.minAudioSeconds) return { threads: this.candidates[0], trial: false };
    let best = this.candidates[0];
    let bestLen = this.samples.get(best)?.length || 0;
    for (const c of this.candidates) {
      const len = this.samples.get(c)?.length || 0;
      if (len < bestLen) {
        best = c;
        bestLen = len;
      }
    }
    return { threads: best, trial: true };
  }

  record(threads, rate) {
    if (this.pick !== null) return this.pick;
    if (!this.candidates.includes(threads) || !Number.isFinite(rate) || rate <= 0) return null;
    const prev = this.samples.get(threads) || [];
    const next = [...prev, rate].slice(-this.runsPerCandidate);
    this.samples.set(threads, next);

    const complete = this.candidates.every((c) => (this.samples.get(c)?.length || 0) >= this.runsPerCandidate);
    if (!complete) return null;

    let winner = this.candidates[0];
    let winnerMedian = median(this.samples.get(winner));
    for (const c of this.candidates.slice(1)) {
      const m = median(this.samples.get(c));
      if (m >= winnerMedian * this.pickMargin) {
        winner = c;
        winnerMedian = m;
      }
    }
    this.pick = winner;
    return winner;
  }

  getPicked() {
    return this.pick;
  }
}
