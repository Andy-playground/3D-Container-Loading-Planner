// 3D Bin Packing — Extreme-Point heuristic + strategy-portfolio search
// Per SDD §8.
//
// One packing *pass* is a greedy construction: sort the boxes once, then put
// each box on the first extreme point (EP) where it fits. A single pass has no
// look-ahead, so how good it is swings with the cargo mix (one SKU vs. a
// hundred, flat cartons vs. tall ones). `pack` therefore runs a portfolio of
// passes that differ in box order, EP priority and orientation preference,
// and keeps the best plan. The v3.2 pass (LEGACY_STRATEGY) always runs first
// and wins every tie, so the search never returns a worse plan than it.

const EPSILON = 0.001;
const PRIORITY_RANK = { urgent: 0, normal: 1, lifo: 2 };

const vol = (b) => b.L * b.W * b.H;

// Deterministic work counter (EP tries + grid look-ups). The search budget is
// spent in these units rather than in milliseconds, so the same cargo always
// gets the same plan, on any machine.
let work = 0;

/** Box orders. All of them keep the priority groups urgent → normal → lifo first. */
const SORTS = {
  volume: (a, b) => vol(b) - vol(a), // first-fit decreasing (v3.2)
  height: (a, b) => b.H - a.H || vol(b) - vol(a),
  area: (a, b) => b.L * b.W - a.L * a.W || vol(b) - vol(a),
  longest: (a, b) => Math.max(b.L, b.W, b.H) - Math.max(a.L, a.W, a.H) || vol(b) - vol(a),
};

/** EP priority. The door is at +X, so low x = deep inside the container. */
const EP_ORDERS = {
  floor: (a, b) => a.z - b.z || a.x - b.x || a.y - b.y, // fill the floor first (v3.2)
  wall: (a, b) => a.x - b.x || a.z - b.z || a.y - b.y, // wall by wall from the back
  column: (a, b) => a.x - b.x || a.y - b.y || a.z - b.z, // column by column from the back
};

/** The single pass every version up to v3.2 used. */
export const LEGACY_STRATEGY = Object.freeze({ sort: 'volume', ep: 'floor', orient: 'given' });

/**
 * Search budget in work units (see `work`). Calibrated with bench/ to about
 * one second in the slowest scenarios on a mid-range laptop (≈ 30k units/ms);
 * typical plans finish in well under half that, small ones run the whole
 * portfolio.
 */
const SEARCH_WORK = 36e6;

/**
 * Pack cargo into containers.
 * @param {Array} cargoTypes - Array of CargoItem (per SDD §6.1)
 * @param {Object} containerSpec - Container (per SDD §6.2)
 * @param {Object} options - {
 *   allowMultiContainer: boolean, maxContainers: number,
 *   search: boolean     — false = one legacy pass (fastest)
 *   searchWork: number  — search budget in work units (default SEARCH_WORK)
 *   maxPasses: number   — cap on whole-plan passes
 * }
 * @returns {Object} { containers: [{containerId, placements, stats}], unplaced: [...], search: {...} }
 */
export function pack(cargoTypes, containerSpec, options = {}) {
  const opts = {
    allowMultiContainer: true,
    maxContainers: 20,
    search: true,
    ...options,
  };
  const boxes = expandBoxes(cargoTypes);
  const plan = opts.search
    ? searchPlan(boxes, containerSpec, opts)
    : buildPlan(boxes, containerSpec, LEGACY_STRATEGY, opts);
  return finalize(plan, containerSpec);
}

/**
 * Try every candidate container spec and return the best plan.
 * Score: fewest unplaced boxes → fewest containers → highest avg volume utilization.
 * Every spec gets a quick legacy pass; only the most promising few get the
 * full search, which keeps auto mode about as fast as packing one spec.
 * @returns {Object} { result, containerSpec }
 */
export function packAuto(cargoTypes, containerSpecs, options = {}) {
  const quick = containerSpecs.map((spec) => score(pack(cargoTypes, spec, { ...options, search: false }), spec));
  if (!quick.length) return null;
  quick.sort(compareScores);
  let finalists = quick;
  if (options.search !== false) {
    // The finalists share one search budget.
    const top = quick.slice(0, 3);
    const searchWork = (options.searchWork ?? SEARCH_WORK) / top.length;
    finalists = top.map((q) => score(pack(cargoTypes, q.containerSpec, { ...options, searchWork }), q.containerSpec));
    finalists.sort(compareScores);
  }
  return { result: finalists[0].result, containerSpec: finalists[0].containerSpec };
}

