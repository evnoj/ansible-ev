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

  // Just Friends gives a new note to a free voice, and a voice is freed only by
  // its note-off. kria works a note's length out from the time since the clock
  // before, so the first note after a pause is long, and the next step used to
  // cancel its note-off: one voice fewer in the rotation after every pause.
  test("every note is released when the clock pauses and resumes", async () => {
    const { bus, ans } = await start("routed");
    const mark = (await ans.state()).logSeq;
    for (let burst = 0; burst < 3; burst++) {
      for (let i = 0; i < 6; i++) {
        await ans.trigger(1);
        await bus.advance(90);
      }
      await bus.advance(3000);
    }
    const notes = (await ans.log(mark, ["ii_tx"])).filter((e: any) => e.type === "ii_tx" && e.addr === JF && e.data[0] === 9);
    const held: number[] = [];
    for (const e of notes as any[]) {
      const pitch = (e.data[1] << 8) | e.data[2];
      if (e.data[3] || e.data[4]) held.push(pitch);
      else {
        assert.ok(held.includes(pitch), "a note-off names a pitch that is sounding");
        held.splice(held.indexOf(pitch), 1);
      }
    }
    assert.equal(notes.length, 36, "18 notes, each with its note-off");
    assert.deepEqual(held, []);
  });

  // Just Friends keeps a voice busy until it is told the note has ended, and
  // each of ansible's modes ends notes with a different message. Voices left
  // busy by one mode were lost to "polyphonic" in the next, so a change of mode
  // sends JF.VOX 0 0 0: all gates low, all voices free, pitches untouched.
  test("changing the Just Friends mode, or switching it on, frees its voices", async () => {
    const { bus, ans } = await start("routed");
    const FREE = [8, 0, 0, 0, 0, 0];
    const sent = async (act: () => Promise<void>) => {
      const mark = (await ans.state()).logSeq;
      await act();
      await bus.advance(60);
      return (await ans.log(mark, ["ii_tx"])).filter((e: any) => e.type === "ii_tx" && e.addr === JF).map((e: any) => [...e.data].join(" "));
    };
    const count = (msgs: string[]) => msgs.filter((m) => m === FREE.join(" ")).length;
    await ans.pressButton("front"); // the preset page, where the followers are

    await ans.grid.press(5, 2); // just friends off
    const on = await sent(() => ans.grid.press(5, 2));
    assert.equal(count(on), 1, "once when it is switched on");
    assert.ok(on.indexOf("6 1") < on.indexOf(FREE.join(" ")), "after JF.MODE 1, or just friends ignores it");

    await ans.grid.key(5, 7, true); // its settings: hold the modifier and pick it
    await bus.advance(40);
    await ans.grid.press(5, 2);
    await ans.grid.key(5, 7, false);
    await bus.advance(40);

    const toVoices = await sent(() => ans.grid.press(13, 0));
    assert.equal(count(toVoices), 1, "once, though the mode is set for each of the four tracks");
    assert.equal(count(await sent(() => ans.grid.press(13, 0))), 0, "not when the mode stays");

    const toEnvelopes = await sent(() => ans.grid.press(14, 0));
    assert.equal(count(toEnvelopes), 1);
    assert.ok(toEnvelopes.indexOf(FREE.join(" ")) < toEnvelopes.indexOf("6 0"), "before JF.MODE 0");

    const toPoly = await sent(() => ans.grid.press(12, 0));
    assert.equal(count(toPoly), 1);
    assert.ok(toPoly.indexOf("6 1") < toPoly.indexOf(FREE.join(" ")), "after JF.MODE 1");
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
