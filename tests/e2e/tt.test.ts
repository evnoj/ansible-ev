import assert from "node:assert/strict";
import { test } from "node:test";
import { useHarness } from "./helpers.ts";

// Ansible as teletype's follower, with the harness playing teletype. Ansible in a
// rack with teletype's own firmware is tested in the modulemu-tests repo.
const { ansible } = useHarness();

// ansible's teletype ops, as teletype sends them (see ansible_tt.c)
const II_TT = 0x20;
const CV_SET = 0x06;
const TR_SET = 0x01;
const CV_GET = 0x86;

test("with nothing connected, ansible is a teletype follower at i2c 0x20", async () => {
  const ans = await ansible();
  const st = await ans.state();
  assert.equal(st.mode, "tt");
  assert.equal(st.iiAddr, II_TT);
});

test("teletype i2c commands set CV and TR outputs", async () => {
  const ans = await ansible();
  assert.ok(await ans.iiWrite(II_TT, [CV_SET, 0, 0x13, 0x33]));
  assert.ok(await ans.iiWrite(II_TT, [TR_SET, 3, 1]));
  await ans.advance(10);
  const st = await ans.state();
  assert.ok(Math.abs(st.cv[0] - 3) < 0.01, `CV 1 = ${st.cv[0]}`);
  assert.equal(st.tr[3], true);
});

test("teletype can read a CV value back", async () => {
  const ans = await ansible();
  await ans.iiWrite(II_TT, [CV_SET, 1, 0x20, 0x00]);
  await ans.advance(10);
  await ans.iiWrite(II_TT, [CV_GET, 1]);
  assert.deepEqual([...(await ans.iiRead(II_TT, 2))], [0x20, 0x00]);
});
