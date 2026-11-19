import assert from "node:assert/strict";
import { test } from "node:test";
import { diffs, trRises, useHarness } from "./helpers.ts";

const { ansible } = useHarness();

test("a preset loaded at boot is used, and dumps back the same", async () => {
  const preset = await (await ansible()).presetDump();
  assert.equal(preset.apps.kria.clock_period, 60);
  preset.apps.kria.clock_period = 30;

  const ans = await ansible({ preset });
  assert.equal((await ans.presetDump()).apps.kria.clock_period, 30);

  await ans.grid.connect();
  await ans.grid.press(0, 0);
  const mark = (await ans.state()).logSeq;
  await ans.advance(2000);
  // 6 steps at twice the speed
  for (const d of diffs(await trRises(ans, mark, 1))) assert.equal(d, 360);
});

test("emulation is deterministic", async () => {
  const run = async () => {
    const ans = await ansible();
    await ans.grid.connect();
    for (const [x, y] of [[0, 0], [1, 1], [3, 2], [5, 3]]) await ans.grid.press(x, y);
    await ans.advance(3000);
    return (await ans.log()).map((e) => JSON.stringify(e));
  };
  const [a, b] = await Promise.all([run(), run()]);
  assert.ok(a.length > 10);
  assert.deepEqual(a, b);
});
