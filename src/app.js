// Application orchestration — wires UI ↔ packer ↔ scene
// NOTE: keep these imports query-free — mixing `?v=` and plain specifiers
// creates duplicate module instances (separate i18n state). Cache-busting
// is handled by the `?v=` on the entry <script> tag in index.html only.
import {
  initScene, renderResult, setOpacity, setLabelsVisible, setCOGVisible,
  onBoxClick, onBoxHover, setCargoVisibility, setStepLimit, playStep,
  getTotalSteps, captureImage, setRenderingPaused,
} from './scene.js';
import * as ui from './ui.js';
import { startPacking, stopPacking, cancelPacking } from './packClient.js';
import * as packOverlay from './packOverlay.js';
import { getContainer, getAllContainers } from './containers.js';
import { getDemoData } from './demo.js';
import { enrichResult } from './analytics.js';
import { exportTXT, exportCSV, exportPDF } from './exporters.js';
import { initLang, toggleLang, t } from './i18n.js';
import { toast, confirmDialog } from './toast.js';
import { escapeHtml, tsForFilename } from './util.js';

let lastResult = null;
let lastContainerSpec = null;
let lastMeta = {};
let playTimer = null;

function start() {
  initLang();
  initScene(document.getElementById('canvas'));
  ui.init();

  // The search runs off the main thread (src/packClient.js); the plan is only
  // rendered once it has finished, with a loading overlay in between.
  // Resolves { status: 'done' | 'empty' | 'superseded' | 'failed' }.
  let currentRun = null;

  function runPack() {
    const run = packAndRender();
    currentRun = run;
    run.finally(() => { if (currentRun === run) currentRun = null; });
    return run;
  }

  async function packAndRender() {
    const state = ui.getState();
    if (state.cargoTypes.length === 0) {
      cancelPacking(); // a plan still being computed for the old cargo must not show up later
      return { status: 'empty' };
    }

    const cargoTypes = state.cargoTypes.map((c) => ({ ...c }));
    const options = { allowMultiContainer: true, maxContainers: 20 };
    const meta = {};
    let payload;
    if (state.containerId === ui.AUTO_CONTAINER_ID) {
      payload = { mode: 'auto', cargoTypes, containerSpecs: getAllContainers(), options };
      meta.autoChosen = true;
    } else {
      const containerSpec = getContainer(state.containerId);
      if (!containerSpec) {
        cancelPacking();
        return { status: 'empty' };
      }
      payload = { mode: 'single', cargoTypes, containerSpec, options };
    }

    const job = packOverlay.begin(() => stopPacking());
    setRenderingPaused(true);
    let out;
    try {
      out = await startPacking(payload, { onProgress: (p) => packOverlay.update(job, p) });
    } catch (err) {
      console.error(err);
      toast(t('packingFailed'), 'error');
      return { status: 'failed' };
    } finally {
      if (packOverlay.isCurrent(job)) setRenderingPaused(false);
      packOverlay.end(job);
    }
    if (out.status === 'superseded' || !out.result) return { status: out.status === 'superseded' ? 'superseded' : 'empty' };

    const { result, containerSpec: container } = out;
    enrichResult(result, container);
    const s = result.search;
    console.log(`Pack took ${out.elapsedMs.toFixed(0)}ms` +
      (s ? ` (${s.passes} passes, best: ${s.strategy}, ended: ${out.endedBy === 'done' ? s.stoppedBy : out.endedBy})` : ''));

    meta.title = state.planTitle;
    meta.cargoTypes = state.cargoTypes; // snapshot the plan was packed from
    lastResult = result;
    lastContainerSpec = container;
    lastMeta = meta;
    renderResult(result, container);
    ui.showDetails(null); // the selected box no longer exists
    // Sync per-cargo visibility (eye toggles) with the fresh scene
    for (const c of state.cargoTypes) {
      setCargoVisibility(c.id, c.visible !== false);
    }
    ui.renderStats(result, container, meta);
    resetSequenceBar();
    if (out.endedBy === 'stopped') toast(t('packingStopped'), 'info');
    if (out.endedBy === 'timeLimit') toast(t('packingTimeLimit'), 'info');
    return { status: 'done', result };
  }

  // Nothing to pack: drop the previous plan and show the empty container.
  function resetPlan() {
    lastResult = null;
    lastContainerSpec = null;
    lastMeta = {};
    const spec = getContainer(ui.getState().containerId) ?? getContainer('OCEAN_40HQ');
    renderResult({ containers: [] }, spec);
    ui.showDetails(null);
    document.getElementById('stats').textContent = t('notPackedYet');
    resetSequenceBar();
  }

  // Keep the 3D view, stats and exports in step with the plan.
  async function refreshPlan() {
    const { status } = await runPack();
    if (status === 'empty') resetPlan();
  }

  ui.on('pack', async () => {
    const { status } = await runPack();
    if (status === 'empty') toast(t('addAtLeastOne'), 'error');
  });

  // Any edit to the cargo list or container re-packs automatically.
  ui.on('changed', refreshPlan);
  ui.on('opacity', (value) => setOpacity(value));

  ui.on('labelsToggle', (visible) => setLabelsVisible(visible));
  ui.on('cogToggle', (visible) => setCOGVisible(visible));
  ui.on('visibilityToggle', ({ cargoId, visible }) => {
    setCargoVisibility(cargoId, visible);
  });

  onBoxClick((placement) => ui.showDetails(placement));

  // Hover tooltip on 3D boxes
  const tooltip = document.getElementById('sceneTooltip');
  onBoxHover((p, clientX, clientY) => {
    if (!tooltip) return;
    if (!p) { tooltip.style.display = 'none'; return; }
    tooltip.innerHTML = `
      <div class="tt-name">${escapeHtml(p.name)}</div>
      <div class="tt-meta">${t('loadSeqCol')} #${p.loadSeq ?? '—'} · ${p.weightKg ?? 0} kg</div>
      <div class="tt-meta">${p.L}×${p.W}×${p.H} cm</div>`;
    const wrap = document.getElementById('canvasWrap').getBoundingClientRect();
    tooltip.style.display = 'block';
    const x = Math.min(clientX - wrap.left + 14, wrap.width - tooltip.offsetWidth - 8);
    const y = Math.min(clientY - wrap.top + 14, wrap.height - tooltip.offsetHeight - 8);
    tooltip.style.left = `${Math.max(0, x)}px`;
    tooltip.style.top = `${Math.max(0, y)}px`;
  });

  document.getElementById('demoBtn')?.addEventListener('click', async () => {
    if (!(await confirmDialog(t('confirmDemo'), { okLabel: t('ok'), cancelLabel: t('cancel') }))) return;
    ui.applyImportedData(getDemoData()); // emits 'changed' → re-pack
    toast(t('demoLoaded'), 'success');
  });

  // ===== Loading sequence playback =====
  const seqBar = document.getElementById('seqBar');
  const seqSlider = document.getElementById('seqSlider');
  const seqLabel = document.getElementById('seqLabel');
  const seqPlayBtn = document.getElementById('seqPlayBtn');

  function stopPlayback() {
    if (playTimer) { clearInterval(playTimer); playTimer = null; }
    if (seqPlayBtn) seqPlayBtn.textContent = '▶';
  }

  function updateSeqLabel() {
    const total = getTotalSteps();
    const v = parseInt(seqSlider.value);
    seqLabel.textContent = v >= total
      ? `${t('seqStep')}: ${t('seqAll')} (${total})`
      : `${t('seqStep')}: ${v} / ${total}`;
  }

  function resetSequenceBar() {
    stopPlayback();
    const total = getTotalSteps();
    if (!seqBar) return;
    if (total === 0) {
      seqBar.style.display = 'none';
      return;
    }
    seqBar.style.display = 'flex';
    seqSlider.max = total;
    seqSlider.value = total;
    setStepLimit(null);
    updateSeqLabel();
  }

  seqSlider?.addEventListener('input', () => {
    stopPlayback();
    const total = getTotalSteps();
    const v = parseInt(seqSlider.value);
    setStepLimit(v >= total ? null : v);
    updateSeqLabel();
  });

  const seqSpeed = document.getElementById('seqSpeed');
  const BASE_STEP_MS = 300;

  function startPlayback() {
    const total = getTotalSteps();
    if (total === 0) return;
    let v = parseInt(seqSlider.value);
    if (v >= total) v = 0;
    seqPlayBtn.textContent = '⏸';
    const speed = parseFloat(seqSpeed?.value) || 1;
    const stepMs = BASE_STEP_MS / speed;
    playTimer = setInterval(() => {
      v++;
      seqSlider.value = v;
      playStep(v, stepMs * 0.9); // slide-in animation per revealed box
      updateSeqLabel();
      if (v >= total) stopPlayback();
    }, stepMs);
  }

  seqPlayBtn?.addEventListener('click', () => {
    if (playTimer) { stopPlayback(); return; }
    startPlayback();
  });

  seqSpeed?.addEventListener('change', () => {
    if (playTimer) { // re-pace mid-playback
      clearInterval(playTimer);
      playTimer = null;
      startPlayback();
    }
  });

  // ===== Exports =====
  // With a finished plan the export runs right away (still inside the click,
  // so the browser allows the download / print window); otherwise it waits
  // for the plan first.
  async function ensureResult() {
    if (currentRun) await currentRun;
    if (!lastResult) {
      const { status } = await runPack();
      if (status === 'empty') toast(t('addAtLeastOne'), 'error');
    }
    return lastResult;
  }
  const withResult = (fn) => async () => {
    if (lastResult && !currentRun) return fn();
    if (await ensureResult()) fn();
  };
  // The plan title can be edited after packing — always export the current one.
  const exportMeta = () => ({ ...lastMeta, title: ui.getState().planTitle });

  document.getElementById('exportTxtBtn')?.addEventListener('click', withResult(() => {
    exportTXT(lastResult, lastContainerSpec, exportMeta());
  }));
  document.getElementById('exportCsvBtn')?.addEventListener('click', withResult(() => {
    exportCSV(lastResult, lastContainerSpec);
  }));
  document.getElementById('exportPdfBtn')?.addEventListener('click', withResult(() => {
    exportPDF(lastResult, lastContainerSpec, {
      ...exportMeta(),
      snapshotDataUrl: captureImage(),
    });
  }));
  document.getElementById('exportPngBtn')?.addEventListener('click', withResult(() => {
    const a = document.createElement('a');
    a.href = captureImage();
    a.download = `loading-plan-${tsForFilename()}.png`;
    a.click();
  }));

  // Export menu toggle
  const exportMenuBtn = document.getElementById('exportMenuBtn');
  const exportMenu = document.getElementById('exportMenu');
  if (exportMenuBtn && exportMenu) {
    exportMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exportMenu.classList.toggle('open');
    });
    document.addEventListener('click', () => exportMenu.classList.remove('open'));
  }

  // Language toggle
  document.getElementById('langBtn')?.addEventListener('click', () => {
    toggleLang();
  });

  document.addEventListener('langchange', () => {
    ui.renderAll();
    if (lastResult) ui.renderStats(lastResult, lastContainerSpec, lastMeta);
    if (seqBar?.style.display !== 'none') updateSeqLabel();
  });

  refreshPlan(); // show the saved plan (or the empty container) on load
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