function score(result, containerSpec) {
  const unplacedCount = result.unplaced.reduce((s, u) => s + u.count, 0);
  const containerCount = result.containers.length;
  const avgUtil = containerCount
    ? result.containers.reduce((s, ct) => s + ct.stats.volumeUtilization, 0) / containerCount
    : 0;
  return { result, containerSpec, unplacedCount, containerCount, avgUtil };
}

// Stable sort with this comparator keeps the earlier spec on a full tie.
function compareScores(a, b) {
  return a.unplacedCount - b.unplacedCount ||
         a.containerCount - b.containerCount ||
         b.avgUtil - a.avgUtil;
}

// ===== Search =====

/** The passes the search may run, most useful first; LEGACY_STRATEGY leads. */
export function portfolio() {
  const list = [LEGACY_STRATEGY];
  const add = (s) => {
    if (!list.some((t) => t.sort === s.sort && t.ep === s.ep && t.orient === s.orient && t.seed === s.seed)) list.push(s);
  };
  for (const ep of ['wall', 'floor', 'column']) {
    for (const orient of ['given', 'rotated']) {
      for (const sort of ['volume', 'height', 'area', 'longest']) add({ sort, ep, orient });
    }
  }
  // Randomised volume orders (fixed seeds → same input, same plan). Cheap
  // plans have budget left after the fixed passes; these spend it.
  for (let seed = 1; seed <= 60; seed++) {
    add({ sort: 'volume', ep: ['wall', 'floor', 'column'][seed % 3], orient: (seed >> 1) % 2 ? 'rotated' : 'given', noise: 0.5, seed });
  }
  return list;
}

