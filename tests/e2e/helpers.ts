import assert from "node:assert/strict";
import type { AnsibleInstance, LogEntry } from "../../harness/src/index.ts";

export { useHarness } from "../../harness/src/index.ts";

// Both emulators report time in the firmware's own ticks. The avr32 backend
// ticks at the rate the firmware programs, 1001.6 Hz, not an ideal 1 kHz, so a
// measured interval can be a couple of ms off what the host asked for. Use
// this for timings instead of exact equality (see tests/README.md).
export function assertNear(actual: number, expected: number, within = 3, what = "time"): void {
  assert.ok(
    Math.abs(actual - expected) <= within,
    `${what}: ${actual} is not within ${within}ms of ${expected}`,
  );
}

// rising edges on a TR output since a log mark
export async function trRises(s: AnsibleInstance, mark: number, ch: number): Promise<number[]> {
  const entries = await s.log(mark, ["tr"]);
  return entries.filter((e): e is Extract<LogEntry, { type: "tr" }> => e.type === "tr" && e.ch === ch && e.high).map((e) => e.t);
}

export const diffs = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
