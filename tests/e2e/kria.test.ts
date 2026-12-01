import assert from "node:assert/strict";
import { test } from "node:test";
import { assertNear, diffs, trRises, useHarness } from "./helpers.ts";

const { ansible } = useHarness();

async function kria() {
  const ans = await ansible();
  await ans.grid.connect();
  return ans;
}

test("a grid starts kria, which listens on i2c 0x28", async () => {
  const ans = await kria();
  const st = await ans.state();
  assert.equal(st.mode, "kria");
  assert.equal(st.connected, "grid");
  assert.equal(st.iiAddr, 0x28);
  await ans.advance(50);
  const leds = await ans.grid.leds();
  assert.ok(leds.levels[7].some((v) => v > 0), "navigation row is lit");
});

test("trigger steps fire on the internal clock", async () => {
  const ans = await kria();
  await ans.grid.press(0, 0);
  await ans.grid.press(2, 1);
  const mark = (await ans.state()).logSeq;
  await ans.advance(3000);
  const t1 = await trRises(ans, mark, 1);
  const t2 = await trRises(ans, mark, 2);
  assert.ok(t1.length >= 3 && t2.length >= 3, `${t1.length} and ${t2.length} pulses`);
  // the default loop is 6 steps of 120ms
  for (const d of [...diffs(t1), ...diffs(t2)]) assert.equal(d, 720);
  // track 2's step is two steps after track 1's
  assert.equal((((t2[0] - t1[0]) % 720) + 720) % 720, 240);
});

test("pressing a lit trigger step again turns it off", async () => {
  const ans = await kria();
  await ans.grid.press(0, 0);
  await ans.grid.press(0, 0);
  const mark = (await ans.state()).logSeq;
  await ans.advance(2000);
  assert.deepEqual(await trRises(ans, mark, 1), []);
});

test("with a cable in IN1, kria steps on its clock pulses", async () => {
  const ans = await kria();
  await ans.grid.press(0, 0);
  await ans.patchIn1(true);
  let mark = (await ans.state()).logSeq;
  await ans.advance(2000);
  assert.deepEqual(await trRises(ans, mark, 1), [], "internal clock stopped");
  mark = (await ans.state()).logSeq;
  const clocks: number[] = [];
  for (let i = 0; i < 13; i++) {
    clocks.push(await ans.time());
    await ans.trigger(1, { ms: 5 });
    await ans.advance(95);
  }
  const rises = await trRises(ans, mark, 1);
  assert.ok(rises.length >= 2, `${rises.length} pulses`);
  // once per loop of 6 clocks, at a clock
  for (const d of diffs(rises)) assertNear(d, 600, 3, "clock loop");
  for (const r of rises) assert.ok(clocks.includes(r), `pulse at ${r} is on a clock`);
});

test("a long press of the front button cycles kria, mp and es", async () => {
  const ans = await kria();
  await ans.longPressFront();
  assert.equal(await ans.mode(), "mp");
  assert.equal((await ans.state()).iiAddr, 0x2a);
  await ans.longPressFront();
  assert.equal(await ans.mode(), "es");
  await ans.longPressFront();
  assert.equal(await ans.mode(), "kria");
});

test("the grid app is remembered across boots without a grid", async () => {
  const ans = await kria();
  await ans.longPressFront();
  assert.equal(await ans.mode(), "mp");
  const nvram = `${process.env.AVR32_WORKTREE ?? process.cwd()}/.mp.nvram`;
  await ans.nvramSave(nvram);
  try {
    const again = await ansible({ nvram });
    assert.equal(await again.mode(), "mp");
  } finally {
    await import("node:fs").then((fs) => fs.rmSync(nvram, { force: true }));
  }
});
