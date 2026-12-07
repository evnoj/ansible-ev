# TODO

Open items from the Just Friends follower work (branch `jf-voice-dropout`). Nothing here has
been tried on hardware.

## a ratchet's note can strand a Just Friends voice (not fixed)

- Where: `src/ansible_ii_leader.c`, `ii_tr_jf`, polyphonic mode.
- What happens: the main loop sends a track's note-on and then records the pitch as held. A
  note-on for the same track from the timer interrupt (a kria ratchet, earthsea playback) can
  run in between. It goes out without the previous note being released, and one record
  overwrites the other: two notes sounding on Just Friends, one remembered, one note-off never
  sent.
- Made common by `087c7ea`: a timer tick that waited for a send fires the moment the send
  ends, which is this gap.
- Seen: fuzzing with ratchets on, 6 of 48 random kria cases left a voice busy; on the bus, two
  note-ons of one track 0.13 ms apart with no note-off between.
- Fix that was tried as a scratch build (all 6 cases pass, 29 more found nothing): hold the
  timer interrupt off across release, send and record, not only across each send.

```diff
diff --git i/src/ansible_ii_leader.c w/src/ansible_ii_leader.c
index 2aef78c..7a81d7f 100644
--- i/src/ansible_ii_leader.c
+++ w/src/ansible_ii_leader.c
@@ -91,18 +91,26 @@ static void ii_tr_jf(i2c_follower_t* follower, uint8_t track, uint8_t state) {
 	uint8_t l = 0;
 	uint16_t pitch = ET[outputs[track].semitones];
 	if (follower->active_mode == 0) {
+		// What was sent and what is remembered must change together: a ratchet's
+		// note from the timer interrupt, between this note going out and its being
+		// remembered, was a note on Just Friends that nothing would end.
+		bool from_main = cpu_irq_level_is_enabled(2);
+		cpu_irq_disable_level(2);
+		pitch = ET[outputs[track].semitones];
 		jf_release(follower, track);
-		if (!state) return;
-		uint16_t vel = aux_to_vel(aux_param[0][track]);
-		d[0] = JF_NOTE;
-		d[1] = pitch >> 8;
-		d[2] = pitch & 0xFF;
-		d[3] = vel >> 8;
-		d[4] = vel & 0xFF;
-		if (leader_tx(follower->addr, d, 5) == 0 && track < JF_TRACKS) {
-			jf_held_pitch[track] = pitch;
-			jf_held[track] = true;
+		if (state) {
+			uint16_t vel = aux_to_vel(aux_param[0][track]);
+			d[0] = JF_NOTE;
+			d[1] = pitch >> 8;
+			d[2] = pitch & 0xFF;
+			d[3] = vel >> 8;
+			d[4] = vel & 0xFF;
+			if (leader_tx(follower->addr, d, 5) == 0 && track < JF_TRACKS) {
+				jf_held_pitch[track] = pitch;
+				jf_held[track] = true;
+			}
 		}
+		if (from_main) cpu_irq_enable_level(2);
 		return;
 	}
 	if (state) {
```

- Still needed: a regression test (kria with ratchets at 8 to 12 ms clock steps), then commit.

## kria tie mode leaves the last note held (by design, undecided)

- With duration-tie on and a step at maximum duration, `kria_off` sends no note-off; the note
  is held until the track's next note. When the clock stops or the track goes quiet, that
  Just Friends voice stays busy.
- Options: release held notes when the clock stops; or leave it and rely on Just Friends not
  stranding voices in transient (see just-friends-re `TODO.md`).

## bus speed

- `libavr32/src/init_common.c`, `init_i2c_leader`, passes `FOSC0` (12 MHz) as the
  peripheral clock, which is 60 MHz. `TWI_SPEED` asks for 100 kHz; that made the bus run at
  500 kHz, outside I2C fast mode (clock low 1.0 us against a 1.3 us minimum; rise time
  budget). Teletype has the same line. In monome's libavr32 since at least 2016.
- Done here, in ansible only: `ii_leader_init` (`src/main.c`) sets the divider for 400 kHz
  after libavr32's init. It costs about 0.03 ms per message. libavr32 itself is unchanged.
- Not shown to be the cause of anything; it was suspected for voices still dropping out on
  hardware with W/ also on the bus. To check on a rack: whether the drop-outs stop.
- 100 kHz was not chosen: it makes a note message 0.56 ms and four note-offs in the timer
  interrupt 2.4 ms, which loses timer ticks.

## a failed send is not retried

- `leader_tx`'s status is ignored except by the Just Friends note code. A scratch build that
  marks a note held even when its note-on reported failure did not help against injected bus
  glitches; the damage there was on the Just Friends side (see its `TODO.md`).