function searchPlan(boxes, spec, opts) {
  const budget = opts.searchWork ?? SEARCH_WORK;
  const maxPasses = opts.maxPasses ?? Infinity;
  const canRotate = boxes.some((b) => getValidOrientations(b).length > 1);
  const start = work;

  // The legacy pass goes first; its cost is the yardstick for the rest.
  let best = buildPlan(boxes, spec, LEGACY_STRATEGY, opts);
  let bestName = strategyName(LEGACY_STRATEGY);
  const passCost = Math.max(1, work - start);
  // With several containers, half the budget goes to fill-each-container-best.
  const perContainer = opts.allowMultiContainer && best.containers.length > 1;
  const wholeLimit = start + budget * (perContainer ? 0.5 : 1);

  // Skip passes that would repeat one already run: same box sequence (boxes
  // of one SKU are interchangeable), same EP priority, same orientation order.
  const seen = new Set();
  const used = [];
  for (const s of portfolio()) {
    if (used.length >= maxPasses) break;
    const strategy = { ...s, orient: canRotate ? s.orient : 'given' };
    const key = `${strategy.ep}|${strategy.orient}|${sequenceKey(orderBoxes(boxes, strategy))}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (used.length === 0) { used.push(strategy); continue; } // the legacy pass, already run
    if (work + passCost > wholeLimit) break;
    used.push(strategy);
    const plan = buildPlan(boxes, spec, strategy, opts);
    if (betterPlan(plan, best)) { best = plan; bestName = strategyName(strategy); }
  }

  // Fill-each-container-best: per container, keep whichever pass loads the
  // most volume, then carry on with what is left. Often saves the last
  // container when no single whole-plan order can. One round over all
  // containers costs about one whole-plan pass per strategy.
  let perContainerPasses = 0;
  if (perContainer) {
    perContainerPasses = Math.min(used.length, Math.floor((start + budget - work) / passCost));
    if (perContainerPasses >= 2) {
      const plan = buildPlanPerContainer(boxes, spec, used.slice(0, perContainerPasses), opts);
      if (betterPlan(plan, best)) { best = plan; bestName = 'per-container'; }
    } else {
      perContainerPasses = 0;
    }
  }
  best.search = { passes: used.length, perContainerPasses, strategy: bestName, work: work - start };
  return best;
}

/** One pass with one portfolio strategy (benchmarks and tuning). */
export function packWithStrategy(cargoTypes, containerSpec, strategy, options = {}) {
  const opts = { allowMultiContainer: true, maxContainers: 20, ...options };
  return finalize(buildPlan(expandBoxes(cargoTypes), containerSpec, strategy, opts), containerSpec);
}

function strategyName(s) {
  return s.seed ? `${s.sort}~${s.seed}/${s.ep}/${s.orient}` : `${s.sort}/${s.ep}/${s.orient}`;
}

function sequenceKey(boxes) {
  let key = '';
  let prev = null;
  let run = 0;
  for (const b of boxes) {
    if (b.cargoId === prev) { run++; continue; }
    if (prev !== null) key += `${prev}*${run},`;
    prev = b.cargoId;
    run = 1;
  }
  return prev === null ? key : key + `${prev}*${run}`;
}

/** Less unplaced volume → fewer unplaced boxes → fewer containers. Ties keep `b`. */
function betterPlan(a, b) {
  const ua = a.remaining.reduce((s, x) => s + vol(x), 0);
  const ub = b.remaining.reduce((s, x) => s + vol(x), 0);
  if (Math.abs(ua - ub) > 1e-6) return ua < ub;
  if (a.remaining.length !== b.remaining.length) return a.remaining.length < b.remaining.length;
  return a.containers.length < b.containers.length;
}

function orderBoxes(boxes, s) {
  const cmp = SORTS[s.sort];
  let noise = null;
  if (s.noise) {
    // One factor per SKU, so a SKU's boxes stay together in the sequence.
    const r = rng(s.seed);
    noise = new Map();
    for (const b of boxes) if (!noise.has(b.cargoId)) noise.set(b.cargoId, 1 + s.noise * r());
  }
  return [...boxes].sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 1;
    const pb = PRIORITY_RANK[b.priority] ?? 1;
    if (pa !== pb) return pa - pb;
    return noise ? vol(b) * noise.get(b.cargoId) - vol(a) * noise.get(a.cargoId) : cmp(a, b);
  });
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ===== One plan =====

function expandBoxes(cargoTypes) {
  const allBoxes = [];
  for (const c of cargoTypes) {
    for (let i = 0; i < c.quantity; i++) {
      allBoxes.push({
        instanceId: `${c.id}#${i}`,
        cargoId: c.id,
        name: c.name,
        color: c.color,
        L: c.length,
        W: c.width,
        H: c.height,
        weightKg: c.weightKg ?? 0,
        // Constraints
        rotatable: c.rotatable ?? { yaw: true, pitch: false, roll: false },
        thisSideUp: c.thisSideUp ?? true,
        maxStackLayers: c.maxStackLayers ?? 99,
        maxLoadOnTopKg: c.maxLoadOnTopKg ?? Infinity,
        supportRatioMin: c.supportRatioMin ?? 0.8,
        priority: c.priority ?? 'normal',
        groupSameSku: c.groupSameSku ?? false,
      });
    }
  }
  return allBoxes;
}

/** One pass with one strategy over as many containers as it takes. */
function buildPlan(boxes, spec, strategy, opts) {
  const reasons = new Map(); // box → why it was left out (last attempt)
  const containers = [];
  let remaining = orderBoxes(boxes, strategy);
  let containerCount = 0;
  while (remaining.length > 0 && containerCount < opts.maxContainers) {
    containerCount++;
    const result = packOneContainer(remaining, spec, containerCount, strategy, reasons);
    remaining = result.unplaced;
    // Nothing fits (everything left is oversize/overweight): opening further
    // containers would only produce empty ones.
    if (result.placements.length === 0) break;
    containers.push(result.placements);
    if (!opts.allowMultiContainer) break;
  }
  return { containers, remaining, reasons };
}

/** Per container, keep the pass that loads the most volume, then continue. */
function buildPlanPerContainer(boxes, spec, strategies, opts) {
  const reasons = new Map();
  const containers = [];
  let remaining = boxes;
  let containerCount = 0;
  while (remaining.length > 0 && containerCount < opts.maxContainers) {
    containerCount++;
    let best = null;
    for (const s of strategies) {
      const why = new Map();
      const result = packOneContainer(orderBoxes(remaining, s), spec, containerCount, s, why);
      const loaded = result.placements.reduce((t, p) => t + p.L * p.W * p.H, 0);
      if (!best || loaded > best.loaded + 1e-6) best = { result, loaded, why };
    }
    for (const [box, why] of best.why) reasons.set(box, why);
    remaining = best.result.unplaced;
    if (best.result.placements.length === 0) break;
    containers.push(best.result.placements);
    if (!opts.allowMultiContainer) break;
  }
  return { containers, remaining, reasons };
}

