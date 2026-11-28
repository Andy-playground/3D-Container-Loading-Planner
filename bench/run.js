// Packer quality benchmark across industry scenarios.
// Run: node bench/run.js [--seeds 8] [--only id,id] [--json out.json]
//                         [--work 300e6] [--no-refine]
//
// For every scenario × seed it packs the cargo twice — the v3.2 single pass
// (search: false) and the default two-phase search — checks both plans
// against every loading rule, and compares them with a lower bound on the
// container count. --work sets the search budget, --no-refine skips phase 2.

import { pack } from '../src/packer.js';
import { getContainer } from '../src/containers.js';
import { SCENARIOS, rng } from './scenarios.js';
import { lowerBound } from '../src/bounds.js';
import { validatePlan } from './validate.js';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const seeds = Number(arg('seeds', 8));
const only = arg('only', null)?.split(',');
const jsonOut = arg('json', null);
const searchOpts = { refine: !args.includes('--no-refine') };
if (arg('work', null)) searchOpts.searchWork = Number(arg('work'));

const hash = (s) => [...s].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 7);
const cvol = (spec) => spec.internal.length * spec.internal.width * spec.internal.height;
const loadedVol = (res) => res.containers.reduce((s, ct) => s + ct.placements.reduce((a, p) => a + p.L * p.W * p.H, 0), 0);
const pct = (x) => `${(x * 100).toFixed(1)}%`;

function timed(fn) {
  const t = performance.now();
  const out = fn();
  return [out, performance.now() - t];
}

const rows = [];
let violations = 0;
for (const sc of SCENARIOS) {
  if (only && !only.includes(sc.id)) continue;
  const agg = { sc, n: 0, boxes: 0, skus: 0, lb: 0, legacy: 0, search: 0, optL: 0, optS: 0, saved: 0,
                fillL: 0, fillS: 0, tL: 0, tS: 0, tMax: 0, bad: 0, maxBoxes: 0 };
  for (let s = 0; s < seeds; s++) {
    const r = rng(hash(sc.id) + 1000 * s);
    const baseSpec = sc.container ? getContainer(sc.container) : null;
    const inst = sc.gen(r, baseSpec ?? { internal: { length: 590, width: 235, height: 239 } });
    const spec = inst.spec ?? baseSpec;
    const cargo = inst.cargo;
    const bound = lowerBound(cargo, spec);
    const lb = inst.knownOptimum ?? bound.lb;

    // Multi-container: how many containers does the plan need?
    const [legacy, tL] = timed(() => pack(cargo, spec, { search: false }));
    const [search, tS] = timed(() => pack(cargo, spec, searchOpts));
    // One container: how much of the cargo gets in?
    const [legacy1] = timed(() => pack(cargo, spec, { search: false, allowMultiContainer: false }));
    const [search1, tS1] = timed(() => pack(cargo, spec, { ...searchOpts, allowMultiContainer: false }));

    for (const [name, res] of [['legacy', legacy], ['search', search], ['legacy-1', legacy1], ['search-1', search1]]) {
      const errs = validatePlan(cargo, spec, res);
      if (errs.length) {
        agg.bad += errs.length;
        violations += errs.length;
        console.error(`✗ ${sc.id} seed ${s} ${name}: ${errs.slice(0, 3).join('; ')}${errs.length > 3 ? ` (+${errs.length - 3})` : ''}`);
      }
    }
    const boxes = cargo.reduce((t, c) => t + c.quantity, 0);
    const oneMax = inst.knownOptimum ? cvol(spec) : bound.oneContainerVol;
    agg.n++;
    agg.boxes += boxes;
    agg.maxBoxes = Math.max(agg.maxBoxes, boxes);
    agg.skus += cargo.length;
    agg.lb += lb;
    agg.legacy += legacy.containers.length;
    agg.search += search.containers.length;
    agg.optL += legacy.containers.length <= lb;
    agg.optS += search.containers.length <= lb;
    agg.saved += legacy.containers.length - search.containers.length;
    agg.fillL += loadedVol(legacy1) / oneMax;
    agg.fillS += loadedVol(search1) / oneMax;
    agg.tL += tL;
    agg.tS += (tS + tS1) / 2; // average of the two modes
    agg.tMax = Math.max(agg.tMax, tS, tS1);
    if (search.containers.length > legacy.containers.length || loadedVol(search1) < loadedVol(legacy1) - 1e-6) {
      console.error(`✗ ${sc.id} seed ${s}: search worse than the single pass`);
      violations++;
    }
  }
  rows.push(agg);
  const a = agg;
  console.log(
    `${sc.label.padEnd(30)} | SKU ${(a.skus / a.n).toFixed(0).padStart(3)} | 箱 ${(a.boxes / a.n).toFixed(0).padStart(4)} ` +
    `| 櫃 下界 ${String(a.lb).padStart(3)} 原 ${String(a.legacy).padStart(3)} 新 ${String(a.search).padStart(3)} ` +
    `| 已證最佳 ${a.optL}→${a.optS}/${a.n} | 單櫃裝載(對上界) ${pct(a.fillL / a.n)}→${pct(a.fillS / a.n)} ` +
    `| ms 原 ${(a.tL / a.n).toFixed(0)} 新 ${(a.tS / a.n).toFixed(0)} (max ${a.tMax.toFixed(0)}) | 違規 ${a.bad}`
  );
}

const sum = (k) => rows.reduce((s, a) => s + a[k], 0);
const N = sum('n');
console.log('—'.repeat(60));
console.log(`總計 ${N} 題：貨櫃 下界 ${sum('lb')} / 原 ${sum('legacy')} / 新 ${sum('search')}（省 ${sum('saved')} 櫃）；` +
  `已證最佳 ${sum('optL')}→${sum('optS')}；單櫃裝載 ${pct(sum('fillL') / N)}→${pct(sum('fillS') / N)}；違規 ${violations}`);
const effL = rows.map((a) => a.lb / a.legacy), effS = rows.map((a) => a.lb / a.search);
const fillL = rows.map((a) => a.fillL / a.n), fillS = rows.map((a) => a.fillS / a.n);
console.log(`各情境「下界/櫃數」: 原 最差 ${pct(Math.min(...effL))} 最好 ${pct(Math.max(...effL))}；新 最差 ${pct(Math.min(...effS))} 最好 ${pct(Math.max(...effS))}`);
console.log(`各情境「單櫃裝載/上界」: 原 最差 ${pct(Math.min(...fillL))}；新 最差 ${pct(Math.min(...fillS))}`);

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(rows.map(({ sc, ...a }) => ({ id: sc.id, label: sc.label, ...a })), null, 2));
}
process.exitCode = violations ? 1 : 0;
