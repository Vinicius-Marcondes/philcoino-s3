/* Pure settings logic — defaults, clamping, pump resolution.
 * No ESP-IDF here; host-tests/ compiles this file directly. */

#include "config.h"

#include <math.h>
#include <stddef.h>

/* The NVS layout, pinned.
 *
 * config_store persists this struct as raw bytes and identifies a field ONLY by
 * its byte offset, so appending is safe and inserting is not — an insertion
 * shifts every field after it and the loader reads the old blob straight over
 * the top. config_clamp() then forces the shifted bytes into legal ranges, so
 * there is no crash and no error: the machine boots with someone else's
 * calibration in pump_flow_at_zero and pressure_offset_bar.
 *
 * This pins the offset of the last field that existed before the soft-start
 * fields were appended. Insert anything above it and the build stops. The
 * number is not meaningful on its own — if a legitimate append ever moves it,
 * something has been inserted rather than appended.
 *
 * sizeof() is deliberately NOT asserted: growing the struct is the supported
 * migration, and pinning the total would fail on every honest append. */
_Static_assert(offsetof(philcoino_config_t, steam_fill_max_s) == 120,
               "philcoino_config_t layout changed above steam_fill_max_s — a "
               "field was INSERTED rather than appended. See the banner in "
               "config.h: stored calibration will be silently misread.");

static float clampf(float v, float lo, float hi)
{
    if (isnan(v)) {
        return lo;
    }
    return v < lo ? lo : (v > hi ? hi : v);
}

static uint8_t clampu8(int v, int lo, int hi)
{
    return (uint8_t)(v < lo ? lo : (v > hi ? hi : v));
}

