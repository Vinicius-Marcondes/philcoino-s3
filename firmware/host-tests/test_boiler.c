/* Tests for the simulated boiler.
 *
 * The simulator is what M0 is verified against, so if it is wrong the whole
 * milestone is verified against a lie. These check it behaves like a boiler:
 * warms under power, cools without, settles somewhere sane, never goes NaN.
 */

#include "sim_model.h"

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

/* Run the model for a wall-clock duration at a fixed actuator state. */
static void run(sim_state_t *s, float seconds, bool heater, uint8_t pump)
{
    for (float t = 0.0f; t < seconds; t += 0.1f) {
        sim_model_advance(s, 0.1f, heater, pump);
    }
}

static void test_starts_at_ambient(void)
{
    sim_state_t s;
    sim_model_init(&s);
    CHECK(fabsf(s.t_boiler_c - SIM_AMBIENT_C) < 0.01f);
    CHECK(fabsf(s.t_brew_sensor_c - SIM_AMBIENT_C) < 0.01f);
    CHECK(s.weight_g == 0.0f);
}

static void test_warms_under_power(void)
{
    sim_state_t s;
    sim_model_init(&s);
    run(&s, 60.0f, true, 0);

    /* MEASURED on the real machine: 0.63 C/s at full duty, so 60 s from 20 C
     * lands near 58 C once losses are counted. The earlier 644 J/K estimate
     * predicted >80 C here and was half the truth — this assertion is what
     * caught the simulator still carrying the wrong number. Generous band:
     * checking the model is in the right ballpark, not the arithmetic. */
    CHECK(s.t_boiler_c > 48.0f);
    CHECK(s.t_boiler_c < 70.0f);
}

static void test_sensor_lags_the_metal(void)
{
    sim_state_t s;
    sim_model_init(&s);
    run(&s, 10.0f, true, 0);

    /* The whole point of modelling the ungrounded probe: it must read behind
     * the metal while the metal is climbing. If this ever passes trivially,
     * the lag has been lost and M2's tuning would be done against a fiction. */
    CHECK(s.t_brew_sensor_c < s.t_boiler_c);
    CHECK(s.t_brew_sensor_c > SIM_AMBIENT_C);
}

static void test_top_probe_reads_high_while_heating(void)
{
    sim_state_t s;
    sim_model_init(&s);
    run(&s, 30.0f, true, 0);
    /* Near the element, so hotter than the bottom — the reason the two
     * sensors need independent offsets. */
    CHECK(s.t_steam_sensor_c > s.t_brew_sensor_c);
}

static void test_cools_without_power(void)
{
    sim_state_t s;
    sim_model_init(&s);
    run(&s, 60.0f, true, 0);
    const float hot = s.t_boiler_c;
    run(&s, 120.0f, false, 0);
    CHECK(s.t_boiler_c < hot);
    CHECK(s.t_boiler_c > SIM_AMBIENT_C);   /* 2 min is nowhere near cold */
}

static void test_settles_at_equilibrium(void)
{
    sim_state_t s;
    sim_model_init(&s);
    /* Left on indefinitely it must converge, not diverge: equilibrium is where
     * element power equals loss, 850 / 0.55 + 20 = ~1565 C. Absurd for a real
     * machine, which is exactly why the safety cutoffs exist — but the model
     * must be bounded rather than run away to infinity. */
    run(&s, 20000.0f, true, 0);
    CHECK(!isnan(s.t_boiler_c));
    CHECK(s.t_boiler_c < 1600.0f);
}

static void test_pump_accumulates_weight(void)
{
    sim_state_t s;
    sim_model_init(&s);

    run(&s, 10.0f, false, 0);
    CHECK(s.weight_g == 0.0f);          /* pump off, nothing in the cup */

    run(&s, 10.0f, false, 80);
    CHECK(s.weight_g > 0.0f);

    /* 80 % of 2.5 g/s for 10 s = 20 g. */
    CHECK(fabsf(s.weight_g - 20.0f) < 1.0f);
}

static void test_rejects_bad_dt(void)
{
    sim_state_t s;
    sim_model_init(&s);
    const float before = s.t_boiler_c;

    sim_model_advance(&s, 0.0f, true, 0);
    sim_model_advance(&s, -5.0f, true, 0);
    sim_model_advance(&s, NAN, true, 0);

    CHECK(s.t_boiler_c == before);
    CHECK(!isnan(s.t_boiler_c));
}

int main(void)
{
    test_starts_at_ambient();
    test_warms_under_power();
    test_sensor_lags_the_metal();
    test_top_probe_reads_high_while_heating();
    test_cools_without_power();
    test_settles_at_equilibrium();
    test_pump_accumulates_weight();
    test_rejects_bad_dt();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("boiler: all checks passed\n");
    return 0;
}
