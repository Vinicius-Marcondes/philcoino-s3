/* Tests for the sensor interlocks.
 *
 * This is the code that decides whether the heater may run. It is worth testing
 * both directions: that each interlock fires when it should, and — just as
 * important — that it does NOT fire during normal operation. An interlock that
 * false-trips gets disabled by a frustrated owner, which is worse than not
 * having it.
 */

#include "safety.h"

#include "config.h"   /* setpoint clamps, to check the ceilings clear them */

#include <math.h>
#include <stdio.h>
#include <string.h>

static const safety_limits_t LIM = SAFETY_LIMITS_DEFAULT;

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
        .read_ok = true, .zc_lost = false, .pumping = false, .steam_mode = false,
        .heating = false, .duty = 0.0f, .now_ms = t_ms,
    };
    return in;
}

/* Convenience for the common "a normal reading at time t" call. C will not let
 * us take the address of healthy()'s return value directly. */
static const char *check_healthy(safety_state_t *s, uint32_t t_ms)
{
    safety_input_t in = healthy(t_ms);
    return safety_check(s, &in, &LIM);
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
    /* MEASURED: 0.63 C/s at full duty, so ~0.16 C per 250 ms sample.
     * Nowhere near the 50 C jump limit — but worth proving, because a jump
     * threshold set too tight would fault every warm-up. */
    safety_state_t s; safety_reset(&s);
    float temp = 20.0f;
    for (uint32_t t = 0; t < 60000; t += 250) {
        safety_input_t in = healthy(t);
        in.brew_c = temp;
        in.steam_c = temp + 3.0f;
        CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
        temp += 0.16f;
    }
    CHECK(temp > 50.0f);   /* we really did simulate a sustained ramp */
}

static void test_setpoints_are_below_cutoffs(void)
{
    /* The machine must be able to reach its own targets without faulting.
     * If this ever fails, the cutoffs are wrong, not the test. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 93.0f; in.steam_c = 135.0f;   /* real setpoints */
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
}

/* ---- each interlock fires ---------------------------------------------- */

static void test_open_circuit(void)
{
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_open = true;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_open_brew");

    safety_reset(&s);
    in = healthy(1000);
    in.steam_open = true;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_open_steam");
}

static void test_implausible_absolute(void)
{
    /* Every case seeds one good sample first: the FIRST call after a reset
     * cannot latch tc_implausible — see test_first_sample_may_be_implausible.
     * These are testing the armed check, one tick later. The 22 C seed keeps
     * the absolute check the one that fires for the low values, since it runs
     * before the jump check; for 500 C and NaN either path returns the same
     * code, which is the point of them sharing one. */
    safety_state_t s;

    safety_reset(&s);
    check_healthy(&s, 1000);
    safety_input_t in = healthy(1250);
    in.brew_c = 0.0f;                       /* line held low */
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");

    safety_reset(&s);
    check_healthy(&s, 1000);
    in = healthy(1250);
    in.brew_c = -10.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");

    safety_reset(&s);
    check_healthy(&s, 1000);
    in = healthy(1250);
    in.steam_c = 500.0f;                    /* past the probe's rating */
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");

    safety_reset(&s);
    check_healthy(&s, 1000);
    in = healthy(1250);
    in.brew_c = NAN;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");
}

static void test_implausible_jump(void)
{
    safety_state_t s; safety_reset(&s);
    check_healthy(&s, 1000);            /* establish a baseline */

    safety_input_t in = healthy(1250);
    in.brew_c = 22.0f + 60.0f;                   /* 60 C in 250 ms */
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");
}

static void test_overtemp(void)
{
    safety_state_t s;

    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 105.0f;   /* over the 100 C brew-mode ceiling */
    CHECK_FAULT(safety_check(&s, &in, &LIM), "overtemp_brew");

    safety_reset(&s);
    in = healthy(1000);
    in.steam_c = 145.0f;  /* over the 140 C steam ceiling */
    CHECK_FAULT(safety_check(&s, &in, &LIM), "overtemp_steam");
}

