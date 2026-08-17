/* PID tests against a plant model built from the MEASURED machine.
 *
 * The point is not to prove the arithmetic — it is to catch the two failures
 * that would actually hurt on this boiler: overshooting past the 100 C cutoff
 * on a cold start, and winding up during the minute-plus it spends saturated.
 *
 * Plant, from M2 measurements:
 *   dead time    18 s    heater on -> brew probe responds
 *   gain         0.63 C/s per unit duty
 *   thermal mass 1350 J/K
 *   loss         tuned so equilibrium is plausible rather than absurd
 */

#include "temp_pid.h"

#include "config.h"   /* the shipped gain defaults */
#include "safety.h"   /* the ceilings the selector throttles against */

#include <math.h>
#include <stdio.h>
#include <string.h>

static int g_failures;

#define CHECK(cond)                                                   \
    do {                                                              \
        if (!(cond)) {                                                \
            printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);    \
            g_failures++;                                             \
        }                                                             \
    } while (0)

/* ---- plant -------------------------------------------------------------- */

#define DT           0.25f     /* the real control period */
#define DEAD_S       18.0f
#define DEAD_STEPS   72        /* 18 s / 0.25 s */
#define MASS_J_K     1350.0f
#define ELEMENT_W    850.0f
#define LOSS_W_K     0.55f
#define AMBIENT_C    20.0f

typedef struct {
    float t_c;
    float pipe[DEAD_STEPS];   /* transport delay between element and probe */
    int   head;
} plant_t;

static void plant_init(plant_t *p, float t0)
{
    p->t_c = t0;
    memset(p->pipe, 0, sizeof(p->pipe));
    p->head = 0;
}

/* Applies duty now, returns what the probe reads — which reflects the duty
 * commanded DEAD_S ago. That delay is the whole difficulty of this plant. */
static float plant_step(plant_t *p, float duty)
{
    const float delayed = p->pipe[p->head];
    p->pipe[p->head] = duty;
    p->head = (p->head + 1) % DEAD_STEPS;

    const float in  = ELEMENT_W * delayed;
    const float out = LOSS_W_K * (p->t_c - AMBIENT_C);
    p->t_c += (in - out) / MASS_J_K * DT;
    return p->t_c;
}

static const pid_gains_t SHIPPED = { .kp = 0.05f, .ki = 0.0004f, .kd = 0.40f };

/* Runs a cold start and reports what happened. */
typedef struct { float peak; float final; float settle_s; bool reached; } run_t;

static run_t run_to_setpoint(pid_gains_t g, float start_c, float setpoint, float seconds)
{
    pid_set_gains(&g);
    pid_reset_state();
    plant_t p; plant_init(&p, start_c);

    run_t r = { .peak = start_c, .final = start_c, .settle_s = -1.0f, .reached = false };
    float meas = start_c;
    const int steps = (int)(seconds / DT);

    for (int i = 0; i < steps; i++) {
        const float duty = pid_step(setpoint, meas, DT, 0.0f);
        CHECK(duty >= 0.0f && duty <= 1.0f);
        meas = plant_step(&p, duty);
        if (meas > r.peak) r.peak = meas;
        if (!r.reached && meas >= setpoint - 0.5f) {
            r.reached = true;
            r.settle_s = i * DT;
        }
    }
    r.final = meas;
    return r;
}

/* ---- the tests that matter ---------------------------------------------- */

static void test_cold_start_does_not_overshoot_the_cutoff(void)
{
    /* THE test. 93 C setpoint, 100 C cutoff: 7 C of headroom. If the shipped
     * gains overshoot past that, the machine faults on every warm-up. */
    run_t r = run_to_setpoint(SHIPPED, 20.0f, 93.0f, 900.0f);
    printf("  cold start: peak %.2f C, final %.2f C, reached at %.0f s\n",
           (double)r.peak, (double)r.final, (double)r.settle_s);
    CHECK(r.reached);
    CHECK(r.peak < 100.0f);              /* must not reach the cutoff */
    CHECK(fabsf(r.final - 93.0f) < 2.0f);
}

static void test_settles_close_to_setpoint(void)
{
    /* Integral action must remove steady-state error. Without it the loop
     * parks below setpoint forever, because holding temperature needs real
     * duty and proportional-only cannot produce it at zero error. */
    run_t r = run_to_setpoint(SHIPPED, 85.0f, 93.0f, 1200.0f);
    printf("  warm start: final %.2f C (error %+.2f)\n",
           (double)r.final, (double)(r.final - 93.0f));
    CHECK(fabsf(r.final - 93.0f) < 1.0f);
}