/** Turn a plan into the public result shape. */
function finalize(plan, containerSpec) {
  const containers = plan.containers.map((placements, i) => ({
    containerId: `${containerSpec.id}-${i + 1}`,
    containerSpec,
    placements,
    stats: computeStats(placements, containerSpec),
  }));

  // Loading sequence: per container, physical load order is back of the
  // container first (door at +X), bottom before top; global seq spans containers.
  let globalSeq = 0;
  for (const ct of containers) {
    const ordered = [...ct.placements].sort(
      (a, b) => a.x - b.x || a.z - b.z || a.y - b.y
    );
    for (const p of ordered) p.loadSeq = ++globalSeq;
  }

  // Unplaced summary by cargoId (+ failure reason from last attempt)
  const unplacedMap = new Map();
  for (const box of plan.remaining) {
    const key = box.cargoId;
    const entry = unplacedMap.get(key) ?? { cargoId: key, name: box.name, count: 0, reasons: {} };
    entry.count++;
    const r = plan.reasons.get(box) ?? 'nospace';
    entry.reasons[r] = (entry.reasons[r] ?? 0) + 1;
    unplacedMap.set(key, entry);
  }
  const unplaced = Array.from(unplacedMap.values());

  const out = { containers, unplaced };
  if (plan.search) out.search = plan.search;
  return out;
}