void config_set_defaults(philcoino_config_t *cfg)
{
    cfg->brew_setpoint_c  = 93.0f;
    /* 130, not the 135 originally planned. In steam mode the PID controls ON the
     * steam probe, so its own overshoot counts against its own cutoff — and
     * SAFETY_MAX_STEAM_C is 140. A tuned cold start overshoots ~5 C, which at
     * 135 lands exactly on the limit and faults every steam cycle. That is the
     * same shape as the M2 bug where brew could not reach setpoint because a
     * ceiling sat too close. 130 buys 10 C instead of 5. */
    cfg->steam_setpoint_c = 130.0f;

    /* Uncalibrated. Both sensors read boiler metal rather than water, so these
     * need measuring against a thermometer in the basket — see docs/05-control.md.
     * Shipping someone else's offsets would be worse than shipping none. */
    cfg->brew_offset_c  = 0.0f;
    cfg->steam_offset_c = 0.0f;

    cfg->pump_cap_pct = PHILCOINO_PUMP_CAP_MAX_PCT;
    cfg->pump_min_pct = 50;   /* measured: the ULKA does not move water below this */

    cfg->preinfusion_pct = 55;
    cfg->preinfusion_s   = 6.0f;
    cfg->extract_pct     = 80;

    cfg->shot_target_g = 36.0f;
    cfg->shot_target_s = 30.0f;

    cfg->scale_factor = 1.0f;   /* uncalibrated; 1.0 rather than 0 so nothing divides by zero */
    cfg->scale_offset = 0;

    /* Unlike the offsets and scale_factor above, this is not per-machine
     * calibration — it is plumbing draining after the pump quits. Defaulting to
     * 0 would mean every machine pours long until someone tuned it.
     *
     * TWO REGIMES, and the difference is large:
     *   free flow, no puck   4.04 g   (measured: cut at 80.61, settled at 84.65)
     *   WITH A PUCK          ~2 g     (operator measurement, to be reconfirmed)
     *
     * The default is the puck figure, because that is how the machine actually
     * runs. A puck holds water back rather than letting the group free-drain,
     * so it drips roughly half as much — which also means the free-flow number
     * would have made every real shot finish ~2 g light.
     *
     * It also scales with flow rate: 4 g came from 4.64 g/s, and a 2 g/s
     * extraction drips less again. One constant is the right MVP answer and
     * still an approximation. */
    cfg->stop_lead_g  = 2.0f;

    /* Seeded from the MEASURED plant (M2): 18 s dead time, 0.63 C/s per unit
     * duty. Ziegler-Nichols would give Kp ~0.106 and ~25% overshoot; against
     * 7 C of headroom under the cutoff that faults on every warm-up, so these
     * are deliberately detuned to roughly half.
     *
     * Chosen by simulating the measured plant across a grid and then checking
     * the survivors against plants that differ from what we measured — because
     * the real one will. These hold under +50% dead time, +/-25% thermal mass,
     * and sensor quantisation noise. Cold start peaks 94.3 C against a 100 C
     * cutoff and settles exactly on setpoint in about 2.5 minutes.
     *
     *   kp  0.05   -> 20 C of error commands full duty. Briefly tried 0.03
     *                 to tame a cold-start overshoot; the model showed that
     *                 made it WORSE (peak 105 vs 94), because a slower
     *                 approach gives the integral longer to accumulate. The
     *                 overshoot had a different cause — see anti-windup in
     *                 temp_pid.c.
     *   ki  0.0004 -> deliberately small; 0.001 pushed the simulated peak past
     *                 the cutoff (100.6 C, a fault every warm-up). Raised from
     *                 0.0002 after the first real run settled 1.2 C high and
     *                 unwound only over several minutes.
     *   kd  0.40   -> backs power off early enough to absorb the ~7 C of
     *                 stored-energy overshoot. Safe only because the derivative
     *                 is filtered — see PID_DERIV_TAU_S in temp_pid.c.
     *   kff 0.60   -> at full pump, ~60% duty of anticipated cold-water load
     *
     * Faster gains exist (kp 0.10 / kd 1.0 reaches setpoint 25 s sooner) but
     * degrade worse when the dead time is longer than measured, which is the
     * parameter we know least precisely. Slow and boring wins here. */
    cfg->pid_kp  = 0.05f;
    cfg->pid_ki  = 0.0004f;
    cfg->pid_kd  = 0.40f;
    cfg->pid_kff = 0.60f;

    /* STEAM gains. The brew set above is tuned for the bottom probe; steam mode
     * controls on the top one, which moves ~2.8x faster (1.75 vs 0.63 C/s).
     *
     * ONLY kd differs, and it goes UP. All three numbers below are the result
     * of measuring on the machine, after two wrong predictions.
     *
     * The overshoot is STORED-ENERGY COAST, not controller aggression. At a
     * 130 C setpoint with the brew gains the controller cut the heater at
     * 117 C — correctly — and the boiler still coasted to 136.25 C with the
     * element off. The only lever that helps is cutting EARLIER, and that is
     * what derivative action does: it is the term that sees the fast rise and
     * anticipates.
     *
     *   kp 0.05  -> same as brew. Lowering it to 0.03 and then raising it were
     *               both tried; see the note below.
     *   ki 0.0004 -> same as brew. Nothing implicates it.
     *   kd 0.80  -> DOUBLE the brew value. Measured: the heater cut at 108.75 C
     *               instead of 117.25 C, 8.5 C earlier, and the peak fell
     *               136.25 -> 133.75 C. Margin to the 140 C ceiling went
     *               3.75 -> 6.25 C.
     *
     * KNOWN TRADE-OFF: kd acts on rate of change, and the MAX6675 quantises to
     * 0.25 C, so a higher kd amplifies noise during the steady hold. Measured:
     * the hold band widened 2.75 -> 4.75 C peak-to-peak and the mean sat 1.5 C
     * high instead of 0.4 C. The peak now occurs during the HOLD rather than
     * the approach. Worth 2.5 C of ceiling margin, but the next improvement is
     * a longer derivative filter for steam (PID_DERIV_TAU_S is 3 s, chosen for
     * the slow probe) rather than more kd.
     *
     * TWO WRONG TURNS, recorded so they are not repeated:
     *   1. "The controller is over-eager, lower kp and kd." Backwards. Lowering
     *      kd to 0.10 removed the anticipation, the cut moved to 128 C, and the
     *      machine latched overtemp_steam at 140.25 C.
     *   2. "The model says raise kp." Also backwards, and worse: the host plant
     *      model has the steam probe FALL when duty is cut, so it has no coast
     *      at all and ranked the gains the wrong way round. See SIDE-NOTES. */
    cfg->pid_steam_kp = 0.05f;
    cfg->pid_steam_ki = 0.0004f;
    cfg->pid_steam_kd = 0.80f;

    /* Nominal: an exact 2:1 divider and a sensor zero at exactly 0.5 V.
     * Neither is exactly true of a real build, so both get trimmed from the
     * measured resistors and the reading at atmosphere. pressure_mv is in
     * telemetry for precisely that, the same way brew_raw_c is.
     *
     * These two numbers are DUPLICATED from PRESSURE_NOMINAL_* in
     * philcoino_hal/include/pressure_decode.h, which derives them. They are
     * not included from there because store must not depend on philcoino_hal —
     * the dependency runs the other way, and host-tests builds this file with
     * only store/include on the path. Change one, change both. */
    cfg->pressure_offset_mv    = 250.0f;
    cfg->pressure_scale_mv_bar = 145.03f;

    /* Pressure control OFF by default. Both targets ship at 0 so a machine
     * that gains this firmware keeps pulling exactly the shots it pulled
     * before, on preinfusion_pct and extract_pct, until someone deliberately
     * enables it. A control loop that arms itself on first boot is the wrong
     * default for something driving a pump against a sealed vessel. */
    cfg->preinfusion_bar = 0.0f;
    cfg->extract_bar     = 0.0f;

    /* Soft start OFF by default, for the same reason the targets above are:
     * a machine gaining this firmware must pull exactly the shots it pulled
     * before until someone deliberately enables it. Zero restriction and zero
     * ramp reproduce the old step behaviour bit for bit.
     *
     * The values worth starting from are NOT these — they are Gaggiuino's
     * 3.0 ml/s restriction and a 5 s ramp on preinfusion, which
     * docs/05-control.md records along with the shot that motivated them. The
     * curve is LINEAR rather than upstream's EASE_OUT; config.h says why.
     *
     * ONE THING WILL LATCH THE PUMP OFF: pump_min_pct. It defaults to 50, and
     * under closed loop anything below it rounds DOWN to off (machine.c,
     * deviation 4) — but a 3 ml/s restriction permits only 28 % at 0 bar. The
     * pump being off is why the pressure cannot rise, and the pressure not
     * rising is why the cap stays at 28 %. It never starts.
     *
     * Not "bang-bang" — bang-bang would pump. extract_flow_mls then aborts the
     * shot with no_progress after 15 s; preinfusion_flow_mls runs the phase
     * silently with a dead pump, because the guard is suspended there. Lower
     * pump_min_pct before enabling either, and see docs/05-control.md for the
     * open question of whether that floor is real under PSM at all. */
    cfg->preinfusion_flow_mls = 0.0f;
    cfg->soak_flow_mls        = 0.0f;
    cfg->extract_flow_mls     = 0.0f;

    cfg->preinfusion_ramp_s = 0.0f;
    cfg->extract_ramp_s     = 0.0f;
    cfg->ramp_curve         = PHILCOINO_RAMP_CURVE_DEFAULT;

    /* Gaggiuino's ULKA figure, standing in until ours is measured. */
    cfg->pump_flow_at_zero = 0.2225f;

    /* The soak ships ON, at 4 s, for the same reason preinfusion_s ships on at
     * 6: it is a brew parameter, not a control loop, and it cannot do anything
     * a machine is not already doing — the pump is off for the duration.
     *
     * soak_bar stays 0, alongside preinfusion_bar and extract_bar above. Off
     * means the pump idles through the dwell, which is the point of it. */
    cfg->soak_s   = 4.0f;
    cfg->soak_bar = 0.0f;

    /* Measured against the group gauge: the converted transducer reading is
     * one bar high, so 6 reported by the sensor is 5 at the group. This is a
     * signed addition after electrical calibration, not a replacement for the
     * 0-bar millivolt offset above. */
    cfg->pressure_offset_bar = -1.0f;

    /* Steam water fill OFF, for the same reason the pressure targets above are
     * off: a machine gaining this firmware must steam exactly the way it
     * steamed before until someone deliberately enables it. This one runs a
     * pump into a boiler at 130 C with no level sensor anywhere in the system,
     * so it is the last feature that should arm itself on first boot.
     *
     * The thresholds below are only sane STARTING points; steam_fill_on_bar in
     * particular has to be measured on the machine, because it is a statement
     * about saturation pressure at the steam setpoint.
     *
     * Gaggiuino's activeSteamPressure_ is 2.0 bar and CANNOT be copied. That
     * number belongs to their ~155 C steam setpoint, where saturated steam sits
     * near 4.3 bar gauge. Ours is 130 C, where it sits at ~1.7 — BELOW their
     * trigger — so 2.0 here would inject into a sealed, idle, perfectly happy
     * boiler. The default has to sit between "sealed at setpoint" and "tap open
     * and steaming"; commissioning replaces it with the measured pair.
     *
     * 1.5 is the operator's figure and the margin is THIN — 0.2 bar under
     * saturation at a 130 C setpoint. The measured steam hold swings 4.75 C
     * peak-to-peak (see docs/06-roadmap.md), which is about +/-0.06 bar of
     * saturation pressure, so it clears — but only just, and only at 130. Raise
     * the setpoint and this needs lowering, not leaving. If it ever fires on a
     * sealed boiler, this is the number to drop. */
    cfg->steam_fill_pct     = 0;
    cfg->steam_fill_on_bar  = 1.5f;
    cfg->steam_fill_dose_s  = 1.5f;
    /* 60 s of cumulative pump-on is ~24 ml at 3 %, ~48 ml at 6 %, against a
     * ~100 ml boiler. Enough to matter, small enough that a stuck trigger or a
     * dry tank cannot run unattended. */
    cfg->steam_fill_max_s   = 60.0f;
    /* NOT YET MEASURED ON HARDWARE. 10 s is about half the 18 s dead time
     * measured from the heater to the brew probe (docs/05-control.md), and that
     * figure includes the element's own thermal mass, which a flush does not
     * have to cross. Leaning short is deliberate: stopping a little early costs
     * a few more seconds of pumping on the next press, while undershooting
     * costs a reheat. Replace it with the logged post-stop coast. */
    cfg->cooldown_lead_s    = 10.0f;
}

