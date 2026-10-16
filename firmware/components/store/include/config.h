/* Philcoino settings.
 *
 * This header and config.c are PURE C with no ESP-IDF dependency, so the
 * clamping rules can be unit-tested natively in host-tests/. NVS persistence
 * lives separately in config_store.{c,h}.
 *
 * Field names and semantics are defined by docs/03-api.md. That document is
 * the contract — if this and the doc disagree, the doc wins.
 */

#ifndef PHILCOINO_CONFIG_H
#define PHILCOINO_CONFIG_H

#include <stdbool.h>
#include <stdint.h>

/* Hard limits. These are enforced by config_clamp() and are not user-settable.
 * The pump cap is additionally enforced in the dimmer driver, so no API path
 * can exceed it even if this layer were bypassed. */
#define PHILCOINO_PUMP_CAP_MAX_PCT   90

#define PHILCOINO_BREW_SETPOINT_MIN  20.0f
/* Equal to SAFETY_BREW_MAX_BREW_C, deliberately: no headroom is reserved here.
 * The clamp is a range for the operator, not an interlock — safety.c is. A
 * setpoint at the top of this range WILL overshoot into overtemp_brew on a
 * large step (measured +1.5 C on 93 -> 96), so the top of the range is usable
 * only from an already-warm boiler. See docs/05-control.md. */
#define PHILCOINO_BREW_SETPOINT_MAX  100.0f
#define PHILCOINO_STEAM_SETPOINT_MIN 100.0f
#define PHILCOINO_STEAM_SETPOINT_MAX 137.0f   /* 3 C under the 140 C steam cutoff */
#define PHILCOINO_OFFSET_ABS_MAX     20.0f

/* Pressure calibration bounds. Wide enough for any sane divider ratio — a 4:1
 * build lands near 72 mV/bar and no divider at all near 290 — but not so wide
 * that a corrupt blob can produce absurd pressures. The span can never be zero
 * or negative: that would invert or explode the conversion. */
#define PHILCOINO_PRESSURE_OFFSET_MIN_MV    -200.0f
#define PHILCOINO_PRESSURE_OFFSET_MAX_MV    1500.0f
#define PHILCOINO_PRESSURE_SCALE_MIN_MV_BAR   30.0f
#define PHILCOINO_PRESSURE_SCALE_MAX_MV_BAR  500.0f
#define PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR   2.0f

/* No target may be set above this. It sits under the overpressure taper, which
 * begins at SAFETY_MAX_PRESSURE_BAR minus its band — asking for a target
 * inside the taper would mean fighting the safety limiter for the whole shot.
 * See safety.h. */
#define PHILCOINO_TARGET_BAR_MAX     10.0f

/* Gaggiuino's accepted range for flow-per-click. Outside it the flow model
 * stops resembling a ULKA at all. */
#define PHILCOINO_FLOW_AT_ZERO_MIN   0.210f
#define PHILCOINO_FLOW_AT_ZERO_MAX   0.310f

/* Ceiling on a phase's flow restriction. Deliberately ABOVE anything this pump
 * can deliver — at 60 Hz and 0 bar the ULKA tops out near 11 ml/s, so 15 is
 * unreachable and a restriction set there cannot silently bind. The point of
 * the bound is to reject nonsense from a PATCH, not to shape the shot. */
#define PHILCOINO_FLOW_RESTRICT_MAX_MLS  15.0f

/* Ceiling on a pressure ramp. Longer than any sane ramp and shorter than the
 * phases it lives inside — preinfusion_s clamps at 60 s, and a ramp that
 * outlasts its own phase would simply never reach the target. */
#define PHILCOINO_RAMP_S_MAX         15.0f

/* The ramp curve, as a number rather than the enum.
 *
 * pressure_curve_t lives in machine/pressure_ramp.h, and store must not
 * include it: the dependency runs the other way (machine REQUIRES store) and
 * host-tests builds config.c with only store/include on the path. So the two
 * constants below duplicate it — and machine.c carries a _Static_assert that
 * they still agree, which is a compile error rather than a comment nobody
 * reads. Change one, the build tells you about the other. */
