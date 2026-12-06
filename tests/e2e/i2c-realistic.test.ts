// The realistic i2c bus (harness/rack/I2C.md): the rack's bus behaves like
// the wire. Only the avr32 backend has a TWI peripheral to be realistic about,
// so everything but the first test is skipped on the native backend. Here ansible
// is alone with the harness's leader, or with a second ansible; ansible on the
// wire with teletype and with Just Friends is tested in the modulemu-tests repo.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AnsibleInstance } from "../../harness/src/index.ts";
import { useHarness } from "./helpers.ts";

const II_TT = 0x20;
const CV_SET = 0x06;
const TR_SET = 0x01;
const CV_GET = 0x86;

const avr32 = process.env.MODULEMU_BACKEND === "avr32";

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
  const { rack, ansible, harness } = useHarness();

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
});
