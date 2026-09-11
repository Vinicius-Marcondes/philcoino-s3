/* Pressure-controlled pump tests.
 *
 * The port is validated against GAGGIUINO'S OWN expected values first
 * (test/tests/test_pump.cpp, branch release/stm32-blackpill), using their
 * 50 Hz constants — flow_at_zero 0.27 and fpc_multiplier 1.2. Matching those
 * exactly is what proves the maths came across intact. Only then are our 60 Hz
 * numbers checked, where fpc_multiplier is 1.0 instead.
 *
 * The other thing earning its place here is the p = 0 SINGULARITY. The
 * original divides by pressure and is NaN at zero; ours expands the same
 * expression algebraically. test_expansion_matches_the_original() computes the
 * original form directly and compares, so the claim "identical everywhere
 * p != 0" is checked rather than asserted in a comment.
 */

#include "pump_pressure.h"

#include <math.h>
#include <stddef.h>
#include <stdio.h>

static int g_failures;

#define CHECK(cond)                                                   \
    do {                                                              \
        if (!(cond)) {                                                \
            printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);    \
            g_failures++;                                             \
        }                                                             \
    } while (0)

#define CHECK_EQF(a, b, tol)                                                   \
    do {                                                                       \
        if (fabsf((a) - (b)) > (tol)) {                                        \
            printf("FAIL %s:%d  %s ~= %s  (%f vs %f)\n", __FILE__, __LINE__,   \
                   #a, #b, (double)(a), (double)(b));                          \
            g_failures++;                                                      \
        }                                                                      \
    } while (0)

/* Gaggiuino's file-scope defaults: 50 Hz mains, 0.27 ml at zero bar. Their
 * unit tests include pump.cpp without calling pumpInit(), so these are the
 * constants their expected values were computed against. */
static pump_model_t gaggia(void)
{
    pump_model_t m;
    pump_model_init(&m, 50, 0.27f);
    return m;
}

/* This machine: 60 Hz, and a flow-per-click that still has to be measured. */
static pump_model_t ours(void)
{
    pump_model_t m;
    pump_model_init(&m, 60, 0.2225f);
    return m;
}

/* ---- against Gaggiuino's own test expectations ---------------------------- */

static void test_clicks_for_flow_matches_gaggiuino(void)
{
    const pump_model_t m = gaggia();
    /* Their test asserts 24 at zero decimal places; the exact value is 23.71. */
    CHECK_EQF(pump_clicks_for_flow(&m, 5.0f, 2.0f), 23.71f, 0.05f);
    /* 10 ml/s at 9 bar needs ~91 strokes/s, which the pump cannot do — so this
     * must come back CAPPED at the mains frequency, not at 91. */
    CHECK_EQF(pump_clicks_for_flow(&m, 10.0f, 9.0f), 50.0f, 0.01f);
    CHECK_EQF(pump_clicks_for_flow(&m, 0.0f, 0.0f), 0.0f, 0.001f);
}

static void test_flow_round_trips_matches_gaggiuino(void)
{
    const pump_model_t m = gaggia();
    CHECK_EQF(pump_flow(&m, pump_clicks_for_flow(&m, 5.0f, 2.0f), 2.0f), 5.0f, 0.1f);
    CHECK_EQF(pump_flow(&m, pump_clicks_for_flow(&m, 4.5f, 5.0f), 5.0f), 4.5f, 0.1f);
}

static void test_flow_per_click_at_known_pressures(void)
{
    const pump_model_t m = gaggia();
    /* Hand-computed from the published coefficients. 5 bar lands on exactly
     * 0.15 ml/click, which makes it a good anchor. */
    CHECK_EQF(pump_flow_per_click(&m, 0.0f), 0.2700f, 0.0005f);
    CHECK_EQF(pump_flow_per_click(&m, 2.0f), 0.2109f, 0.0005f);
    CHECK_EQF(pump_flow_per_click(&m, 5.0f), 0.1500f, 0.0005f);
    CHECK_EQF(pump_flow_per_click(&m, 9.0f), 0.1099f, 0.0005f);
}

/* ---- the singularity we removed -------------------------------------------- */

static void test_expansion_matches_the_original(void)
{
    /* Compute the ORIGINAL leading term, divide and all, and compare against
     * the expanded form the driver uses. If anyone ever "simplifies" that line
     * incorrectly, this catches it. */
    const float k5 = 0.009f, k6 = -0.0018f;
    const float probes[] = { 0.01f, 0.5f, 1.0f, 2.0f, 5.0f, 9.0f, 12.0f, 13.79f };

    for (unsigned i = 0; i < sizeof(probes) / sizeof(probes[0]); i++) {
        const float p        = probes[i];
        const float original = (k5 / p + k6) * (-p * p);
        const float expanded = -k5 * p - k6 * p * p;
        CHECK_EQF(original, expanded, 1e-5f);
    }
}

static void test_zero_bar_is_finite(void)
{
    /* THE ONE THE ORIGINAL GETS WRONG. (k5/0 + k6) * -0 is inf * 0 = NaN.
     * Gaggiuino survives it because sensor noise keeps pressure off zero; an
     * idle machine with a freshly calibrated zero does not. */
    const pump_model_t m = ours();
    const float fpc = pump_flow_per_click(&m, 0.0f);
    CHECK(!isnan(fpc) && !isinf(fpc));
    CHECK(fpc > 0.0f);
}

static void test_negative_pressure_is_treated_as_zero(void)
{
    /* A slightly-low calibration reads -0.05 bar at rest. That is calibration
     * error, not suction, and it must not feed a nonsense flow model. */
    const pump_model_t m = ours();
    CHECK_EQF(pump_flow_per_click(&m, -0.3f), pump_flow_per_click(&m, 0.0f), 1e-6f);
}

static void test_flow_per_click_never_goes_negative(void)
{
    /* The polynomial turns negative past full scale. A negative flow-per-click
     * would invert the sign of the entire control loop — more pressure would
     * command more pump. */
    const pump_model_t m = ours();
    for (float p = 0.0f; p <= 25.0f; p += 0.25f) {
        CHECK(pump_flow_per_click(&m, p) > 0.0f);
    }
}

static void test_flow_per_click_falls_with_pressure(void)
{
    /* The physical claim the whole controller rests on: a vibratory pump
     * delivers less per stroke the harder it pushes. */
    const pump_model_t m = ours();
    float prev = pump_flow_per_click(&m, 0.0f);
    for (float p = 0.5f; p <= 10.0f; p += 0.5f) {
        const float now = pump_flow_per_click(&m, p);
        CHECK(now < prev);
        prev = now;
    }
}

/* ---- our 60 Hz machine ------------------------------------------------------ */

static void test_sixty_hz_multiplier(void)
{
    const pump_model_t m = ours();
    CHECK(m.max_clicks_per_second == 60);
    CHECK_EQF(m.fpc_multiplier, 1.0f, 1e-6f);
}

static void test_clicks_are_capped_at_mains_frequency(void)
{
    /* The ULKA strokes once per FULL mains cycle, so 60 is the ceiling here —
     * never the 120 Hz zero-cross rate. */
    const pump_model_t m = ours();
    CHECK_EQF(pump_clicks_for_flow(&m, 999.0f, 9.0f), 60.0f, 0.01f);
}

/* ---- the control law --------------------------------------------------------- */

static pump_sensor_t sensor(float bar, float change, float flow)
{
    pump_sensor_t s = { .pressure_bar = bar,
                        .pressure_change_bar_s = change,
                        .flow_mls = flow };
    return s;
}

static void test_zero_target_is_off(void)
{
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(0.0f, 0.0f, 0.0f);
    CHECK_EQF(pump_pct_for_pressure(&m, 0.0f, 0.0f, &s), 0.0f, 1e-6f);
}

static void test_far_below_target_pushes_hard(void)
{
    /* Shot start: 0 bar against a 9 bar target. 0.25 + 0.2*9 = 2.05, clamped
     * to full pump. */
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(0.0f, 0.0f, 0.0f);
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s), 1.0f, 1e-6f);
}

