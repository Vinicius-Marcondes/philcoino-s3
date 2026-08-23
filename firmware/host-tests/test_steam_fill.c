/* Steam water fill (DreamSteam) logic tests.
 *
 * Three of these guard failures that would have been real on this machine and
 * are invisible from the code alone:
 *
 *   1. WARM-UP FROM COLD. A cold boiler reads low pressure for the obvious
 *      reason, so a bare pressure trigger injects continuously all the way up
 *      and spends the whole session budget before there is any steam. That is
 *      what the temperature gate is for, and it is tested from 20 C upwards.
 *   2. THE CONTAMINATED READING. The transducer sits between pump and boiler,
 *      so a running pump raises the reading it is triggered by. Without the
 *      dose-then-settle cycle the feature chatters at the control rate and
 *      delivers nothing. Tested by pushing the pressure UP mid-dose.
 *   3. THE UNBOUNDED PUMP. Upstream has no budget and this machine has no water
 *      level sensor. The budget must latch, must stay latched, and must cut a
 *      dose short at the crossing rather than after it.
 *
 * Timings are driven by an explicit clock, so a 60 s budget is spent in
 * microseconds.
 */

#include "steam_fill.h"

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

#define TICK_MS   250u    /* the real control period */
#define SETPOINT  130.0f
#define HOT       130.0f  /* at setpoint: steaming */
#define LOW_BAR   0.4f    /* tap open  */
#define HIGH_BAR  1.7f    /* sealed at 130 C — saturation. Only 0.2 bar over the
                           * shipped threshold, which is the whole margin. */

static philcoino_config_t cfg_defaults(void)
{
    philcoino_config_t c;
    config_set_defaults(&c);
    config_clamp(&c);
    return c;
}

/* Defaults with the feature switched on, the way an operator would — and ONLY
 * the switch. The thresholds stay at their shipped values so these tests track
 * the real defaults instead of a set chosen to make them pass. */
static philcoino_config_t cfg_enabled(void)
{
    philcoino_config_t c = cfg_defaults();
    c.steam_fill_pct = 3;
    config_clamp(&c);
    return c;
}

/* Run the loop at the real cadence and report what happened. */
typedef struct {
    uint32_t now_ms;
    uint32_t dosing_ms;   /* time spent with the pump commanded on */
    int      dose_starts; /* rising edges                          */
    uint8_t  last_pct;
} run_t;

static void run(run_t *r, steam_fill_t *s, const philcoino_config_t *cfg,
                uint32_t for_ms, bool pressure_ok, float bar, float steam_c)
{
    const uint32_t end = r->now_ms + for_ms;
    while (r->now_ms < end) {
        const uint8_t pct = steam_fill_update(s, cfg, r->now_ms, true,
                                              pressure_ok, bar, steam_c, SETPOINT);
        if (pct > 0) {
            r->dosing_ms += TICK_MS;
            if (r->last_pct == 0) {
                r->dose_starts++;
            }
        }
        r->last_pct = pct;
        r->now_ms  += TICK_MS;
    }
}

/* ------------------------------------------------------------------------- */

static void test_ships_off(void)
{
    philcoino_config_t c = cfg_defaults();
    CHECK(c.steam_fill_pct == 0);

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 120000u, true, LOW_BAR, HOT);

    /* Every gate open except the switch, and still nothing. */
    CHECK(r.dose_starts == 0);
    CHECK(r.dosing_ms == 0);
}

static void test_doses_when_hot_and_pressure_low(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};

    run(&r, &s, &c, 30000u, true, LOW_BAR, HOT);

    CHECK(r.dose_starts > 0);
    CHECK(r.last_pct == 0 || r.last_pct == 3);
    /* Duty is dose/(dose+settle) = 1.5/3.5, so about 43% of 30 s. Loose bounds:
     * the point is that it doses repeatedly and does not run continuously. */
    CHECK(r.dosing_ms > 9000u);
    CHECK(r.dosing_ms < 16000u);
}