static void test_stale(void)
{
    safety_state_t s; safety_reset(&s);
    CHECK_FAULT(check_healthy(&s, 1000), NULL);

    safety_input_t bad = healthy(1250);
    bad.read_ok = false;

    /* Brief dropouts are survivable and must not fault. */
    bad.now_ms = 1500; CHECK_FAULT(safety_check(&s, &bad, &LIM), NULL);
    bad.now_ms = 2500; CHECK_FAULT(safety_check(&s, &bad, &LIM), NULL);

    /* Past two seconds since the last GOOD read, we are flying blind. */
    bad.now_ms = 3100; CHECK_FAULT(safety_check(&s, &bad, &LIM), "tc_stale");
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
        CHECK_FAULT(safety_check(&s, &bad, &LIM), NULL);
    }
    bad.now_ms = 2100;
    CHECK_FAULT(safety_check(&s, &bad, &LIM), "tc_stale");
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
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_open_brew");
}

static void test_implausible_wins_over_overtemp(void)
{
    /* 500 C is a broken sensor, not a boiler emergency. Seeded, because the
     * first call after a reset suppresses the implausible verdict — and it
     * suppresses it by returning healthy rather than falling through, exactly
     * so this ordering cannot be inverted on the first tick. */
    safety_state_t s; safety_reset(&s);
    check_healthy(&s, 1000);
    safety_input_t in = healthy(1250);
    in.brew_c = 500.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");
}

static void test_no_jump_fault_on_first_sample(void)
{
    /* First reading has no baseline. A hot boiler at power-on must not fault. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 95.0f;
    in.steam_c = 100.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
}

static void test_first_sample_may_be_implausible(void)
{
    /* The reported bug: every power-on latched tc_implausible on a cold
     * machine. The MAX6675 had not finished its first conversion, so the first
     * sample reached safety.c as a clean 0.00 C — at SAFETY_IMPLAUSIBLE_MIN_C.
     * That sample is discarded rather than judged, and the real reading a tick
     * later must be healthy too: nothing recorded 0 as a baseline. */
    safety_state_t s; safety_reset(&s);

    safety_input_t in = healthy(1000);
    in.brew_c = 0.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    CHECK_FAULT(check_healthy(&s, 1250), NULL);
}

static void test_the_second_sample_still_faults(void)
{
    /* The interlock is delayed by one tick, not disabled. */
    safety_state_t s; safety_reset(&s);
    check_healthy(&s, 1000);

    safety_input_t in = healthy(1250);
    in.brew_c = 0.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");
}

static void test_the_grace_is_one_tick_not_a_window(void)
{
    /* A probe that is genuinely dead reads 0 on every tick, not just the first.
     * If anyone widens this into a time-based window later, this fails. */
    safety_state_t s; safety_reset(&s);

    safety_input_t in = healthy(1000);
    in.brew_c = 0.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    in = healthy(1250);
    in.brew_c = 0.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_implausible");
}

static void test_a_hot_boiler_still_faults_on_the_first_sample(void)
{
    /* Only the plausibility verdict is discarded. A boiler genuinely over the
     * ceiling at power-on is a plausible reading and must latch immediately. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 150.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "overtemp_brew");
}

static void test_reset_clears_baseline(void)
{
    /* After a fault clear the machine may be at a completely different
     * temperature. Reset must not leave a stale baseline that instantly
     * re-trips the jump check. */
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_c = 22.0f;
    safety_check(&s, &in, &LIM);

    safety_reset(&s);
    in = healthy(2000);
    in.brew_c = 95.0f;                 /* 73 C away from the old baseline */
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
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
        CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_open_steam");
    }
}

static void test_recovers_when_condition_goes_away(void)
{
    safety_state_t s; safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.brew_open = true;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "tc_open_brew");

    /* safety_check itself does not latch; the caller does. */
    CHECK_FAULT(check_healthy(&s, 1250), NULL);
}


