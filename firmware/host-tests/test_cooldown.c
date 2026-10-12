/* Cooldown stop-law tests.
 *
 * The one that matters is the first: against a plant whose probe trails the
 * water, a stop at the threshold lands well under setpoint and the predictive
 * stop does not. That is the whole reason the module exists, and nothing on
 * the bench catches a regression in it short of pulling a cold shot.
 *
 * The plant is deliberately crude and is NOT a model of this boiler — the
 * numbers that matter here are relationships (lead matched to lag), not
 * figures. Water cools exponentially toward the tank while the pump runs and
 * holds when it stops; the probe sees it through a dead time plus a first-order
 * lag, quantised to the MAX6675's 0.25 C.
 */

#include "cooldown.h"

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

#define TICK_MS   250u    /* the real control period */
#define TARGET    93.0f

/* Plant. D + TAU is the coast a matched lead has to predict: 10 s, the
 * shipped default. */
#define PLANT_DEAD_MS   4000u
#define PLANT_TAU_S     6.0f
#define PLANT_K         0.0045f   /* ~0.5 C/s at 130 C against 20 C water */
#define PLANT_TANK_C    20.0f
#define DELAY_TICKS     (PLANT_DEAD_MS / TICK_MS)

typedef struct {
    float water_c;
    float probe_c;                 /* unquantised */
    float hist[DELAY_TICKS];       /* water, DELAY_TICKS ago, ring buffer */
    unsigned head;
} plant_t;

static void plant_init(plant_t *p, float c)
{
    p->water_c = c;
    p->probe_c = c;
    for (unsigned i = 0; i < DELAY_TICKS; i++) p->hist[i] = c;
    p->head = 0;
}

static float plant_step(plant_t *p, int pumping)
{
    const float dt = TICK_MS / 1000.0f;
    if (pumping) p->water_c -= PLANT_K * (p->water_c - PLANT_TANK_C) * dt;
    const float delayed = p->hist[p->head];
    p->hist[p->head] = p->water_c;
    p->head = (p->head + 1) % DELAY_TICKS;
    p->probe_c += (delayed - p->probe_c) * dt / PLANT_TAU_S;
    return floorf(p->probe_c * 4.0f) / 4.0f;
}

typedef struct {
    cool_result_t result;
    float stop_probe_c;
    float landed_c;       /* lowest probe reading in the 60 s after the stop */
} run_t;

static run_t run_plant(float from_c, float lead_s)
{
    plant_t p;
    plant_init(&p, from_c);
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, from_c, now);

    run_t r = { COOL_RUNNING, 0, 0 };
    float reading = from_c;
    while (r.result == COOL_RUNNING) {
        now += TICK_MS;
        reading  = plant_step(&p, 1);
        r.result = cooldown_update(&c, reading, now, TARGET, lead_s);
    }
    r.stop_probe_c = reading;
    r.landed_c     = reading;
    for (unsigned i = 0; i < 60000u / TICK_MS; i++) {
        const float t = plant_step(&p, 0);
        if (t < r.landed_c) r.landed_c = t;
    }
    return r;
}

static void test_predictive_stop_lands_on_setpoint(void)
{
    const float starts[] = { 130.0f, 120.0f, 110.0f };
    for (unsigned i = 0; i < sizeof starts / sizeof starts[0]; i++) {
        const run_t r = run_plant(starts[i], 10.0f);
        CHECK(r.result == COOL_PREDICTED);
        /* Stopped while the probe still read well above — that is the point. */
        CHECK(r.stop_probe_c > TARGET + 1.0f);
        if (fabsf(r.landed_c - TARGET) > 1.0f) {
            printf("FAIL from %.0f: landed %.2f, want %.2f +/- 1\n",
                   (double)starts[i], (double)r.landed_c, (double)TARGET);
            g_failures++;
        }
    }
}

/* The behaviour this replaced, kept as a test so the reason stays visible:
 * stopping when the probe reaches the target undershoots by the whole coast. */
static void test_threshold_stop_undershoots(void)
{
    const run_t r = run_plant(120.0f, 0.0f);
    CHECK(r.result == COOL_REACHED);
    CHECK(r.stop_probe_c <= TARGET);
    CHECK(r.landed_c < TARGET - 2.0f);
}

static void test_not_armed_in_the_first_seconds(void)
{
    /* A step large enough that the very first rate estimate predicts far past
     * the target. It must wait out COOLDOWN_ARM_MS regardless. */
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, 130.0f, now);
    for (uint32_t t = TICK_MS; t < COOLDOWN_ARM_MS; t += TICK_MS) {
        CHECK(cooldown_update(&c, 125.0f, now + t, 120.0f, 10.0f) == COOL_RUNNING);
    }
}

static void test_quantisation_noise_does_not_stop_it(void)
{
    /* Flickering one 0.25 C step either way, 2 C above target, for 15 s. */
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, 100.0f, now);
    for (unsigned i = 1; i <= 60; i++) {
        const float t = (i & 1) ? 99.75f : 100.0f;
        CHECK(cooldown_update(&c, t, now + i * TICK_MS, 98.0f, 10.0f) == COOL_RUNNING);
    }
}

static void test_rising_never_stops_early(void)
{
    /* A probe going the wrong way must never be read as "nearly there". */
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, 100.0f, now);
    for (unsigned i = 1; i <= 60; i++) {
        const cool_result_t r =
            cooldown_update(&c, 100.0f + 0.1f * (float)i, now + i * TICK_MS, 95.0f, 30.0f);
        CHECK(r != COOL_PREDICTED && r != COOL_REACHED);
    }
    CHECK(cooldown_rate(&c) > 0.0f);
    CHECK(cooldown_predicted_c(&c, 106.0f, 30.0f) == 106.0f);
}

static void test_timeout(void)
{
    /* Falling, but too slowly to arrive: 0.15 C/s from 130, enough to keep the
     * stall clock happy and nowhere near enough to reach 93 in 90 s. */
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, 130.0f, now);
    cool_result_t r = COOL_RUNNING;
    uint32_t t = 0;
    while (r == COOL_RUNNING && t < 2 * COOLDOWN_MAX_MS) {
        t += TICK_MS;
        r = cooldown_update(&c, 130.0f - 0.15f * (float)t / 1000.0f, now + t, TARGET, 10.0f);
    }
    CHECK(r == COOL_TIMEOUT);
    CHECK(t == COOLDOWN_MAX_MS);
}

static void test_stall(void)
{
    cooldown_t c;
    uint32_t now = 1000;
    cooldown_begin(&c, 120.0f, now);
    cool_result_t r = COOL_RUNNING;
    uint32_t t = 0;
    while (r == COOL_RUNNING && t < COOLDOWN_MAX_MS) {
        t += TICK_MS;
        r = cooldown_update(&c, 120.0f, now + t, TARGET, 10.0f);
    }
    CHECK(r == COOL_STALL);
    CHECK(t == COOLDOWN_STALL_MS);
}

int main(void)
{
    test_predictive_stop_lands_on_setpoint();
    test_threshold_stop_undershoots();
    test_not_armed_in_the_first_seconds();
    test_quantisation_noise_does_not_stop_it();
    test_rising_never_stops_early();
    test_timeout();
    test_stall();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("cooldown: all checks passed\n");
    return 0;
}
