# 05 — Control

How the machine decides what to do with the heater and the pump.

## The swappable controller interface

You should be able to replace the temperature algorithm — PID today, a quadratic fit or a
curve-follower tomorrow — without touching the state machine, the API, or the app. That means a
vtable.

```c
/* components/machine/temp_controller.h */

typedef struct {
    float    setpoint_c;      /* target for the active mode               */
    float    brew_c;          /* bottom sensor, offset already applied    */
    float    steam_c;         /* top sensor, offset already applied       */
    float    dt_s;            /* actual elapsed time since the last tick  */
    bool     steam_mode;
    uint8_t  pump_pct;        /* commanded pump power — feed-forward, since
                                 flow is a known incoming cold-water load  */
    uint32_t shot_elapsed_ms; /* 0 when not extracting — lets a
                                 profile-following implementation
                                 shape a curve over the shot              */
} temp_input_t;

typedef struct temp_controller_s temp_controller_t;

typedef struct {
    const char *name;
    esp_err_t (*init) (temp_controller_t *self);
    void      (*reset)(temp_controller_t *self);
    float     (*update)(temp_controller_t *self, const temp_input_t *in);
} temp_controller_api_t;

struct temp_controller_s {
    const temp_controller_api_t *api;
    void *state;
};

temp_controller_t *temp_controller_pid(void);   /* v1 */
```

Three design points worth stating, because they are what make the seam actually hold:

- **`update()` returns a heater duty (0.0–1.0), not a setpoint.** A controller that returned a
  setpoint would force every implementation to be a two-stage cascade. Returning the actuator
  value directly works equally well for bang-bang, PID, and profile-following.
- **`dt_s` is measured, not assumed.** The caller passes the real elapsed time. A controller
  that assumes a fixed tick silently mistunes itself when the loop rate changes.
- **`shot_elapsed_ms` is in the input from day one**, even though the PID ignores it. It costs
  nothing now and means a curve-following controller needs no interface change later.

`machine.c` holds a `temp_controller_t *` and never learns which implementation it has.
Swapping means changing which constructor is called. `reset()` is invoked on every mode change
so integral state does not leak across a brew-to-steam transition.

---

## Heater: PID over slow PWM

### Time-proportional output

The SSR is driven with a **1 second window**, on for `duty × 1 s`. Phase-cutting a resistive
heater against a boiler's thermal mass buys nothing and only adds EMI.

#### Why 1 s, and not 500 ms or 2 s

Not because of temperature ripple — that turns out not to be the deciding factor:

```
heating rate         850 W / 1350 J/K     = 0.63 °C/s   (measured)
holding duty         ~40 W / 850 W        ≈ 4.7 %
on-time per window   0.047 × 1000 ms      ≈ 47 ms
ripple               0.60 °C/s × 47 ms    ≈ 0.03 °C
```

**~0.03 °C**, an eighth of one sensor LSB. At 2 s it would be 0.06 °C and at 500 ms 0.015 °C —
all invisible. Holding duty is only ~5 %, so the on-pulse is short whatever the window length.

The real constraint is **control lag**: a time-proportional window adds up to one window of
effective dead time. Dead time here is already significant — ungrounded thermocouple plus
boiler-metal conduction — measured at ~3–6 s. At 1 s the window contributes 15–30 % of that,
near the conventional target. At 2 s it would be 20–40 %, costing phase margin for no gain. At 500 ms
there is nothing measurable to win and resolution halves.

1 s it is. This also matches what espresso PID builds generally settle on.

#### Granularity — how short can a pulse be

Three limits stack, and the coarsest wins:

| Limit | Value | Source |
| --- | --- | --- |
| Window ("cycle") | **1000 ms** | Chosen |
| Heater task tick | **10 ms** | Ours — sets the real resolution at 1 % |
| Mains quantum | 8.33 ms | A zero-cross SSR only switches at a zero crossing |

A 10 ms tick puts our resolution just above the physical floor, which is the right place for it.
(A 20 ms tick would also work — the difference is invisible, see below — but 10 ms costs nothing.)

**The minimum pulse is thermally negligible:**

```
20 ms × 850 W    = 17 J
17 J / 1350 J/K  = 0.013 °C
```

One minimum-length pulse moves the boiler about **0.013 °C** — roughly a tenth of what a
MAX6675 can resolve (0.25 °C). Quantisation is invisible to the sensor, so there is no case for
a shorter window or a faster tick.

#### Minimum on-time and dithering

Near setpoint the heater is mostly replacing standing heat loss, plausibly 30–60 W, so holding
duty settles around **4–7 %** — 40–70 ms per window, comfortably above the floor.

The tight case is the **approach**, where derivative braking can briefly call for 1–2 % duty.
That is 10–20 ms, right at the limit, and silently rounding it to zero every window would make
the loop non-linear exactly where it should be best behaved.

So: enforce a **minimum on-time of 20 ms** (≈2.4 mains half-cycles), and **carry the remainder
into the next window** rather than discarding it.

```c
/* accumulate fractional demand so small duties still average correctly */
s_credit_ms += duty * WINDOW_MS;
if (s_credit_ms >= MIN_ON_MS) {
    on_ms = (s_credit_ms > WINDOW_MS) ? WINDOW_MS : s_credit_ms;
    s_credit_ms -= on_ms;
} else {
    on_ms = 0;                 /* too short to reproduce — save it for next window */
}
```

A commanded 1 % duty then fires a 20 ms pulse every second window rather than a 10 ms pulse the
SSR would reproduce inconsistently. Average power stays correct; only the instantaneous
pattern changes, and the boiler cannot tell the difference at these energies.

Apply the same floor to the **off** time: at 99 % duty, prefer a clean 100 % window over a 10 ms
gap the SSR may not cleanly reproduce.

### Loop rate

**4 Hz**, ticked on the thermocouple read. The MAX6675 takes up to 220 ms to convert, so 250 ms
is the floor; running the PID faster than the sensor updates just feeds it duplicated samples,
which reads as zero derivative and mistunes the loop.

### Form

- **Derivative on measurement**, not on error. Otherwise a setpoint change — which is exactly
  what a temperature curve does continuously — produces a derivative kick.
- **Conditional-integration anti-windup**: stop accumulating while the output is saturated and
  the error would push it further into saturation. This is not optional. A cold boiler holds
  the SSR at 100 % for tens of seconds, and an unclamped integral will overshoot badly on the
  first approach.