/* ---- mode-aware over-temperature ---------------------------------------- */

static void test_brew_ceiling_is_tight_when_brewing(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.steam_mode = false;
    in.brew_c = 105.0f;                 /* over the 100 C brew ceiling */
    CHECK_FAULT(safety_check(&st, &in, &LIM), "overtemp_brew");
}

static void test_brew_ceiling_relaxes_when_the_boiler_is_hot(void)
{
    /* The whole point: the bottom probe is legitimately hot while steaming, and
     * a fixed 100 C limit would false-trip every steam session. 105 C must be
     * fine here but not when brewing. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.boiler_hot = true;
    in.steam_mode = true;
    in.brew_c  = 105.0f;
    in.steam_c = 135.0f;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
}

static void test_the_ceiling_follows_the_boiler_not_the_mode(void)
{
    /* THE regression this split exists for. A boiler recovering from steam is
     * still hot after the mode ends — cooling down, or simply switched to idle.
     * Keying the ceiling off steam_mode latched overtemp_brew on the first tick
     * after EVERY steam session, including just turning the machine off. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.steam_mode = false;              /* no longer steaming... */
    in.boiler_hot = true;               /* ...but still hot */
    in.brew_c = 115.0f;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);

    /* Once it has genuinely come down, the tight ceiling is back. */
    safety_reset(&st);
    in.boiler_hot = false;
    CHECK_FAULT(safety_check(&st, &in, &LIM), "overtemp_brew");
}

static void test_cooling_down_does_not_advance_the_steam_dwell(void)
{
    /* The other half of the split. Cooldown needs the relaxed ceiling but must
     * not be counted as steaming, or a long cooldown after a long steam would
     * trip steam_forgotten for something that is actively ENDING the steam. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.boiler_hot = true;
    in.steam_mode = false;
    in.brew_c = 115.0f;

    in.now_ms = 1000;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
    in.now_ms = 1000 + SAFETY_STEAM_IDLE_MS + 60000;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
}

static void test_a_hot_boiler_still_has_a_brew_ceiling(void)
{
    /* Relaxed is not unlimited. 145 is over the 140 C hot ceiling. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.boiler_hot = true;
    in.brew_c = 145.0f;
    CHECK_FAULT(safety_check(&st, &in, &LIM), "overtemp_brew");
}

static void test_the_hot_brew_ceiling_clears_the_steam_setpoint(void)
{
    /* Defect 2. The hot-boiler brew ceiling used to be 130 — EXACTLY the steam
     * setpoint — and the probes converge as the boiler soaks, so a sustained
     * steam hold walked the bottom probe into its own limit. Whatever the
     * ceiling is, it must sit clear of the highest setpoint anyone can ask for. */
    const safety_limits_t p = SAFETY_LIMITS_DEFAULT;
    CHECK(p.brew_max_steam_c > PHILCOINO_STEAM_SETPOINT_MAX);
    CHECK(p.steam_max_c      > PHILCOINO_STEAM_SETPOINT_MAX);
}

static void test_steam_ceiling_is_mode_independent(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.boiler_hot = true;
    in.steam_mode = true;
    in.steam_c = 145.0f;
    CHECK_FAULT(safety_check(&st, &in, &LIM), "overtemp_steam");
}

static void test_a_tighter_limit_trips_earlier(void)
{
    /* Tests the MECHANISM, not a specific commissioning number. The values in
     * SAFETY_LIMITS_TEST legitimately move around during bring-up (they were
     * 40, then 35, then 70 while isolating different cutoffs), so pinning them
     * here would make this test fail for an uninteresting reason every time. */
    const safety_limits_t tight = { .brew_max_c = 40.0f,
                                    .brew_max_steam_c = 40.0f,
                                    .steam_max_c = 50.0f };
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);
    in.brew_c = 45.0f;

    CHECK_FAULT(safety_check(&st, &in, &tight), "overtemp_brew");

    /* ...and the same reading is perfectly fine against production limits. */
    safety_reset(&st);
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
}