#define PHILCOINO_RAMP_CURVE_MAX      4   /* RAMP_INSTANT */
/* DEVIATION from Gaggiuino, which ramps with EASE_OUT. Theirs ramps into
 * EXTRACTION, from an already-pressurised soak, across about 3 bar. The ramp
 * that matters here is the one into PREINFUSION, from atmosphere, across more
 * than 6 — and over that distance EASE_OUT front-loads the climb, which is the
 * precise part of the shot this exists to calm down. LINEAR spends the span at
 * a constant setpoint slew instead. test_pressure_ramp.c pins the ordering. */
#define PHILCOINO_RAMP_CURVE_DEFAULT  3   /* RAMP_LINEAR */

/* Steam water fill (DreamSteam). Bounds, not defaults — see config.c.
 *
 * The dose length is bounded at both ends: too short and the pump never
 * completes a stroke at a low percentage, too long and one dose dumps more
 * cold water than the element can put back. The session budget is bounded
 * because there is no water-level sensor on this machine and nothing else
 * stops the pump emptying the tank into a boiler that is boiling it away. */
#define PHILCOINO_STEAM_FILL_DOSE_MIN_S   0.2f
#define PHILCOINO_STEAM_FILL_DOSE_MAX_S   5.0f
#define PHILCOINO_STEAM_FILL_MAX_S        180.0f

/* Cooldown lead. Past ~30 s the prediction would be extrapolating a cooling
 * rate further than the flush itself usually lasts. */
#define PHILCOINO_COOLDOWN_LEAD_MAX_S      30.0f

