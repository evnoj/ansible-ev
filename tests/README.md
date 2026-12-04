# ansible tests

End-to-end tests run the firmware in an emulator, through the TypeScript API of the
[avr32-emulator-harness](../harness/README.md) submodule.

```sh
mise run test          # build what is needed, then run tests/e2e/*.test.ts
```

You need [mise](https://mise.jdx.dev), node 24 or later, make, and a container
tool. Containers are run with `docker` unless you say otherwise in a
`mise.local.toml` (gitignored):

```toml
[env]
CONTAINER_TOOL = "podman"
```

The first run checks out the submodules and builds the harness image, which takes
a few minutes.

- `e2e/`: behavior tests (`node:test`). They connect a virtual grid or arc, press
  keys and buttons, send clocks to the inputs, and assert on CV/TR output logs,
  grid LEDs and the preset JSON. Add tests here when changing behavior.
- `e2e/tt.test.ts` also runs ansible in a rack with an emulated teletype, linked over
  i2c. The teletype firmware comes from the `teletype/` submodule.
- `e2e/i2c-realistic.test.ts` runs racks whose i2c bus behaves like the wire
  (`{ i2c: "realistic" }`, see the harness README and `harness/avr32emu/I2C.md`):
  byte timing, clock stretching, a general call, two ansibles at one address,
  NACKs, stuck lines, and two leaders arbitrating, including ansible as a
  leader next to teletype. It needs the real firmware's TWI driver, so it only
  runs under `mise run test:avr32`; on the native backend one test checks that
  the mode is refused. Tests marked "(finding)" assert what the firmware does
  today where that is a bug (`harness/avr32emu/BUGS.md`, "i2c"); the `todo`
  next to them says what it should do.
- `e2e/i2c-whimsical.test.ts` runs ansible as an i2c leader with a real Just
  Friends: the vendor image on the harness's model of its board. It is skipped
  unless `build/harness/justfriends.elf` exists; that artifact is packed from
  the image by `harness/tools/pack-arm-image.mjs` (`harness/armemu/README.md`),
  which this repo does not do because it does not hold the image.
- `perf/`: scenarios for `mise run perf`, which reports deterministic instruction
  counts on the native backend.

## How it fits together

The harness runs built firmware and never builds it. This repo builds what the
harness needs into `build/harness/` (gitignored), with make so that rebuilds are
incremental, and the tests expect to find it there:

- `ansible.native`, `teletype.native`: each firmware compiled for Linux against the
  harness's mock hardware (`make harness-native`, `make harness-teletype-native`;
  rules from `harness/harness.mk`). Both are built with this repo's harness, so
  they match the daemon that runs them.
- `ansible.elf`, `teletype.elf`: the real AVR32 firmware, the same builds you flash
  (`make harness-elf`, which runs `src/Makefile` in the toolchain container, and
  `make harness-teletype-elf`, which runs teletype's own makefile).
- `.image`: the id of the harness image (`make harness-image`).

The mise tasks wrap those targets:

- `mise run test`: build the native binaries and run the tests on them. About a
  minute. Use while iterating.
- `mise run test:avr32`: build the ELFs and run the same tests on the real
  binaries. A few minutes. Use to confirm.
- `mise run build`: build all artifacts without testing.
- `mise run harness -- ARGS`: the harness CLI, e.g.
  `mise run harness -- start ansible`.
- `mise run harness:down`: stop this checkout's harness container.
- `mise run perf`: instruction counts for `perf/kria-busy.ts`.

To run a subset, call node directly once the artifacts exist:
`node --test tests/e2e/kria.test.ts` (add `AVR32_HARNESS_BACKEND=avr32` for the real
binary).

`mise run setup:submodules`, which the build tasks depend on, checks out
`libavr32`, `harness`, `teletype` and teletype's own `libavr32`. It leaves
teletype's nested copy of the harness alone, since this repo's is the one used.

## Two emulators

The same tests and commands run on either of the harness's backends:

- **native** (the default) runs `ansible.native`. It is what you want while writing
  code or tests.
- **avr32** runs `ansible.elf`, the binary you would flash, in an instruction-level
  emulator of the AT32UC3B0512 (`harness/avr32emu/`). It behaves like the hardware:
  real boot and instruction timing, interrupts that preempt the main loop, the
  firmware's own tick rate, i2c driven through the firmware's TWI driver rather
  than called directly, and CPU exceptions where the native build would carry on
  or crash the host process.

Use avr32 to confirm a native result, to chase a timing, i2c or memory bug, or as a
pass before flashing.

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

## Exploring by hand, or from a script

Each checkout gets its own harness container, started on first use. Instances
(running modules) persist in it between commands:

```sh
H="mise run harness --"
$H start ansible             # boots ansible; add --backend avr32 for the real binary
$H grid connect              # kria
$H grid press 0 0            # toggle a trigger step
$H advance 2000              # virtual ms
$H log --type tr             # timestamped TR edges
$H grid show                 # LED levels
$H preset-dump               # all app state as preset JSON
$H stop

# ansible and teletype on one i2c bus
$H start teletype --name tt --rack case
$H start ansible --name ans --rack case
$H run -i tt "CV 5 V 3"      # teletype sets ansible's CV 1
$H state -i ans
$H stop -r case
```

For anything with loops or waits, write a short TypeScript file against the same
API the tests use and run it with `node`; see "Scripting" in `harness/README.md`,
which also documents the API and the emulators' limitations.