void config_clamp(philcoino_config_t *cfg)
{
    cfg->brew_setpoint_c = clampf(cfg->brew_setpoint_c,
                                  PHILCOINO_BREW_SETPOINT_MIN,
                                  PHILCOINO_BREW_SETPOINT_MAX);
    cfg->steam_setpoint_c = clampf(cfg->steam_setpoint_c,
                                   PHILCOINO_STEAM_SETPOINT_MIN,
                                   PHILCOINO_STEAM_SETPOINT_MAX);

    cfg->brew_offset_c  = clampf(cfg->brew_offset_c,
                                 -PHILCOINO_OFFSET_ABS_MAX, PHILCOINO_OFFSET_ABS_MAX);
    cfg->steam_offset_c = clampf(cfg->steam_offset_c,
                                 -PHILCOINO_OFFSET_ABS_MAX, PHILCOINO_OFFSET_ABS_MAX);

    /* The cap can never be raised past the hard limit, whatever the request. */
    cfg->pump_cap_pct = clampu8(cfg->pump_cap_pct, 0, PHILCOINO_PUMP_CAP_MAX_PCT);
    /* A minimum above the cap would leave no usable range at all. */
    cfg->pump_min_pct = clampu8(cfg->pump_min_pct, 0, cfg->pump_cap_pct);

    /* Profile powers are either off, or inside the usable window. */
    cfg->preinfusion_pct = config_resolve_pump_pct(cfg, cfg->preinfusion_pct);
    cfg->extract_pct     = config_resolve_pump_pct(cfg, cfg->extract_pct);

    cfg->preinfusion_s = clampf(cfg->preinfusion_s, 0.0f, 60.0f);
    /* Half of preinfusion_s's range. The soak is a dwell inside a shot that
     * SHOT_MAX_MS caps at 60 s, and the no-progress guard is suspended for its
     * whole length — so it gets the tighter bound of the two. */
    cfg->soak_s        = clampf(cfg->soak_s, 0.0f, 30.0f);
    cfg->shot_target_g = clampf(cfg->shot_target_g, 1.0f, 200.0f);
    cfg->shot_target_s = clampf(cfg->shot_target_s, 1.0f, 120.0f);

    /* Never zero — weight is derived by dividing by this. Sign is allowed:
     * a load cell wired the other way round gives a legitimate negative factor. */
    if (isnan(cfg->scale_factor) || fabsf(cfg->scale_factor) < 1e-6f) {
        cfg->scale_factor = 1.0f;
    }

    cfg->stop_lead_g = clampf(cfg->stop_lead_g, 0.0f, 20.0f);

    /* Generous bounds — tuning needs room — but not unbounded: a negative gain
     * inverts the loop into a heater that runs away from setpoint. */
    cfg->pid_kp  = clampf(cfg->pid_kp,  0.0f, 1.0f);
    cfg->pid_ki  = clampf(cfg->pid_ki,  0.0f, 0.1f);
    cfg->pid_kd  = clampf(cfg->pid_kd,  0.0f, 20.0f);
    cfg->pid_kff = clampf(cfg->pid_kff, 0.0f, 1.0f);

    cfg->pid_steam_kp = clampf(cfg->pid_steam_kp, 0.0f, 1.0f);
    cfg->pid_steam_ki = clampf(cfg->pid_steam_ki, 0.0f, 0.1f);
    cfg->pid_steam_kd = clampf(cfg->pid_steam_kd, 0.0f, 20.0f);

    cfg->pressure_offset_mv = clampf(cfg->pressure_offset_mv,
                                     PHILCOINO_PRESSURE_OFFSET_MIN_MV,
                                     PHILCOINO_PRESSURE_OFFSET_MAX_MV);
    cfg->pressure_scale_mv_bar = clampf(cfg->pressure_scale_mv_bar,
                                        PHILCOINO_PRESSURE_SCALE_MIN_MV_BAR,
                                        PHILCOINO_PRESSURE_SCALE_MAX_MV_BAR);
    cfg->pressure_offset_bar = clampf(cfg->pressure_offset_bar,
                                      -PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR,
                                      PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR);

    /* 0 stays 0 — it is the off sentinel, not a low target. */
    cfg->preinfusion_bar = clampf(cfg->preinfusion_bar, 0.0f, PHILCOINO_TARGET_BAR_MAX);
    cfg->extract_bar     = clampf(cfg->extract_bar,     0.0f, PHILCOINO_TARGET_BAR_MAX);
    cfg->soak_bar        = clampf(cfg->soak_bar,        0.0f, PHILCOINO_TARGET_BAR_MAX);

    /* 0 stays 0 here too — unrestricted, not "restrict to nothing". Getting
     * that backwards would stop the pump dead on a default config. */
    cfg->preinfusion_flow_mls = clampf(cfg->preinfusion_flow_mls, 0.0f,
                                       PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    cfg->soak_flow_mls        = clampf(cfg->soak_flow_mls, 0.0f,
                                       PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    cfg->extract_flow_mls     = clampf(cfg->extract_flow_mls, 0.0f,
                                       PHILCOINO_FLOW_RESTRICT_MAX_MLS);

    cfg->preinfusion_ramp_s = clampf(cfg->preinfusion_ramp_s, 0.0f,
                                     PHILCOINO_RAMP_S_MAX);
    cfg->extract_ramp_s     = clampf(cfg->extract_ramp_s, 0.0f,
                                     PHILCOINO_RAMP_S_MAX);
    /* An out-of-range curve would reach ramp_shape()'s default arm and quietly
     * become EASE_IN_OUT. Pin it to a real enumerator here instead, so what
     * the API reports back is what the ramp will actually use. */
    if (cfg->ramp_curve > PHILCOINO_RAMP_CURVE_MAX) {
        cfg->ramp_curve = PHILCOINO_RAMP_CURVE_DEFAULT;
    }

    cfg->pump_flow_at_zero = clampf(cfg->pump_flow_at_zero,
                                    PHILCOINO_FLOW_AT_ZERO_MIN,
                                    PHILCOINO_FLOW_AT_ZERO_MAX);

    /* NOT config_resolve_pump_pct() — that raises anything non-zero to
     * pump_min_pct, which is 50 and is exactly what this field exists to sit
     * below. Only the cap applies; 0 stays 0 as the off sentinel. */
    cfg->steam_fill_pct    = clampu8(cfg->steam_fill_pct, 0, cfg->pump_cap_pct);
    cfg->steam_fill_on_bar = clampf(cfg->steam_fill_on_bar, 0.0f,
                                    PHILCOINO_TARGET_BAR_MAX);
    cfg->steam_fill_dose_s = clampf(cfg->steam_fill_dose_s,
                                    PHILCOINO_STEAM_FILL_DOSE_MIN_S,
                                    PHILCOINO_STEAM_FILL_DOSE_MAX_S);
    cfg->steam_fill_max_s  = clampf(cfg->steam_fill_max_s, 0.0f,
                                    PHILCOINO_STEAM_FILL_MAX_S);

    cfg->cooldown_lead_s = clampf(cfg->cooldown_lead_s, 0.0f,
                                  PHILCOINO_COOLDOWN_LEAD_MAX_S);
}

uint8_t config_resolve_pump_pct(const philcoino_config_t *cfg, int pct)
{
    if (pct <= 0) {
        return 0;               /* off is off — not "very slow" */
    }
    if (pct > cfg->pump_cap_pct) {
        return cfg->pump_cap_pct;
    }
    if (pct < cfg->pump_min_pct) {
        return cfg->pump_min_pct;
    }
    return (uint8_t)pct;
}
