import { xVideoAdapter } from './x.js';
import { linkedinVideoAdapter } from './linkedin.js';

export { xVideoAdapter, linkedinVideoAdapter };
export const VIDEO_ADAPTERS = [xVideoAdapter, linkedinVideoAdapter];

/**
 * Return the platform adapter matching the given location, or null for non-X/LinkedIn sites.
 * @param {Location | { hostname?: string }} [loc]
 * @returns {import('./types.js').VideoPlatformAdapter | null}
 */
export function getPlatformAdapter(loc = globalThis.location) {
  for (const adapter of VIDEO_ADAPTERS) {
    if (adapter.match(loc)) return adapter;
  }
  return null;
}
