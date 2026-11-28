// Lower bounds on the number of containers (and an upper bound on what one
// container can hold), used to tell how far a plan is from optimal.
// Every bound relaxes the problem (no support / load / LIFO rules), so the true
// optimum is always ≥ the lower bound; a plan that meets it is proven optimal.

/** Orientations a cargo item may take, as [x, y, z] extents (same rules as the packer). */
export function orientations(c) {
  const { length: L, width: W, height: H } = c;
  const rot = c.rotatable ?? { yaw: true, pitch: false, roll: false };
  const out = [[L, W, H]];
  if (rot.yaw) out.push([W, L, H]);
  if (!(c.thisSideUp ?? true)) {
    if (rot.pitch) { out.push([L, H, W]); if (rot.yaw) out.push([H, L, W]); }
    if (rot.roll) { out.push([H, W, L]); if (rot.yaw) out.push([W, H, L]); }
  }
  return out;
}

/**
 * Largest total ≤ cap that a row of boxes can reach along one axis. Any packing
 * can be pushed into the corner so every box ends at such a sum ("normal
 * patterns"), so the container is effectively only this long on that axis.
 */
function maxReach(types, cap, axis) {
  const S = 10; // work in mm
  const C = Math.floor(cap * S + 1e-6);
  const reach = new Uint8Array(C + 1);
  reach[0] = 1;
  for (const t of types) {
    const ext = [...new Set(t.fits.map((o) => Math.round(o[axis] * S)))].filter((e) => e > 0 && e <= C);
    if (!ext.length) continue;
    const copies = Math.min(t.count, Math.floor(C / Math.min(...ext)));
    if (copies * Math.min(...ext) >= C) {
      for (const e of ext) for (let s = e; s <= C; s++) if (reach[s - e]) reach[s] = 1;
    } else {
      for (let k = 0; k < copies; k++) {
        for (let s = C; s >= 1; s--) if (!reach[s]) for (const e of ext) if (s >= e && reach[s - e]) { reach[s] = 1; break; }
      }
    }
    if (reach[C]) return cap;
  }
  for (let s = C; s >= 0; s--) if (reach[s]) return s / S;
  return 0;
}

/** Lower bound on containers for the plan, plus the pieces it came from. */
export function lowerBound(cargo, spec) {
  const { length, width, height } = spec.internal;
  const types = [];
  for (const c of cargo) {
    const fits = orientations(c).filter((o) => o[0] <= length + 1e-6 && o[1] <= width + 1e-6 && o[2] <= height + 1e-6);
    if (!fits.length || (c.weightKg ?? 0) > spec.payloadKg) continue; // never placeable
    types.push({ c, fits, count: c.quantity, v: c.length * c.width * c.height });
  }
  if (!types.length) return { lb: 0, effVol: 0, oneContainerVol: 0 };

  const Lr = maxReach(types, length, 0);
  const Wr = maxReach(types, width, 1);
  const Hr = maxReach(types, height, 2);
  const effVol = Lr * Wr * Hr;

  const totalVol = types.reduce((s, t) => s + t.v * t.count, 0);
  const totalKg = types.reduce((s, t) => s + (t.c.weightKg ?? 0) * t.count, 0);
  let byVolume;
  let oneContainerVol;
  if (types.length === 1) {
    const perContainer = Math.max(1, Math.floor(effVol / types[0].v + 1e-9));
    byVolume = Math.ceil(types[0].count / perContainer);
    oneContainerVol = Math.min(types[0].count, perContainer) * types[0].v;
  } else {
    byVolume = Math.ceil(totalVol / effVol - 1e-9);
    oneContainerVol = Math.min(totalVol, effVol);
  }
  const byWeight = Math.ceil(totalKg / spec.payloadKg - 1e-9);
  // Boxes that may not have anything under them (maxStackLayers 1) need floor space.
  const floorArea = types
    .filter((t) => (t.c.maxStackLayers ?? 99) <= 1)
    .reduce((s, t) => s + t.count * Math.min(...t.fits.map((o) => o[0] * o[1])), 0);
  const byFloor = Math.ceil(floorArea / (Lr * Wr) - 1e-9);

  return { lb: Math.max(1, byVolume, byWeight, byFloor), byVolume, byWeight, byFloor, effVol, oneContainerVol };
}
