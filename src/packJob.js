// Runs one packing job in slices, so the thread it runs on stays responsive:
// between slices it reports progress and lets a stop request arrive.
// Used by the Web Worker (src/pack.worker.js) and, when workers are not
// available, directly on the main thread.

import { packSteps, packAutoSteps } from './packer.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * @param {Object} payload — { mode: 'single' | 'auto', cargoTypes, containerSpec | containerSpecs, options }
 * @param {Object} hooks — {
 *   onProgress(progress)  — called at most once per slice
 *   isStopped() → boolean — true: finish now with the best plan found so far
 *   sliceMs               — work this long before yielding (default 50)
 *   timeLimitMs           — hard cap; the job then finishes with the best plan so far
 * }
 * @returns {Promise<{ result, containerSpec, elapsedMs, endedBy }>}
 *   endedBy: 'done' (search finished on its own) | 'stopped' | 'timeLimit'
 */
export async function runJob(payload, hooks = {}) {
  const t0 = now();
  const sliceMs = hooks.sliceMs ?? 50;
  const deadline = t0 + (hooks.timeLimitMs ?? Infinity);
  let endedBy = 'done';
  const shouldStop = () => {
    if (hooks.isStopped?.()) { endedBy = 'stopped'; return true; }
    if (now() > deadline) { endedBy = 'timeLimit'; return true; }
    return false;
  };
  const options = { ...payload.options, shouldStop };
  const gen = payload.mode === 'auto'
    ? packAutoSteps(payload.cargoTypes, payload.containerSpecs, options)
    : packSteps(payload.cargoTypes, payload.containerSpec, options);

  let sliceStart = now();
  for (;;) {
    const step = gen.next();
    if (step.done) {
      const elapsedMs = now() - t0;
      if (payload.mode === 'auto') return step.value && { ...step.value, elapsedMs, endedBy };
      return { result: step.value, containerSpec: payload.containerSpec, elapsedMs, endedBy };
    }
    if (now() - sliceStart >= sliceMs) {
      hooks.onProgress?.({ ...step.value, elapsedMs: now() - t0 });
      await nextTask();
      sliceStart = now();
    }
  }
}