static void test_no_windup_after_long_saturation(void)
{
    /* A cold boiler sits at full duty for well over a minute. If the integral
     * accumulates freely during that time it holds the element on long past
     * setpoint. Compare against a run that starts already warm: the peak
     * overshoot should not be much worse for the cold one. */
    run_t cold = run_to_setpoint(SHIPPED, 20.0f, 93.0f, 900.0f);
    run_t warm = run_to_setpoint(SHIPPED, 88.0f, 93.0f, 900.0f);
    const float extra = (cold.peak - 93.0f) - (warm.peak - 93.0f);
    printf("  overshoot cold %.2f C vs warm %.2f C (windup cost %+.2f)\n",
           (double)(cold.peak - 93.0f), (double)(warm.peak - 93.0f), (double)extra);
    CHECK(extra < 3.0f);
}

static void test_derivative_on_measurement_no_setpoint_kick(void)
{
    /* Differentiating the error would spike the output the instant the
     * setpoint moves. A temperature profile (M7) moves it continuously, so
     * this must be derivative-on-measurement. Same measurement, different
     * setpoint step: the outputs must differ only by the proportional term. */
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    pid_step(90.0f, 90.0f, DT, 0.0f);           /* settle with zero error */
    const float d_small = pid_step(90.5f, 90.0f, DT, 0.0f);

    pid_set_gains(&g); pid_reset_state();
    pid_step(90.0f, 90.0f, DT, 0.0f);
    const float d_big = pid_step(95.0f, 90.0f, DT, 0.0f);

    /* A 4.5 C larger setpoint step should raise the output by about
     * kp * 4.5 = 0.225, not by a derivative spike. */
    const float diff = d_big - d_small;
    printf("  setpoint step +0.5 -> %.4f, +5.0 -> %.4f, diff %.4f (kp*4.5 = %.4f)\n",
           (double)d_small, (double)d_big, (double)diff, (double)(g.kp * 4.5f));
    CHECK(fabsf(diff - g.kp * 4.5f) < 0.02f);
}

static void test_derivative_brakes_on_a_rising_measurement(void)
{
    /* The mechanism that absorbs ~7 C of stored-energy overshoot: a fast rise
     * must reduce output even while the error is still positive. */
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    pid_step(93.0f, 85.0f, DT, 0.0f);
    const float steady = pid_step(93.0f, 85.0f, DT, 0.0f);

    pid_set_gains(&g); pid_reset_state();
    pid_step(93.0f, 85.0f, DT, 0.0f);
    const float rising = pid_step(93.0f, 85.5f, DT, 0.0f);   /* +2 C/s */

    printf("  steady %.4f vs rising %.4f — derivative brakes by %.4f\n",
           (double)steady, (double)rising, (double)(steady - rising));
    CHECK(rising < steady);
}

static void test_feed_forward_adds_outside_the_integral(void)
{
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    const float without = pid_step(93.0f, 93.0f, DT, 0.0f);
    pid_reset_state();
    const float with = pid_step(93.0f, 93.0f, DT, 0.3f);
    CHECK(fabsf((with - without) - 0.3f) < 1e-4f);
}

static void test_output_always_bounded(void)
{
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    /* Absurd inputs must still produce a legal duty — this value drives mains. */
    CHECK(pid_step(93.0f, -500.0f, DT, 0.0f) <= 1.0f);
    CHECK(pid_step(93.0f, 5000.0f, DT, 0.0f) >= 0.0f);
    CHECK(pid_step(93.0f, 90.0f, 0.0f, 0.0f) >= 0.0f);      /* dt = 0 */
    CHECK(pid_step(93.0f, 90.0f, 999.0f, 0.0f) <= 1.0f);    /* absurd dt */
    CHECK(!isnan(pid_step(93.0f, NAN, DT, 0.0f)));
    CHECK(!isnan(pid_step(NAN, 90.0f, DT, 0.0f)));
}

static void test_reset_clears_the_integral(void)
{
    /* Accumulate with a SMALL error, so the output never saturates and the
     * integral is actually allowed to build. A large error saturates, and
     * conditional integration then correctly refuses to integrate at all —
     * which would make this test compare two zeroes and pass vacuously. */
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    for (int i = 0; i < 2000; i++) pid_step(93.0f, 92.0f, DT, 0.0f);
    const float wound = pid_step(93.0f, 92.0f, DT, 0.0f);
    pid_reset_state();
    const float fresh = pid_step(93.0f, 92.0f, DT, 0.0f);
    printf("  1 C error: wound-up %.4f vs after reset %.4f\n",
           (double)wound, (double)fresh);
    CHECK(wound > fresh + 0.05f);          /* the integral really did build */
    CHECK(fabsf(fresh - g.kp * 1.0f) < 1e-3f);  /* fresh is proportional only */
}

