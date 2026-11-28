// Industry benchmark scenarios for the packer.
// Each generator takes a seeded RNG and returns { cargo, spec? } in the app's
// CargoItem shape (SDD §6.1). `spec` overrides the scenario's container.
// Dimensions in cm, weight in kg.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const num = (r, lo, hi) => lo + r() * (hi - lo);
const pick = (r, list) => list[Math.floor(r() * list.length)];

function item(i, L, W, H, kg, extra = {}) {
  return {
    id: `S${i}`, name: `SKU ${i + 1}`, color: '#888888',
    length: L, width: W, height: H, weightKg: Math.round(kg * 10) / 10, quantity: 1,
    rotatable: { yaw: true, pitch: false, roll: false }, thisSideUp: true,
    maxStackLayers: 99, maxLoadOnTopKg: Infinity, supportRatioMin: 0.8,
    priority: 'normal', groupSameSku: false,
    ...extra,
  };
}

/** Split `fill` container volumes of cargo across the SKUs by random shares. */
function setQuantities(r, items, containerVol, fill, maxBoxes = 2000) {
  const shares = items.map(() => 0.3 + r());
  const total = shares.reduce((s, x) => s + x, 0);
  for (const [i, it] of items.entries()) {
    const v = it.length * it.width * it.height;
    it.quantity = Math.max(1, Math.round((shares[i] / total) * fill * containerVol / v));
  }
  // keep the benchmark fast: scale down plans with very many boxes
  const n = items.reduce((s, it) => s + it.quantity, 0);
  if (n > maxBoxes) for (const it of items) it.quantity = Math.max(1, Math.round(it.quantity * maxBoxes / n));
  return items;
}

const cvol = (c) => c.internal.length * c.internal.width * c.internal.height;

/** Corrugated cartons: random sizes, density and crush limit. */
function cartons(r, spec, k, size, fill, extra = () => ({})) {
  const items = [];
  for (let i = 0; i < k; i++) {
    const L = int(r, ...size.L), W = int(r, ...size.W), H = int(r, ...size.H);
    const kg = (L * W * H / 1e6) * num(r, ...(size.density ?? [120, 350]));
    items.push(item(i, L, W, H, kg, { maxLoadOnTopKg: Math.round(kg * num(r, 8, 20)), ...extra(i) }));
  }
  return setQuantities(r, items, cvol(spec), fill);
}

const APPLIANCES = [
  // L, W, H, kg, maxStackLayers, maxLoadOnTopKg
  ['冰箱(大)', 75, 72, 185, 85, 1, 0],
  ['冰箱(小)', 60, 62, 145, 55, 1, 0],
  ['洗衣機', 64, 62, 88, 68, 2, 70],
  ['乾衣機', 64, 62, 88, 40, 2, 70],
  ['洗碗機', 64, 65, 88, 45, 2, 50],
  ['微波爐', 55, 45, 35, 14, 6, 80],
  ['55吋電視', 135, 18, 85, 22, 2, 25],
  ['冷氣室內機', 95, 35, 32, 15, 6, 80],
  ['冷氣室外機', 90, 40, 70, 45, 2, 60],
];

const PALLET_BASES = [[120, 100], [120, 80], [110, 110], [122, 102]];

// Strongly heterogeneous: guillotine-cut the container, so a 100% fill exists.
function perfectFit(r, dims, n, step = 10, minSide = 30) {
  let blocks = [{ l: dims[0], w: dims[1], h: dims[2] }];
  while (blocks.length < n) {
    const cands = blocks.map((b, i) => ({ b, i })).filter(({ b }) => b.l >= 2 * minSide || b.w >= 2 * minSide || b.h >= 2 * minSide);
    if (!cands.length) break;
    const totalV = cands.reduce((s, { b }) => s + b.l * b.w * b.h, 0);
    let t = r() * totalV;
    let chosen = cands[0];
    for (const c of cands) { t -= c.b.l * c.b.w * c.b.h; if (t <= 0) { chosen = c; break; } }
    const b = chosen.b;
    const ax = pick(r, ['l', 'w', 'h'].filter((a) => b[a] >= 2 * minSide));
    const cut = minSide + step * Math.floor(r() * (Math.floor((b[ax] - 2 * minSide) / step) + 1));
    blocks.splice(chosen.i, 1, { ...b, [ax]: cut }, { ...b, [ax]: b[ax] - cut });
  }
  return blocks.map((b, i) => item(i, b.l, b.w, b.h, (b.l * b.w * b.h / 1e6) * 150));
}