static void test_commissioning_limits_are_below_production(void)
{
    /* Whatever the commissioning values currently are, they must be tighter
     * than production — otherwise "test cutoffs" would be a false comfort. */
    const safety_limits_t t = SAFETY_LIMITS_TEST;
    const safety_limits_t p = SAFETY_LIMITS_DEFAULT;
    CHECK(t.brew_max_c       <= p.brew_max_c);
    CHECK(t.steam_max_c      <= p.steam_max_c);
    /* Was omitted, which let the hot-boiler ceiling drift unchecked. */
    CHECK(t.brew_max_steam_c <= p.brew_max_steam_c);
    /* And the commissioning set must still be able to TELL the two ceilings
     * apart, or a test using it cannot distinguish a working mode-aware
     * ceiling from a broken one. */
    CHECK(t.brew_max_steam_c > t.brew_max_c);

    /* The steam-characterisation set: production brew ceiling, but a hard
     * backstop well below 140 so a 115 C run that overshoots latches early. */
    const safety_limits_t sc = SAFETY_LIMITS_STEAM_COMMISSION;
    CHECK(sc.steam_max_c      < p.steam_max_c);
    CHECK(sc.brew_max_steam_c < p.brew_max_steam_c);
    CHECK(sc.steam_max_c      > 115.0f);   /* must not trip the run itself */
}

/* ---- runaway ------------------------------------------------------------ */

static void test_runaway_when_full_duty_produces_no_rise(void)
{
    /* The failure an open-circuit check cannot see: a detached probe reading a
     * plausible room temperature while the element cooks. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(0);
    in.duty = 1.0f;
    in.brew_c = 22.0f;

    for (uint32_t t = 0; t <= SAFETY_RUNAWAY_MS; t += 1000) {
        in.now_ms = t;
        CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
    }
    in.now_ms = SAFETY_RUNAWAY_MS + 2000;
    CHECK_FAULT(safety_check(&st, &in, &LIM), "runaway");
}

static void test_no_runaway_while_actually_heating(void)
{
    /* A real heat-up sits at full duty for a long time. It must not fault. */
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(0);
    in.duty = 1.0f;
    float temp = 20.0f;
    for (uint32_t t = 0; t < SAFETY_RUNAWAY_MS * 2; t += 1000) {
        in.now_ms = t;
        in.brew_c = temp;
        in.steam_c = temp + 3.0f;
        CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
        temp += 0.5f;
        if (temp > 95.0f) temp = 95.0f;    /* hold at setpoint */
    }
}

static void test_runaway_window_resets_when_duty_drops(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(0);
    in.brew_c = 22.0f;

    in.duty = 1.0f;
    for (uint32_t t = 0; t < SAFETY_RUNAWAY_MS - 5000; t += 1000) {
        in.now_ms = t; safety_check(&st, &in, &LIM);
    }
    /* Duty drops — the loop is modulating, not stuck. */
    in.duty = 0.2f; in.now_ms = SAFETY_RUNAWAY_MS; safety_check(&st, &in, &LIM);
    /* Back to full: the clock must have restarted. */
    in.duty = 1.0f; in.now_ms = SAFETY_RUNAWAY_MS + 1000;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
}

/* ---- steam left on ------------------------------------------------------ */

static void test_steam_forgotten(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(0);
    in.steam_mode = true;
    in.brew_c = 90.0f; in.steam_c = 135.0f;

    /* The dwell starts when steam mode is entered, so the deadline is measured
     * from this first call, not from zero. */
    const uint32_t entered = 60000;
    in.now_ms = entered;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);

    in.now_ms = entered + SAFETY_STEAM_IDLE_MS - 1000;   /* just short */
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);

    in.now_ms = entered + SAFETY_STEAM_IDLE_MS + 1000;   /* just past */
    CHECK_FAULT(safety_check(&st, &in, &LIM), "steam_forgotten");
}

