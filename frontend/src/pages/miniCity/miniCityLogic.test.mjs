import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { transform } from "esbuild";

const source = readFileSync(new URL("./miniCityLogic.ts", import.meta.url), "utf8");
const built = await transform(source, { loader: "ts", format: "esm" });
const city = await import(`data:text/javascript;base64,${Buffer.from(built.code).toString("base64")}`);

test("sixteen lots fit on the island, off the roads, and grow from the centre outwards", () => {
  const lots = city.layoutLots();
  assert.equal(lots.length, 16);
  for (const lot of lots) {
    assert.ok(Math.hypot(lot.x, lot.z) + 0.75 <= city.ISLAND_RADIUS, `${lot.x},${lot.z} is on the island`);
    assert.ok(Math.abs(lot.x) > 1 && Math.abs(lot.z) > 1, `${lot.x},${lot.z} is off the roads`);
  }
  const distances = lots.map((lot) => Math.hypot(lot.x, lot.z));
  assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
  // Downtown first, homes and parks at the edge.
  assert.ok(lots.slice(0, 4).every((lot) => lot.kind === "tower" || lot.kind === "office"));
  assert.ok(lots.slice(-4).every((lot) => lot.kind === "house" || lot.kind === "park"));
  assert.equal(new Set(lots.map((lot) => lot.seed)).size, 16);
});

test("every 45° of turning by hand raises one more lot, in either direction, up to all of them", () => {
  assert.ok(Math.abs(city.GROW_STEP - Math.PI / 4) < 1e-12);
  const step = city.GROW_STEP;
  assert.equal(city.lotsBuilt(0, 16), city.START_LOTS);
  assert.equal(city.lotsBuilt(step * 0.99, 16), city.START_LOTS);
  assert.equal(city.lotsBuilt(step, 16), city.START_LOTS + 1);
  assert.equal(city.lotsBuilt(step * 5, 16), city.START_LOTS + 5);
  assert.equal(city.lotsBuilt(step * 100, 16), 16);
  assert.equal(city.lotsBuilt(-step, 16), city.START_LOTS, "turning is counted by its size, never negative");
  assert.equal(city.lotsBuilt(step * 3, 0), 0);
});

test("a lot pops: it starts flat, overshoots and settles at full height", () => {
  assert.equal(city.easeOutBack(0), 0);
  assert.ok(Math.abs(city.easeOutBack(1) - 1) < 1e-9);
  assert.ok(city.easeOutBack(0.7) > 1, "overshoots on the way");
  assert.equal(city.easeOutBack(2), city.easeOutBack(1));
});

test("towers rise above the quarters and houses stay low", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7]) {
    assert.ok(city.lotHeight({ kind: "tower", seed }) > city.lotHeight({ kind: "block", seed }));
    assert.ok(city.lotHeight({ kind: "block", seed }) > city.lotHeight({ kind: "house", seed }));
  }
});

test("the card invites to turn the city, then says it is complete", () => {
  assert.match(city.miniCityHint(3, 16), /Покрутите/);
  assert.match(city.miniCityHint(16, 16), /построен/);
});