static void test_first_dose_waits_for_a_settle_window(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    /* Entering steam does not license an immediate dose: the reading in hand
     * was taken before the mode started. */
    for (uint32_t now = 0; now < STEAM_FILL_SETTLE_MS; now += TICK_MS) {
        CHECK(steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0);
    }
    CHECK(steam_fill_update(&s, &c, STEAM_FILL_SETTLE_MS, true, true,
                            LOW_BAR, HOT, SETPOINT) == 3);
}

static void test_cold_boiler_never_doses(void)
{
    /* Failure 1. Warm-up from 20 C with the pressure trigger wide open. */
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};

    for (float t = 20.0f; t < SETPOINT - STEAM_FILL_HOT_BAND_C; t += 1.0f) {
        run(&r, &s, &c, 1000u, true, 0.0f, t);
    }
    CHECK(r.dose_starts == 0);
    CHECK(s.spent_ms == 0);

    /* And it wakes up once the boiler is actually making steam. */
    run(&r, &s, &c, 10000u, true, LOW_BAR, HOT);
    CHECK(r.dose_starts > 0);
}

static void test_hot_band_edge(void)
{
    philcoino_config_t c = cfg_enabled();
    const float just_cold = SETPOINT - STEAM_FILL_HOT_BAND_C - 0.1f;
    const float just_hot  = SETPOINT - STEAM_FILL_HOT_BAND_C + 0.1f;

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 20000u, true, LOW_BAR, just_cold);
    CHECK(r.dose_starts == 0);

    steam_fill_reset(&s);
    run_t r2 = {0};
    run(&r2, &s, &c, 20000u, true, LOW_BAR, just_hot);
    CHECK(r2.dose_starts > 0);
}

static void test_sealed_boiler_at_setpoint_never_doses(void)
{
    /* Deviation 1, the one that would have shipped broken had Gaggiuino's
     * 2.0 bar been copied: at 130 C a SEALED boiler sits at ~1.7 bar, which is
     * below their trigger and above ours. */
    philcoino_config_t c = cfg_enabled();
    CHECK(c.steam_fill_on_bar < HIGH_BAR);

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 60000u, true, HIGH_BAR, HOT);
    CHECK(r.dose_starts == 0);
}

static void test_pressure_rising_during_a_dose_does_not_end_it(void)
{
    /* Failure 2. The transducer reads pump discharge while the pump runs, so a
     * dose must be ended by its clock, never by the reading. */
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    uint32_t now = 0;
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0) {
        now += TICK_MS;
        CHECK(now < 10000u);
    }
    const uint32_t dose_started = now;

    /* Pump on: the reading shoots up past the threshold, as it does on the
     * machine. The dose must survive it. */
    for (now += TICK_MS; now < dose_started + 1000u; now += TICK_MS) {
        CHECK(steam_fill_update(&s, &c, now, true, true, 8.0f, HOT, SETPOINT) == 3);
    }
    /* ...and must still end on time. */
    CHECK(steam_fill_update(&s, &c, dose_started + 1500u, true, true,
                            8.0f, HOT, SETPOINT) == 0);
    CHECK_EQF(steam_fill_spent_s(&s), 1.5f, 0.26f);
}

static void test_no_rearm_inside_the_settle_window(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    uint32_t now = 0;
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0) {
        now += TICK_MS;
    }
    /* Walk to the end of the dose. */
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) != 0) {
        now += TICK_MS;
    }
    const uint32_t settle_started = now;

    /* Pressure still low the whole time, and still no dose. */
    for (now += TICK_MS; now < settle_started + STEAM_FILL_SETTLE_MS; now += TICK_MS) {
        CHECK(steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0);
    }
    CHECK(steam_fill_update(&s, &c, settle_started + STEAM_FILL_SETTLE_MS, true,
                            true, LOW_BAR, HOT, SETPOINT) == 3);
}

