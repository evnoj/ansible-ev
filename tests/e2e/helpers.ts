import type { AnsibleSession, LogEntry } from "../../harness/src/index.ts";

export { useHarness } from "../../harness/src/index.ts";

// rising edges on a TR output since a log mark
export async function trRises(s: AnsibleSession, mark: number, ch: number): Promise<number[]> {
  const entries = await s.log(mark, ["tr"]);
  return entries.filter((e): e is Extract<LogEntry, { type: "tr" }> => e.type === "tr" && e.ch === ch && e.high).map((e) => e.t);
}

export const diffs = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