function packOneContainer(boxes, container, containerNum, strategy, reasons) {
  const internal = container.internal;
  const epOrder = EP_ORDERS[strategy.ep];
  const placements = [];
  const unplaced = [];
  const grid = new Grid(internal, boxes);
  let extremePoints = [{ x: 0, y: 0, z: 0 }];
  let totalWeight = 0;
  // Stacking bookkeeping per placement, updated incrementally on each
  // placement so canPlace never has to re-walk the stacks:
  //   supporters — boxes directly beneath
  //   riders     — boxes directly on top
  //   layer      — 1 on the floor, 1 + highest supporter otherwise
  //   loadAbove  — total weight of every box resting on it, directly or not
  //   maxLayers  — its own maxStackLayers
  const stack = new Map();
  // Running centroid of each SKU, for groupSameSku.
  const centroids = new Map();
  // SKU → placement count when its last box found no spot. Boxes of one SKU
  // are identical, so until something new is placed the next one fails too.
  const failedAt = new Map();

  // Orientations per SKU in this pass's preference order, and the smallest
  // extent any box can take along each axis: an EP with less room than that
  // left on some axis can never take a box, so it is dropped on creation.
  const orientCache = new Map();
  const minExt = { L: Infinity, W: Infinity, H: Infinity };
  for (const box of boxes) {
    if (orientCache.has(box.cargoId)) continue;
    const list = getValidOrientations(box);
    if (strategy.orient === 'rotated') list.reverse();
    for (const o of list) o.key = `${o.L}x${o.W}x${o.H}`;
    orientCache.set(box.cargoId, list);
    for (const o of list) {
      minExt.L = Math.min(minExt.L, o.L);
      minExt.W = Math.min(minExt.W, o.W);
      minExt.H = Math.min(minExt.H, o.H);
    }
  }

  for (const box of boxes) {
    work += 10;
    // Container weight check
    if (totalWeight + box.weightKg > container.payloadKg + EPSILON) {
      reasons.set(box, box.weightKg > container.payloadKg ? 'overweight' : 'payload');
      unplaced.push(box);
      continue;
    }

    if (failedAt.get(box.cargoId) === placements.length) {
      reasons.set(box, 'nospace');
      unplaced.push(box);
      continue;
    }

    const orientations = orientCache.get(box.cargoId);

    // Oversize: no orientation fits even an empty container
    const fitsAtAll = orientations.some(
      (o) => o.L <= internal.length + EPSILON &&
             o.W <= internal.width + EPSILON &&
             o.H <= internal.height + EPSILON
    );
    if (!fitsAtAll) {
      reasons.set(box, 'oversize');
      unplaced.push(box);
      continue;
    }
    let placed = false;

    let sortedEPs = extremePoints; // kept in epOrder by updateExtremePoints

    // groupSameSku (FR 3.4): prefer the placement point that puts this box
    // closest to the centroid of the same cargo already placed, so the SKU
    // forms one compact cluster. Ties keep the strategy's EP order.
    if (box.groupSameSku) {
      const c = centroids.get(box.cargoId);
      if (c) {
        work += 8 * extremePoints.length;
        const cx = c.sx / c.n, cy = c.sy / c.n, cz = c.sz / c.n;
        const distSq = (ep) =>
          (ep.x + box.L / 2 - cx) ** 2 + (ep.y + box.W / 2 - cy) ** 2 + (ep.z + box.H / 2 - cz) ** 2;
        sortedEPs = extremePoints
          .map((ep) => ({ ep, d: distSq(ep) }))
          .sort((a, b) => a.d - b.d)
          .map((e) => e.ep);
      }
    }

    const lifo = box.priority === 'lifo';
    for (const ep of sortedEPs) {
      for (const orient of orientations) {
        work++;
        // Boundary, collision and LIFO-blocking failures are permanent (boxes
        // are never removed), so each EP remembers which box sizes they
        // ruled out and the next box of that size skips straight past.
        const dead = ep.dead;
        if (dead && (dead.has(orient.key) || (lifo && dead.has(orient.key + '|lifo')))) continue;
        const fit = canPlace(ep, orient, box, grid, container, stack);
        if (fit === BLOCKED || fit === LIFO_BLOCKED) {
          (ep.dead ??= new Set()).add(fit === BLOCKED ? orient.key : orient.key + '|lifo');
          continue;
        }
        if (fit) {
          const placement = {
            instanceId: box.instanceId,
            cargoId: box.cargoId,
            name: box.name,
            color: box.color,
            x: ep.x,
            y: ep.y,
            z: ep.z,
            L: orient.L,
            W: orient.W,
            H: orient.H,
            weightKg: box.weightKg,
            maxLoadOnTopKg: box.maxLoadOnTopKg,
            thisSideUp: box.thisSideUp,
            priority: box.priority,
            nonStackable: box.maxStackLayers <= 1 || box.maxLoadOnTopKg <= 0,
            yaw: orient.yaw,
            pitch: orient.pitch,
            roll: orient.roll,
            containerNum,
          };
          placements.push(placement);
          grid.insert(placement);
          const lift = fit.lift;
          stack.set(placement, {
            supporters: fit.supporters, riders: [], layer: fit.layer,
            loadAbove: lift ? lift.onNew : 0, maxLayers: box.maxStackLayers,
          });
          for (const s of fit.supporters) stack.get(s).riders.push(placement);
          for (const below of fit.chain) stack.get(below).loadAbove += box.weightKg + (lift?.extra.get(below) ?? 0);
          if (lift) {
            // It slid in under boxes already placed: they now rest on it too.
            for (const a of fit.riders) {
              stack.get(a).supporters.push(placement);
              stack.get(placement).riders.push(a);
            }
            for (const [a, l] of lift.newLayer) stack.get(a).layer = l;
          }
          totalWeight += box.weightKg;
          const c = centroids.get(box.cargoId) ?? { n: 0, sx: 0, sy: 0, sz: 0 };
          c.n++;
          c.sx += placement.x + placement.L / 2;
          c.sy += placement.y + placement.W / 2;
          c.sz += placement.z + placement.H / 2;
          centroids.set(box.cargoId, c);
          extremePoints = updateExtremePoints(extremePoints, placement, grid, internal, minExt, epOrder);
          placed = true;
          break;
        }
      }
      if (placed) break;
    }

    if (!placed) {
      reasons.set(box, 'nospace');
      unplaced.push(box);
      failedAt.set(box.cargoId, placements.length);
    }
  }

  return { placements, unplaced };
}

function getValidOrientations(box) {
  const orientations = [];
  const { L, W, H, rotatable, thisSideUp } = box;

  // Identity
  orientations.push({ L, W, H, yaw: 0, pitch: 0, roll: 0 });

  // Yaw 90°: swap L and W
  if (rotatable.yaw) {
    orientations.push({ L: W, W: L, H, yaw: 90, pitch: 0, roll: 0 });
  }

  // Pitch/Roll: only if thisSideUp is false
  if (!thisSideUp) {
    if (rotatable.pitch) {
      // W ↔ H
      orientations.push({ L, W: H, H: W, yaw: 0, pitch: 90, roll: 0 });
      if (rotatable.yaw) {
        orientations.push({ L: H, W: L, H: W, yaw: 90, pitch: 90, roll: 0 });
      }
    }
    if (rotatable.roll) {
      // L ↔ H
      orientations.push({ L: H, W, H: L, yaw: 0, pitch: 0, roll: 90 });
      if (rotatable.yaw) {
        orientations.push({ L: W, W: H, H: L, yaw: 90, pitch: 0, roll: 90 });
      }
    }
  }

  return orientations;
}

