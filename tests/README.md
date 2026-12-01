# ansible tests

End-to-end tests run the firmware in an emulator using the
[monome-avr32-test-harness](../harness) submodule. They need lima and node 24 on the
host. The first run creates a VM, which takes a few minutes.

```sh
git submodule update --init          # libavr32 and harness
harness/bin/avr32-harness.js test    # runs tests/e2e/*.test.ts
```

## Two emulators

The same tests and commands run on either of the harness's backends:

- `native` (the default) compiles this firmware's sources for the host against
  mock hardware. The whole suite takes about a minute, so it is what you want
  while writing code or tests.
- `avr32` runs the real `src/ansible.elf`, the binary you would flash, in an
  instruction-level emulator of the AT32UC3B0512 (`harness/avr32emu/`). It
  behaves like the hardware: real boot and instruction timing, interrupts that
  preempt the main loop, the firmware's own tick rate, i2c driven through the
  firmware's TWI driver rather than called directly, and CPU exceptions where
  the native build would carry on or crash the host process.

Use `avr32` to confirm a native result, to chase a timing, i2c or memory bug, or
as a pass before flashing. It runs the ELF, so build the firmware first:

```sh
H=harness/bin/avr32-harness.js
$H firmware                 # builds src/ansible.elf in the toolchain container
$H test --backend avr32     # same tests, real binary
$H start --backend avr32; $H grid connect; $H advance 2000; $H log --type tr
AVR32_HARNESS_BACKEND=avr32 $H test    # for an agent or CI that sets it once
```

Rebuild the ELF with `$H firmware` after changing firmware sources; the native
backend rebuilds itself on `start` or `test`. `$H sessions` shows each session's
backend. Profiling (`perf`, `--profile`) is native only.

### Writing tests that pass on both

Both backends should agree on behavior. They legitimately differ on timing, so:

- Assert intervals with `assertNear` from `e2e/helpers.ts`, not exact equality.
  Time is counted in firmware ticks, and the avr32 backend ticks at the rate the
  firmware programs (1001.6 Hz, from TC RC=468 at 60 MHz/128) rather than an
  ideal 1 kHz, so a 600 ms interval reads as 601.
- Don't assume an input takes effect at once. The firmware sees it at its next
  poll: 20 ms for a grid or arc, 50 ms for the keys and front button. Advance
  past the poll before asserting.
- Boot takes the firmware's real init time, about 1.5 s of virtual time, so
  absolute timestamps differ between the backends even though intervals match.

`harness/avr32emu/BUGS.md` lists firmware bugs that only the avr32 backend
shows, with steps to reproduce them on hardware; `harness/avr32emu/DISCREPANCIES.md`
records what the two backends do differently and why.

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
