import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AnsibleInstance, TeletypeInstance } from "../../harness/src/index.ts";
import { assertNear, useHarness } from "./helpers.ts";

const useHarnessInstances = useHarness();
const { ansible } = useHarnessInstances;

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

// a teletype in the same rack, linked to ansible over i2c. The teletype
// firmware comes from the teletype/ submodule (mise run test builds it).
const backend = process.env.AVR32_HARNESS_BACKEND === "avr32" ? "elf" : "native";
const artifacts = process.env.AVR32_HARNESS_ARTIFACTS ?? "build/harness";
const haveTeletype = existsSync(join(artifacts, `teletype.${backend}`));

describe("in a rack with teletype", { skip: !haveTeletype && `no teletype.${backend} in ${artifacts}; run mise run build` }, () => {
  const { rack } = useHarness();
  // both modules powered on together, as in a case
  const start = async () => {
    const r = await rack([{ module: "teletype" }, { module: "ansible" }]);
    return { rack: r, tt: r.instances[0] as TeletypeInstance, ans: r.instances[1] as AnsibleInstance };
  };

  test("teletype's CV 5-8 and TR 5-8 drive ansible's outputs", async () => {
    const { tt, ans } = await start();
    await tt.command("CV 5 V 3");
    await tt.command("CV.SLEW 6 100");
    await tt.command("CV 6 V 5");
    await tt.command("TR.TIME 7 50");
    const mark = (await ans.state()).logSeq;
    await tt.command("TR.P 7");
    await ans.advance(200);
    const st = await ans.state();
    assert.ok(Math.abs(st.cv[0] - 3) < 0.01, `CV 1 = ${st.cv[0]}`);
    assert.ok(Math.abs(st.cv[1] - 5) < 0.01, `CV 2 = ${st.cv[1]}`);
    const edges = (await ans.log(mark, ["tr"])).filter((e) => e.type === "tr" && e.ch === 3);
    assert.equal(edges.length, 2);
    assert.equal(edges[1].t - edges[0].t, 50);
  });

  test("teletype reads ansible's CV", async () => {
    const { tt } = await start();
    await tt.command("CV 8 V 2");
    await tt.command("X CV 8");
    assert.equal((await tt.vars()).x, 3277);
  });

  test("the modules of a rack share a clock", async () => {
    const { rack: r, tt, ans } = await start();
    await r.advance(1234);
    assertNear(await ans.time(), await tt.time(), 3, "shared clock");
  });

  test("an instance can join a running rack by name", async () => {
    const { teletype, ansible } = useHarnessInstances;
    const tt = await teletype({ rack: "late-join" });
    const ans = await ansible({ rack: "late-join" });
    assert.equal(ans.rack, tt.rack);
    await tt.command("CV 5 V 1");
    await ans.advance(50);
    assert.ok(Math.abs((await ans.state()).cv[0] - 1) < 0.01);
  });
});