/**
 * Uniform 3D grid over the container. Each placement is listed in every cell
 * its box touches, so collision/support/LIFO checks look only at nearby boxes
 * instead of every box placed so far.
 */
class Grid {
  constructor(internal, boxes) {
    // Cell edge ≈ a typical box edge, so a box touches only a few cells.
    let total = 0;
    for (const b of boxes) total += vol(b);
    let cell = Math.max(5, Math.cbrt(boxes.length ? total / boxes.length : 1));
    const count = (s) =>
      Math.ceil(internal.length / s) * Math.ceil(internal.width / s) * Math.ceil(internal.height / s);
    while (count(cell) > 100000) cell *= 1.5;
    this.cell = cell;
    this.nx = Math.max(1, Math.ceil(internal.length / cell));
    this.ny = Math.max(1, Math.ceil(internal.width / cell));
    this.nz = Math.max(1, Math.ceil(internal.height / cell));
    this.cells = new Array(this.nx * this.ny * this.nz);
    this.items = [];
    this.mark = new Uint32Array(boxes.length + 1);
    this.stamp = 0;
  }

  index(v, n) {
    const i = Math.floor(v / this.cell);
    return i < 0 ? 0 : i >= n ? n - 1 : i;
  }

  insert(p) {
    const id = this.items.length;
    this.items.push(p);
    const x1 = this.index(p.x + p.L, this.nx), y1 = this.index(p.y + p.W, this.ny), z1 = this.index(p.z + p.H, this.nz);
    for (let ix = this.index(p.x, this.nx); ix <= x1; ix++) {
      for (let iy = this.index(p.y, this.ny); iy <= y1; iy++) {
        for (let iz = this.index(p.z, this.nz); iz <= z1; iz++) {
          const k = (ix * this.ny + iy) * this.nz + iz;
          (this.cells[k] ??= []).push(id);
        }
      }
    }
  }

  /** Calls fn(placement, id) once per placement listed in the cells the region touches; stops at the first true. */
  some(x0, y0, z0, x1, y1, z1, fn) {
    const s = ++this.stamp;
    const ax = this.index(x0, this.nx), bx = this.index(x1, this.nx);
    const ay = this.index(y0, this.ny), by = this.index(y1, this.ny);
    const az = this.index(z0, this.nz), bz = this.index(z1, this.nz);
    for (let ix = ax; ix <= bx; ix++) {
      for (let iy = ay; iy <= by; iy++) {
        for (let iz = az; iz <= bz; iz++) {
          const list = this.cells[(ix * this.ny + iy) * this.nz + iz];
          if (!list) continue;
          work += list.length;
          for (const id of list) {
            if (this.mark[id] === s) continue;
            this.mark[id] = s;
            if (fn(this.items[id], id)) return true;
          }
        }
      }
    }
    return false;
  }
}

// canPlace failures that can never clear later in the pass (placed boxes stay put).
const BLOCKED = 0;      // outside the container, or overlaps a placed box
const LIFO_BLOCKED = -1; // a later-unloaded box stands between it and the door

/**
 * @returns {BLOCKED | LIFO_BLOCKED | false | {supporters: Array, chain: Array, layer: number}}
 *   BLOCKED / LIFO_BLOCKED / false if the box can't go at `ep` in this
 *   orientation (false = for now: support or load limits may change);
 *   otherwise what it would rest on (`chain` = every box beneath it).
 */
