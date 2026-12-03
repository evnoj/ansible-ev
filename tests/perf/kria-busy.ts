// kria with all four tracks playing triggers and notes on the internal clock,
// plus grid key presses and page changes.
// run with: mise run perf   (see tests/README.md)
import type { AnsibleInstance, PerfScenario } from "../../harness/src/index.ts";

export default {
  async run(ans: AnsibleInstance) {
    await ans.grid.connect();
    // a trigger on every other step for each track
    for (let track = 0; track < 4; track++)
      for (let step = track % 2; step < 6; step += 2) await ans.grid.press(step, track);
    await ans.advance(5000);
    // note page (bottom row, key 6), set some notes
    await ans.grid.press(6, 7);
    for (let step = 0; step < 6; step++) await ans.grid.press(step, 6 - step);
    await ans.advance(5000);
  },
} satisfies PerfScenario;
