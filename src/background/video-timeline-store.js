import { MAX_CUE_SECONDS, WINDOW_SECONDS } from '../core/video-timeline.js';

const CAPACITY = 12000;
const PAGE_LIMIT = 128;
let opening;

function openTimeline() {
  if (!opening) opening = new Promise((resolve, reject) => {
    const req = indexedDB.open('captrans-timeline', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('cues', { autoIncrement: true });
      store.createIndex('videoTime', ['key', 'start'], { unique: true });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

async function transaction(mode, run) {
  const db = await openTimeline();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('cues', mode);
    const req = run(tx.objectStore('cues'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = () => reject(tx.error || new Error('Timeline transaction aborted'));
  });
}

export async function readTimeline({ key, time }) {
  if (!key || !Number.isFinite(time) || time < 0) return { cues: [] };
  // Fetch the immediately preceding cue separately so dense earlier captions
  // cannot crowd the requested seek position out of the page.
  const end = time + WINDOW_SECONDS;
  const rows = await transaction('readonly', store => {
    const idx = store.index('videoTime');
    const prev = idx.openCursor(IDBKeyRange.bound([key, Math.max(0, time - MAX_CUE_SECONDS)], [key, time]), 'prev');
    const next = idx.getAll(IDBKeyRange.bound([key, time], [key, end], true), PAGE_LIMIT);
    return { get result() { return [prev.result?.value, ...next.result]; } };
  });
  const until = rows.length > PAGE_LIMIT ? rows.at(-1).start : end;
  const cues = rows.filter(Boolean).map(({ start, end, original, translated }) => ({ start, end, original, translated }));
  return { cues, until };
}

export function writeTimeline(range, caption) {
  const { key, start, end } = range;
  if (!key || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 ||
      end <= start || end - start > MAX_CUE_SECONDS || !caption.original || caption.providerUsed === 'error') return;
  const row = { key, start, end, original: caption.original, translated: caption.translated || '' };
  if (new TextEncoder().encode(JSON.stringify(row)).length > 4096) return;
  return transaction('readwrite', store => {
    const existing = store.index('videoTime').getKey([key, start]);
    existing.onsuccess = () => {
      if (existing.result != null) store.delete(existing.result);
      const insert = store.add(row);
      insert.onsuccess = () => {
        if (insert.result > CAPACITY) store.delete(insert.result - CAPACITY);
      };
    };
  });
}

export function clearTimeline() {
  return transaction('readwrite', store => store.clear());
}