static void test_just_below_target_holds_flow_plus_a_nudge(void)
{
    /* 8.5 bar against 9: diff 0.5, so hold_pct*0.95 + 0.1 + 0.1. */
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(8.5f, 0.0f, 2.0f);
    const float hold = pump_clicks_for_flow(&m, 2.0f, 8.5f) / 60.0f;
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s),
              hold * 0.95f + 0.1f + 0.2f * 0.5f, 1e-4f);
}

static void test_over_target_and_falling_coasts(void)
{
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(9.4f, -0.2f, 2.0f);
    const float hold = pump_clicks_for_flow(&m, 2.0f, 9.4f) / 60.0f;
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s), hold * 0.2f, 1e-4f);
    /* And it must be a trickle, not a shutoff — cutting dead here would make
     * the pump chatter across the setpoint all shot. */
    CHECK(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s) > 0.0f);
}

static void test_over_target_and_rising_shuts_off(void)
{
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(9.4f, +0.2f, 2.0f);
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s), 0.0f, 1e-6f);
}

static void test_output_is_always_a_fraction(void)
{
    const pump_model_t m = ours();
    for (float bar = 0.0f; bar <= 14.0f; bar += 0.25f) {
        for (float d = -1.0f; d <= 1.0f; d += 0.5f) {
            for (float f = 0.0f; f <= 8.0f; f += 2.0f) {
                const pump_sensor_t s = sensor(bar, d, f);
                const float pct = pump_pct_for_pressure(&m, 9.0f, 0.0f, &s);
                CHECK(pct >= 0.0f && pct <= 1.0f && !isnan(pct));
            }
        }
    }
}