- Output clamped to 0.0–1.0.

### Parameterise gains in continuous time

Express Kp, Ki, Kd in per-second units and discretise using the measured `dt_s`. Many hobby PID
implementations use per-sample gains, which forces you to rescale Ki and Kd by hand whenever
the loop rate changes — you see this in shared tuning values that come with a "at 1 Hz" caveat
and a separate set for 10 Hz. That is a symptom of a rate-coupled implementation, and it is
worth not building.

### Feed-forward from pump power

This machine is **850 W into ~100 ml**, so a shot is a big disturbance: a 36 g shot replaces
36 % of the boiler's water with cold mains water. At 1.8 g/s the heat demand is about **550 W,
roughly 65 % duty**, sustained for the whole extraction.

Pure feedback finds that too late. The PID cannot react until the sensor has already sagged,
and on a boiler this small the sag is large and most of the shot is over by the time the
integral has caught up.

The fix is cheap: **add a feed-forward term proportional to flow**, because you already know
cold water is arriving — the pump power commanded it.

```
duty = clamp(pid_output + k_ff * pump_pct / 100, 0.0, 1.0)
```

Start with `k_ff` around **0.6**, which puts the term near the ~65 % figure above at full pump,
and trim it against real shots. Two rules keep it honest:

- The feed-forward term is **added outside the PID**, never fed into the integrator. Otherwise
  it winds up and then overshoots once the pump stops.
- It is bounded by the same 0.0–1.0 clamp and by every safety interlock. Feed-forward is an
  optimisation, not an override.

`pump_pct` is in `temp_input_t` for exactly this reason. A controller reaching into machine
state to find it would defeat the point of the interface — everything the algorithm needs
arrives as an argument.

### Measured on the real machine (M2)

| Quantity | Measured | Was estimated |
| --- | --- | --- |
| Heating rate, full duty | **0.63 °C/s** | 1.3 °C/s |
| Implied thermal mass | **~1350 J/K** | 644 J/K |
| Cold start 20 → 93 °C | **~2 min** | ~56 s |
| **Overshoot after cutting from full duty** | **~7 °C** | not estimated |

The overshoot number is the one that shapes the controller. Cutting power at
72.25 °C left the brew probe coasting to ~79 °C — consistent with stored energy in
the element sheath, which keeps delivering heat after the SSR opens.

**This makes bang-bang unusable at production limits.** It runs full duty right up to
setpoint and then cuts; from a 93 °C setpoint it would coast to ~100 °C and trip the
`overtemp_brew` cutoff on every single warm-up. The PID must taper power well before
setpoint, which is precisely what derivative action on a plant with stored-energy
overshoot provides. **Kd earns its place here** — earlier notes suggesting it might be
optional were written before this was measured.

### Shipped gains, and how they were reached

```
kp 0.05   ki 0.0004   kd 0.40   kff 0.60
derivative filter 3 s     steam override band 65 C
```

Chosen by simulating the measured plant, then re-checking the survivors against
plants that *differ* from it (+50 % dead time, ±25 % thermal mass, quantisation
noise), then corrected twice by hardware. Measured results:

| Test | Result |
| --- | --- |
| Holding 93 °C | **93.09 °C mean, ±0.6 °C**, 4 % duty |
| Warm-up to 93 °C | peak **94.0 °C**, settles **+0.37 °C**, no fault |
| Setpoint step 93 → 96 | tracked in 46 s, overshoot **+1.5 °C**, no derivative kick |
| Steam margin, steady state | 41 °C below the ceiling |

Three things hardware taught us that the model did not:

1. **The derivative must be filtered.** Unfiltered, sensor quantisation alone
   destabilises the loop — 0.25 °C over a 0.25 s sample reads as 1 °C/s, duty
   bounces randomly and averages ~50 %, and the simulated boiler reached 110 °C.
   A 3 s filter costs nothing against 18 s of dead time.
2. **The steam probe is a hard constraint on brew mode.** At full duty it runs
   68 °C ahead of the boiler and hit its 140 °C ceiling while brew was still
   20 °C below setpoint — brew mode could not reach setpoint at all. Solved with
   an override selector; see below.
3. **Anti-windup must know about the override.** With the limit applied *around*
   the controller instead of *inside* it, the PID saw its own output below 1.0,
   concluded it was not saturated, and integrated against a ceiling it could not
   reach. The first cold start peaked at 98 °C — 2 °C from the cutoff, hot enough
   to make steam — and then held 2.4 °C high. Passing the limit into
   `pid_step_limited()` cut the error to +0.37 °C and the peak to 94.0 °C.

   The fix has a narrow window: it only matters when the PID's own output lands
   between the external limit and 1.0, which with kp 0.05 is a 12–20 °C error.
   Outside it the proportional term exceeds both ceilings anyway.
4. **The model under-predicted peak steam twice.** It said 121.9 °C where the
   machine gave 136.75 °C, because the gradient keeps widening 15–20 s after
   duty is cut rather than the 8 s assumed. The override band was sized from
   measurement, not from the model.

> **The settable ceiling is 100 °C and the cutoff is also 100 °C — there is no
> reserved margin.** The clamp in `config.h` is a range for the operator; the
> interlock in `safety.c` is what protects the boiler. A 93 → 96 step overshoots
> to ~97.5 °C, so a step *to* the top of the range latches `overtemp_brew`.
> Comfortable at 93–94 °C; tight at 96; above that, approach it from an already
> warm boiler and expect the fault if you step into it cold. Not yet measured
> above 96.

**Cooling the boiler for repeated tests:** run the pump in bounded pulses. Three
8 s pulses at 80 % dropped it 92.75 → 79.5 °C, about 170 ml. Never leave the pump
running unattended — at ~7 ml/s a tank empties fast.

### The steam override selector

The PID asks for duty based on the brew probe; a limiter throttles as the steam
probe approaches its ceiling; the lower of the two wins. Self-balancing, because
throttling shrinks the gradient — warm-up slows down instead of faulting.

Inactive in steam mode, where the steam probe *is* the controlled variable and
an override would fight itself.

### Tuning

**No gains are specified here, deliberately.** They depend on boiler mass, insulation, element
wattage and sensor placement, and borrowed numbers from a different machine are worse than
none. The route:

