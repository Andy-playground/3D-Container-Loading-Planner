// Independent checker: does a packing result obey every loading rule?
// Written separately from the packer on purpose, so a packer bug cannot hide
// behind shared code. Returns a list of human-readable violations.

import { orientations } from '../src/bounds.js';

const EPS = 0.001;

export function validatePlan(cargo, spec, result) {
  const errors = [];
  const byId = new Map(cargo.map((c) => [c.id, c]));
  const { length, width, height } = spec.internal;

  // Every box accounted for exactly once.
  const placedCount = new Map();
  const seen = new Set();
  for (const ct of result.containers) {
    for (const p of ct.placements) {
      if (seen.has(p.instanceId)) errors.push(`${p.instanceId} placed twice`);
      seen.add(p.instanceId);
      placedCount.set(p.cargoId, (placedCount.get(p.cargoId) ?? 0) + 1);
    }
  }
  const unplacedCount = new Map(result.unplaced.map((u) => [u.cargoId, u.count]));
  for (const c of cargo) {
    const n = (placedCount.get(c.id) ?? 0) + (unplacedCount.get(c.id) ?? 0);
    if (n !== c.quantity) errors.push(`${c.id}: placed + unplaced = ${n}, expected ${c.quantity}`);
  }

  for (const ct of result.containers) {
    const ps = ct.placements;
    const kg = ps.reduce((s, p) => s + p.weightKg, 0);
    if (kg > spec.payloadKg + EPS) errors.push(`${ct.containerId}: payload ${kg} > ${spec.payloadKg}`);

    for (const p of ps) {
      const c = byId.get(p.cargoId);
      if (p.x < -EPS || p.y < -EPS || p.z < -EPS || p.x + p.L > length + EPS || p.y + p.W > width + EPS || p.z + p.H > height + EPS) {
        errors.push(`${p.instanceId} out of bounds`);
      }
      if (!orientations(c).some((o) => Math.abs(o[0] - p.L) < EPS && Math.abs(o[1] - p.W) < EPS && Math.abs(o[2] - p.H) < EPS)) {
        errors.push(`${p.instanceId} in a forbidden orientation ${p.L}×${p.W}×${p.H}`);
      }
    }

    // Overlap (sweep along x)
    const byX = [...ps].sort((a, b) => a.x - b.x);
    for (let i = 0; i < byX.length; i++) {
      const a = byX[i];
      for (let j = i + 1; j < byX.length && byX[j].x < a.x + a.L - EPS; j++) {
        const b = byX[j];
        if (a.y + a.W > b.y + EPS && b.y + b.W > a.y + EPS && a.z + a.H > b.z + EPS && b.z + b.H > a.z + EPS) {
          errors.push(`${a.instanceId} overlaps ${b.instanceId}`);
        }
      }
    }

    // Support graph: who rests directly on whom
    const below = new Map();
    for (const p of ps) {
      if (p.z <= EPS) { below.set(p, []); continue; }
      const sup = ps.filter((q) => Math.abs(q.z + q.H - p.z) < EPS &&
        q.x < p.x + p.L - EPS && p.x < q.x + q.L - EPS && q.y < p.y + p.W - EPS && p.y < q.y + q.W - EPS);
      below.set(p, sup);
      let area = 0;
      for (const q of sup) {
        area += Math.max(0, Math.min(p.x + p.L, q.x + q.L) - Math.max(p.x, q.x)) *
                Math.max(0, Math.min(p.y + p.W, q.y + q.W) - Math.max(p.y, q.y));
      }
      const need = byId.get(p.cargoId).supportRatioMin ?? 0.8;
      if (area / (p.L * p.W) < need - EPS) errors.push(`${p.instanceId} supported ${(area / (p.L * p.W) * 100).toFixed(0)}% < ${need * 100}%`);
    }

    // Stack layers
    const layer = new Map();
    for (const p of [...ps].sort((a, b) => a.z - b.z)) {
      const sup = below.get(p);
      layer.set(p, sup.length ? 1 + Math.max(...sup.map((q) => layer.get(q))) : 1);
      const max = byId.get(p.cargoId).maxStackLayers ?? 99;
      if (layer.get(p) > max) errors.push(`${p.instanceId} on layer ${layer.get(p)} > max ${max}`);
    }

    // Top load: every box carries the full weight of everything resting on it, directly or not
    const load = new Map(ps.map((p) => [p, 0]));
    for (const p of ps) {
      const chain = new Set();
      const queue = [...below.get(p)];
      while (queue.length) {
        const q = queue.pop();
        if (chain.has(q)) continue;
        chain.add(q);
        queue.push(...below.get(q));
      }
      for (const q of chain) load.set(q, load.get(q) + p.weightKg);
    }
    for (const p of ps) {
      const max = byId.get(p.cargoId).maxLoadOnTopKg ?? Infinity;
      if (load.get(p) > max + EPS) errors.push(`${p.instanceId} carries ${load.get(p)} kg > ${max} kg`);
    }

    // LIFO: nothing unloaded later may stand between a LIFO box and the door (+x)
    for (const p of ps) {
      if (p.priority !== 'lifo') continue;
      for (const q of ps) {
        if (q.priority !== 'lifo' && q.x + q.L > p.x + p.L + EPS &&
            q.y + q.W > p.y + EPS && p.y + p.W > q.y + EPS && q.z + q.H > p.z + EPS && p.z + p.H > q.z + EPS) {
          errors.push(`${q.instanceId} blocks LIFO box ${p.instanceId} from the door`);
        }
      }
    }
  }
  return errors;
}