/* ---- the steam override selector ---------------------------------------- */

static void test_steam_limit_shape(void)
{
    /* Full permission with headroom, zero at the ceiling, linear between. */
    CHECK(pid_headroom_limit(20.0f, 140.0f, PID_STEAM_BAND_C) == 1.0f);
    CHECK(pid_headroom_limit(140.0f - PID_STEAM_BAND_C, 140.0f, PID_STEAM_BAND_C) == 1.0f);
    CHECK(pid_headroom_limit(140.0f, 140.0f, PID_STEAM_BAND_C) == 0.0f);
    CHECK(pid_headroom_limit(150.0f, 140.0f, PID_STEAM_BAND_C) == 0.0f);      /* already over */
    const float half = pid_headroom_limit(140.0f - PID_STEAM_BAND_C / 2.0f, 140.0f, PID_STEAM_BAND_C);
    CHECK(fabsf(half - 0.5f) < 1e-3f);
}

/* ---- the uncontrolled-probe selector ------------------------------------- */

static void test_each_mode_throttles_the_other_probe(void)
{
    /* Brew mode watches the STEAM probe: it races 68 C ahead and would trip its
     * own ceiling before brew reached setpoint. */
    CHECK(pid_uncontrolled_limit(false, 20.0f, SAFETY_STEAM_MAX_BREW_C, 135.0f, SAFETY_MAX_STEAM_C) < 0.5f);   /* steam near 140 */
    CHECK(pid_uncontrolled_limit(false, 95.0f, SAFETY_STEAM_MAX_BREW_C, 60.0f, SAFETY_MAX_STEAM_C) == 1.0f);  /* steam far off */

    /* Steam mode watches the BREW probe. This used to return a flat 1.0, which
     * left the bottom probe with nothing but a hard latching cutoff. */
    CHECK(pid_uncontrolled_limit(true, 138.0f, SAFETY_STEAM_MAX_BREW_C, 130.0f, SAFETY_MAX_STEAM_C) < 0.5f);   /* brew near 140 */
    CHECK(pid_uncontrolled_limit(true, 95.0f, SAFETY_STEAM_MAX_BREW_C, 130.0f, SAFETY_MAX_STEAM_C) == 1.0f);  /* brew far off */
}

static void test_the_two_bands_are_not_interchangeable(void)
{
    /* The asymmetry is physical, not arbitrary, and getting it backwards is a
     * silent mistuning rather than a crash.
     *
     * Brewing has the steam probe racing AHEAD, so throttling must start far
     * out — 65 C below the ceiling. Steaming has the brew probe LAGGING in from
     * below, so the same wide band would begin throttling around 75 C and
     * cripple every warm-up. */
    CHECK(PID_BREW_BAND_C < PID_STEAM_BAND_C);

    /* A brew probe at 75 C during steaming is nowhere near trouble and must not
     * be throttled at all — the failure the wide band would cause. */
    CHECK(pid_uncontrolled_limit(true, 75.0f, SAFETY_STEAM_MAX_BREW_C, 120.0f, SAFETY_MAX_STEAM_C) == 1.0f);
}

static void test_a_soaking_boiler_eases_instead_of_latching(void)
{
    /* Defect 2, as behaviour rather than as a constant. Both probes converge as
     * the boiler soaks at steam temperature; as the bottom one closes on its
     * ceiling the duty must fall away smoothly and reach zero before the
     * interlock does, so the machine backs off instead of faulting. */
    float last = 2.0f;
    for (float brew = 120.0f; brew <= 141.0f; brew += 1.0f) {
        const float lim = pid_uncontrolled_limit(true, brew, SAFETY_STEAM_MAX_BREW_C, 130.0f, SAFETY_MAX_STEAM_C);
        CHECK(lim <= last);                     /* monotonically decreasing */
        last = lim;
    }
    CHECK(pid_uncontrolled_limit(true, SAFETY_STEAM_MAX_BREW_C, SAFETY_STEAM_MAX_BREW_C, 130.0f, SAFETY_MAX_STEAM_C) == 0.0f);
    /* Zero duty must arrive AT the ceiling, not after it. */
    CHECK(pid_uncontrolled_limit(true, SAFETY_STEAM_MAX_BREW_C - 0.5f,
                                 SAFETY_STEAM_MAX_BREW_C, 130.0f,
                                 SAFETY_MAX_STEAM_C) > 0.0f);
}

