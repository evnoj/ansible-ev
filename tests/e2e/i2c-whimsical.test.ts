// Ansible leading Just Friends over i2c. Just Friends' firmware runs too: the
// vendor image on a model of its STM32 board (harness/armemu). The artifact is
// not built here: pack the image with harness/tools/pack-arm-image.mjs (see
// the harness README) into build/harness/justfriends.elf, or these tests are
// skipped.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { useHarness, type AnsibleInstance, type I2cMode, type JustFriendsInstance } from "../../harness/src/index.ts";

const avr32 = process.env.AVR32_HARNESS_BACKEND === "avr32";
const artifacts = process.env.AVR32_HARNESS_ARTIFACTS ?? "build/harness";
const skip = !existsSync(join(artifacts, "justfriends.elf")) && `no justfriends.elf in ${artifacts}`;
const JF = 0x70;
const JF_MODE = 6;

describe("ansible leading Just Friends", { skip }, () => {
  const { rack, ansible } = useHarness();

  // kria with a trigger on every step of track 1, clocked from IN1, and the
  // first i2c follower (just friends) switched on, which makes ansible a leader
  const start = async (i2c: I2cMode) => {
    const preset = await (await ansible()).presetDump();
    preset.meta.followers[0].active = true;
    const r = await rack([{ module: "ansible", preset }, { module: "justfriends" }], { i2c });
    const [ans, jf] = r.instances as [AnsibleInstance, JustFriendsInstance];
    // Ansible switches Just Friends into its synthesis mode (JF.MODE 1) when it
    // boots, and a rack connects the bus only after every member has booted, so
    // that message is lost here. Send it as ansible would have.
    assert.ok(await jf.iiWrite(JF, [JF_MODE, 1]));
    await jf.switches({ speed: "sound" });
    await ans.grid.connect();
    await r.advance(300);
    await ans.patchIn1(true);
    for (let x = 0; x < 16; x++) await ans.grid.press(x, 0);
    await r.advance(300);
    return { bus: r, ans, jf };
  };
  const loudest = async (jf: JustFriendsInstance, ms: number) =>
    Math.max(...(await Promise.all([0, 1, 2, 3, 4, 5].map((ch) => jf.audioStats(ch, ms)))).map((s) => Math.max(s.max, -s.min)));

  test("a kria step plays a note on Just Friends", async () => {
    const { bus, ans, jf } = await start("routed");
    await bus.advance(100);
    assert.ok((await loudest(jf, 50)) < 0.001, "quiet before the clock");
    const mark = (await ans.state()).logSeq;
    await ans.trigger(1);
    await bus.advance(100);
    const sent = (await ans.log(mark, ["ii_tx"])).filter((e: any) => e.type === "ii_tx" && e.addr === JF);
    assert.ok(sent.length > 0, "ansible sent to just friends");
    assert.ok((await loudest(jf, 100)) > 0.01, "a voice sounded (kria's velocity is low: about 0.03 of full scale)");
    assert.equal((await jf.exec("probes"))[0].counts.exception, 0);
  });

  test("on a realistic bus Just Friends answers ansible's driver", { skip: !avr32 && "avr32 backend only" }, async () => {
    const { bus, ans, jf } = await start("realistic");
    const mark = await bus.i2cMark();
    await ans.trigger(1);
    await bus.advance(100);
    const ts = await bus.i2cTransfers(mark);
    assert.ok(ts.length > 0);
    for (const t of ts) {
      assert.deepEqual([t.leaders, t.addr, t.by], [[ans.id], JF, [jf.id]]);
      assert.ok(!t.acks.includes(false), "every byte acknowledged");
      assert.equal(t.stopped, true);
    }
    assert.ok((await loudest(jf, 100)) > 0.01, "a voice sounded (kria's velocity is low: about 0.03 of full scale)");
  });
});
