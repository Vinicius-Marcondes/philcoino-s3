/* Tests for the pure config logic — defaults, clamping, pump resolution.
 *
 * The pump rules are the ones worth guarding: the 90 % cap is a safety limit,
 * and the 50 % minimum encodes a physical fact about the ULKA pump (below it
 * the solenoid buzzes without moving water).
 */

#include "config.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static int g_failures;

#define CHECK(cond)                                                        \
    do {                                                                   \
        if (!(cond)) {                                                     \
            printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);         \
            g_failures++;                                                  \
        }                                                                  \
    } while (0)

#define CHECK_EQF(a, b)                                                    \
    do {                                                                   \
        if (fabsf((a) - (b)) > 1e-4f) {                                    \
            printf("FAIL %s:%d  %s == %s  (%f vs %f)\n",                   \
                   __FILE__, __LINE__, #a, #b, (double)(a), (double)(b));  \
            g_failures++;                                                  \
        }                                                                  \
    } while (0)

static philcoino_config_t defaults(void)
{
    philcoino_config_t c;
    config_set_defaults(&c);
    return c;
}

static void test_defaults_are_legal(void)
{
    philcoino_config_t a = defaults();
    philcoino_config_t b = a;
    config_clamp(&b);
    /* Clamping the defaults must not change them, or the defaults are wrong. */
    CHECK(memcmp(&a, &b, sizeof(a)) == 0);
}

static void test_defaults_uncalibrated(void)
{
    philcoino_config_t c = defaults();
    /* Calibration is per-machine; we must not ship someone else's numbers. */
    CHECK_EQF(c.brew_offset_c, 0.0f);
    CHECK_EQF(c.steam_offset_c, 0.0f);
    /* But scale_factor must never be zero — weight divides by it. */
    CHECK(fabsf(c.scale_factor) > 1e-6f);

    /* stop_lead_g is NOT in that list, deliberately. It is not per-machine
     * calibration — it is plumbing draining after the pump quits. Defaulting it
     * to 0 would mean every machine pours long until somebody tuned it.
     *
     * 2 g is the WITH-A-PUCK figure, which is how the machine actually runs.
     * Free flow drips 4.04 g; using that would leave every real shot ~2 g light. */
    CHECK_EQF(c.stop_lead_g, 2.0f);
}

static void test_pump_cap_is_hard(void)
{
    philcoino_config_t c = defaults();

    c.pump_cap_pct = 100;
    config_clamp(&c);
    CHECK(c.pump_cap_pct == PHILCOINO_PUMP_CAP_MAX_PCT);

    c.pump_cap_pct = 255;
    config_clamp(&c);
    CHECK(c.pump_cap_pct == PHILCOINO_PUMP_CAP_MAX_PCT);
}

static void test_pump_min_cannot_exceed_cap(void)
{
    philcoino_config_t c = defaults();
    c.pump_cap_pct = 60;
    c.pump_min_pct = 80;
    config_clamp(&c);
    CHECK(c.pump_min_pct <= c.pump_cap_pct);
    CHECK(!isnan(c.soak_s) && c.soak_s >= 0.0f && c.soak_s <= 30.0f);
    CHECK(!isnan(c.soak_bar) && c.soak_bar <= PHILCOINO_TARGET_BAR_MAX);
    CHECK(!isnan(c.pressure_offset_bar));
    CHECK(c.pressure_offset_bar >= -PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR);
    CHECK(c.pressure_offset_bar <= PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR);
}

static void test_pump_resolution(void)
{
    philcoino_config_t c = defaults();   /* min 50, cap 90 */

    /* Off is off — never nudged up to the minimum. */
    CHECK(config_resolve_pump_pct(&c, 0) == 0);
    CHECK(config_resolve_pump_pct(&c, -5) == 0);

    /* Non-zero but below the minimum means "on, slowly" — honour the intent. */
    CHECK(config_resolve_pump_pct(&c, 1) == 50);
    CHECK(config_resolve_pump_pct(&c, 49) == 50);

    /* Inside the window, passed through. */
    CHECK(config_resolve_pump_pct(&c, 50) == 50);
    CHECK(config_resolve_pump_pct(&c, 70) == 70);
    CHECK(config_resolve_pump_pct(&c, 90) == 90);

    /* Above the cap, clamped. */
    CHECK(config_resolve_pump_pct(&c, 91) == 90);
    CHECK(config_resolve_pump_pct(&c, 1000) == 90);
}

static void test_setpoints_stay_below_cutoffs(void)
{
    philcoino_config_t c = defaults();

    c.brew_setpoint_c = 200.0f;
    c.steam_setpoint_c = 200.0f;
    config_clamp(&c);
    /* Must land below the safety cutoffs (110 brew, 165 steam), otherwise the
     * machine would fault as soon as it reached its own setpoint. */
    CHECK(c.brew_setpoint_c < 110.0f);
    CHECK(c.steam_setpoint_c < 165.0f);

    c.brew_setpoint_c = -50.0f;
    config_clamp(&c);
    CHECK(c.brew_setpoint_c >= PHILCOINO_BREW_SETPOINT_MIN);
}

static void test_offsets_allow_negative(void)
{
    /* The offsets are the one calibration that routinely goes the other way:
     * a probe reading LOW needs a negative offset, because machine.c corrects
     * by SUBTRACTING it. Clamping must be symmetric, not floored at zero. */
    philcoino_config_t c = defaults();

    c.brew_offset_c  = -2.5f;
    c.steam_offset_c =  1.5f;
    config_clamp(&c);
    CHECK_EQF(c.brew_offset_c, -2.5f);
    CHECK_EQF(c.steam_offset_c, 1.5f);

    /* And the bound applies equally in both directions. */
    c.brew_offset_c  = -50.0f;
    c.steam_offset_c =  50.0f;
    config_clamp(&c);
    CHECK_EQF(c.brew_offset_c, -PHILCOINO_OFFSET_ABS_MAX);
    CHECK_EQF(c.steam_offset_c, PHILCOINO_OFFSET_ABS_MAX);
}

static void test_soak_bounds(void)
{
    philcoino_config_t c = defaults();

    /* Ships on, like preinfusion_s. It is a brew parameter, not a control
     * loop, and the pump is OFF for its duration — it cannot do anything a
     * machine is not already doing. */
    CHECK_EQF(c.soak_s, 4.0f);
    /* Ships off, like preinfusion_bar and extract_bar. 0 means the pump idles
     * through the dwell, which is the point of the soak. */
    CHECK_EQF(c.soak_bar, 0.0f);

    /* Half of preinfusion_s's 60 s range: the no-progress guard is suspended
     * for the soak's whole length, so it gets the tighter bound. */
    c.soak_s = 999.0f;
    config_clamp(&c);
    CHECK_EQF(c.soak_s, 30.0f);

    c.soak_s = -1.0f;
    config_clamp(&c);
    CHECK_EQF(c.soak_s, 0.0f);

    /* Same ceiling as the other two targets — above it the overpressure taper
     * would be fighting the loop. */
    c.soak_bar = 99.0f;
    config_clamp(&c);
    CHECK_EQF(c.soak_bar, PHILCOINO_TARGET_BAR_MAX);

    /* 0 stays 0. It is the off sentinel, not a low target. */
    c.soak_bar = 0.0f;
    config_clamp(&c);
    CHECK_EQF(c.soak_bar, 0.0f);
}

static void test_soft_start_ships_off(void)
{
    philcoino_config_t c = defaults();

    /* Every soft-start knob ships neutral, for the same reason the pressure
     * targets do: a machine gaining this firmware must pull exactly the shots
     * it pulled before until someone enables it. Zero restriction and zero
     * ramp reproduce the old step behaviour bit for bit. */
    CHECK_EQF(c.preinfusion_flow_mls, 0.0f);
    CHECK_EQF(c.soak_flow_mls,        0.0f);
    CHECK_EQF(c.extract_flow_mls,     0.0f);
    CHECK_EQF(c.preinfusion_ramp_s,   0.0f);
    CHECK_EQF(c.extract_ramp_s,       0.0f);

    /* LINEAR, not upstream's EASE_OUT — see config.h for why the long ramp
     * from atmosphere wants a constant slew rather than a front-loaded one. */
    CHECK(c.ramp_curve == PHILCOINO_RAMP_CURVE_DEFAULT);
}

static void test_soft_start_bounds(void)
{
    philcoino_config_t c = defaults();

    c.preinfusion_flow_mls = 999.0f;
    c.soak_flow_mls        = 999.0f;
    c.extract_flow_mls     = 999.0f;
    config_clamp(&c);
    CHECK_EQF(c.preinfusion_flow_mls, PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    CHECK_EQF(c.soak_flow_mls,        PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    CHECK_EQF(c.extract_flow_mls,     PHILCOINO_FLOW_RESTRICT_MAX_MLS);

    /* 0 STAYS 0, and here that matters more than anywhere else: 0 means
     * UNRESTRICTED. Reading it as "restrict to no flow" — or clamping it up to
     * some minimum — would stop the pump dead on a default config. */
    c.preinfusion_flow_mls = 0.0f;
    c.soak_flow_mls        = 0.0f;
    c.extract_flow_mls     = 0.0f;
    config_clamp(&c);
    CHECK_EQF(c.preinfusion_flow_mls, 0.0f);
    CHECK_EQF(c.soak_flow_mls,        0.0f);
    CHECK_EQF(c.extract_flow_mls,     0.0f);

    /* A negative restriction reads as unrestricted to the control law, which
     * is survivable but not what the field means. Clamp it to the sentinel. */
    c.preinfusion_flow_mls = -5.0f;
    config_clamp(&c);
    CHECK_EQF(c.preinfusion_flow_mls, 0.0f);

    c.preinfusion_ramp_s = 999.0f;
    c.extract_ramp_s     = -1.0f;
    config_clamp(&c);
    CHECK_EQF(c.preinfusion_ramp_s, PHILCOINO_RAMP_S_MAX);
    CHECK_EQF(c.extract_ramp_s,     0.0f);

    /* An out-of-range curve would otherwise reach ramp_shape()'s default arm
     * and quietly behave as EASE_IN_OUT while the API reported the bad value
     * back. Pin it to a real enumerator instead. */
    c.ramp_curve = 200;
    config_clamp(&c);
    CHECK(c.ramp_curve <= PHILCOINO_RAMP_CURVE_MAX);
    CHECK(c.ramp_curve == PHILCOINO_RAMP_CURVE_DEFAULT);

    /* Every legal curve survives untouched. */
    for (uint8_t i = 0; i <= PHILCOINO_RAMP_CURVE_MAX; i++) {
        c.ramp_curve = i;
        config_clamp(&c);
        CHECK(c.ramp_curve == i);
    }
}

static void test_pressure_bar_offset(void)
{
    philcoino_config_t c = defaults();

    /* Measured against the group gauge: the transducer's 6 bar means 5 bar
     * where the coffee sees it, so the correction is a signed addition. */
    CHECK_EQF(c.pressure_offset_bar, -1.0f);

    c.pressure_offset_bar = 1.5f;
    config_clamp(&c);
    CHECK_EQF(c.pressure_offset_bar, 1.5f);

    c.pressure_offset_bar = -99.0f;
    config_clamp(&c);
    CHECK_EQF(c.pressure_offset_bar, -PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR);

    c.pressure_offset_bar = 99.0f;
    config_clamp(&c);
    CHECK_EQF(c.pressure_offset_bar, PHILCOINO_PRESSURE_OFFSET_ABS_MAX_BAR);
}

static void test_steam_fill_ships_off(void)
{
    philcoino_config_t c = defaults();

    /* The one check that matters here. Everything else about the feature is in
     * test_steam_fill.c; this is the guarantee that a machine taking this
     * firmware steams exactly the way it steamed before. */
    CHECK(c.steam_fill_pct == 0);

    /* Below pump_min_pct ON PURPOSE, and clamped only against the cap — the
     * usual config_resolve_pump_pct() would raise 3 to 50 and flush the
     * boiler. See steam_fill.h, deviation 3. */
    c.steam_fill_pct = 3;
    config_clamp(&c);
    CHECK(c.steam_fill_pct == 3);
    CHECK(c.steam_fill_pct < c.pump_min_pct);

    c.steam_fill_pct = 250;
    config_clamp(&c);
    CHECK(c.steam_fill_pct == c.pump_cap_pct);

    /* The threshold has to stay under the ~1.7 bar a sealed boiler sits at
     * when it reaches a 130 C setpoint, or it fires on an idle machine. That
     * is a commissioning matter, not a clamp — but the DEFAULT must not ship
     * above it. It ships at 1.5, so the whole margin is 0.2 bar; the steam
     * hold's measured 4.75 C swing is worth about a third of that. */
    CHECK(c.steam_fill_on_bar > 0.0f);
    CHECK(c.steam_fill_on_bar < 1.7f);

    c.steam_fill_dose_s = 0.0f;
    c.steam_fill_max_s  = -5.0f;
    config_clamp(&c);
    CHECK_EQF(c.steam_fill_dose_s, PHILCOINO_STEAM_FILL_DOSE_MIN_S);
    CHECK_EQF(c.steam_fill_max_s, 0.0f);
}

static void test_cooldown_lead_bounds(void)
{
    philcoino_config_t c;
    config_set_defaults(&c);
    config_clamp(&c);
    CHECK_EQF(c.cooldown_lead_s, 10.0f);

    c.cooldown_lead_s = -3.0f;
    config_clamp(&c);
    CHECK_EQF(c.cooldown_lead_s, 0.0f);

    c.cooldown_lead_s = 500.0f;
    config_clamp(&c);
    CHECK_EQF(c.cooldown_lead_s, PHILCOINO_COOLDOWN_LEAD_MAX_S);
}

static void test_garbage_is_survivable(void)
{
    /* Simulates a corrupt NVS blob: every field nonsense. Clamping must
     * produce something usable rather than propagating NaN into the PID. */
    philcoino_config_t c;
    memset(&c, 0xFF, sizeof(c));
    config_clamp(&c);

    CHECK(!isnan(c.brew_setpoint_c));
    CHECK(!isnan(c.steam_setpoint_c));
    CHECK(!isnan(c.brew_offset_c));
    CHECK(!isnan(c.scale_factor));
    CHECK(fabsf(c.scale_factor) > 1e-6f);
    CHECK(c.pump_cap_pct <= PHILCOINO_PUMP_CAP_MAX_PCT);
    CHECK(c.pump_min_pct <= c.pump_cap_pct);
    CHECK(!isnan(c.soak_s) && c.soak_s >= 0.0f && c.soak_s <= 30.0f);
    CHECK(!isnan(c.soak_bar) && c.soak_bar <= PHILCOINO_TARGET_BAR_MAX);
    /* A restriction of NaN would make max_pct NaN, and every comparison in
     * the control law false — the pump would stop with no fault raised. */
    CHECK(!isnan(c.preinfusion_flow_mls) && c.preinfusion_flow_mls >= 0.0f
          && c.preinfusion_flow_mls <= PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    CHECK(!isnan(c.extract_flow_mls) && c.extract_flow_mls >= 0.0f
          && c.extract_flow_mls <= PHILCOINO_FLOW_RESTRICT_MAX_MLS);
    CHECK(!isnan(c.preinfusion_ramp_s) && c.preinfusion_ramp_s >= 0.0f
          && c.preinfusion_ramp_s <= PHILCOINO_RAMP_S_MAX);
    CHECK(c.ramp_curve <= PHILCOINO_RAMP_CURVE_MAX);
}

static void test_clamp_is_idempotent(void)
{
    philcoino_config_t c;
    memset(&c, 0xFF, sizeof(c));
    config_clamp(&c);
    philcoino_config_t once = c;
    config_clamp(&c);
    CHECK(memcmp(&once, &c, sizeof(c)) == 0);
}

int main(void)
{
    test_defaults_are_legal();
    test_defaults_uncalibrated();
    test_pump_cap_is_hard();
    test_pump_min_cannot_exceed_cap();
    test_pump_resolution();
    test_setpoints_stay_below_cutoffs();
    test_offsets_allow_negative();
    test_soak_bounds();
    test_soft_start_ships_off();
    test_soft_start_bounds();
    test_pressure_bar_offset();
    test_steam_fill_ships_off();
    test_cooldown_lead_bounds();
    test_garbage_is_survivable();
    test_clamp_is_idempotent();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("config: all checks passed\n");
    return 0;
}