static void test_leaving_steam_mode_resets_the_dwell(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(0);
    in.steam_mode = true;
    in.brew_c = 90.0f; in.steam_c = 135.0f;
    in.now_ms = SAFETY_STEAM_IDLE_MS - 1000;
    safety_check(&st, &in, &LIM);

    in.steam_mode = false;
    in.steam_c = 100.0f;
    in.now_ms = SAFETY_STEAM_IDLE_MS;
    safety_check(&st, &in, &LIM);

    in.steam_mode = true;
    in.steam_c = 135.0f;
    in.now_ms = SAFETY_STEAM_IDLE_MS + 1000;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);
}

static void test_zc_lost_only_matters_while_pumping(void)
{
    safety_state_t st; safety_reset(&st);
    safety_input_t in = healthy(1000);

    /* Idle machine, no zero crossings: not a fault. Faulting here would trip
     * every machine that simply is not using its pump. */
    in.zc_lost = true; in.pumping = false;
    CHECK_FAULT(safety_check(&st, &in, &LIM), NULL);

    /* Pumping with no zero crossings: the triac cannot be controlled. */
    safety_reset(&st);
    in.pumping = true;
    CHECK_FAULT(safety_check(&st, &in, &LIM), "zc_lost");
}

/* ---- over-pressure ---------------------------------------------------------
 *
 * Two properties matter as much as the trip itself: it must NOT fire without a
 * reading (no transducer is a state, not a fault), and it must NOT fire on the
 * spike a dry puck makes when the basket seals. An interlock that aborts good
 * shots gets switched off by its owner. */

static void test_no_overpressure_without_a_reading(void)
{
    /* The state this machine spent every milestone before M8 in. A pressure
     * far over the ceiling but flagged unreadable must be ignored entirely —
     * otherwise a machine with no transducer fitted faults on the first tick. */
    safety_state_t s;
    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.pressure_ok  = false;
    in.pressure_bar = 99.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    in = healthy(9000);
    in.pressure_ok  = false;
    in.pressure_bar = 99.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
}

static void test_normal_extraction_pressure_is_fine(void)
{
    safety_state_t s;
    safety_reset(&s);
    for (uint32_t t = 1000; t < 40000; t += 250) {
        safety_input_t in = healthy(t);
        in.pressure_ok  = true;
        in.pressure_bar = 9.0f;          /* a whole shot at target */
        CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);
    }
}

static void test_a_brief_spike_does_not_fault(void)
{
    /* Wetting a dry puck genuinely spikes as the basket seals. Under the dwell
     * this must pass — the taper is easing the pump off meanwhile. */
    safety_state_t s;
    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.pressure_ok  = true;
    in.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    in = healthy(1000 + SAFETY_OVERPRESSURE_MS - 100);
    in.pressure_ok  = true;
    in.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    /* Back under, and the dwell must be forgotten rather than banked. */
    in = healthy(1000 + SAFETY_OVERPRESSURE_MS - 50);
    in.pressure_ok  = true;
    in.pressure_bar = 9.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    in = healthy(1000 + SAFETY_OVERPRESSURE_MS + 500);
    in.pressure_ok  = true;
    in.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);   /* dwell restarted */
}

static void test_sustained_overpressure_faults(void)
{
    safety_state_t s;
    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.pressure_ok  = true;
    in.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), NULL);

    in = healthy(1000 + SAFETY_OVERPRESSURE_MS + 1);
    in.pressure_ok  = true;
    in.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &in, &LIM), "overpressure");
}

static void test_overpressure_ceiling_is_under_sensor_saturation(void)
{
    /* If the ceiling sat above the transducer's 13.79 bar full scale the
     * reading would flatten out below it and the interlock could never fire.
     * The band the pump tapers over has to fit underneath too. */
    CHECK(LIM.pressure_max_bar < 13.79f);
    CHECK(PHILCOINO_TARGET_BAR_MAX < LIM.pressure_max_bar);
}

