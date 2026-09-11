/* Pressure setpoint ramp tests.
 *
 * Validated against GAGGIUINO'S OWN curve maths (lib/Common/utils.cpp, branch
 * release/stm32-blackpill), the same way test_pump_pressure.c validates the
 * pump model against their expected values. The easing functions are
 * recomputed here from their published forms and compared, so "this is their
 * curve" is checked rather than asserted in a comment.
 *
 * The other thing earning its place is the SET OF DEGENERATE INPUTS that reach
 * this code from config: a zero duration, a curve byte out of range, a clock
 * that has run past the end of the ramp. Each one has to produce the target
 * rather than something the control law will read as a live setpoint.
 */

#include "pressure_ramp.h"

#include <math.h>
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

/* ---- the curves, against Gaggiuino's own expressions --------------------- */

static const pressure_curve_t k_curves[] = {
    RAMP_EASE_IN_OUT, RAMP_EASE_IN, RAMP_EASE_OUT, RAMP_LINEAR,
};
#define N_CURVES (sizeof(k_curves) / sizeof(k_curves[0]))

static void test_shape_matches_gaggiuino(void)
{
    /* Their percentageWithTransition(), transcribed from utils.cpp. */
    for (float pct = 0.0f; pct <= 1.0f; pct += 0.05f) {
        CHECK_EQF(ramp_shape(pct, RAMP_EASE_IN), powf(pct, 1.675f), 1e-6f);
        CHECK_EQF(ramp_shape(pct, RAMP_EASE_OUT),
                  1.0f - powf(1.0f - pct, 1.675f), 1e-6f);
        CHECK_EQF(ramp_shape(pct, RAMP_EASE_IN_OUT),
                  0.5f * (sinf((pct - 0.5f) * (float)M_PI) + 1.0f), 1e-6f);
        CHECK_EQF(ramp_shape(pct, RAMP_LINEAR), pct, 1e-6f);
    }
}

static void test_every_curve_spans_zero_to_one(void)
{
    /* The property the ramp depends on: whatever the shape, it must start at
     * the start value and finish at the target exactly. A curve that ended at
     * 0.999 would leave the loop holding a setpoint just under the one the
     * operator asked for, for the whole rest of the phase. */
    for (size_t i = 0; i < N_CURVES; i++) {
        CHECK_EQF(ramp_shape(0.0f, k_curves[i]), 0.0f, 1e-6f);
        CHECK_EQF(ramp_shape(1.0f, k_curves[i]), 1.0f, 1e-6f);
    }
}

static void test_every_curve_is_monotonic(void)
{
    /* A setpoint that goes backwards mid-ramp would command a pressure DROP
     * during a soft start. None of the four may do that. */
    for (size_t i = 0; i < N_CURVES; i++) {
        float prev = ramp_shape(0.0f, k_curves[i]);
        for (float pct = 0.01f; pct <= 1.0f; pct += 0.01f) {
            const float v = ramp_shape(pct, k_curves[i]);
            CHECK(v >= prev - 1e-6f);
            prev = v;
        }
    }
}

static void test_ease_out_is_the_fast_one_early(void)
{
    /* Why EASE_OUT is the recommended default: most of the climb happens
     * early, so the puck is loaded promptly and the last approach is gentle —
     * the opposite of EASE_IN, which dawdles and then rushes the target. */
    CHECK(ramp_shape(0.25f, RAMP_EASE_OUT) > ramp_shape(0.25f, RAMP_LINEAR));
    CHECK(ramp_shape(0.25f, RAMP_EASE_IN)  < ramp_shape(0.25f, RAMP_LINEAR));
}

static void test_out_of_range_progress_is_clamped(void)
{
    for (size_t i = 0; i < N_CURVES; i++) {
        CHECK_EQF(ramp_shape(-5.0f, k_curves[i]), 0.0f, 1e-6f);
        CHECK_EQF(ramp_shape(17.0f, k_curves[i]), 1.0f, 1e-6f);
    }
}

static void test_nan_progress_does_not_propagate(void)
{
    /* NaN reaching the setpoint would disarm the control law SILENTLY: every
     * branch of pump_pct_for_pressure() tests with > and NaN answers false to
     * all of them, so the pump would simply stop with no fault raised. */
    for (size_t i = 0; i < N_CURVES; i++) {
        CHECK(!isnan(ramp_shape(NAN, k_curves[i])));
    }
    CHECK(!isnan(ramp_target(0.0f, 9.0f, NAN, 5.0f, RAMP_LINEAR)));
}

static void test_unknown_curve_falls_through_to_ease_in_out(void)
{
    /* What a corrupt config byte looks like. Upstream's default arm, kept. */
    CHECK_EQF(ramp_shape(0.3f, (pressure_curve_t)99),
              ramp_shape(0.3f, RAMP_EASE_IN_OUT), 1e-6f);
}

/* ---- the ramp ------------------------------------------------------------ */

static void test_linear_ramp_walks_the_interval(void)
{
    CHECK_EQF(ramp_target(0.0f, 9.0f, 0.0f, 6.0f, RAMP_LINEAR), 0.0f, 1e-5f);
    CHECK_EQF(ramp_target(0.0f, 9.0f, 3.0f, 6.0f, RAMP_LINEAR), 4.5f, 1e-5f);
    CHECK_EQF(ramp_target(0.0f, 9.0f, 6.0f, 6.0f, RAMP_LINEAR), 9.0f, 1e-5f);
}

