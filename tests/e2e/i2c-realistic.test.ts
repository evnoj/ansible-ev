// The realistic i2c bus (harness/avr32emu/I2C.md): the rack's bus behaves like
// the wire. Only the avr32 backend has a TWI peripheral to be realistic about,
// so everything but the first test is skipped on the native backend.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { teletypeScene as scene, type AnsibleInstance, type I2cTransfer, type TeletypeInstance } from "../../harness/src/index.ts";
import { assertNear, useHarness } from "./helpers.ts";

const II_TT = 0x20;
const CV_SET = 0x06;
const TR_SET = 0x01;
const CV_GET = 0x86;

const avr32 = process.env.AVR32_HARNESS_BACKEND === "avr32";
const artifacts = process.env.AVR32_HARNESS_ARTIFACTS ?? "build/harness";
const haveTeletype = existsSync(join(artifacts, "teletype.elf"));

// The firmware asks for 100 kHz but hands the driver the crystal's 12 MHz as
// the peripheral clock, which really runs at 60 MHz: CWGR = 0x3838 gives a
// 2 us bit, 500 kHz. A byte with its ACK is 9 bits.
const BIT_US = 2;
const BYTE_US = 9 * BIT_US;
// from the end of the START hold to the STOP, for a transfer of n data bytes
const transferUs = (n: number) => (9 * (n + 1) + 1) * BIT_US;