export const SCENARIOS = [
  {
    id: 'fmcg-1', label: '快消品 · 單一 SKU', container: 'OCEAN_40HQ',
    gen: (r, spec) => ({ cargo: cartons(r, spec, 1, { L: [35, 70], W: [25, 50], H: [20, 45] }, num(r, 0.5, 2.2)) }),
  },
  {
    id: 'fmcg-few', label: '快消品 · 2–5 SKU', container: 'OCEAN_40HQ',
    gen: (r, spec) => ({ cargo: cartons(r, spec, int(r, 2, 5), { L: [35, 70], W: [25, 50], H: [20, 45] }, num(r, 0.5, 2.2)) }),
  },
  {
    id: 'wholesale', label: '批發 · 6–20 SKU', container: 'OCEAN_40GP',
    gen: (r, spec) => ({ cargo: cartons(r, spec, int(r, 6, 20), { L: [25, 80], W: [20, 60], H: [15, 60] }, num(r, 0.5, 2.2)) }),
  },
  {
    id: 'ecommerce', label: '電商 · 30–120 SKU（半數可翻轉）', container: 'OCEAN_20GP',
    gen: (r, spec) => ({
      cargo: cartons(r, spec, int(r, 30, 120), { L: [20, 70], W: [15, 50], H: [10, 45] }, num(r, 0.4, 1.6), () =>
        r() < 0.5 ? { thisSideUp: false, rotatable: { yaw: true, pitch: true, roll: true } } : {}),
    }),
  },
  {
    id: 'truck-mixed', label: '卡車零擔 · 10–40 SKU', container: 'TRUCK_53FT_DRYVAN',
    gen: (r, spec) => ({ cargo: cartons(r, spec, int(r, 10, 40), { L: [30, 120], W: [25, 80], H: [20, 100] }, num(r, 0.4, 1.6)) }),
  },
  {
    id: 'bikes', label: '自行車 · 2–6 SKU（窄高紙箱）', container: 'OCEAN_40HQ',
    gen: (r, spec) => ({
      cargo: cartons(r, spec, int(r, 2, 6), { L: [125, 150], W: [20, 32], H: [65, 90], density: [80, 160] }, num(r, 0.4, 2.0)),
    }),
  },
  {
    id: 'soft-goods', label: '紡織軟包 · 3–12 SKU（可任意翻轉）', container: 'OCEAN_40HQ',
    gen: (r, spec) => ({
      cargo: cartons(r, spec, int(r, 3, 12), { L: [40, 80], W: [30, 60], H: [20, 50], density: [80, 200] }, num(r, 0.5, 2.0), () =>
        ({ thisSideUp: false, rotatable: { yaw: true, pitch: true, roll: true } })),
    }),
  },
  {
    id: 'furniture', label: '家具 · 5–15 SKU（部分不可堆疊）', container: 'OCEAN_40HQ',
    gen: (r, spec) => {
      const items = [];
      const k = int(r, 5, 15);
      for (let i = 0; i < k; i++) {
        const L = int(r, 60, 220), W = int(r, 40, 110), H = int(r, 30, 120);
        const kg = num(r, 15, 90);
        items.push(item(i, L, W, H, kg, r() < 0.3
          ? { maxStackLayers: 1, maxLoadOnTopKg: 0 }
          : { maxStackLayers: int(r, 2, 4), maxLoadOnTopKg: Math.round(num(r, 40, 160)) }));
      }
      return { cargo: setQuantities(r, items, cvol(spec), num(r, 0.4, 2.0)) };
    },
  },
  {
    id: 'appliances', label: '家電 · 3–6 SKU', container: 'OCEAN_40HQ',
    gen: (r, spec) => {
      const pool = [...APPLIANCES];
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      pool.length = int(r, 3, 6);
      const items = pool.map(([name, L, W, H, kg, layers, load], i) =>
        item(i, L + int(r, -3, 3), W + int(r, -3, 3), H + int(r, -3, 3), kg, { name, maxStackLayers: layers, maxLoadOnTopKg: load, supportRatioMin: 0.9 }));
      return { cargo: setQuantities(r, items, cvol(spec), num(r, 0.4, 1.8)) };
    },
  },
  {
    id: 'pallets', label: '棧板 · 1–4 種', container: 'OCEAN_40GP',
    gen: (r, spec) => {
      const k = int(r, 1, 4);
      const items = [];
      for (let i = 0; i < k; i++) {
        const [L, W] = pick(r, PALLET_BASES);
        const H = int(r, 90, 180);
        const stackable = H <= 120;
        items.push(item(i, L, W, H, num(r, 250, 900), stackable
          ? { maxStackLayers: 2, maxLoadOnTopKg: 1000 }
          : { maxStackLayers: 1, maxLoadOnTopKg: 0 }));
      }
      return { cargo: setQuantities(r, items, cvol(spec), num(r, 0.4, 2.2)) };
    },
  },
  {
    id: 'heavy', label: '重型機械零件 · 3–8 SKU（重量受限）', container: 'OCEAN_20GP',
    gen: (r, spec) => {
      const items = [];
      const k = int(r, 3, 8);
      for (let i = 0; i < k; i++) {
        const L = int(r, 40, 150), W = int(r, 30, 110), H = int(r, 30, 100);
        const kg = (L * W * H / 1e6) * num(r, 600, 2500);
        items.push(item(i, L, W, H, kg, { maxLoadOnTopKg: Math.round(kg * num(r, 1, 4)) }));
      }
      return { cargo: setQuantities(r, items, cvol(spec), num(r, 0.3, 1.2)) };
    },
  },
  {
    id: 'multi-drop', label: '多點卸貨 · 5–15 SKU（急件 + LIFO）', container: 'OCEAN_40HQ',
    gen: (r, spec) => ({
      cargo: cartons(r, spec, int(r, 5, 15), { L: [30, 80], W: [25, 60], H: [20, 60] }, num(r, 0.4, 1.8), () =>
        ({ priority: pick(r, ['urgent', 'normal', 'normal', 'lifo']) })),
    }),
  },
  {
    id: 'grouped', label: '同 SKU 集中 · 5–15 SKU', container: 'OCEAN_40GP',
    gen: (r, spec) => ({
      cargo: cartons(r, spec, int(r, 5, 15), { L: [30, 80], W: [25, 60], H: [20, 60] }, num(r, 0.4, 1.8), () =>
        ({ groupSameSku: true })),
    }),
  },
  {
    id: 'heterogeneous', label: '每箱都不同 · 60–150 SKU（已知可 100% 裝滿 1 櫃）', container: null,
    gen: (r) => {
      const spec = { id: 'CUT', label: 'cut 590×235×239', internal: { length: 590, width: 235, height: 239 }, payloadKg: 28000 };
      return { cargo: perfectFit(r, [590, 235, 239], int(r, 60, 150)), spec, knownOptimum: 1 };
    },
  },
];