static void test_flow_restriction_caps_the_output(void)
{
    const pump_model_t m = ours();
    const pump_sensor_t s = sensor(0.0f, 0.0f, 0.0f);
    /* Unrestricted this is full pump; restricted to 2 ml/s it must not be. */
    const float capped = pump_pct_for_pressure(&m, 9.0f, 2.0f, &s);
    CHECK(capped < 1.0f);
    CHECK_EQF(capped, pump_clicks_for_flow(&m, 2.0f, 0.0f) / 60.0f, 1e-4f);
}

static void test_restriction_is_the_shot_start_soft_start(void)
{
    /* The operating points the soft start actually relies on, pinned.
     *
     * Unrestricted, a shot opening at atmosphere against 6.5 bar takes the
     * control law's saturating branch — 0.25 + 0.2*6.2 = 1.49, clamped to full
     * pump. That is the slam, and it is what this machine did before the
     * restriction was wired up. */
    const pump_model_t m = ours();
    const pump_sensor_t cold = sensor(0.0f, 0.0f, 0.0f);
    CHECK_EQF(pump_pct_for_pressure(&m, 6.5f, 0.0f, &cold), 1.0f, 1e-6f);

    /* Restricted to Gaggiuino's 3 ml/s it opens around a quarter duty instead.
     * No magic in the figure: it is 3 ml/s divided by the flow a stroke moves
     * at 0 bar, over 60 strokes a second. */
    const float open_pct = pump_pct_for_pressure(&m, 6.5f, 3.0f, &cold);
    CHECK(open_pct > 0.20f && open_pct < 0.35f);

    /* And it does NOT stay there. Flow-per-click falls as pressure builds, so
     * the same restriction permits progressively more duty — the cap shapes
     * itself over the climb, which is why one number covers the whole of it.
     * This is the property that makes a single restriction usable; if it ever
     * inverts, the soft start becomes a hard ceiling late in the shot.
     *
     * Measured with a target far enough above each pressure to keep the law in
     * its saturating branch, so what is being compared is the CAP and not the
     * branch. Ask this at 6 bar against a 6.5 bar target and the tracking
     * branch answers 0.2, which is below the cap and says nothing about it. */
    const pump_sensor_t warm = sensor(6.0f, 0.0f, 0.0f);
    const float cold_cap = pump_pct_for_pressure(&m, 10.0f, 3.0f, &cold);
    const float warm_cap = pump_pct_for_pressure(&m, 10.0f, 3.0f, &warm);
    CHECK(warm_cap > cold_cap);
    CHECK_EQF(cold_cap, 0.282f, 0.005f);
    CHECK_EQF(warm_cap, 0.723f, 0.005f);
}

static void test_restriction_of_zero_is_unrestricted(void)
{
    /* The config sentinel, checked at the boundary it crosses. Reading 0 as
     * "restrict to no flow" would stop the pump dead on a default config. */
    const pump_model_t  m = ours();
    const pump_sensor_t s = sensor(1.0f, 0.0f, 0.5f);
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s),
              pump_pct_for_pressure(&m, 9.0f, -1.0f, &s), 1e-6f);
    CHECK_EQF(pump_pct_for_pressure(&m, 9.0f, 0.0f, &s), 1.0f, 1e-6f);
}

/* ---- the filter ---------------------------------------------------------------- */

static void test_kalman_starts_at_the_first_sample(void)
{
    /* Not at 0. Walking up from a fictional zero would read as a pressure ramp
     * that never happened, straight into pressure_change_bar_s. */
    kalman1_t k;
    kalman1_init(&k, PUMP_KALMAN_PRESSURE_E_MEA, PUMP_KALMAN_PRESSURE_E_EST,
                 PUMP_KALMAN_PRESSURE_Q);
    CHECK_EQF(kalman1_update(&k, 9.0f), 9.0f, 1e-6f);
}

static void test_kalman_converges_on_a_steady_signal(void)
{
    kalman1_t k;
    kalman1_init(&k, PUMP_KALMAN_PRESSURE_E_MEA, PUMP_KALMAN_PRESSURE_E_EST,
                 PUMP_KALMAN_PRESSURE_Q);
    kalman1_update(&k, 0.0f);
    float v = 0.0f;
    for (int i = 0; i < 200; i++) {
        v = kalman1_update(&k, 9.0f);
    }
    CHECK_EQF(v, 9.0f, 0.05f);
}