static void test_the_selector_uses_the_ARMED_ceiling(void)
{
    /* Found while arming the steam-commissioning limits on real hardware: the
     * selector read the compiled-in 140 C while safety.c was enforcing 125 C.
     * The throttle would not have begun easing until 15 C AFTER the fault had
     * already latched — inert exactly when it was most needed.
     *
     * A brew probe at 118 C is comfortable against a 140 C ceiling and in real
     * trouble against a 125 C one, and the selector must say so. */
    CHECK(pid_uncontrolled_limit(true, 118.0f, 140.0f, 130.0f, 140.0f) == 1.0f);
    CHECK(pid_uncontrolled_limit(true, 118.0f, 125.0f, 130.0f, 140.0f) <  1.0f);

    /* Same for the steam probe while brewing. */
    CHECK(pid_uncontrolled_limit(false, 93.0f, 100.0f, 100.0f, 140.0f) <  1.0f);
    CHECK(pid_uncontrolled_limit(false, 93.0f, 100.0f,  60.0f, 140.0f) == 1.0f);
}

static void test_a_missing_reading_grants_nothing(void)
{
    /* Either probe absent means no permission, in either mode. */
    CHECK(pid_uncontrolled_limit(true, NAN, SAFETY_STEAM_MAX_BREW_C, 130.0f, SAFETY_MAX_STEAM_C) == 0.0f);
    CHECK(pid_uncontrolled_limit(false, 93.0f, SAFETY_STEAM_MAX_BREW_C, NAN, SAFETY_MAX_STEAM_C)  == 0.0f);
}

static void test_steam_limit_refuses_without_a_reading(void)
{
    /* No reading is not permission. */
    CHECK(pid_headroom_limit(NAN, 140.0f, PID_STEAM_BAND_C) == 0.0f);
}

static void test_selector_prevents_the_measured_failure(void)
{
    /* The real run: at full duty the element-side probe ran 68 C ahead and hit
     * its 140 C ceiling while brew was still 20 C below setpoint, so brew mode
     * could never reach setpoint. Model that gradient and check the selector
     * keeps steam under the ceiling all the way to setpoint. */
    pid_gains_t g = SHIPPED;
    pid_set_gains(&g); pid_reset_state();
    plant_t p; plant_init(&p, 20.0f);

    float meas = 20.0f, peak_steam = 20.0f, gradient = 0.0f;
    bool reached = false;
    for (int i = 0; i < 7200; i++) {                     /* 30 minutes */
        const float want  = pid_step(93.0f, meas, DT, 0.0f);
        const float steam = meas + gradient;
        if (steam > peak_steam) peak_steam = steam;

        const float limit   = pid_headroom_limit(steam, 140.0f, PID_STEAM_BAND_C);
        const float applied = want < limit ? want : limit;

        /* Gradient tracks the duty ACTUALLY APPLIED, with a short lag — the
         * element side responds fast, which is the whole problem. Driving it
         * from the requested duty instead leaves it pinned at 68 C forever
         * even while the limiter is throttling, which is a model bug that
         * makes the selector look broken when it is working. */
        gradient += ((68.0f * applied) - gradient) * DT / 8.0f;
        meas = plant_step(&p, applied);
        if (meas >= 92.5f) reached = true;
    }
    printf("  with selector: peak steam %.1f C, brew reached setpoint: %s\n",
           (double)peak_steam, reached ? "yes" : "NO");
    CHECK(peak_steam < 140.0f);   /* must not trip the interlock */
    CHECK(reached);               /* and must still get there */
}

/* ---- steam mode -----------------------------------------------------------
 *
 * THERE IS DELIBERATELY NO CLOSED-LOOP STEAM TEST HERE, and that is a finding
 * rather than an omission.
 *
 * A steam plant was built from the same measured pieces as the selector test
 * above — plant_t's 18 s transport delay plus the 68 C element-side gradient
 * tracking applied duty with an 8 s lag — and used to rank candidate gain sets.
 * It ranked them BACKWARDS. It said raising kp cut the overshoot monotonically;
 * on the machine that change latched overtemp_steam at 140.25 C.
 *
 * The defect is structural: in the model the steam reading is
 * brew + 68 * duty, so cutting duty makes the reading FALL immediately. The
 * real probe keeps climbing after the heater is off — 128 -> 140.25 C with duty
 * at zero — because the overshoot is stored-energy coast. A model with no coast
 * cannot rank anything whose whole difficulty is coast.
 *
 * So steam gains are chosen by measurement (see config.c) and only their
 * DIRECTION is asserted below. A model-based test here would pass while being
 * wrong, which is worse than having none.
 *
 * sim_model.h is no better: its steam probe is boiler + a fixed 10 C bias with
 * no duty coupling at all.
 */

