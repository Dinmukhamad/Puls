/**
 * The operator's mini city on the home screen (pages/MiniCityCard.tsx): pure rules, no three.js.
 *
 * A round island cut by two roads into sixteen lots. Turning the city by hand grows it: every
 * GROW_STEP of turning raises the next lot, from the centre outwards. Nothing is saved and nothing
 * depends on the operator's data: it is a toy that greets them.
 */

export type LotKind = "tower" | "office" | "block" | "shop" | "house" | "park";

export interface Lot {
  /** Centre of the lot on the island, in scene units; the roads run along x = 0 and z = 0. */
  x: number;
  z: number;
  kind: LotKind;
  /** A stable number per lot for its colours and height, so the same city grows every time. */
  seed: number;
}

/** How much turning (radians, either direction) raises one more lot: 45°, the whole city in about 1¾ turns. */
export const GROW_STEP = Math.PI / 4;
/** Lots standing before the operator touches the city, so it never starts empty. */
export const START_LOTS = 2;
/** The island's radius in scene units; every lot fits inside it. */
export const ISLAND_RADIUS = 6;
/** How long a lot takes to rise, in milliseconds. */
export const RISE_MS = 700;

const ROW = [-3.6, -2, 2, 3.6];

/** Inner lots are the downtown, the ring around it the quarters, the corners homes and parks. */
function kindFor(x: number, z: number, seed: number): LotKind {
  const ring = Math.max(Math.abs(x), Math.abs(z)) < 3 ? 0 : Math.min(Math.abs(x), Math.abs(z)) < 3 ? 1 : 2;
  if (ring === 0) return seed % 2 ? "tower" : "office";
  if (ring === 1) return seed % 3 === 0 ? "shop" : "block";
  return seed % 2 ? "house" : "park";
}

/** The sixteen lots in the order they grow: nearest the centre first, then around the clock. */
export function layoutLots(): Lot[] {
  const lots: Lot[] = [];
  let seed = 0;
  for (const x of ROW) for (const z of ROW) {
    seed += 1;
    lots.push({ x, z, kind: kindFor(x, z, seed), seed });
  }
  const angle = (lot: Lot) => (Math.atan2(lot.z, lot.x) + Math.PI * 2.25) % (Math.PI * 2);
  return lots.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z) || angle(a) - angle(b));
}

/** How many lots stand after this much turning by hand. */
export function lotsBuilt(turned: number, total: number, start = START_LOTS): number {
  if (total <= 0) return 0;
  const grown = Math.floor(Math.max(0, turned) / GROW_STEP + 1e-9);
  return Math.min(total, Math.max(0, Math.min(start, total) + grown));
}

/** Rises past its full height and settles back: the lot "pops" up. 0 → 0, 1 → 1. */
export function easeOutBack(t: number): number {
  // Exact ends: the formula leaves 2e-16 at t = 0, and a lot must start truly flat.
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const c1 = 1.70158, c3 = c1 + 1, u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

/** A lot's height for its kind and seed, so towers rise above the quarters and houses stay low. */
export function lotHeight(lot: Pick<Lot, "kind" | "seed">): number {
  const wobble = ((lot.seed * 37) % 7) / 7;
  switch (lot.kind) {
    case "tower": return 2.8 + wobble * 0.9;
    case "office": return 2 + wobble * 0.7;
    case "block": return 1.2 + wobble * 0.6;
    case "shop": return 0.6;
    case "house": return 0.7;
    case "park": return 0.05;
  }
}

/** What the card says under the title. */
export function miniCityHint(built: number, total: number): string {
  if (built >= total) return "Город построен! Крутите дальше — или начните заново.";
  return "Покрутите город пальцем или мышью: с каждым поворотом вырастает новое здание.";
}
