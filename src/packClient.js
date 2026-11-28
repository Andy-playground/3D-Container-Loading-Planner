// Main-thread side of packing: runs jobs in a Web Worker (falls back to the
// main thread, still sliced, when module workers are unavailable). Only the
// latest job matters: starting a new one abandons the one in flight.

import { runJob } from './packJob.js';

/** Hard cap on one job; the search then returns the best plan found so far. */
export const TIME_LIMIT_MS = 15000;

let worker = null;
let workerBroken = false;
let seq = 0;
let current = null; // { id, resolve, onProgress, stopped }

function getWorker() {
  if (workerBroken) return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./pack.worker.js', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return null;
  }
  worker.onmessage = (event) => {
    const msg = event.data;
    if (!current || msg.id !== current.id) return; // a job we already abandoned
    if (msg.type === 'progress') current.onProgress?.(msg.progress);
    else if (msg.type === 'done') finish(msg.out);
    else if (msg.type === 'error') fail(new Error(msg.message));
  };
  worker.onerror = (event) => {
    // A worker that fails to load (e.g. no module-worker support) never
    // answers: switch to the main thread and re-run the current job there.
    event.preventDefault?.();
    worker?.terminate();
    worker = null;
    workerBroken = true;
    if (current) runHere(current);
  };
  return worker;
}

function finish(out) {
  const job = current;
  current = null;
  job?.resolve({ status: 'done', ...out });
}

function fail(err) {
  const job = current;
  current = null;
  job?.reject(err);
}

function runHere(job) {
  runJob(job.payload, {
    sliceMs: 30,
    timeLimitMs: TIME_LIMIT_MS,
    isStopped: () => job.stopped || current !== job,
    onProgress: (p) => { if (current === job) job.onProgress?.(p); },
  }).then((out) => { if (current === job) finish(out); }, (err) => { if (current === job) fail(err); });
}

/**
 * Start packing. Resolves { status: 'done', result, containerSpec, elapsedMs, endedBy },
 * or { status: 'superseded' } if another job was started before this one finished.
 */
export function startPacking(payload, { onProgress } = {}) {
  cancelPacking();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const job = { id, payload, resolve, reject, onProgress, stopped: false };
    current = job;
    const w = getWorker();
    if (w) w.postMessage({ type: 'run', id, payload, timeLimitMs: TIME_LIMIT_MS });
    else runHere(job);
  });
}

/**
 * Abandon the job in flight (its promise resolves { status: 'superseded' }).
 * A worker cannot be interrupted mid-slice, so it is replaced rather than awaited.
 */
export function cancelPacking() {
  if (!current) return;
  const old = current;
  current = null;
  old.resolve({ status: 'superseded' });
  if (worker) { worker.terminate(); worker = null; }
}

/** Finish the running job now, keeping the best plan found so far. */
export function stopPacking() {
  if (!current) return;
  current.stopped = true;
  worker?.postMessage({ type: 'stop', id: current.id });
}

export function isPacking() {
  return current !== null;
}