static void test_ramp_starts_from_the_given_value(void)
{
    /* Upstream's Transition.start, resolved from the pressure at phase start.
     * This is what keeps the soak-to-extraction ramp continuous: the group has
     * decayed to ~6.25 bar by then, and ramping from 0 would command a drop
     * before the climb. */
    CHECK_EQF(ramp_target(6.25f, 8.0f, 0.0f, 4.0f, RAMP_LINEAR), 6.25f, 1e-5f);
    CHECK_EQF(ramp_target(6.25f, 8.0f, 2.0f, 4.0f, RAMP_LINEAR), 7.125f, 1e-5f);
}

static void test_zero_duration_is_the_old_step_behaviour(void)
{
    /* The default, and the path every tick takes on a machine that has not
     * enabled a ramp. It must be the target exactly — bit for bit what the
     * firmware did before this module existed. */
    CHECK_EQF(ramp_target(0.0f, 9.0f, 0.0f, 0.0f, RAMP_LINEAR), 9.0f, 0.0f);
    CHECK_EQF(ramp_target(0.0f, 9.0f, 1.0f, -3.0f, RAMP_EASE_OUT), 9.0f, 0.0f);
}

static void test_instant_curve_ignores_the_duration(void)
{
    CHECK_EQF(ramp_target(0.0f, 9.0f, 1.0f, 60.0f, RAMP_INSTANT), 9.0f, 0.0f);
}

static void test_past_the_end_holds_the_target(void)
{
    /* The caller feeds a phase clock that keeps counting long after the ramp
     * is over, so this is the steady state for most of the phase. */
    for (size_t i = 0; i < N_CURVES; i++) {
        CHECK_EQF(ramp_target(0.0f, 9.0f, 30.0f, 5.0f, k_curves[i]), 9.0f, 1e-6f);
    }
}

static void test_negative_elapsed_is_the_start(void)
{
    /* Clock skew across the phase boundary, not a real scenario — but it must
     * not produce a setpoint below the start value. */
    CHECK_EQF(ramp_target(2.0f, 9.0f, -1.0f, 5.0f, RAMP_LINEAR), 2.0f, 1e-6f);
}

static void test_ramp_never_leaves_the_interval(void)
{
    /* The bound the safety argument rests on: a ramp may not overshoot the
     * configured target, at any curve, at any point in time. */
    for (size_t i = 0; i < N_CURVES; i++) {
        for (float t = -1.0f; t < 12.0f; t += 0.1f) {
            const float v = ramp_target(1.5f, 9.0f, t, 5.0f, k_curves[i]);
            CHECK(v >= 1.5f - 1e-5f);
            CHECK(v <= 9.0f + 1e-5f);
        }
    }
}

static void test_a_shot_opens_in_the_tracking_branch(void)
{
    /* The whole point, stated as a number, and stated about the FIRST TICK.
     *
     * Unramped, a shot opening at atmosphere against 6.5 bar hands the control
     * law 6.2 bar of error on tick one. That takes its saturating branch
     * (diff > 2) and returns 0.25 + 0.2*diff — full pump, immediately, into a
     * line that cannot flow yet. That single tick is the slam.
     *
     * Ramped, the setpoint on tick one has barely left the group pressure, so
     * the loop opens in the tracking branch instead. Beyond the first tick the
     * error is a question about how well the pump keeps up, which is the
     * control law's job and not something this module can promise — note this
     * test deliberately does NOT assert a bound over the whole ramp. An earlier
     * version did, assuming the pressure stayed frozen at the start value, and
     * it was wrong: no curve survives that assumption, because the setpoint is
     * supposed to outrun a pressure that is supposed to follow it.
     *
     * One ctrl_task period is 250 ms (CTRL_PERIOD_MS). */
    const float start = 0.3f, target = 6.5f, tick = 0.25f;
    for (size_t i = 0; i < N_CURVES; i++) {
        const float sp = ramp_target(start, target, tick, 5.0f, k_curves[i]);
        CHECK(sp - start <= 2.0f);
    }
}

static void test_ease_out_front_loads_and_ease_in_does_not(void)
{
    /* Why the shipped default is LINEAR and not upstream's EASE_OUT.
     *
     * Gaggiuino uses EASE_OUT for the ramp INTO EXTRACTION, which starts from
     * an already-pressurised soak and spans ~3 bar. Preinfusion here starts at
     * atmosphere and spans ~6, and over that distance EASE_OUT puts most of the
     * climb at the front — the exact part of the shot this whole change exists
     * to calm down. The ordering below is the reason, pinned so it cannot drift
     * silently if someone retunes the easing exponent. */
    const float start = 0.3f, target = 6.5f;
    const float at = 1.0f, dur = 5.0f;
    const float eo = ramp_target(start, target, at, dur, RAMP_EASE_OUT);
    const float li = ramp_target(start, target, at, dur, RAMP_LINEAR);
    const float ei = ramp_target(start, target, at, dur, RAMP_EASE_IN);
    CHECK(eo > li);
    CHECK(li > ei);
}

int main(void)
{
    test_shape_matches_gaggiuino();
    test_every_curve_spans_zero_to_one();
    test_every_curve_is_monotonic();
    test_ease_out_is_the_fast_one_early();
    test_out_of_range_progress_is_clamped();
    test_nan_progress_does_not_propagate();
    test_unknown_curve_falls_through_to_ease_in_out();
    test_linear_ramp_walks_the_interval();
    test_ramp_starts_from_the_given_value();
    test_zero_duration_is_the_old_step_behaviour();
    test_instant_curve_ignores_the_duration();
    test_past_the_end_holds_the_target();
    test_negative_elapsed_is_the_start();
    test_ramp_never_leaves_the_interval();
    test_a_shot_opens_in_the_tracking_branch();
    test_ease_out_front_loads_and_ease_in_does_not();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("pressure_ramp: all checks passed\n");
    return 0;
}