typedef struct {
    float   brew_setpoint_c;
    float   steam_setpoint_c;
    float   brew_offset_c;      /* subtracted from the raw bottom sensor  */
    float   steam_offset_c;     /* subtracted from the raw top sensor     */
    uint8_t pump_cap_pct;       /* hard ceiling, never above 90           */
    uint8_t pump_min_pct;       /* below this the ULKA buzzes, no flow    */
    uint8_t preinfusion_pct;
    float   preinfusion_s;
    uint8_t extract_pct;
    float   shot_target_g;
    /* Retained but no longer used to stop a shot — stopping is by weight only.
     * Kept because config_store falls back to defaults when the stored blob
     * changes size, and dropping a field here would silently wipe someone's
     * scale calibration on the next boot. */
    float   shot_target_s;
    float   scale_factor;       /* HX711 counts per gram                  */
    int32_t scale_offset;       /* tare, in raw counts                    */
    float   stop_lead_g;        /* stop early to allow for drip           */

    /* PID gains, continuous-time units — see temp_pid.h. In config rather than
     * compiled in, so tuning does not need a reflash per iteration. */
    float   pid_kp;             /* duty per °C          */
    float   pid_ki;             /* duty per (°C·s)      */
    float   pid_kd;             /* duty per (°C/s)      */
    float   pid_kff;            /* duty per unit pump   */

    /* ---- APPEND NEW FIELDS BELOW THIS LINE, NEVER ABOVE IT ----------------
     *
     * config_store persists this struct as raw bytes in one NVS blob, so a
     * field's BYTE OFFSET is its only identity. Appending is safe: the loader
     * pre-fills defaults and reads the shorter stored blob over the top, so
     * older machines keep their calibration and gain the new defaults.
     *
     * Reordering, removing or retyping an existing field is NOT safe. It shifts
     * every offset after it and turns stored data into plausible garbage —
     * silently, with no error. That is why shot_target_s above is still here.
     *
     * COROLLARY, and it has already caught us once: CHANGING a default only
     * reaches machines that have never stored that field. The pre-fill happens
     * before the stored blob is read over the top, so a board that already
     * persisted the old value keeps it — exactly the shape of the
     * sdkconfig.defaults gotcha in CLAUDE.md. Shipping a new default means
     * PATCHing the running machines too. */

    /* Steam-mode PID gains, separate from the brew set above.
     *
     * MEASURED: the top probe moves at 1.75 C/s at full duty against the bottom
     * probe's 0.63, and responds ~8-9 s late. The brew gains — deliberately
     * detuned for the SLOW probe — make the loop fight its own past decisions
     * on the fast one: at a 130 C setpoint it swung 129 -> 114 -> 136.25 with a
     * ~39 s period, about 4x the delay. See docs/05-control.md. */
    float   pid_steam_kp;
    float   pid_steam_ki;
    float   pid_steam_kd;

    /* Pressure transducer calibration (M8).
     *
     * Same shape and same reasoning as scale_offset / scale_factor: the
     * sensor's real zero and the divider's real ratio are per-machine, so they
     * are trimmed over the API rather than compiled in. Nominal defaults are
     * for a 0.5-4.5 V / 200 psi sensor behind an exact 2:1 divider — see
     * pressure_decode.h and docs/01-hardware.md.
     *
     * Unlike the two thermocouple offsets, these DO ship with usable defaults.
     * A wrong-by-a-few-percent pressure reading is still informative, whereas
     * a wrong temperature offset silently moves the brew target. */
    float   pressure_offset_mv;      /* mV at the pin at 0 bar   */
    float   pressure_scale_mv_bar;   /* mV at the pin per bar    */

    /* Pressure targets for the two shot phases.
     *
     * ZERO MEANS OFF — that phase falls back to its open-loop percentage
     * (preinfusion_pct / extract_pct). Sentinel rather than a bool field,
     * following the preinfusion on/off switch: preinfusion_s == 0 already
     * means "no preinfusion", and the app pairs the sentinel with a Toggle
     * that remembers the last non-zero value.
     *
     * Pressure control also falls back automatically whenever the transducer
     * is not reporting, whatever these say. */
    float   preinfusion_bar;
    float   extract_bar;

    /* Millilitres the pump delivers per stroke at zero pressure. PER-PUMP, and
     * the one number the flow model cannot work without.
     *
     * Gaggiuino's ULKA measures 0.2225 and their accepted range is
     * 0.210-0.310. Ours is a 48 W 110 V unit and has NOT been measured — the
     * default is theirs, which makes it a placeholder rather than a
     * calibration. Measure it by running the pump free-flow into a cup for a
     * known number of strokes. */
    float   pump_flow_at_zero;

    /* The soak: a dwell between preinfusion and extraction, with the pump off.
     *
     * Preinfusion wets the top of the puck and stops there; without a pause the
     * pressure target steps straight to extract_bar and the water is pushed
     * through before it has spread. The soak is the pause — the same phase
     * Gaggiuino inserts with addSoakPhase(), see CLAUDE.md.
     *
     * soak_s == 0 removes the phase entirely and restores the old two-phase
     * shot exactly, so it is the off switch, matching preinfusion_s.
     *
     * soak_bar == 0 — the default — means the pump is OFF for the duration.
     * Above 0 it is a pressure to hold instead, which keeps the puck loaded
     * while it wets. Same zero sentinel as preinfusion_bar and extract_bar, and
     * like them it falls back to open loop (here: off) whenever the transducer
     * is not reporting. */
    float   soak_s;
    float   soak_bar;

    /* Static correction after the electrical zero/scale conversion and its
     * filter. This machine's transducer reads 6 bar where the group gauge
     * reads 5, so the default is -1.0. It is a pressure-domain correction,
     * deliberately separate from pressure_offset_mv, which is the sensor's
     * electrical zero at atmosphere. */
    float   pressure_offset_bar;

    /* Steam water fill — Gaggiuino's DreamSteam, ported. While steaming, a
     * boiler this small runs its water level down; injecting a trickle keeps
     * the element submerged and keeps mass in there to boil. See
     * machine/steam_fill.h for the mechanism and the four deviations, and
     * docs/05-control.md for why it cannot simply be copied.
     *
     * OFF BY DEFAULT. steam_fill_pct == 0 is the off sentinel, same idiom as
     * preinfusion_bar / soak_bar above — no bool in this struct, and the app
     * pairs the sentinel with a Toggle that remembers the last non-zero value.
     *
     * NOTE steam_fill_pct deliberately BYPASSES config_resolve_pump_pct(): the
     * whole point is a percentage below pump_min_pct. Under PSM that is fewer
     * FULL-energy strokes, not weak ones, so 3 % is a real ~0.4 ml/s trickle
     * rather than a buzz. It is clamped against pump_cap_pct only. */
    uint8_t steam_fill_pct;      /* 0 = off. Upstream's raw value is 3.      */
    float   steam_fill_on_bar;   /* inject below this SETTLED pressure       */
    float   steam_fill_dose_s;   /* pump-on time per dose                    */
    float   steam_fill_max_s;    /* cumulative dose budget per steam session */

    /* ---- soft start (M8 follow-up). Appended, and it matters: these went in
     * above pump_flow_at_zero first, which shifted eight stored fields by
     * 24 bytes. Nothing failed — config_clamp() forced the shifted bytes into
     * legal ranges, so the machine would have booted with a plausible, wrong
     * calibration. The static assert in config.c now catches that. ---------- */

    /* Flow restriction per phase — Gaggiuino's preinfusionPressureFlowTarget
     * and tpProfilingFlowRestriction, both 3.0 in their default profile 0.
     *
     * ZERO MEANS UNRESTRICTED, the same sentinel idiom as the targets above.
     *
     * This is the knob that stops the pump slamming. Without it the control
     * law's "far below target" branch returns 0.25 + 0.2*diff, which saturates
     * at 3.75 bar of error — so a shot starting at atmosphere against a 6.5 bar
     * target opens at FULL duty into a line that cannot flow yet.
     *
     * NOTE WHAT IT ACTUALLY LIMITS. The flow it caps is MODELLED from the
     * stroke count, and the model knows nothing about this machine's 5-bar
     * shower spring. Below that spring nothing reaches the puck, so the number
     * being restricted is displaced volume and the restriction is a STROKE-RATE
     * limit. Above the spring it is a real flow limit. Both are wanted — the
     * first is precisely what makes the onset gentle — but do not read this
     * field as millilitres into the cup during preinfusion.
     *
     * It is self-shaping, which is why one number covers the whole climb:
     * flow-per-click falls with pressure, so a 3 ml/s restriction permits
     * ~28 % duty at 0 bar and ~70 % at 6 bar. */
    float   preinfusion_flow_mls;
    float   soak_flow_mls;
    float   extract_flow_mls;

    /* Pressure ramps at the two phase boundaries, in seconds. 0 = step
     * straight to the target, which is what the machine did before this
     * existed and remains the default.
     *
     * docs/05-control.md used to argue a ramp was redundant because the
     * control law's proportional term already ramps. A real shot disproved it:
     * with the target stepping from 0 to 6.5 bar the loop sees 6.2 bar of
     * error, takes the saturating branch, and the "ramp" is a quarter of a
     * second long. Ramping the TARGET keeps the error inside the tracking
     * branch instead, where the feed-forward term does the work.
     *
     * One curve for both boundaries, not two. Upstream uses the same shape at
     * each and a second knob would only be another thing to get wrong. */
    float   preinfusion_ramp_s;
    float   extract_ramp_s;
    uint8_t ramp_curve;            /* pressure_curve_t; see pressure_ramp.h */

    /* How far ahead the cooldown predicts the brew probe, in seconds: the
     * flush stops once probe + rate * lead reaches the brew setpoint, so the
     * probe coasts the rest of the way. See machine/cooldown.h. 0 = stop
     * exactly when the probe reads setpoint. Appended, per the banner above. */
    float   cooldown_lead_s;
} philcoino_config_t;

/* Factory defaults.
 *
 * Note which fields are deliberately NOT the example values in docs/03-api.md:
 * the two offsets, scale_factor and stop_lead_g are per-machine calibration
 * results, so they default to "uncalibrated" rather than to someone else's
 * measurements. The doc's example response shows a calibrated machine. */
void config_set_defaults(philcoino_config_t *cfg);

/* Force every field into its legal range. Idempotent. Always called after
 * loading from NVS and after applying any PATCH, so a corrupt or hand-edited
 * blob cannot put the machine into an unsafe state. */
void config_clamp(philcoino_config_t *cfg);

/* Resolve a requested pump percentage against the configured window.
 *
 *   0                    -> 0      (off is off)
 *   0 < pct < min        -> min    (below min the pump buzzes without pumping,
 *                                   so honour the intent rather than the number)
 *   min <= pct <= cap    -> pct
 *   pct > cap            -> cap
 */
uint8_t config_resolve_pump_pct(const philcoino_config_t *cfg, int pct);

#endif /* PHILCOINO_CONFIG_H */