const near = (actual: number, expected: number, within: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual} is not within ${within} of ${expected}`);

describe("a realistic i2c bus needs the avr32 backend", { skip: avr32 && "this is the native backend's refusal" }, () => {
  const { harness } = useHarness();
  test("a native build cannot join one, and the error says why", async () => {
    await assert.rejects(
      harness().rack([{ module: "ansible" }], { i2c: "realistic" }),
      /realistic i2c bus.*avr32 backend.*native build/s,
    );
  });
});

describe("a realistic i2c bus", { skip: !avr32 && "avr32 backend only: run mise run test:avr32" }, () => {
  const { rack, ansible, teletype, harness } = useHarness();

  const probed = async <T extends { exec(...c: string[]): Promise<unknown> }>(i: T): Promise<T> => {
    await i.exec("probe 1");
    return i;
  };
  // no CPU exception, no dropped event: the firmware survived what the bus did
  const assertHealthy = async (...is: { exec(...c: string[]): Promise<any[]>; id: string }[]) => {
    for (const i of is) {
      const [p] = await i.exec("probes");
      assert.deepEqual(p.counts, { exception: 0, null_access: 0, div_zero: 0, event_drop: 0 }, `probes of ${i.id}`);
    }
  };

  describe("the harness as the leader", () => {
    const start = async () => {
      const ans = await probed(await ansible({ i2c: "realistic" }));
      return { ans, bus: await harness().attachRack(ans.rack) };
    };

    test("i2c commands set CV and TR outputs", async () => {
      const { ans, bus } = await start();
      assert.equal(bus.i2c, "realistic");
      assert.ok(await ans.iiWrite(II_TT, [CV_SET, 0, 0x13, 0x33]));
      assert.ok(await ans.iiWrite(II_TT, [TR_SET, 3, 1]));
      await ans.advance(10);
      const st = await ans.state();
      near(st.cv[0], 3, 0.01, "CV 1");
      assert.equal(st.tr[3], true);
      await assertHealthy(ans);
    });

    test("a CV value can be read back", async () => {
      const { ans } = await start();
      await ans.iiWrite(II_TT, [CV_SET, 1, 0x20, 0x00]);
      await ans.advance(10);
      await ans.iiWrite(II_TT, [CV_GET, 1]);
      assert.deepEqual([...(await ans.iiRead(II_TT, 2))], [0x20, 0x00]);
    });

    test("an address nobody has is not acknowledged", async () => {
      const { ans, bus } = await start();
      assert.equal(await ans.iiWrite(0x31, [1, 2, 3]), false);
      const [t] = await bus.i2cTransfers();
      assert.equal(t.addr, 0x31);
      assert.equal(t.addrAck, false);
      assert.deepEqual(t.data, [], "no data follows an address nobody answered");
      assert.deepEqual(t.leaders, ["harness"]);
    });
  });

  describe("two ansibles at the same address", () => {
    const start = async () => {
      const r = await rack([{ module: "ansible" }, { module: "ansible" }], { i2c: "realistic" });
      const [a, b] = r.instances as AnsibleInstance[];
      return { bus: r, a: await probed(a), b: await probed(b) };
    };

    test("both acknowledge and both act on a write", async () => {
      const { bus, a, b } = await start();
      assert.ok(await a.iiWrite(II_TT, [CV_SET, 0, 0x13, 0x33]));
      await bus.advance(10);
      const [t] = await bus.i2cTransfers();
      assert.deepEqual([...t.by].sort(), [a.id, b.id].sort());
      near((await a.state()).cv[0], 3, 0.01, "first ansible's CV 1");
      near((await b.state()).cv[0], 3, 0.01, "second ansible's CV 1");
      await assertHealthy(a, b);
    });

    test("a read returns the wired-AND of what they send", async () => {
      const { bus, a, b } = await start();
      // give them different values by cutting each off the wire in turn
      await bus.i2cFault("disconnect", { instance: b });
      await a.iiWrite(II_TT, [CV_SET, 0, 0x0f, 0xf0]);
      await bus.i2cClear("disconnect", { instance: b });
      await bus.i2cFault("disconnect", { instance: a });
      await a.iiWrite(II_TT, [CV_SET, 0, 0x33, 0x3c]);
      await bus.i2cClear();
      await bus.advance(10);
      near((await a.state()).cv[0], (0x0ff0 * 10) / 16384, 0.01, "first ansible's CV 1");
      near((await b.state()).cv[0], (0x333c * 10) / 16384, 0.01, "second ansible's CV 1");
      await a.iiWrite(II_TT, [CV_GET, 0]);
      assert.deepEqual([...(await a.iiRead(II_TT, 2))], [0x0f & 0x33, 0xf0 & 0x3c]);
      await assertHealthy(a, b);
    });

    test("a general call reaches every follower", async () => {
      const { bus, a, b } = await start();
      assert.ok(await a.iiWrite(0, [CV_SET, 2, 0x13, 0x33]), "address 0 is acknowledged");
      await bus.advance(10);
      const [t] = await bus.i2cTransfers();
      assert.equal(t.addr, 0);
      assert.deepEqual([...t.by].sort(), [a.id, b.id].sort());
      // the ASF follower handler treats the general call as a write to itself
      near((await a.state()).cv[2], 3, 0.01, "first ansible's CV 3");
      near((await b.state()).cv[2], 3, 0.01, "second ansible's CV 3");
    });
  });

  describe("with teletype", { skip: !haveTeletype && `no teletype.elf in ${artifacts}; run mise run build` }, () => {
    const start = async () => {
      const r = await rack([{ module: "teletype" }, { module: "ansible" }], { i2c: "realistic" });
      const [tt, ans] = [r.instances[0] as TeletypeInstance, r.instances[1] as AnsibleInstance];
      return { bus: r, tt: await probed(tt), ans: await probed(ans) };
    };
    const last = (ts: I2cTransfer[]) => ts[ts.length - 1];

    // the routed mode's rack tests (tt.test.ts), on the wire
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
      near(st.cv[0], 3, 0.01, "CV 1");
      near(st.cv[1], 5, 0.01, "CV 2");
      const edges = (await ans.log(mark, ["tr"])).filter((e) => e.type === "tr" && e.ch === 3);
      assert.equal(edges.length, 2);
      assertNear(edges[1].t - edges[0].t, 50, 1, "TR pulse");
      await assertHealthy(tt, ans);
    });

    test("teletype reads ansible's CV", async () => {
      const { tt, ans } = await start();
      await tt.command("CV 8 V 2");
      await tt.command("X CV 8");
      assert.equal((await tt.vars()).x, 3277);
      await assertHealthy(tt, ans);
    });

    test("the modules of a rack share a clock", async () => {
      const { bus, tt, ans } = await start();
      await bus.advance(1234);
      assertNear(await ans.time(), await tt.time(), 3, "shared clock");
    });

    test("an instance can join a running rack by name, but not change its mode", async () => {
      const tt = await teletype({ rack: "late-join-wire", i2c: "realistic" });
      const ans = await ansible({ rack: "late-join-wire" });
      assert.equal(ans.rack, tt.rack);
      assert.equal((await harness().attachRack(tt.rack)).i2c, "realistic");
      await tt.command("CV 5 V 1");
      await ans.advance(50);
      near((await ans.state()).cv[0], 1, 0.01, "CV 1");
      await assert.rejects(ansible({ rack: "late-join-wire", i2c: "routed" }), /realistic i2c bus; the mode is fixed/);
    });

    // tier 1: broadcast and byte time
    test("every member sees an address; only the one that has it answers", async () => {
      const { bus, tt, ans } = await start();
      await tt.command("CV 5 V 3");
      const t = last(await bus.i2cTransfers());
      assert.deepEqual(t.leaders, [tt.id]);
      assert.equal(t.addr, II_TT);
      assert.deepEqual(t.by, [ans.id]);
      // just friends listens on 0x70, and there is none here
      const mark = await bus.i2cMark();
      await tt.command("JF.TR 1 1");
      const [jf] = await bus.i2cTransfers(mark);
      assert.equal(jf.addr, 0x70);
      assert.equal(jf.addrAck, false);
      assert.deepEqual(jf.data, []);
      await assertHealthy(tt, ans);
    });

    test("a transfer takes the time the bit rate says", async () => {
      const { bus, tt } = await start();
      await tt.command("CV 5 V 3");
      const t = last(await bus.i2cTransfers());
      assert.deepEqual(t.data, [CV_SET, 0, 0x13, 0x33]);
      for (let i = 1; i < t.byteTimes.length; i++) near(t.byteTimes[i] - t.byteTimes[i - 1], BYTE_US, 0.01, `byte ${i}`);
      near(t.end! - t.start, transferUs(4), 0.01, "START to STOP");
      assert.equal(t.stretchUs, 0);
    });

    // tier 2: byte-level exchange and clock stretching
    test("a follower stretches the clock until its handler has answered, and the leader waits", async () => {
      const { bus, tt, ans } = await start();
      await tt.command("CV 8 V 2");
      const mark = await bus.i2cMark();
      await tt.command("X CV 8");
      const [write, read] = await bus.i2cTransfers(mark);
      assert.deepEqual(write.data, [CV_GET, 3]);
      assert.equal(read.read, true);
      assert.deepEqual(read.data, [0x0c, 0xcd]);
      assert.deepEqual(read.acks, [true, false], "the leader acknowledges all but the last byte");
      // each byte waits for ansible's interrupt handler to load it
      const stretches = read.entries.filter((e) => e.type === "stretch");
      assert.equal(stretches.length, 2);
      for (const s of stretches) {
        assert.equal(s.type === "stretch" && s.instance, ans.id);
        assert.ok(s.type === "stretch" && s.us > 0.5 && s.us < 20, `stretch of ${JSON.stringify(s)}`);
      }
      // ... and the transfer is longer by exactly that, plus half a bit to restart the clock each time
      near(read.end! - read.start, transferUs(2) + read.stretchUs + 2 * (BIT_US / 2), 0.01, "read duration");
      assert.equal((await tt.vars()).x, 3277);
    });

    test("a follower cut off mid-write stops acknowledging, and the leader stops", async () => {
      const { bus, tt, ans } = await start();
      // the address and two data bytes get through, then ansible is gone
      await bus.i2cFault("disconnect", { instance: ans, afterBytes: 3 });
      await tt.command("CV 5 V 3");
      const [t] = await bus.i2cTransfers();
      assert.deepEqual(t.data, [CV_SET, 0, 0x13], "the leader sends the byte that goes unanswered, and no more");
      assert.deepEqual(t.acks, [true, true, false]);
      assert.equal(t.stopped, true, "the leader ends the transfer with a STOP");
      const sent = (await tt.log(0, ["ii_tx"])).pop()!;
      assert.deepEqual([...(sent as any).data], [CV_SET, 0, 0x13], "teletype's log holds what went onto the wire");
      near((await ans.state()).cv[0], 0, 0.01, "CV 1 was not set by half a message");
      // both carry on once the wire is whole again
      await bus.i2cClear();
      await tt.command("CV 6 V 2");
      await bus.advance(20);
      near((await ans.state()).cv[1], 2, 0.01, "CV 2");
      await assertHealthy(tt, ans);
    });

    test("SCL held low mid-transfer stretches it; both ends wait", async () => {
      const { bus, tt, ans } = await start();
      await bus.i2cFault("scl", { afterBytes: 3, forUs: 500 });
      await tt.command("CV 5 V 3");
      const [t] = await bus.i2cTransfers();
      assert.deepEqual(t.data, [CV_SET, 0, 0x13, 0x33]);
      assert.deepEqual(t.acks, [true, true, true, true]);
      const held = t.end! - t.start - transferUs(4);
      assert.ok(held > 450 && held <= 501, `the transfer took ${held} us longer than it would have`);
      await bus.advance(20);
      near((await ans.state()).cv[0], 3, 0.01, "CV 1");
      await assertHealthy(tt, ans);
    });

    for (const line of ["scl", "sda"] as const) {
      // Observed, not specified: teletype's driver gives up waiting after
      // 10000 polls (about 3 ms) and the op is dropped as far as the script can
      // tell, but the peripheral still holds the byte and sends the message
      // when the line is released.
      test(`${line.toUpperCase()} stuck low: nothing moves, teletype stays alive, and recovers on release`, async () => {
        const { bus, tt, ans } = await start();
        await bus.i2cFault(line);
        await tt.command("CV 5 V 3");
        await bus.advance(100);
        assert.deepEqual(await bus.i2cTransfers(), [], "nothing can start on a stuck bus");
        near((await ans.state()).cv[0], 0, 0.01, "CV 1");
        await tt.command("X 7");
        assert.equal((await tt.vars()).x, 7, "teletype still runs commands");
        await bus.i2cClear();
        await bus.advance(20);
        const [late] = await bus.i2cTransfers();
        assert.deepEqual(late.data, [CV_SET, 0, 0x13, 0x33], "the message goes out when the line is released");
        near((await ans.state()).cv[0], 3, 0.01, "CV 1, late");
        await tt.command("CV 6 V 2");
        await bus.advance(20);
        near((await ans.state()).cv[1], 2, 0.01, "CV 2: the bus works again");
        await assertHealthy(tt, ans);
      });
    }
  });

  // tier 3: more than one leader
  describe("two leaders", { skip: !haveTeletype && `no teletype.elf in ${artifacts}; run mise run build` }, () => {
    // Two teletypes powered on together run cycle for cycle alike, so their
    // metronomes (1 s by default) fire in the same instant and both drivers
    // issue a START together.
    const twoTeletypes = async (a: string, b: string) => {
      const r = await rack(
        [
          { module: "teletype", scene: scene({ M: [a] }) },
          { module: "teletype", scene: scene({ M: [b] }) },
          { module: "ansible" },
        ],
        { i2c: "realistic" },
      );
      const [ta, tb, ans] = r.instances as [TeletypeInstance, TeletypeInstance, AnsibleInstance];
      return { bus: r, ta: await probed(ta), tb: await probed(tb), ans: await probed(ans) };
    };

    test("leaders that start together arbitrate: the one sending 1 against 0 backs off", async () => {
      const { bus, ta, tb, ans } = await twoTeletypes("CV 5 V 1", "CV 5 V 2");
      await bus.advance(1100);
      const [t] = await bus.i2cTransfers();
      assert.deepEqual([...t.leaders].sort(), [ta.id, tb.id].sort(), "both started in the same instant");
      // same address, same first two bytes; then 0x06 against 0x0c
      assert.deepEqual(t.data, [CV_SET, 0, 0x06, 0x66], "the winner's message is undisturbed");
      assert.deepEqual(t.lost, [tb.id]);
      const lost = t.entries.find((e) => e.type === "arblst")!;
      assert.equal(lost.type === "arblst" && lost.bit, 4, "0x06 and 0x0c first differ at bit 4");
      // that bit is sampled half a bit into its period
      near(lost.t - t.byteTimes[2], 4 * BIT_US + BIT_US / 2, 0.01, "when arbitration was lost");
      near(t.end! - t.start, transferUs(4), 0.01, "the winner is not slowed");
      await bus.advance(20);
      near((await ans.state()).cv[0], 1, 0.01, "ansible got the winner's value");
      await assertHealthy(ta, tb, ans);
    });

    // Scripts of different length reach the driver a few cycles apart. Within
    // the START hold time (1 us) the two still collide; otherwise the second
    // finds the bus busy. Which one happens depends on the firmware build, so
    // this accepts both and checks each for what the wire must do.
    test("different addresses: the lower one wins a collision; a leader that finds the bus busy waits", async () => {
      const { bus, ta, tb } = await twoTeletypes("CV 5 V 1", "JF.TR 1 1");
      await bus.advance(1100);
      const ts = await bus.i2cTransfers();
      if (ts[0].leaders.length === 2) {
        assert.equal(ts[0].addr, II_TT);
        assert.deepEqual(ts[0].lost, [tb.id], "0x70 loses to 0x20");
        const lost = ts[0].entries.find((e) => e.type === "arblst")!;
        assert.equal(lost.type === "arblst" && lost.bit, 0, "at the first address bit");
      } else {
        assert.equal(ts.length, 2, "both messages were sent");
        assert.deepEqual(ts.map((t) => t.leaders[0]).sort(), [ta.id, tb.id].sort());
        const gap = ts[1].start - ts[0].end!;
        // bus free time, then the START hold
        near(gap, BIT_US, 0.01, "the second START follows the first STOP as closely as the bus allows");
        assert.deepEqual(ts.flatMap((t) => t.lost), []);
      }
      await assertHealthy(ta, tb);
    });

    // FINDING (harness/avr32emu/BUGS.md, "i2c"): the ASF TWI driver ignores
    // ARBLST. After losing arbitration its twi_busy flag is never cleared, so
    // every later transfer fails with TWI_BUSY after a 3 ms wait: the module's
    // i2c is dead until it is power cycled. This asserts what happens.
    test("a teletype that lost arbitration never sends again (finding)", async () => {
      const { bus, ta, tb } = await twoTeletypes("CV 5 V 1", "CV 5 V 2");
      await bus.advance(1100);
      const mark = await bus.i2cMark();
      await bus.advance(3000);
      const later = await bus.i2cTransfers(mark);
      assert.equal(later.length, 3, "three more ticks");
      for (const t of later) assert.deepEqual(t.leaders, [ta.id], "only the winner still leads");
      assert.equal((await tb.log(0, ["ii_tx"])).length, 1);
    });
    test.todo("a teletype that lost arbitration retries, or at least sends its next message");

    test("teletype and ansible leading at once arbitrate, and ansible's i2c dies of it (finding)", async () => {
      // ansible leads when one of its i2c followers is switched on: here just
      // friends, at 0x70, played by kria's first track
      const preset = await (await ansible()).presetDump();
      preset.meta.followers[0].active = true;
      const r = await rack(
        [
          { module: "teletype", scene: scene({ "1": ["CV 5 V 1"] }) },
          { module: "ansible", preset },
        ],
        { i2c: "realistic" },
      );
      const [tt, ans] = [await probed(r.instances[0] as TeletypeInstance), await probed(r.instances[1] as AnsibleInstance)];
      await ans.grid.connect();
      await r.advance(300);
      await ans.patchIn1(true);
      for (let x = 0; x < 16; x++) await ans.grid.press(x, 0);
      await r.advance(300);

      // each alone: a clock into ansible sends a note to just friends, a
      // trigger into teletype runs script 1. Nobody is at either address.
      let mark = await r.i2cMark();
      await ans.trigger(1);
      await r.advance(20);
      await tt.trigger(1);
      await r.advance(20);
      const alone = await r.i2cTransfers(mark);
      assert.deepEqual(alone.map((t) => [t.leaders[0], t.addr, t.addrAck]), [[ans.id, 0x70, false], [tt.id, II_TT, false]]);

      // together: hold SCL for a millisecond so that both are waiting, then let go
      mark = await r.i2cMark();
      await r.i2cFault("scl");
      await tt.trIn(1, true);
      await ans.trIn(1, true);
      await r.advance(1);
      await r.i2cClear();
      await r.advance(20);
      await tt.trIn(1, false);
      await ans.trIn(1, false);
      const [t] = await r.i2cTransfers(mark);
      assert.deepEqual([...t.leaders].sort(), [tt.id, ans.id].sort());
      assert.equal(t.addr, II_TT, "teletype's lower address wins");
      assert.deepEqual(t.lost, [ans.id]);

      // FINDING: as for teletype, ansible's driver never recovers
      mark = await r.i2cMark();
      for (let i = 0; i < 3; i++) {
        await ans.trigger(1);
        await r.advance(20);
        await tt.trigger(1);
        await r.advance(20);
      }
      const later = await r.i2cTransfers(mark);
      assert.equal(later.length, 3);
      for (const x of later) assert.deepEqual(x.leaders, [tt.id], "only teletype still leads");
      await assertHealthy(tt, ans);
    });
  });
});