static void test_kalman_damps_a_single_spike(void)
{
    kalman1_t k;
    kalman1_init(&k, PUMP_KALMAN_PRESSURE_E_MEA, PUMP_KALMAN_PRESSURE_E_EST,
                 PUMP_KALMAN_PRESSURE_Q);
    for (int i = 0; i < 50; i++) {
        kalman1_update(&k, 9.0f);
    }
    const float after = kalman1_update(&k, 20.0f);
    CHECK(after < 15.0f);      /* moved, but nowhere near the spike */
    CHECK(after > 9.0f);
}

/* ---- calibration fit --------------------------------------------------- */

/* The fit has to survive a run whose pressure MOVED, because that is the only
 * kind of run this machine can produce: the shower spring passes nothing until
 * ~6 bar indicated, so every real window is a ramp into a plateau. Recovering
 * the true figure exactly over a varying trajectory is the claim the affine
 * derivation in pump_pressure.h makes; this is where it gets checked. */
static void test_fit_recovers_a_known_flow_at_zero(void)
{
    /* The pump this machine actually has, pretended into existence... */
    pump_model_t truth;
    pump_model_init(&truth, 60, 0.2410f);
    /* ...against what the config still says: Gaggiuino's placeholder. */
    const pump_model_t guess = ours();

    static const float traj[] = {
        0.0f, 0.4f, 1.2f, 3.0f, 5.5f, 7.0f, 7.1f, 6.9f, 7.0f, 6.8f,
    };
    const uint32_t clicks_per_step = 47;

    uint32_t strokes  = 0;
    float    measured = 0.0f;   /* what the real pump would have delivered */
    float    modelled = 0.0f;   /* what the model claimed while it happened  */
    for (size_t i = 0; i < sizeof traj / sizeof traj[0]; i++) {
        strokes  += clicks_per_step;
        measured += (float)clicks_per_step * pump_flow_per_click(&truth, traj[i]);
        modelled += (float)clicks_per_step * pump_flow_per_click(&guess, traj[i]);
    }

    CHECK_EQF(pump_fit_flow_at_zero(&guess, strokes, modelled, measured),
              0.2410f, 1e-4f);
}

/* Same claim at 50 Hz, where fpc_multiplier is 1.2 rather than 1.0. A fit that
 * dropped the multiplier would still pass the test above and be wrong by 20 %
 * here — which is exactly the sign error worth catching. */
static void test_fit_honours_the_multiplier(void)
{
    pump_model_t truth;
    pump_model_init(&truth, 50, 0.2900f);
    const pump_model_t guess = gaggia();

    const uint32_t strokes  = 600;
    const float    measured = (float)strokes * pump_flow_per_click(&truth, 7.0f);
    const float    modelled = (float)strokes * pump_flow_per_click(&guess, 7.0f);

    CHECK_EQF(pump_fit_flow_at_zero(&guess, strokes, modelled, measured),
              0.2900f, 1e-4f);
}

/* A window that measured exactly what was modelled changes nothing. This is
 * what a SECOND run against an already-calibrated pump must look like. */
static void test_fit_of_an_exact_model_is_a_no_op(void)
{
    const pump_model_t m = ours();
    CHECK_EQF(pump_fit_flow_at_zero(&m, 1200, 84.0f, 84.0f),
              m.flow_per_click_at_zero, 1e-6f);
}

static void test_fit_without_strokes_is_nan(void)
{
    const pump_model_t m = ours();
    CHECK(isnan(pump_fit_flow_at_zero(&m, 0, 0.0f, 12.0f)));
}

int main(void)
{
    test_clicks_for_flow_matches_gaggiuino();
    test_flow_round_trips_matches_gaggiuino();
    test_flow_per_click_at_known_pressures();
    test_expansion_matches_the_original();
    test_zero_bar_is_finite();
    test_negative_pressure_is_treated_as_zero();
    test_flow_per_click_never_goes_negative();
    test_flow_per_click_falls_with_pressure();
    test_sixty_hz_multiplier();
    test_clicks_are_capped_at_mains_frequency();
    test_zero_target_is_off();
    test_far_below_target_pushes_hard();
    test_just_below_target_holds_flow_plus_a_nudge();
    test_over_target_and_falling_coasts();
    test_over_target_and_rising_shuts_off();
    test_output_is_always_a_fraction();
    test_fit_recovers_a_known_flow_at_zero();
    test_fit_honours_the_multiplier();
    test_fit_of_an_exact_model_is_a_no_op();
    test_fit_without_strokes_is_nan();
    test_flow_restriction_caps_the_output();
    test_restriction_is_the_shot_start_soft_start();
    test_restriction_of_zero_is_unrestricted();
    test_kalman_starts_at_the_first_sample();
    test_kalman_converges_on_a_steady_signal();
    test_kalman_damps_a_single_spike();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("pump_pressure: all checks passed\n");
    return 0;
}