function canPlace(ep, orient, box, grid, container, stack) {
  const { x, y, z } = ep;
  const { L, W, H } = orient;
  const internal = container.internal;

  // 1. Boundary check
  if (
    x + L > internal.length + EPSILON ||
    y + W > internal.width + EPSILON ||
    z + H > internal.height + EPSILON
  ) return BLOCKED;

  // 2. Collision check (AABB)
  if (grid.some(x + EPSILON, y + EPSILON, z + EPSILON, x + L - EPSILON, y + W - EPSILON, z + H - EPSILON,
    (p) => intersects(x, y, z, L, W, H, p.x, p.y, p.z, p.L, p.W, p.H))) return BLOCKED;

  // 3. LIFO: the box is unloaded first, so nothing that leaves later may
  // stand between it and the door (+X). LIFO boxes are placed last, so
  // nothing non-LIFO can end up on top of or in front of them afterwards.
  if (box.priority === 'lifo' &&
      grid.some(x + L + EPSILON, y + EPSILON, z + EPSILON, internal.length + 1, y + W - EPSILON, z + H - EPSILON,
        (p) => p.priority !== 'lifo' &&
               p.x + p.L > x + L + EPSILON &&
               p.y + p.W > y + EPSILON && y + W > p.y + EPSILON &&
               p.z + p.H > z + EPSILON && z + H > p.z + EPSILON)) return LIFO_BLOCKED;

  let supporters = [];
  let chain = [];
  let layer = 1;
  if (z > EPSILON) {
    // 4. Support / stacking check — boxes whose top is this box's bottom.
    // Kept in placement order so every sum below matches a full scan exactly.
    const ids = [];
    grid.some(x + EPSILON, y + EPSILON, z - EPSILON, x + L - EPSILON, y + W - EPSILON, z + EPSILON, (p, id) => {
      if (Math.abs(p.z + p.H - z) < EPSILON && rectanglesIntersect(x, y, L, W, p.x, p.y, p.L, p.W)) ids.push(id);
      return false;
    });
    if (ids.length === 0) return false;
    ids.sort((a, b) => a - b);
    supporters = ids.map((id) => grid.items[id]);

    // Support ratio (bottom area covered)
    const baseArea = L * W;
    let supportedArea = 0;
    for (const s of supporters) {
      const ix = Math.max(x, s.x);
      const iy = Math.max(y, s.y);
      const ax = Math.min(x + L, s.x + s.L);
      const ay = Math.min(y + W, s.y + s.W);
      supportedArea += Math.max(0, ax - ix) * Math.max(0, ay - iy);
    }
    if (supportedArea / baseArea < box.supportRatioMin - EPSILON) return false;

    // 5. Max stack layers
    for (const s of supporters) layer = Math.max(layer, stack.get(s).layer + 1);
    if (layer > box.maxStackLayers) return false;

    // 6. Top-load limit of every box beneath: the new box presses on its
    // direct supporters and on everything under them. (Conservative: each box
    // in the chain is charged the full weight, not a share of it.)
    const seen = new Set(supporters);
    const queue = [...supporters];
    while (queue.length) {
      const s = queue.pop();
      const info = stack.get(s);
      const limit = s.maxLoadOnTopKg ?? Infinity;
      if (info.loadAbove + box.weightKg > limit + EPSILON) return false;
      chain.push(s);
      for (const below of info.supporters) {
        if (!seen.has(below)) { seen.add(below); queue.push(below); }
      }
    }
  }

  // 7. Boxes already resting where this box's top will be: it slides in under
  // an overhang. They, and everything on them, then also press on this box
  // and on everything beneath it, and may move up a layer.
  const riders = [];
  grid.some(x + EPSILON, y + EPSILON, z + H - EPSILON, x + L - EPSILON, y + W - EPSILON, z + H + EPSILON, (p) => {
    if (Math.abs(p.z - (z + H)) < EPSILON && rectanglesIntersect(x, y, L, W, p.x, p.y, p.L, p.W)) riders.push(p);
    return false;
  });
  if (riders.length === 0) return { supporters, chain, layer, riders };
  const lift = liftRiders(riders, box, layer, chain, stack);
  if (!lift) return false;
  return { supporters, chain, layer, riders, lift };
}

/**
 * The new box (on `layer`, above `chain`) goes in under `riders`. Returns the
 * riders' new layers and the extra weight each box below takes on, or null
 * if that breaks a layer or top-load limit.
 */