static void test_a_tighter_pressure_limit_trips_earlier(void)
{
    /* The commissioning set, so the interlock can be proven at pressures the
     * machine makes easily instead of by over-pressurising it. */
    const safety_limits_t test_lim = SAFETY_LIMITS_TEST;
    CHECK(test_lim.pressure_max_bar < LIM.pressure_max_bar);

    safety_state_t s;
    safety_reset(&s);
    safety_input_t in = healthy(1000);
    in.pressure_ok  = true;
    in.pressure_bar = 5.0f;              /* under production, over test */
    CHECK_FAULT(safety_check(&s, &in, &test_lim), NULL);

    in = healthy(1000 + SAFETY_OVERPRESSURE_MS + 1);
    in.pressure_ok  = true;
    in.pressure_bar = 5.0f;
    CHECK_FAULT(safety_check(&s, &in, &test_lim), "overpressure");

    /* The same pressure against production limits stays healthy. */
    safety_state_t s2;
    safety_reset(&s2);
    safety_input_t ok1 = healthy(1000);
    ok1.pressure_ok = true; ok1.pressure_bar = 5.0f;
    CHECK_FAULT(safety_check(&s2, &ok1, &LIM), NULL);
    safety_input_t ok2 = healthy(1000 + SAFETY_OVERPRESSURE_MS + 1);
    ok2.pressure_ok = true; ok2.pressure_bar = 5.0f;
    CHECK_FAULT(safety_check(&s2, &ok2, &LIM), NULL);
}

static void test_overtemp_outranks_overpressure(void)
{
    /* Both wrong at once: a boiler heading for dry is the more urgent
     * diagnosis, and the priority order in safety.c should say so. */
    safety_state_t s;
    safety_reset(&s);
    safety_input_t in = healthy(1000);
    /* Start warm, so the step to 105 stays inside SAFETY_MAX_JUMP_C and the
     * rate check does not answer first with tc_implausible. */
    in.brew_c = 60.0f;
    in.pressure_ok = true; in.pressure_bar = 13.0f;
    safety_check(&s, &in, &LIM);

    safety_input_t hot = healthy(1000 + SAFETY_OVERPRESSURE_MS + 1);
    hot.brew_c = 105.0f;
    hot.pressure_ok = true; hot.pressure_bar = 13.0f;
    CHECK_FAULT(safety_check(&s, &hot, &LIM), "overtemp_brew");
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
    test_first_sample_may_be_implausible();
    test_the_second_sample_still_faults();
    test_the_grace_is_one_tick_not_a_window();
    test_a_hot_boiler_still_faults_on_the_first_sample();
    test_reset_clears_baseline();
    test_fault_repeats_while_condition_persists();
    test_recovers_when_condition_goes_away();
    test_brew_ceiling_is_tight_when_brewing();
    test_brew_ceiling_relaxes_when_the_boiler_is_hot();
    test_the_ceiling_follows_the_boiler_not_the_mode();
    test_cooling_down_does_not_advance_the_steam_dwell();
    test_the_hot_brew_ceiling_clears_the_steam_setpoint();
    test_a_hot_boiler_still_has_a_brew_ceiling();
    test_steam_ceiling_is_mode_independent();
    test_a_tighter_limit_trips_earlier();
    test_commissioning_limits_are_below_production();
    test_runaway_when_full_duty_produces_no_rise();
    test_no_runaway_while_actually_heating();
    test_runaway_window_resets_when_duty_drops();
    test_zc_lost_only_matters_while_pumping();
    test_no_overpressure_without_a_reading();
    test_normal_extraction_pressure_is_fine();
    test_a_brief_spike_does_not_fault();
    test_sustained_overpressure_faults();
    test_overpressure_ceiling_is_under_sensor_saturation();
    test_a_tighter_pressure_limit_trips_earlier();
    test_overtemp_outranks_overpressure();
    test_steam_forgotten();
    test_leaving_steam_mode_resets_the_dwell();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("safety: all checks passed\n");
    return 0;
}
