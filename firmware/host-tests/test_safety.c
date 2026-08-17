/* Tests for the sensor interlocks.
 *
 * This is the code that decides whether the heater may run. It is worth testing
 * both directions: that each interlock fires when it should, and — just as
 * important — that it does NOT fire during normal operation. An interlock that
 * false-trips gets disabled by a frustrated owner, which is worse than not
 * having it.
 */

#include "safety.h"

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

/* Compares a fault code against an expectation, where NULL means healthy. */
#define CHECK_FAULT(got, want)                                                 \
    do {                                                                       \
        const char *_g = (got), *_w = (want);                                  \
        bool _ok = (_w == NULL) ? (_g == NULL)                                 \
                                : (_g != NULL && strcmp(_g, _w) == 0);         \
        if (!_ok) {                                                            \
            printf("FAIL %s:%d  expected %s, got %s\n", __FILE__, __LINE__,    \
                   _w ? _w : "healthy", _g ? _g : "healthy");                  \
            g_failures++;                                                      \
        }                                                                      \
    } while (0)

static safety_input_t healthy(uint32_t t_ms)
{
    safety_input_t in = {
        .brew_c = 22.0f, .steam_c = 23.0f,
        .brew_open = false, .steam_open = false,
        .read_ok = true, .now_ms = t_ms,
    };
    return in;
}

/* Convenience for the common "a normal reading at time t" call. C will not let
 * us take the address of healthy()'s return value directly. */
static const char *check_healthy(safety_state_t *s, uint32_t t_ms)
{
    safety_input_t in = healthy(t_ms);
    return safety_check(s, &in);
}

/* ---- the happy path, which must stay quiet ---------------------------- */

static void test_normal_operation_is_silent(void)
{
    safety_state_t s; safety_reset(&s);
    for (uint32_t t = 0; t < 60000; t += 250) {
        CHECK_FAULT(check_healthy(&s, t), NULL);
    }
}

static void test_realistic_heatup_does_not_trip(void)
{
    /* 850 W into ~644 J/K is about 1.3 C/s, so ~0.33 C per 250 ms sample.
     * Nowhere near the 50 C jump limit — but worth proving, because a jump
     * threshold set too tight would fault every warm-up. */
    safety_state_t s; safety_reset(&s);
    float temp = 20.0f;
    for (uint32_t t = 0; t < 60000; t += 250) {
        safety_input_t in = healthy(t);
        in.brew_c = temp;
        in.steam_c = temp + 3.0f;
        CHECK_FAULT(safety_check(&s, &in), NULL);
        temp += 0.33f;
    }
    CHECK(temp > 90.0f);   /* we really did simulate a full heat-up */
}

