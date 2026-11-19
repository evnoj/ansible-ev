# ansible tests

End-to-end tests run the firmware in an emulator using the
[monome-avr32-test-harness](../harness) submodule. They need lima and node 24 on the
host. The first run creates a VM, which takes a few minutes.

```sh
git submodule update --init          # libavr32 and harness
harness/bin/avr32-harness.js test    # runs tests/e2e/*.test.ts
```

- `e2e/`: behavior tests (`node:test`). They connect a virtual grid or arc, press
  keys and buttons, send clocks to the inputs, and assert on CV/TR output logs,
  grid LEDs and the preset JSON. Add tests here when changing behavior.
- `e2e/tt.test.ts` also runs ansible in a rack with an emulated teletype, linked over
  i2c, when `TELETYPE_WORKTREE` points at a teletype firmware checkout. Otherwise
  those tests are skipped.
- `perf/`: scenarios for `harness/bin/avr32-harness.js perf tests/perf/kria-busy.ts
  --baseline main-ev`, which compares deterministic instruction counts with another
  ref.

To explore interactively, start a session and act on it step by step:

```sh
H=harness/bin/avr32-harness.js
$H start                     # boots ansible; prints a session id
$H grid connect              # kria
$H grid press 0 0            # toggle a trigger step
$H advance 2000              # virtual ms
$H log --type tr             # timestamped TR edges
$H grid show                 # LED levels
$H preset-dump               # all app state as preset JSON
```

See `harness/README.md` for the API and the emulator's limitations.