1. From cold, drive the heater at a fixed duty (say 50 %) and log both sensors at 4 Hz until
   steady state.
2. Read dead time and time constant off the step response. Expect **more dead time than the
   boiler alone would suggest** — the FTARB03-K probes are ungrounded, so the junction is
   thermally isolated from the sheath and responds slowly. That lag sits in series with the
   boiler-metal lag and with the 250 ms sampling interval, and it is the main thing limiting
   how much derivative gain is useful.
3. Seed with Ziegler–Nichols or Cohen–Coon.
4. Hand-trim for no overshoot on the approach from cold, which is the demanding case.

`host-tests/` runs the PID against a first-order-plus-dead-time plant natively, so the logic is
proven before it meets a hot boiler. Debug control behaviour there, not on the machine.

---

## Per-sensor offsets

Both thermocouples read boiler **metal**, not water, and neither sits where the coffee is. The
bottom sensor lags the brew water; the top sits near the element and reads high.

The fix is a fixed per-sensor offset, **subtracted at the point of reading**, before any other
code sees the value. One corrected number then circulates through the PID, the safety module,
the telemetry frame and the app — there is never a question of which reading you are looking at.

Calibrate by comparing against a thermometer in the portafilter basket at steady state.

The rigorous alternative is cascade control with a fast sensor at the group head, an inner loop
and an outer loop. It is better and it is not worth it here: it needs another sensor and
considerably more tuning, and a static offset is what most working machines use.

---

## Brew versus steam

One heating element, one active loop. The mode selects which sensor is the controlled variable
and which setpoint applies.

| Mode | Controlled sensor | Typical setpoint |
| --- | --- | --- |
| Brew | bottom | ~93 °C |
| Steam | top | **130 °C** (10 °C under the 140 °C cutoff) |

The bottom probe's ceiling while the boiler is hot was **130 °C — exactly the steam setpoint**.
The two probes converge as the boiler soaks (measured 1.75 °C apart at rest), so a sustained
steam hold walked the bottom probe straight into its own limit. Now 140 °C: one vessel, one
hazard, and the top probe already sat there.

That ceiling is keyed to the **boiler**, not the mode. It stays in force after steam ends, until
the boiler comes back under 95 °C. Keying it to the mode meant every exit from steam — including
simply switching the machine off — latched `overtemp_brew` on the first tick.