static void test_setpoints_are_below_cutoffs(void)
{
    /* The machine must be able to reach its own targets without faulting.
     * If this ever fails, the cutoffs are wrong, not the test. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 93.0f; in.steam_c = 135.0f;
    CHECK_FAULT(safety_check(&s, &in), NULL);
}

/* ---- each interlock fires ---------------------------------------------- */

static void test_open_circuit(void)
{
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_open = true;
    CHECK_FAULT(safety_check(&s, &in), "tc_open_brew");

    safety_reset(&s);
    in = healthy(1000);
    in.steam_open = true;
    CHECK_FAULT(safety_check(&s, &in), "tc_open_steam");
}

static void test_implausible_absolute(void)
{
    safety_state_t s;

    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 0.0f;                       /* line held low */
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");

    safety_reset(&s);
    in = healthy(1000);
    in.brew_c = -10.0f;
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");

    safety_reset(&s);
    in = healthy(1000);
    in.steam_c = 500.0f;                    /* past the probe's rating */
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");

    safety_reset(&s);
    in = healthy(1000);
    in.brew_c = NAN;
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");
}

static void test_implausible_jump(void)
{
    safety_state_t s; safety_reset(&s);
    check_healthy(&s, 1000);            /* establish a baseline */

    safety_input_t in = healthy(1250);
    in.brew_c = 22.0f + 60.0f;                   /* 60 C in 250 ms */
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");
}

static void test_overtemp(void)
{
    safety_state_t s;

    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 115.0f;
    CHECK_FAULT(safety_check(&s, &in), "overtemp_brew");

    safety_reset(&s);
    in = healthy(1000);
    in.steam_c = 170.0f;
    CHECK_FAULT(safety_check(&s, &in), "overtemp_steam");
}

static void test_stale(void)
{
    safety_state_t s; safety_reset(&s);
    CHECK_FAULT(check_healthy(&s, 1000), NULL);

    safety_input_t bad = healthy(1250);
    bad.read_ok = false;

    /* Brief dropouts are survivable and must not fault. */
    bad.now_ms = 1500; CHECK_FAULT(safety_check(&s, &bad), NULL);
    bad.now_ms = 2500; CHECK_FAULT(safety_check(&s, &bad), NULL);

    /* Past two seconds since the last GOOD read, we are flying blind. */
    bad.now_ms = 3100; CHECK_FAULT(safety_check(&s, &bad), "tc_stale");
}

static void test_stale_timer_uses_last_good_not_last_call(void)
{
    /* The subtle one: a stream of failed reads must not keep the timer alive.
     * If this regresses, a dead sensor never trips stale. */
    safety_state_t s; safety_reset(&s);
    check_healthy(&s, 0);

    safety_input_t bad = healthy(0);
    bad.read_ok = false;
    for (uint32_t t = 100; t <= 1900; t += 100) {
        bad.now_ms = t;
        CHECK_FAULT(safety_check(&s, &bad), NULL);
    }
    bad.now_ms = 2100;
    CHECK_FAULT(safety_check(&s, &bad), "tc_stale");
}

/* ---- ordering and edge cases ------------------------------------------- */

static void test_open_circuit_wins_over_implausible(void)
{
    /* An unplugged probe also reads an implausible value. Report the cause,
     * not the symptom, or the owner goes looking in the wrong place. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_open = true;
    in.brew_c    = 0.0f;
    CHECK_FAULT(safety_check(&s, &in), "tc_open_brew");
}

static void test_implausible_wins_over_overtemp(void)
{
    /* 500 C is a broken sensor, not a boiler emergency. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 500.0f;
    CHECK_FAULT(safety_check(&s, &in), "tc_implausible");
}

static void test_no_jump_fault_on_first_sample(void)
{
    /* First reading has no baseline. A hot boiler at power-on must not fault. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 95.0f;
    in.steam_c = 100.0f;
    CHECK_FAULT(safety_check(&s, &in), NULL);
}

static void test_reset_clears_baseline(void)
{
    /* After a fault clear the machine may be at a completely different
     * temperature. Reset must not leave a stale baseline that instantly
     * re-trips the jump check. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 22.0f;
    safety_check(&s, &in);

    safety_reset(&s);
    in = healthy(2000);
    in.brew_c = 95.0f;                 /* 73 C away from the old baseline */
    CHECK_FAULT(safety_check(&s, &in), NULL);
}

static void test_fault_repeats_while_condition_persists(void)
{
    /* safety_check is stateless about latching — machine.c owns that — so a
     * persisting condition must keep being reported on every call. This is
     * what makes "clear while still broken" re-latch immediately. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.steam_open = true;
    for (uint32_t t = 1000; t < 5000; t += 250) {
        in.now_ms = t;
        CHECK_FAULT(safety_check(&s, &in), "tc_open_steam");
    }
}

static void test_recovers_when_condition_goes_away(void)
{
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_open = true;
    CHECK_FAULT(safety_check(&s, &in), "tc_open_brew");

    /* safety_check itself does not latch; the caller does. */
    CHECK_FAULT(check_healthy(&s, 1250), NULL);
}

int main(void)
{
    test_normal_operation_is_silent();
    test_realistic_heatup_does_not_trip();
    test_setpoints_are_below_cutoffs();
    test_open_circuit();
    test_implausible_absolute();
    test_implausible_jump();
    test_overtemp();
    test_stale();
    test_stale_timer_uses_last_good_not_last_call();
    test_open_circuit_wins_over_implausible();
    test_implausible_wins_over_overtemp();
    test_no_jump_fault_on_first_sample();
    test_reset_clears_baseline();
    test_fault_repeats_while_condition_persists();
    test_recovers_when_condition_goes_away();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("safety: all checks passed\n");
    return 0;
}
