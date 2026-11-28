// Loading overlay shown over the 3D view while a packing job runs.
// It appears only if the job takes longer than SHOW_DELAY_MS, so quick plans
// do not flash it. Every job gets a token; only the latest job may update or
// close the overlay.

import { t } from './i18n.js';

const SHOW_DELAY_MS = 200;

let token = 0;
let showTimer = null;
const $ = (id) => document.getElementById(id);

/** Start tracking a job; returns its token. `onStop` runs when the user clicks Stop. */
export function begin(onStop) {
  const my = ++token;
  clearTimeout(showTimer);
  $('packPhase').textContent = t('packingStarting');
  $('packMeta').textContent = '';
  setBar(0);
  const stopBtn = $('packStopBtn');
  stopBtn.disabled = false;
  stopBtn.onclick = () => {
    stopBtn.disabled = true;
    $('packPhase').textContent = t('packingStopping');
    onStop();
  };
  showTimer = setTimeout(() => {
    if (my !== token) return;
    const el = $('packOverlay');
    el.hidden = false;
    el.classList.remove('leaving');
  }, SHOW_DELAY_MS);
  return my;
}

export function update(my, p) {
  if (my !== token || !p) return;
  if (!$('packStopBtn').disabled) {
    $('packPhase').textContent = t(p.phase === 'refine' ? 'packingRefine' : 'packingExplore');
  }
  const best = p.best ?? {};
  let meta = t('packingBest').replace('{n}', best.containers ?? '—');
  if (best.unplaced) meta += t('packingBestUnplaced').replace('{n}', best.unplaced);
  meta += ` · ${t('packingPasses').replace('{n}', p.passes ?? 0)}`;
  meta += ` · ${((p.elapsedMs ?? 0) / 1000).toFixed(1)} s`;
  $('packMeta').textContent = meta;
  setBar(p.used ?? 0);
}

/** True while `my` is the latest job (a newer begin() supersedes it). */
export function isCurrent(my) {
  return my === token;
}

export function end(my) {
  if (my !== token) return;
  clearTimeout(showTimer);
  const el = $('packOverlay');
  if (el.hidden) return;
  setBar(1);
  el.classList.add('leaving');
  setTimeout(() => { if (my === token) el.hidden = true; }, 180);
}

function setBar(fraction) {
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  $('packBarFill').style.width = `${pct}%`;
  $('packBar').setAttribute('aria-valuenow', String(pct));
}
