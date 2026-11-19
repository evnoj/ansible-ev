import assert from "node:assert/strict";
import { test } from "node:test";
import { useHarness } from "./helpers.ts";

const { ansible } = useHarness();

test("an arc starts levels at i2c 0x2c; turning ring 1 raises CV 1", async () => {
  const ans = await ansible();
  await ans.arc.connect();
  const st = await ans.state();
  assert.equal(st.mode, "levels");
  assert.equal(st.iiAddr, 0x2c);
  await ans.arc.turn(0, 40);
  await ans.advance(50);
  const cv1 = await ans.cv(1);
  assert.ok(cv1 > 0.5, `CV 1 = ${cv1}`);
  await ans.arc.turn(0, 40);
  await ans.advance(50);
  assert.ok((await ans.cv(1)) > cv1);
  const rings = await ans.arc.leds();
  assert.ok(rings[0].some((v) => v > 0));
});

test("a long press of the front button switches levels and cycles", async () => {
  const ans = await ansible();
  await ans.arc.connect();
  await ans.longPressFront();
  assert.equal(await ans.mode(), "cycles");
  assert.equal((await ans.state()).iiAddr, 0x2e);
  await ans.longPressFront();
  assert.equal(await ans.mode(), "levels");
});