static void test_budget_latches_and_stays_latched(void)
{
    /* Failure 3. */
    philcoino_config_t c = cfg_enabled();
    c.steam_fill_max_s = 5.0f;
    config_clamp(&c);

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 120000u, true, LOW_BAR, HOT);

    CHECK(s.budget_spent);
    /* Cut at the crossing, not after it — one tick of slop, no more. */
    CHECK(r.dosing_ms <= 5000u + TICK_MS);
    CHECK(r.dosing_ms >= 5000u - TICK_MS);

    /* And it does not come back for the rest of the session. */
    const int starts = r.dose_starts;
    run(&r, &s, &c, 120000u, true, LOW_BAR, HOT);
    CHECK(r.dose_starts == starts);
}

static void test_leaving_steam_resets_the_session(void)
{
    philcoino_config_t c = cfg_enabled();
    c.steam_fill_max_s = 5.0f;
    config_clamp(&c);

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 60000u, true, LOW_BAR, HOT);
    CHECK(s.budget_spent);

    /* One tick out of steam mode. */
    CHECK(steam_fill_update(&s, &c, r.now_ms, false, true, LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(!s.budget_spent);
    CHECK(s.spent_ms == 0);
    CHECK(!s.dosing);

    r.now_ms += TICK_MS;
    r.last_pct = 0;
    const int starts = r.dose_starts;
    run(&r, &s, &c, 20000u, true, LOW_BAR, HOT);
    CHECK(r.dose_starts > starts);
}

static void test_mode_change_mid_dose_stops_the_pump(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    uint32_t now = 0;
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0) {
        now += TICK_MS;
    }
    CHECK(s.dosing);
    CHECK(steam_fill_update(&s, &c, now + TICK_MS, false, true,
                            LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(!s.dosing);
}

static void test_no_transducer_no_dose(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};

    run(&r, &s, &c, 60000u, false, LOW_BAR, HOT);
    CHECK(r.dose_starts == 0);

    /* A sensor that comes back earns a fresh settle window before it is
     * believed — machine.c re-primes the filter, so the first sample is a step.
     * The window runs from the LAST bad tick, which is the last moment we know
     * the reading was not to be trusted. */
    const uint32_t last_bad = r.now_ms;
    CHECK(steam_fill_update(&s, &c, last_bad, true, false, LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(steam_fill_update(&s, &c, last_bad + STEAM_FILL_SETTLE_MS - 1u, true,
                            true, LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(steam_fill_update(&s, &c, last_bad + STEAM_FILL_SETTLE_MS, true, true,
                            LOW_BAR, HOT, SETPOINT) == 3);
}

static void test_losing_the_transducer_mid_dose_ends_it(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    uint32_t now = 0;
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0) {
        now += TICK_MS;
    }
    /* The dose runs on its clock, so it finishes — but nothing re-arms after. */
    run_t r = { .now_ms = now + TICK_MS, .last_pct = 3 };
    run(&r, &s, &c, 60000u, false, LOW_BAR, HOT);
    CHECK(r.dose_starts == 0);
    CHECK(!s.dosing);
}

static void test_nan_readings_never_dose(void)
{
    philcoino_config_t c = cfg_enabled();

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 30000u, true, NAN, HOT);
    CHECK(r.dose_starts == 0);

    steam_fill_reset(&s);
    run_t r2 = {0};
    run(&r2, &s, &c, 30000u, true, LOW_BAR, NAN);
    CHECK(r2.dose_starts == 0);
}

static void test_frozen_and_backwards_clocks_start_no_dose(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    /* Frozen at entry: the settle window never elapses. */
    for (int i = 0; i < 100; i++) {
        CHECK(steam_fill_update(&s, &c, 50000u, true, true, LOW_BAR, HOT, SETPOINT) == 0);
    }
    /* Backwards: re-stamp and wait, rather than reading a wrapped subtraction
     * as an eternity of settling. */
    CHECK(steam_fill_update(&s, &c, 10u, true, true, LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(steam_fill_update(&s, &c, 10u + STEAM_FILL_SETTLE_MS - 1u, true, true,
                            LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(steam_fill_update(&s, &c, 10u + STEAM_FILL_SETTLE_MS, true, true,
                            LOW_BAR, HOT, SETPOINT) == 3);
}

static void test_zero_budget_is_off(void)
{
    philcoino_config_t c = cfg_enabled();
    c.steam_fill_max_s = 0.0f;
    config_clamp(&c);

    steam_fill_t s;
    steam_fill_reset(&s);
    run_t r = {0};
    run(&r, &s, &c, 60000u, true, LOW_BAR, HOT);
    CHECK(r.dose_starts == 0);
}

static void test_switching_off_mid_dose_stops_the_pump(void)
{
    philcoino_config_t c = cfg_enabled();
    steam_fill_t s;
    steam_fill_reset(&s);

    uint32_t now = 0;
    while (steam_fill_update(&s, &c, now, true, true, LOW_BAR, HOT, SETPOINT) == 0) {
        now += TICK_MS;
    }
    c.steam_fill_pct = 0;
    CHECK(steam_fill_update(&s, &c, now + TICK_MS, true, true,
                            LOW_BAR, HOT, SETPOINT) == 0);
    CHECK(!s.dosing);
}

static void test_clamps(void)
{
    philcoino_config_t c = cfg_defaults();

    /* Clamped against the CAP, not raised to pump_min_pct — the whole point of
     * this field is to sit below the minimum. */
    c.steam_fill_pct = 200;
    config_clamp(&c);
    CHECK(c.steam_fill_pct == c.pump_cap_pct);

    c.steam_fill_pct = 3;
    config_clamp(&c);
    CHECK(c.steam_fill_pct == 3);
    CHECK(c.steam_fill_pct < c.pump_min_pct);

    c.steam_fill_dose_s = 100.0f;
    c.steam_fill_max_s  = 10000.0f;
    c.steam_fill_on_bar = 99.0f;
    config_clamp(&c);
    CHECK_EQF(c.steam_fill_dose_s, PHILCOINO_STEAM_FILL_DOSE_MAX_S, 0.001f);
    CHECK_EQF(c.steam_fill_max_s,  PHILCOINO_STEAM_FILL_MAX_S, 0.001f);
    CHECK_EQF(c.steam_fill_on_bar, PHILCOINO_TARGET_BAR_MAX, 0.001f);

    c.steam_fill_dose_s = 0.0f;
    c.steam_fill_on_bar = NAN;
    config_clamp(&c);
    CHECK_EQF(c.steam_fill_dose_s, PHILCOINO_STEAM_FILL_DOSE_MIN_S, 0.001f);
    CHECK_EQF(c.steam_fill_on_bar, 0.0f, 0.001f);
}

int main(void)
{
    test_ships_off();
    test_doses_when_hot_and_pressure_low();
    test_first_dose_waits_for_a_settle_window();
    test_cold_boiler_never_doses();
    test_hot_band_edge();
    test_sealed_boiler_at_setpoint_never_doses();
    test_pressure_rising_during_a_dose_does_not_end_it();
    test_no_rearm_inside_the_settle_window();
    test_budget_latches_and_stays_latched();
    test_leaving_steam_resets_the_session();
    test_mode_change_mid_dose_stops_the_pump();
    test_no_transducer_no_dose();
    test_losing_the_transducer_mid_dose_ends_it();
    test_nan_readings_never_dose();
    test_frozen_and_backwards_clocks_start_no_dose();
    test_zero_budget_is_off();
    test_switching_off_mid_dose_stops_the_pump();
    test_clamps();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("steam_fill: all checks passed\n");
    return 0;
}