function liftRiders(riders, box, layer, chain, stack) {
  // Everything resting on the new box, directly or not, bottom up.
  const up = [];
  const inUp = new Set();
  const queue = [...riders];
  while (queue.length) {
    const a = queue.pop();
    if (inUp.has(a)) continue;
    inUp.add(a);
    up.push(a);
    queue.push(...stack.get(a).riders);
  }
  up.sort((a, b) => a.z - b.z);

  const direct = new Set(riders);
  const newLayer = new Map();
  for (const a of up) {
    const info = stack.get(a);
    let l = direct.has(a) ? layer + 1 : 1;
    for (const s of info.supporters) l = Math.max(l, (newLayer.get(s) ?? stack.get(s).layer) + 1);
    if (l > info.maxLayers) return null;
    newLayer.set(a, l);
  }

  // Each box above now also presses on the new box and on its chain, except
  // where it already did through another path.
  const extra = new Map();
  let onNew = 0;
  for (const a of up) {
    onNew += a.weightKg;
    const under = new Set();
    const q = [...stack.get(a).supporters];
    while (q.length) {
      const s = q.pop();
      if (under.has(s)) continue;
      under.add(s);
      q.push(...stack.get(s).supporters);
    }
    for (const d of chain) if (!under.has(d)) extra.set(d, (extra.get(d) ?? 0) + a.weightKg);
  }
  if (onNew > box.maxLoadOnTopKg + EPSILON) return null;
  for (const d of chain) {
    const add = extra.get(d) ?? 0;
    if (add && stack.get(d).loadAbove + box.weightKg + add > (d.maxLoadOnTopKg ?? Infinity) + EPSILON) return null;
  }
  return { newLayer, extra, onNew };
}

function intersects(x1, y1, z1, L1, W1, H1, x2, y2, z2, L2, W2, H2) {
  return (
    x1 + L1 > x2 + EPSILON &&
    x2 + L2 > x1 + EPSILON &&
    y1 + W1 > y2 + EPSILON &&
    y2 + W2 > y1 + EPSILON &&
    z1 + H1 > z2 + EPSILON &&
    z2 + H2 > z1 + EPSILON
  );
}

function rectanglesIntersect(x1, y1, L1, W1, x2, y2, L2, W2) {
  return (
    x1 + L1 > x2 + EPSILON &&
    x2 + L2 > x1 + EPSILON &&
    y1 + W1 > y2 + EPSILON &&
    y2 + W2 > y1 + EPSILON
  );
}

// An EP lies inside box p (it would make any box placed there collide with p).
function insideBox(ep, p) {
  return ep.x >= p.x - EPSILON && ep.x < p.x + p.L - EPSILON &&
         ep.y >= p.y - EPSILON && ep.y < p.y + p.W - EPSILON &&
         ep.z >= p.z - EPSILON && ep.z < p.z + p.H - EPSILON;
}

function updateExtremePoints(currentEPs, placement, grid, internal, minExt, epOrder) {
  const { x, y, z, L, W, H } = placement;
  const newPoints = [
    { x: x + L, y, z },
    { x, y: y + W, z },
    { x, y, z: z + H },
  ];

  work += 4 * currentEPs.length;
  // Remove EPs covered by the new placement
  const result = currentEPs.filter((ep) => !insideBox(ep, placement));

  // Add new ones, skipping dead points (no room left for any box on some
  // axis, or inside a box already placed) and duplicates.
  for (const np of newPoints) {
    if (np.x + minExt.L > internal.length + EPSILON ||
        np.y + minExt.W > internal.width + EPSILON ||
        np.z + minExt.H > internal.height + EPSILON) continue;
    if (grid.some(np.x - EPSILON, np.y - EPSILON, np.z - EPSILON, np.x + EPSILON, np.y + EPSILON, np.z + EPSILON,
      (p) => insideBox(np, p))) continue;
    if (!result.some((ep) => Math.abs(ep.x - np.x) < EPSILON && Math.abs(ep.y - np.y) < EPSILON && Math.abs(ep.z - np.z) < EPSILON)) {
      // keep the list in epOrder (binary-search insert)
      let lo = 0, hi = result.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (epOrder(result[mid], np) <= 0) lo = mid + 1; else hi = mid;
      }
      result.splice(lo, 0, np);
    }
  }
  return result;
}

function computeStats(placements, container) {
  const internal = container.internal;
  const containerVol = internal.length * internal.width * internal.height;
  let usedVol = 0;
  let usedWeight = 0;
  const perCargo = new Map();

  for (const p of placements) {
    usedVol += p.L * p.W * p.H;
    usedWeight += p.weightKg;
    perCargo.set(p.cargoId, (perCargo.get(p.cargoId) ?? 0) + 1);
  }

  return {
    placedBoxes: placements.length,
    volumeUtilization: usedVol / containerVol,
    weightUtilization: usedWeight / container.payloadKg,
    usedWeightKg: usedWeight,
    payloadKg: container.payloadKg,
    perCargo: Array.from(perCargo.entries()).map(([cargoId, count]) => ({ cargoId, count })),
  };
}

/** Work units spent so far (for benchmarks and budget calibration). */
export function workCounter() {
  return work;
}