static void test_steam_gains_are_deliberately_not_the_brew_gains(void)
{
    /* Direction only, from hardware. kd is the anticipation that cuts the
     * heater early enough to absorb the coast; halving it moved the cut from
     * 117 C to 128 C and put the machine into overtemp_steam. The defaults are
     * the only place that intent is recorded, so "make them consistent" needs
     * to fail here. */
    philcoino_config_t c;
    config_set_defaults(&c);
    CHECK(c.pid_steam_kd > c.pid_kd);    /* MORE anticipation, not less */
    CHECK(c.pid_steam_kp == c.pid_kp);   /* kp was tried both ways; neither helped */
}

static void test_antiwindup_respects_an_external_limit(void)
{
    /* The bug this closes. The steam override can cap duty at ~0.6 for minutes
     * during a cold start. Plain pid_step() sees its own output below 1.0,
     * concludes it is not saturated, and integrates the whole time — while the
     * boiler only ever receives the capped value. On the real machine that
     * overshot to 98 C against a 100 C cutoff and then held 2.4 C high.
     *
     * With the limit passed in, the integral must stop growing once the output
     * is against the REAL ceiling. */
    pid_gains_t g = SHIPPED;
    const float LIMIT = 0.6f;

    /* Error must sit in the window where the PID's OWN output lands between the
     * external limit and 1.0 — with kp 0.05 that is 12-20 C. Outside it, the
     * proportional term alone exceeds both ceilings and integration is blocked
     * either way, so the two cases are indistinguishable. On the real cold
     * start this window was roughly brew 73-81 C, about 30 seconds. */
    pid_set_gains(&g); pid_reset_state();
    for (int i = 0; i < 800; i++) {          /* 200 s at a 15 C error */
        const float d = pid_step_limited(93.0f, 78.0f, DT, 0.0f, LIMIT);
        CHECK(d <= LIMIT + 1e-6f);           /* never exceeds the ceiling */
    }
    /* Let the derivative filter settle before reading the output, otherwise the
     * 33 C measurement jump dominates and clamps both cases to zero — which
     * would make this test pass or fail for reasons unrelated to the integral. */
    for (int i = 0; i < 60; i++) pid_step_limited(93.0f, 92.0f, DT, 0.0f, LIMIT);
    const float aware = pid_step_limited(93.0f, 92.0f, DT, 0.0f, LIMIT);

    pid_set_gains(&g); pid_reset_state();
    for (int i = 0; i < 800; i++) {
        pid_step(93.0f, 78.0f, DT, 0.0f);    /* unaware of any ceiling */
    }
    for (int i = 0; i < 60; i++) pid_step(93.0f, 92.0f, DT, 0.0f);
    const float unaware = pid_step(93.0f, 92.0f, DT, 0.0f);

    printf("  1 C error after a capped approach: limit-aware %.3f, unaware %.3f\n",
           (double)aware, (double)unaware);
    CHECK(aware < unaware);      /* less wound up */
    CHECK(aware <= LIMIT);
}

int main(void)
{
    printf("PID against the measured plant (18 s dead time, 1350 J/K):\n");
    test_cold_start_does_not_overshoot_the_cutoff();
    test_settles_close_to_setpoint();
    test_no_windup_after_long_saturation();
    test_derivative_on_measurement_no_setpoint_kick();
    test_derivative_brakes_on_a_rising_measurement();
    test_feed_forward_adds_outside_the_integral();
    test_output_always_bounded();
    test_reset_clears_the_integral();
    test_antiwindup_respects_an_external_limit();
    test_steam_limit_shape();
    test_each_mode_throttles_the_other_probe();
    test_the_two_bands_are_not_interchangeable();
    test_a_soaking_boiler_eases_instead_of_latching();
    test_the_selector_uses_the_ARMED_ceiling();
    test_a_missing_reading_grants_nothing();
    test_steam_limit_refuses_without_a_reading();
    test_selector_prevents_the_measured_failure();
    test_steam_gains_are_deliberately_not_the_brew_gains();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("pid: all checks passed\n");
    return 0;
}