The **uncontrolled sensor still gets a hard ceiling**. In steam mode the loop is watching the
top sensor, so nothing else would notice the bottom running away — and vice versa. Both
ceilings are always armed, in both modes. See the interlock table in
[02-firmware](02-firmware.md#safety-interlocks).

`reset()` runs on every mode change so integral windup from brew does not carry into steam.

### Steam water fill

Gaggiuino calls it **DreamSteam**: while steaming, if boiler pressure is low, run the pump at a
trickle so the boiler does not run its water level down. Upstream is eight lines in
`src/functional/just_do_coffee.cpp` → `steamCtrl()`, guarded by a compile-time
`-DDREAM_STEAM_DISABLED` that bigger-boiler machines set:

```cpp
if (currentState.smoothedPressure < activeSteamPressure_) setPumpToRawValue(3);
else setPumpOff();
```

with `activeSteamPressure_` at 2.0 bar. Boiler hot, pressure low, pump at 3 %. That is all of it.

**Be clear about what it fixes.** Injecting cold water cannot *raise* steam pressure — short
term it lowers boiler temperature and therefore pressure. What it buys is not running out of
water: the element stays submerged and there is mass left to boil. On 850 W against
~2.2 MJ/kg of latent heat, a sag that is heat-limited rather than water-limited gets slightly
worse for the first seconds. [01-hardware](01-hardware.md) already says steam capacity here is a
property of the machine.

Ported in `machine/steam_fill.{c,h}`, **off by default**, with four deviations.

**1 — the 2.0 bar threshold is not copied.** It is a saturation-pressure statement about
upstream's ~155 °C steam setpoint, where saturated steam sits near 4.3 bar gauge. Ours is 130 °C,
where it sits at **≈1.7 bar** — *below* their trigger. Copied verbatim it would inject into a
sealed, idle, perfectly happy boiler. `steam_fill_on_bar` is config, defaults to **1.5**, and has
to be commissioned: read the pressure sealed at setpoint, then with the steam tap open, and put
the threshold between the two.

**1.5 is a thin margin and that is deliberate.** It leaves 0.2 bar under saturation at a 130 °C
setpoint. The measured steam hold swings 4.75 °C peak-to-peak, worth roughly ±0.06 bar of
saturation pressure, so it clears — but it clears at 130 °C and nowhere higher. Raise the steam
setpoint and this number has to come down with it, not stay put.

| Boiler at 130 °C | Gauge pressure | What it means |
| --- | --- | --- |
| Sealed, at setpoint | ~1.7 bar | not steaming — do not inject |
| Steam tap open | measured, expect 0.5–1.0 | actively steaming — inject |

That pairing is also the whole trick for detecting "the operator is steaming" with no switch to
read: **hot boiler plus low pressure means the tap is open**, because a sealed boiler at
temperature sits at its saturation pressure. The temperature half of it is a hard gate
(`STEAM_FILL_HOT_BAND_C`, 15 °C under setpoint) — without it, a cold boiler also reads low
pressure and the whole session budget is spent during warm-up.

**2 — the pressure reading is contaminated while the pump runs.** The transducer is teed into
the pipe between pump and boiler, so during an injection it reads pump discharge, not boiler
pressure. A bare `if (pressure < threshold)` trips its own trigger and chatters at the control
rate, delivering nothing. So injection is a **dose then settle** cycle: pump for
`steam_fill_dose_s`, then hold off for `STEAM_FILL_SETTLE_MS` (2 s) and only re-evaluate on a
pump-free reading. Nothing the reading says can end a dose; only the clock and the budget can.

**3 — the dose percentage bypasses `config_resolve_pump_pct()`.** `pump_min_pct` is 50 and that
helper raises anything non-zero up to it, which would turn a 3 % trickle into a 50 % flush.
`pump_task`'s overpressure taper floors sub-minimum percentages to zero for the same reason, so
`ctrl_task` publishes `min_pct = 0` for the duration of a dose. This is the open question in
[M8](06-roadmap.md#m8--pressure) being answered in the affirmative: the 50 % floor describes a
**phase-angle** failure mode, and under PSM a low percentage is fewer *full-energy* strokes
rather than weak ones. 3 % is ~1.8 strokes/s, about 0.4 ml/s.

**4 — a bounded session budget, which upstream does not have.** There is no water-level sensor
and no tank sensor on this machine, so nothing else stops the pump emptying the tank into a
boiler that is boiling it away. `steam_fill_max_s` caps cumulative dose time per steam session;
when it is spent, injection latches off until the mode changes. Deliberately **not** a fault —
steaming carries on, unassisted.

One upstream condition is dropped: their `temperature > setpoint ⇒ everything off` would forbid
injecting exactly while the PID holds *at* setpoint, which is when steaming happens. The
temperature gate here is a floor, not a window; the 140 °C ceilings and the overpressure
interlock in `safety.c` stand in for their `steamThreshold_` cut.

Two behaviours it deliberately does **not** change. The `steam_forgotten` dwell still fires at
`SAFETY_STEAM_IDLE_MS` in steam mode — injection does not reset it, and a steam session that
long is a mistake whether or not the boiler is being topped up. And losing the transducer stops injection
dead, with no timer fallback: a bare timer pumping into a vessel that may be sealed is how you
overpressurise.

### Cooldown

Steam to brew on a single boiler means moving cold water through it: `POST /api/cooldown` runs
the pump at `extract_pct` with the heater forced off. **Not a port.** Gaggiuino has no cooldown
flush, so there is no upstream law to diverge from. The logic is `machine/cooldown.{c,h}`, pure
and host-tested.

**The problem is the coast.** The brew probe trails the water it sits in. When the pump stops,
the water has already reached a temperature the probe has not, and the probe keeps falling by
roughly *rate × lag*. The first version stopped at `setpoint + 3 °C`. That margin was a constant
standing in for something proportional to the cooling rate, so it was right at one starting
temperature and pump setting at best.

So the stop is a prediction:

```
rate   = EMA(dT/dt), τ = 3 s            # negative while cooling; a rise counts as 0
stop when  brew_c + rate × cooldown_lead_s  ≤  brew_setpoint_c
```

That is a derivative term in all but name. A one-shot PD stop rule, and deliberately not a PID:

- **The actuator is one-way.** The pump can only cool, so an error past the target cannot be
  driven back. An integral that cannot be unwound only winds up.
- **There is no steady state.** A cooldown is one approach of a minute or so, not a hold, and
  the I term exists to remove steady-state error. The hold is brew mode's job, and the cooldown
  hands over to brew mode the moment it stops (when it was started from brew or steam). If the prediction undershoots, that PID reheats.
- **The pump runs at a fixed percentage.** Tapering it near the target would land more gently,
  but `pump_min_pct` floors anything non-zero at 50, which leaves little range, and it would be a
  second knob tuned against the first.

The rate is smoothed because the MAX6675 steps in 0.25 °C at 4 Hz. One step is a raw derivative
of 1 °C/s, the same size as the real signal. With τ = 3 s, one step contributes under 0.08 °C/s:
less than a degree of predicted coast at the default lead. The prediction is also not armed for
the first 2 s.

**`cooldown_lead_s` is the probe's lag behind the water, and it is NOT YET TUNED ON HARDWARE.**
The default of 10 s is about half the 18 s heater-to-probe dead time measured in M2. That figure
includes the element's own thermal mass, which a flush does not have to cross. Leaning short is
deliberate: stopping early costs another few seconds of pumping, while undershooting costs a
reheat. Against a simulated plant with a matched 10 s lag (`host-tests/test_cooldown.c`), the
stop lands at 93.25–93.5 °C for a 93 °C setpoint from 110, 120 and 130 °C, and the old threshold
stop lands at 90 °C. The test asserts looser bounds than that, ±1 °C and more than 2 °C under, so
a harmless change to the plant does not break it.

To tune it, read the log after a cooldown. The firmware logs the stop (temperature, rate,
predicted landing), then 30 s later logs `cooldown coast: probe bottomed at …`. If the probe
bottomed below setpoint, raise the lead. If it is still well above, lower it.

---

## Pump: PSM

### Why not phase-angle control

The pump is a **vibratory solenoid**, not a resistive load. Phase-angle control fires the triac
partway into each half-cycle, so the pump receives a truncated, sharp-edged current pulse.
That excites mechanical harmonics in the plunger — the buzzing that people complain about in
dimmer-controlled vibe pumps.

### What we do instead

**Pulse-Skip Modulation.** Each mains **full cycle** is either conducted or skipped, chosen by
a Bresenham accumulator:

```
on every SECOND zero cross:          # once per full mains cycle
    acc += power_pct
    if acc >= 100:
        acc -= 100
        conduct this whole cycle
    else:
        skip this whole cycle
```

Every conducted cycle delivers a complete, undistorted half-sine to the pump — gentler on the
solenoid, and no chopped waveform to ring.

**Full cycles, not half cycles.** The ULKA has an internal series diode, so it strokes once per
full mains cycle. Deciding on every ZC edge would run the accumulator at twice the rate the
pump can respond, and at 50 % the resulting `on, off, on, off…` pattern aliases exactly against
the mains polarity — the pump would receive every stroke or none, depending on phase. Since
50 % is this pump's minimum useful power, that is squarely in the operating range. See
[01-hardware](01-hardware.md#the-ulka-is-a-half-wave-load--this-constrains-psm).

### Power is exactly linear

`power = N_on / N_total`. That is the whole formula. No RMS correction curve, no lookup table,
no table that has to live in DRAM to survive a flash write. When the slider says 50 %, the pump
gets 50 % of full power, exactly.

This is also why the ISR is three integer operations, which makes keeping it IRAM-safe trivial.

### The trade-off

Control is quantised to **16.7 ms full cycles**, and a given average percentage is realised
over a rolling window of roughly 100 cycles (~1.7 s). For a device that is physically a
discrete click-per-stroke solenoid, this is not a real loss — the pump was never continuous to
begin with. Gaggiuino models its pump in exactly these terms, as clicks per second.

**Usable range is 50–90 %**, since below 50 % this pump buzzes without moving water. That is
30–54 strokes/s. The app's slider starts at 50; 0 means off, not "very slow".

### Recorded for reference: the phase-angle maths

Kept here in case we ever drive a resistive load through this dimmer.

For firing angle α, the delivered power fraction is:

```
P(α) = 1 − α/π + sin(2α)/(2π)
```

and the RMS voltage fraction is its square root. This is transcendental — **there is no
closed-form inverse.** Building a percent-to-delay table means solving
`f(α) = P(α) − P_target = 0` by Newton–Raphson, with `f'(α) = (cos(2α) − 1)/π`, seeded at
`α₀ = π(1 − P)`; five to eight iterations converges comfortably.

> Worth knowing: the widely-copied `acos(2x − 1)` formula found in ESPHome's `ac_dimmer` and
> dozens of Arduino sketches, usually labelled "RMS compensation", actually linearises
> **average rectified voltage**, not power. At α = 60° it targets 0.25 and delivers about
> 0.196. It is fine for dimming a lamp, where perception is nonlinear anyway. It is not fine if
> you care about delivered power.

Any table like this must be `DRAM_ATTR` — a `.rodata` table read from an IRAM ISR breaks the
moment someone saves a setting, because `nvs_commit()` disables the flash cache.

---

## Pump: pressure control

**Ported from Gaggiuino**, deliberately — the operator asked for the same control
system rather than a new one.
[`src/peripherals/pump.cpp`](https://github.com/Zer0-bit/gaggiuino), branch
`release/stm32-blackpill`, **CC BY-NC 4.0**. See the Upstream section in `CLAUDE.md` for the rule
that applies before touching any of this, and for what else is worth reading there. The `SimpleKalmanFilter` it depends on is
separately MIT (`denyssene/SimpleKalmanFilter`).

### It is not a PID, and that is the point

A vibratory pump against a puck is badly served by integral action: puck resistance changes
throughout the shot, so an integrator spends the whole extraction chasing a plant that keeps
moving. What Gaggiuino does instead is **model the pump** and use that model as feed-forward.

### Pressure calibration at the group

The electrical conversion first turns ADC millivolts into bar using `pressure_offset_mv` and
`pressure_scale_mv_bar`, then filters the result. `pressure_offset_bar` is added to that final
number before **every** downstream consumer sees it. The current machine needs `-1.0`: 6 bar at
the transducer is 5 bar at the group. It is persisted and writable through `/api/config`, so a
future measurement can replace it without rebuilding. The correction is additive: a sensor
reading of 6 with an offset of -1 reports and controls at 5 bar.

```
diff = target - pressure

hold = clicks_for_flow(current_flow, pressure) / max_clicks   # feed-forward
max  = 1.0                                                    # or a flow restriction

diff > 2      ->  min(max, 0.25 + 0.2 * diff)          # far out: just push
diff > 0      ->  min(max, hold * 0.95 + 0.1 + 0.2*diff)  # hold flow, nudge up
falling       ->  min(max, hold * 0.2)                 # over target: coast
otherwise     ->  0
```

`hold` is the whole idea: the stroke rate that would sustain the flow **already happening**.
Every branch is a correction on top of it, so the loop never has to discover the operating
point through accumulated error.

### The flow restriction, and why the shot start used to slam

`max` above is the per-phase flow restriction, and for a long time it was **hard-coded to 0** —
reserved in the signature, never wired to anything, so `max` was always 1.0. That is a silent
failure with a loud symptom.

Read the first branch with that in mind. A shot opens at atmosphere against a 6.5 bar target, so
`diff` is 6.2, so the law returns `0.25 + 0.2 × 6.2 = 1.49`, clamped to full pump. Against a group
whose shower spring holds until ~5 bar there is nowhere for the water to go, so the line
pressurises dead-ended at full duty and then dumps into a dry puck the instant the spring cracks.
In `shot-2026-09-11-0842` that took **four 250 ms samples**: 0.32 → 0.37 → 0.50 → 0.80 → 6.46 bar.

Gaggiuino sets the restriction to **3.0 ml/s** in both preinfusion and main extraction
(`preinfusionPressureFlowTarget`, `tpProfilingFlowRestriction` — default profile 0 in
`src/eeprom_data/default_profiles.h`). `preinfusion_flow_mls` / `soak_flow_mls` /
`extract_flow_mls` are ours, 0 meaning unrestricted and 0 the default.

**It is self-shaping, which is why one number covers the whole climb.** Flow per click falls as
pressure rises, so the same restriction permits progressively more duty — at 3 ml/s and 60 Hz:

| pressure | ml/click | duty cap |
| --- | --- | --- |
| 0 bar | 0.178 | 28 % |
| 3 bar | 0.107 | 47 % |
| 6 bar | 0.069 | 72 % |
| 9 bar | 0.044 | 100 % |

So the opening is quiet and the late shot is unconstrained, from one setting. `test_pump_pressure.c`
pins the 0 bar and 6 bar figures; if that ordering ever inverts, a soft start becomes a hard
ceiling late in the shot.

**Be precise about what it restricts.** The flow it caps is *modelled* from the conducted-cycle
count, and the model knows nothing about the shower spring. Below the spring nothing reaches the
puck, so the quantity being limited is displaced volume and the restriction is really a
**stroke-rate limit**. Above the spring it is a true flow limit. Both behaviours are wanted — the
first is exactly what makes the onset gentle — but the field is not millilitres into the cup
during preinfusion, and reading it that way will mislead anyone tuning it.

**`pump_min_pct` at its default will not just defeat this — it will latch the pump OFF.** This is
worse than it first looks, and worth spelling out because one PATCH reaches it.

Deviation 4 below rounds anything under the minimum *down to off* under closed loop. A 3 ml/s
restriction permits 28 % at 0 bar, which is under the default floor of 50, so the applied duty is
zero. **The pump being off is why the pressure cannot rise, and the pressure not rising is why the
cap stays at 28 %.** It is a latch, not a wobble:

```
tick 0: p=0.00 bar  law=28%  applied=0%
tick 1: p=0.00 bar  law=28%  applied=0%      ... indefinitely
```

So the failure is not "bang-bang" — bang-bang would at least pump. With `extract_flow_mls` set and
`pump_min_pct` at 50 the pump never starts at all, and the shot aborts with `no_progress` after
`SHOT_PROGRESS_MS` (15 s). With `preinfusion_flow_mls` set it is quieter and worse: the no-progress
guard is suspended for that phase, so the whole preinfusion runs silently with a dead pump.

**Lower `pump_min_pct` before enabling either knob**, and see the note under deviation 4 about
whether that 50 % floor is real under PSM at all — if it is not, this whole interaction goes away.

### The flow model

A vibratory pump delivers less per stroke the harder it pushes, reaching roughly nothing
around 12–15 bar. Gaggiuino's empirical ULKA curve captures that, and it is what converts
"the flow I want" into "the stroke rate I need" — and why the same pump percentage means
different things at 2 bar and at 9 bar.

**There is no flowmeter.** Flow is *modelled* from the conducted-cycle counter the dimmer ISR
already keeps: one conducted mains cycle is one stroke, so strokes per second times
millilitres per stroke gives millilitres per second.

### Four deviations, all forced by this machine

1. **60 Hz, not 50.** `max_clicks_per_second` is 60 and `fpc_multiplier` is 1.0, where
   Gaggiuino's defaults are 50 and 1.2.
2. **`pump_flow_at_zero` is per-pump and lives in config.** Ships as their 0.2225, which is a
   placeholder for *their* ULKA. The model is wrong until this is real, and it **cannot be
   measured the way upstream measures it** — this machine has no free-flow state. See
   [Calibrating the flow model](#calibrating-the-flow-model) below.
3. **The original divides by pressure and is NaN at exactly 0 bar.** It survives on sensor
   noise. The leading term expands algebraically —
   `(k5/p + k6)·(−p²) = −k5·p − k6·p²` — which is identical everywhere `p ≠ 0` and defined at
   zero. `test_pump_pressure.c` computes both forms and compares, so this is checked rather
   than asserted.
4. **`pump_min_pct` fights the low end.** `config_resolve_pump_pct()` raises anything non-zero
   up to 50, which would turn the coast branch into real flow. Under pressure control anything
   below the minimum rounds **down to off** instead.

   > Whether that 50 % floor is real under PSM is worth re-measuring. It describes a
   > *phase-angle* failure mode — a chopped waveform making the plunger buzz. Cycle-skipping
   > delivers fewer **full-energy** strokes rather than weak ones, so the floor may be an
   > artefact, and it directly limits how well this controller can behave near target.

### Calibrating the flow model

`pump_flow_at_zero` is the only per-pump number in the model, and the whole flow trace rides on
it. It ships as Gaggiuino's 0.2225 — a real measurement of a pump that is not this one.

Upstream measures it by free-flowing into a cup over a known stroke count. **That is impossible
here**: the shower spring passes nothing below ~6 bar indicated, so there is no free-flow state
to catch. See
[01-hardware](01-hardware.md#the-shower-carries-a-5-bar-spring--there-is-no-free-flow-state).

What replaces it is measuring a **window** — at whatever pressure this machine can actually
produce.

#### Why any pressure works

Flow-per-click is affine in `flow_per_click_at_zero`, with a slope that does not depend on
pressure:

```
fpc(p) = mult*(F0 - k0)  +  mult*(lead(p) - poly(p))
         \__ carries F0 __/   \__ pressure only __/
```

So over N strokes on ANY pressure trajectory the modelled volume moves by exactly `mult*N` per
unit of F0, and one subtraction inverts it:

```
F0_new = F0_now + (ml_measured - ml_modelled) / (N * mult)
```

Exact, not a linearisation: the entire pressure history cancels into `ml_modelled`, which the
pump task already computes every 50 ms and now accumulates. `pump_fit_flow_at_zero()` is that
line, and `test_pump_pressure.c` proves it round-trips over a varying trajectory — including at
50 Hz, where a fit that dropped `fpc_multiplier` would be wrong by 20 % and otherwise silent.

The one thing that breaks the affinity is the flow-per-click floor past ~12-15 bar: a clamped
stroke does not respond to F0 at all. Real windows sit under 10 bar.

#### The procedure

**The machine never runs the pump for a calibration.** It only measures a window the operator
opens and closes — `POST /api/pump/cal/start` and `/api/pump/cal/stop`, or the *Flow
calibration* card in Settings. That is why a window may be opened during a live shot, and why
none of this adds an actuator path to reason about.

**The 7 bar run. This is the one to save.**

1. No portafilter. Jug on the drip-tray scale, under the group. Tare.
2. Pump on with `POST /api/pump`. The spring cracks and water flows, at ~7 bar indicated.
3. Open the window once the flow is steady. Twenty seconds is plenty.
4. Close it **before** stopping the pump, so the water in flight cancels across both ends of the
   window rather than landing inside it.
5. Save the suggestion.

It fits the model where the machine works. The controller and the graph spend the whole
extraction between 6 and 9 bar, so that is where the curve should be right — even though the
parameter is named after 0 bar. No puck is involved, so there is no retention and no
steady-state assumption: every gram the pump moves reaches the jug.

**The 0 bar cross-check. Worth doing once, and not for saving.** Steam valve open, wand into the
jug, **cold boiler**, same window procedure. Then compare.

Two fits at opposite ends are the only evidence available about whether Gaggiuino's `k_ineff`
describes the *shape* of this pump's curve — a single scalar can only raise or lower it. If they
disagree materially the shape is wrong here, and no value of `pump_flow_at_zero` makes both ends
right. Record the disagreement; do not average it away.

**Why cold for the wand run and not for the group run.** Mass is conserved: the pump displaces
COLD millilitres and whatever leaves the machine weighs the same however hot it got, so the
scale's grams convert at the cold density (0.998 g/ml) either way. Temperature only matters when
mass ESCAPES — a boiler over 100 °C flashes to steam out of an open wand, and steam does not
land in the jug.

**A mid-shot window** needs nothing new and works, but it is a check rather than the procedure:
the puck absorbs roughly twice its dose before it passes anything, so only a window well into
extraction has mass in equal to mass out.

#### If the fit lands outside the clamp

`PHILCOINO_FLOW_AT_ZERO_MIN/MAX` are 0.210 and 0.310 — bounds shaped around Gaggiuino's pump,
not this one, so landing outside them is plausible rather than hypothetical. The config store
clamps rather than rejects, so the card reports what was actually stored against what was
suggested. **Do not widen the clamp to make a number fit.** Either the measurement is wrong, or
this pump genuinely sits outside their range and the bound moves in a commit that quotes the
measured figure.

### Why a separate task

Gaggiuino samples pressure at **100 Hz** and refreshes stroke rate at 20 Hz. `ctrl_task` runs
at 250 ms, set by the MAX6675's conversion time, and cannot host this — a 4 Hz sample of a
signal carrying 60 Hz stroke ripple would alias badly.

So `pump_task` is **the exact analogue of `heater_task`**: same core, same priority, same
10 ms tick, same publish-and-deadman contract. `ctrl_task` still decides everything — mode,
shot phase, faults — and publishes a command; the pump task only carries it out. It is the
**sole caller of `phal_pump_set_pct()`**, because two writers would race and both would feed
the dimmer's deadman, defeating it.

The two deadmen stack and neither covers the other: the dimmer driver's catches `pump_task`
dying, `pump_task`'s catches `ctrl_task` dying.

### Losing the sensor is a state, not a fault

No reading means no closed loop: the pump falls straight back to the phase's open-loop
percentage and the shot carries on. Telemetry reports `pressure_bar: null`, no banner, no
interlock. The machine spent every milestone before M8 in exactly that condition.

What counts as "no reading" needed care, because the reading legitimately dips **below** its
own zero. Filling an empty line, each pump stroke swings the transducer by hundreds of mV, and
the troughs reached 148 mV against a 229 mV rest: under the old 150 mV plausibility floor. Each
trough dropped the loop to open loop for one 10 ms tick, which is harmless. But a recipe shot
latched each one as `sensor_lost`, which ended every recipe 250 ms in. The floor is now 50 mV,
well under the ripple and still above the ~0 mV of a disconnected sensor. A recipe ends only on
`PRESSURE_LOST_TICKS` (5 = 50 ms) of consecutive implausible samples: an unplugged sensor stays
bad, while a trough lasts one sample. Both live in `pressure_decode.h`. Upstream has no
plausibility check at all, so this is ours.

### Over-pressure: taper first, latch second

| Layer | Where | Behaviour |
| --- | --- | --- |
| Taper | `pump_task`, 100 Hz | Duty eased linearly to zero over the 2 bar below the ceiling. Reuses `pid_headroom_limit()` — already the pure, host-tested version of this ramp. Applies to **manual pumping too**; a blind basket over-pressurises just as easily open-loop. |
| Fault | `safety.c` → `machine.c` | Over the ceiling **continuously for 1.5 s** → `overpressure`, latched like any other. |

The dwell is not laziness. Wetting a dry puck spikes genuinely as the basket seals, and
aborting good shots is how interlocks get switched off by their owners. Throughout that window
the taper is already easing power off — reaching the fault means the taper is losing, which is
exactly when latching is right.

`SAFETY_MAX_PRESSURE_BAR` is **12**, under the transducer's 13.79 bar saturation so an
over-pressure is still *visible* when it trips. It is **provisional** until the machine's OPV
setting is measured: if the ceiling sits above the OPV it can never be reached and the
interlock is decorative.


---

## Shot control

### The profile

Three phases, in order, off one clock. `shot_update()` picks between them on `elapsed`; there is
no phase object and no allocation.

| Phase | Length | Pressure target | Open-loop pump |
| --- | --- | --- | --- |
| `preinfusion` | `preinfusion_s` | `preinfusion_bar` | `preinfusion_pct` |
| `soak` | `soak_s` | `soak_bar` | **0 — off** |
| `extracting` | until the cup is full | `extract_bar` | `extract_pct` |

**Why the soak exists.** Preinfusion wets the top of the puck and stops there. Without a pause
the target steps straight to `extract_bar` and the water is pushed through before it has spread
— the puck is unevenly wetted at the moment full pressure arrives, which is what channels. The
soak is the pause. Gaggiuino inserts the same phase with `addSoakPhase()`; see the Upstream
section in `CLAUDE.md`.

**Note what preinfusion already did and still does.** With `preinfusion_bar` set, the pump goes
quiet on its own once the target is reached — `pump_pct_for_pressure()` returns 0 at or over
target when pressure is not falling, the puck bleeds a little, and it nudges again. That is a
pressure *hold*, and it is correct. It was never the missing piece; the missing piece was what
came after it.

**Both durations are their own off switch**, matching the `preinfusion_bar` / `extract_bar`
sentinel: `soak_s` of 0 removes the soak and restores the two-phase shot exactly, and
`preinfusion_s` of 0 falls through to extraction on the first tick. Turning preinfusion off
takes the soak with it — a dwell with nothing to dwell after is just a delayed start against a
dry puck, and "off" that leaves the pump silent for four seconds looks like a broken machine.

**The soak's open-loop command is a literal 0, not a percentage.** That value is what runs when
the transducer is not reporting, so with no sensor the pump stays off. Falling back to pumping
blind through a dwell the operator asked to be quiet is the wrong way to degrade.

**The no-progress guard is suspended for both non-extracting phases.** This is load-bearing, not
tidiness: `soak_s` clamps at 30 s against a 15 s `SHOT_PROGRESS_MS`, and the cup gains nothing at
all while the pump is off — so without the exemption a long soak aborts its own shot with
`no_progress` before a drop ever reaches the puck. There is a host test named after exactly that.

**The target ramps into a phase — and it did not always.** This used to read *"no ramp between
the soak and extraction"*, on the argument that the control law's proportional term already ramps
rather than stepping, so a ramp phase would be a second, slower ramp bolted onto one that works.
It left an explicit revisit condition: *if a real shot shows the step channelling*.

A real shot did, and the argument was wrong in a specific way worth keeping. **The proportional
term is a ramp only while the error is small.** `pump_pct_for_pressure()` has a branch for
`diff > 2.0` that returns `0.25 + 0.2 * diff` — saturating at 3.75 bar of error — and a shot
opening at atmosphere against a 6.5 bar target starts 6.2 bar out. Every tick of the opening takes
that branch. In `shot-2026-09-11-0842` the pressure went 0.80 → 6.46 bar inside one 250 ms sample.

So the ramp is on the TARGET, which keeps the error in the tracking branch where the feed-forward
term does the work. See `machine/pressure_ramp.{c,h}` — Gaggiuino's `mapRange()` and
`TransitionCurve`, ported, with their easing exponent. `preinfusion_ramp_s` and `extract_ramp_s`
default to 0, which is the old step behaviour exactly.

Two things about it are ours rather than upstream's:

**Each ramp starts from the live group pressure**, not from zero — upstream's
`Transition.start < 0` sentinel, resolved from `stateAtStart.pressure`. This is what keeps the
soak→extraction ramp continuous: by then the group has decayed to somewhere near the preinfusion
pressure, and ramping from 0 would command a drop before the climb. The anchor is captured on the
tick the phase is first seen and held in a `ctrl_task` local, for the same reason `shot.c` latches
`extract_started_ms` — config can be PATCHed mid-shot, and a ramp whose origin moves under it is a
setpoint that jumps.

**The default curve is LINEAR, where Gaggiuino uses EASE_OUT.** Theirs ramps into *extraction*,
from an already-pressurised soak, across about 3 bar. The ramp that matters here is into
*preinfusion*, from atmosphere, across more than 6 — and over that distance EASE_OUT front-loads
the climb, which is the precise part of the shot this exists to calm down. Over a 5 s ramp of that
span, EASE_OUT has the setpoint 2 bar out by t=1.0 s where LINEAR takes until 1.6 s and EASE_IN
2.6 s. `test_pressure_ramp.c` pins the ordering so a retuned easing exponent cannot invert it
silently.

**Only upward boundaries ramp.** The soak is a dwell, and ramping into a target of 0 is a slow
spin-down of a pump that should simply stop. A ramp that would start *above* its target begins at
the target instead — walking a setpoint slowly downward is not what a soft start means.

### Timing

The three clocks — total, pre-extraction, extraction — are kept in `shot_state_t` and published
in telemetry. `preinfusion_ms` covers the soak too: the two are one operation from the
operator's side, and the phase name already says which half is running.

Extraction's start is **latched** on the tick the phase first changes, not recomputed from
config, because config can be PATCHed mid-shot and editing `soak_s` while the pump runs would
otherwise move a boundary already gone past. `preinfusion_ms` is then derived by subtraction, so
the two halves sum to the total exactly.

All three **freeze at the ending** and keep being published until the next shot starts, the same
way `net_g` does. A shot timer that blanks the moment the pump stops erases the number at the one
instant anybody wants to read it.

### Stopping: by weight

Brew-by-time was **dropped deliberately** — a shot is defined by how much is in the cup, not how
long the pump ran. `shot_target_s` survives in config only because `config_store` identifies
fields by byte offset and removing one would silently wipe the scale calibration. Time survives
as a safety abort, `SHOT_MAX_MS`, and nothing else.

Tare on start, then stop when `weight_g >= target − stop_lead_g`.

**The lead term matters.** Water is still in flight between the pump stopping and the last drop
landing — in the group, in the portafilter, dripping from the spout. Without compensation every
shot overshoots by a consistent amount. `stop_lead_g` is that amount, measured empirically:
pull a few shots and note the grams that accumulate between pump-off and the scale settling.

A fixed learned constant is the right complexity here. More sophisticated schemes model puck
resistance from live pressure and flow to infer when liquid actually starts reaching the cup —
that needs pressure and flow sensors this machine does not have.

### Filtering versus latency

The scale runs at **10 SPS** (RATE grounded on this breakout, measured not assumed).
Heavier smoothing means less jitter but more lag, and lag directly
costs you accuracy on the stop decision — the filter delay adds straight onto `stop_lead_g`.

At 10 SPS every averaged sample is 100 ms of lag — 0.2 g at 2 g/s — so filtering is expensive
here in a way it would not be at 80 SPS. **Median-of-3 only**, which kills single-sample spikes
for one sample of delay. Measured noise band is 0.22 g, and the load cell is mechanically
isolated from the machine, so pump vibration does not couple in.

Flow rate is the part that needs more care: differentiating a 0.22 g noise band produces
±0.3 g/s of phantom flow on a stationary scale. Weight is clean enough to use directly; flow
will need its own smoothing at M5.

---

## Temperature curves — the last piece

Deferred to M7. The interface already carries `shot_elapsed_ms`, which is everything a
profile-following controller needs, so this requires no interface change — only a new
implementation and a new constructor.

A brew temperature curve is usually **declining**: hotter at the start to get the puck going,
cooler later to avoid pulling bitter compounds as extraction proceeds. Something like 96 °C at
the start easing to 92 °C by the end of the shot.

Three ways to parameterise it:

| Option | Shape | Parameters |
| --- | --- | --- |
| **Piecewise-linear breakpoints** | `[(0 s, 96 °C), (8 s, 94 °C), (30 s, 92 °C)]`, interpolated | A small list |
| **Exponential decay** | `T(t) = T_final + (T_start − T_final)·e^(−t/τ)` | Three numbers |
| **Spline** | Smooth curve through control points | A list, plus complexity |

**Recommendation: piecewise-linear.** It expresses every profile people actually pull,
serialises to a tiny array in NVS, and the UI is a list of points. Exponential decay is
more compact but cannot express a mid-shot bump. A spline is smoother than the boiler's own
response, so the extra fidelity is not observable.

The same parameterisation works for **pump power profiling** — preinfusion, soak, ramp,
declining extraction is just another piecewise-linear curve. One shape serves both, so build it
once.

Design the provider interface as nothing more than:

```c
float profile_setpoint_at(const profile_t *p, uint32_t elapsed_ms);
```

so a spline implementation can replace a linear one without any consumer noticing.

### Open question for M7

Whether the curve should be indexed by **time** or by **weight**. Time is simpler and is what
the interface currently offers. Weight-indexed profiles arguably track extraction progress
better, since a fast-flowing puck and a slow one reach the same point at different times.
Decide with real shots, not in advance.

## Browser recipe profiles

[10-recipes](10-recipes.md) adds an optional bounded step executor alongside the legacy fixed
profile. `recipe.c` follows Gaggiuino's PhaseProfiler; `pump_pct_for_flow()` ports its
`setPumpFlow()` handover to pressure control above half the pressure restriction. Flow remains
modelled from pump strokes. Execution, phase transitions and all stop decisions remain on the
control core; flow actuation runs in the existing 100 Hz task. See that document for deliberate
differences, progress-window handling, temporary temperature and hardware verification limits.
