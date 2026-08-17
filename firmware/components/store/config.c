/* Pure settings logic — defaults, clamping, pump resolution.
 * No ESP-IDF here; host-tests/ compiles this file directly. */

#include "config.h"

#include <math.h>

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
    cfg->steam_setpoint_c = 135.0f;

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
    cfg->stop_lead_g  = 0.0f;   /* unmeasured until a few real shots exist (M5) */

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
