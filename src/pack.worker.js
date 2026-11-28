// Web Worker: packs off the main thread so the page can animate while the
// search runs. Messages in: { type: 'run', id, payload, timeLimitMs } and
// { type: 'stop', id }. Messages out: progress / done / error, tagged with id.

import { runJob } from './packJob.js';

const stopped = new Set();

self.onmessage = async (event) => {
  const msg = event.data;
  if (msg.type === 'stop') {
    stopped.add(msg.id);
    return;
  }
  if (msg.type !== 'run') return;
  try {
    const out = await runJob(msg.payload, {
      sliceMs: 60,
      timeLimitMs: msg.timeLimitMs,
      isStopped: () => stopped.has(msg.id),
      onProgress: (progress) => self.postMessage({ type: 'progress', id: msg.id, progress }),
    });
    self.postMessage({ type: 'done', id: msg.id, out });
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String(err?.stack ?? err) });
  } finally {
    stopped.delete(msg.id);
  }
};
