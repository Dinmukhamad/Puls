import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const built = await build({
  entryPoints: [fileURLToPath(new URL("./coins.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false, logLevel: "error",
  define: { "import.meta.env.DEV": "true", "import.meta.env.VITE_API_BASE_URL": '""' },
});
const coins = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);

test("a package's bonus is the share of extra coins against the economy's rate", () => {
  // 1 coin = 5 ₸: 2 500 ₸ is 500 coins at the base rate.
  assert.equal(coins.bonusPercent({ coins: 100, price_tenge: 500 }, 5), 0);
  assert.equal(coins.bonusPercent({ coins: 550, price_tenge: 2500 }, 5), 10);
  assert.equal(coins.bonusPercent({ coins: 1200, price_tenge: 5000 }, 5), 20);
  // A package dearer than the rate shows no bonus, and a missing rate never divides by zero.
  assert.equal(coins.bonusPercent({ coins: 90, price_tenge: 500 }, 5), 0);
  assert.equal(coins.bonusPercent({ coins: 100, price_tenge: 500 }, 0), 0);
});

test("tenge are grouped like the rest of the site", () => {
  assert.equal(coins.tenge(2500).replace(/\s/g, " "), "2 500 ₸");
  assert.equal(coins.tenge(500), "500 ₸");
});

test("every order status has a label and a tone", () => {
  for (const status of ["pending", "paid", "failed"]) {
    assert.ok(coins.ORDER_STATUS[status].label);
    assert.ok(["success", "warning", "danger"].includes(coins.ORDER_STATUS[status].tone));
  }
});
