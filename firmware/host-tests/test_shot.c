/* Extraction logic tests.
 *
 * The one that earns its place is the stop offset. 4 g of drip on a 36 g shot
 * is 11% overshoot — ask for 36, get 40 — so "stops at target minus lead" is
 * the difference between brew-by-weight working and not. Everything else here
 * exists because a shot that will not stop is the failure that empties the tank.
 *
 * Timings are driven by an explicit clock rather than a real one, so the 60 s
 * abort can be tested in microseconds.
 */

#include "shot.h"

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

/* Defaults, so the tests exercise the values the machine actually ships with. */
static philcoino_config_t cfg_defaults(void)
{
    philcoino_config_t c;
    config_set_defaults(&c);
    config_clamp(&c);
    return c;
}

#define TICK_MS 250u   /* the real control period */

/* Advance a shot to a given time at the real cadence, feeding a live-looking
 * reading. Jumping the clock instead trips SHOT_STALL_MS at 5 s — the shot ends
 * before the phase under test is ever reached. */
static uint8_t tick_to(shot_state_t *s, const philcoino_config_t *cfg,
                       uint32_t until_ms)
{
    uint8_t pct = 0;
    int     n   = 0;
    for (uint32_t now = 0; now <= until_ms; now += TICK_MS) {
        pct = shot_update(s, cfg, now, (n++ % 2) ? 0.01f : -0.01f);
    }
    return pct;
}

/* Runs a shot against a synthetic pour and reports how it ended.
 *
 * flow_gs is applied only once extraction begins, which is what a real puck
 * does — nothing comes out during preinfusion. jitter makes each sample differ
 * from the last, as a live load cell does; pass 0 to simulate a frozen sensor.
 */
typedef struct {
    shot_end_t ended;
    float      delivered_g;
    uint32_t   elapsed_ms;
    uint8_t    pct_at_2s;
    uint8_t    pct_at_8s;
    uint8_t    pct_at_10s;
    bool       saw_preinfusion;
    bool       saw_soak;
    bool       saw_extraction;
    uint32_t   preinfusion_ms;
    uint32_t   extraction_ms;
    float      net_g;
    bool       disturbed;
} run_t;

static run_t run_shot(const philcoino_config_t *cfg, float target_g,
                      float flow_gs, float jitter, float start_weight_g)
{
    shot_state_t s;
    shot_begin(&s, 0, start_weight_g, target_g, 93.0f, 93.0f);

    run_t r = { .ended = SHOT_END_NONE };
    float weight = start_weight_g;
    uint32_t now = 0;
    int      n   = 0;

    /* Bounded well past SHOT_MAX_MS so a shot that never ends fails loudly
     * rather than hanging the suite. */
    while (shot_active(&s) && now < SHOT_MAX_MS * 2) {
        const uint8_t pct = shot_update(&s, cfg, now, weight);

        if (s.phase == SHOT_PREINFUSION) r.saw_preinfusion = true;
        if (s.phase == SHOT_SOAKING)     r.saw_soak        = true;
        if (s.phase == SHOT_EXTRACTING)  r.saw_extraction  = true;
        if (now == 2000)  r.pct_at_2s  = pct;
        if (now == 8000)  r.pct_at_8s  = pct;
        if (now == 10000) r.pct_at_10s = pct;

        /* Stop advancing the moment the shot ends, so delivered_g and
         * elapsed_ms report the state AT the stop rather than one tick past it.
         * Without this the jitter alone moves the answer either side of the
         * threshold and the assertion becomes a coin flip. */
        if (!shot_active(&s)) {
            break;
        }

        if (s.phase == SHOT_EXTRACTING) {
            weight += flow_gs * (float)TICK_MS / 1000.0f;
        }
        /* Alternating sign so the reading always differs from the previous one
         * without drifting. */
        weight += (n++ % 2) ? jitter : -jitter;

        now += TICK_MS;
    }

    r.ended       = s.ended;
    r.delivered_g = s.delivered_g;
    r.net_g       = shot_net_g(&s, weight);
    r.disturbed   = s.disturbed;
    r.elapsed_ms  = shot_elapsed_ms(&s, now);
    /* Read a tick LATE on purpose. These must report what the shot took, not
     * how long ago it finished, so reading them past the ending is the check. */
    r.preinfusion_ms = shot_preinfusion_ms(&s, now + TICK_MS);
    r.extraction_ms  = shot_extraction_ms(&s, now + TICK_MS);
    return r;
}

/* ---- the offset ---------------------------------------------------------- */

static void test_stops_short_by_the_lead(void)
{
    philcoino_config_t c = cfg_defaults();
    CHECK_EQF(c.stop_lead_g, 2.0f, 0.001f);          /* the with-a-puck default */
    /* 36 g asked for, 2 g of drip expected, so the pump cuts at 34 g. */
    CHECK_EQF(shot_cut_weight_g(&c, 36.0f), 34.0f, 0.001f);

    /* Free flow drips twice as much. Both regimes must be expressible. */
    c.stop_lead_g = 4.0f;
    CHECK_EQF(shot_cut_weight_g(&c, 36.0f), 32.0f, 0.001f);
}

static void test_a_shot_ends_near_the_cut_weight(void)
{
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 2.0f, 0.01f, 0.0f);

    CHECK(r.ended == SHOT_END_TARGET);
    /* Cuts at 34 g. One tick of overshoot at 2 g/s is 0.5 g; jitter adds a little. */
    CHECK(r.delivered_g >= 34.0f);
    CHECK(r.delivered_g < 35.0f);
}

static void test_zero_lead_stops_at_the_target(void)
{
    philcoino_config_t c = cfg_defaults();
    c.stop_lead_g = 0.0f;
    config_clamp(&c);
    CHECK_EQF(shot_cut_weight_g(&c, 36.0f), 36.0f, 0.001f);
}

static void test_lead_cannot_exceed_half_the_target(void)
{
    /* Both fields are independently settable, so this is reachable through the
     * API. Without the guard the cut weight goes negative and the pump stops
     * before anything comes out. */
    philcoino_config_t c = cfg_defaults();
    c.stop_lead_g = 20.0f;
    config_clamp(&c);

    CHECK_EQF(shot_cut_weight_g(&c, 5.0f),  2.5f,  0.001f);   /* halved, not -15 */
    CHECK(shot_cut_weight_g(&c, 1.0f) > 0.0f);
    CHECK_EQF(shot_cut_weight_g(&c, 60.0f), 40.0f, 0.001f);   /* large target unaffected */
}

/* ---- the shot-local zero ------------------------------------------------- */

static void test_a_cup_already_on_the_scale_is_ignored(void)
{
    /* No tare is performed — the shot subtracts its own starting weight. A
     * 250 g cup must not count toward a 36 g target. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 2.0f, 0.01f, 250.0f);

    CHECK(r.ended == SHOT_END_TARGET);
    CHECK(r.delivered_g >= 34.0f && r.delivered_g < 35.0f);
}

/* ---- phases -------------------------------------------------------------- */

static void test_preinfusion_soak_then_extraction(void)
{
    /* The shipped profile: 55% for 6 s, pump off for 4 s, then 80%. */
    const philcoino_config_t c = cfg_defaults();
    CHECK_EQF(c.preinfusion_s, 6.0f, 0.001f);
    CHECK_EQF(c.soak_s,        4.0f, 0.001f);

    const run_t r = run_shot(&c, 36.0f, 2.0f, 0.01f, 0.0f);

    CHECK(r.saw_preinfusion);
    CHECK(r.saw_soak);
    CHECK(r.saw_extraction);
    CHECK(r.pct_at_2s  == 55);      /* inside preinfusion  */
    CHECK(r.pct_at_8s  == 0);       /* inside the soak     */
    CHECK(r.pct_at_10s == 80);      /* past both           */
}

static void test_the_soak_is_pump_off_whatever_soak_bar_says(void)
{
    /* soak_bar is a target for the PRESSURE loop, which lives in machine.c.
     * The percentage shot_update() returns is the open-loop command, and it
     * must stay 0 either way: it is what runs when the transducer is silent,
     * and pumping blind through a dwell is the wrong way to degrade. */
    philcoino_config_t c = cfg_defaults();
    c.soak_bar = 2.0f;
    config_clamp(&c);

    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);
    CHECK(tick_to(&s, &c, 7000) == 0);
    CHECK(s.phase == SHOT_SOAKING);
}

static void test_zero_soak_restores_the_two_phase_shot(void)
{
    philcoino_config_t c = cfg_defaults();
    c.soak_s = 0.0f;
    config_clamp(&c);

    const run_t r = run_shot(&c, 36.0f, 2.0f, 0.01f, 0.0f);
    CHECK(r.saw_preinfusion);
    CHECK(!r.saw_soak);
    CHECK(r.saw_extraction);
    /* 6 s of preinfusion and nothing between, so 8 s is already extraction. */
    CHECK(r.pct_at_8s == 80);
}

static void test_a_soak_longer_than_the_progress_window_does_not_abort(void)
{
    /* THE ONE THAT EARNS ITS PLACE. soak_s clamps at 30 s against a 15 s
     * SHOT_PROGRESS_MS, and the cup gains nothing at all while the pump is off.
     * Without the exemption a long soak aborts its own shot with no_progress
     * before a drop ever reaches the puck. */
    philcoino_config_t c = cfg_defaults();
    c.soak_s = 30.0f;
    config_clamp(&c);
    CHECK(c.soak_s * 1000.0f > (float)SHOT_PROGRESS_MS);

    const run_t r = run_shot(&c, 12.0f, 3.0f, 0.01f, 0.0f);
    CHECK(r.ended == SHOT_END_TARGET);
    CHECK(r.saw_soak);
}

static void test_the_phase_clocks_split_the_shot(void)
{
    const philcoino_config_t c = cfg_defaults();   /* 6 s + 4 s = 10 s */
    const run_t r = run_shot(&c, 36.0f, 2.0f, 0.01f, 0.0f);

    CHECK(r.ended == SHOT_END_TARGET);
    /* Extraction begins on the first tick at or past 10 s, and TICK_MS divides
     * it exactly, so the boundary is not approximate. */
    CHECK(r.preinfusion_ms == 10000u);
    /* The halves sum to the whole. This is why preinfusion_ms is derived by
     * subtraction rather than recomputed from config. */
    CHECK(r.preinfusion_ms + r.extraction_ms == r.elapsed_ms);
    CHECK(r.extraction_ms > 0u);
}

static void test_the_clocks_freeze_at_the_ending(void)
{
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    tick_to(&s, &c, 12000);                    /* extracting by now */
    CHECK(s.phase == SHOT_EXTRACTING);
    shot_abort(&s, SHOT_END_STOPPED, 20000);

    /* A minute later the shot must still report the 20 s it took, not 80. The
     * app keeps this on screen until the next shot starts. */
    CHECK(shot_elapsed_ms(&s, 80000)     == 20000u);
    CHECK(shot_preinfusion_ms(&s, 80000) == 10000u);
    CHECK(shot_extraction_ms(&s, 80000)  == 10000u);
}

static void test_the_clocks_are_zero_before_a_shot(void)
{
    shot_state_t s = { .phase = SHOT_IDLE };
    CHECK(shot_elapsed_ms(&s, 5000)     == 0u);
    CHECK(shot_preinfusion_ms(&s, 5000) == 0u);
    CHECK(shot_extraction_ms(&s, 5000)  == 0u);
}

static void test_a_shot_stopped_during_the_soak_has_no_extraction_time(void)
{
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    tick_to(&s, &c, 7000);
    CHECK(s.phase == SHOT_SOAKING);
    CHECK(shot_active(&s));            /* the soak is NOT the end of the shot */
    shot_abort(&s, SHOT_END_STOPPED, 7000);

    CHECK(shot_preinfusion_ms(&s, 9000) == 7000u);
    CHECK(shot_extraction_ms(&s, 9000)  == 0u);
}

static void test_phase_names(void)
{
    /* These strings are the wire format — docs/03-api.md and the ShotPhase
     * union in app/src/api/types.ts carry the same five. */
    CHECK(shot_phase_str(SHOT_IDLE)[0]        == 'i');
    CHECK(shot_phase_str(SHOT_PREINFUSION)[0] == 'p');
    CHECK(shot_phase_str(SHOT_SOAKING)[0]     == 's');
    CHECK(shot_phase_str(SHOT_EXTRACTING)[0]  == 'e');
    CHECK(shot_phase_str(SHOT_DONE)[0]        == 'd');
}

static void test_zero_preinfusion_goes_straight_to_extraction(void)
{
    /* soak_s is left at its 4 s default deliberately. Turning preinfusion off
     * must take the soak with it — otherwise "off" means the pump sits silent
     * for four seconds against a dry puck. */
    philcoino_config_t c = cfg_defaults();
    c.preinfusion_s = 0.0f;
    config_clamp(&c);
    CHECK_EQF(c.soak_s, 4.0f, 0.001f);

    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);
    CHECK(shot_update(&s, &c, 0, 0.0f) == 80);
    CHECK(s.phase == SHOT_EXTRACTING);
}

static void test_pump_percentages_respect_the_cap_and_floor(void)
{
    /* A shot must not become a way around the 90% ceiling. */
    philcoino_config_t c = cfg_defaults();
    c.preinfusion_pct = 10;      /* below the 50% floor */
    c.extract_pct     = 100;     /* above the 90% cap   */
    config_clamp(&c);

    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);
    CHECK(shot_update(&s, &c, 0, 0.0f)     == c.pump_min_pct);
    CHECK(shot_update(&s, &c, 30000, 1.0f) <= PHILCOINO_PUMP_CAP_MAX_PCT);
}

/* ---- the aborts ---------------------------------------------------------- */

static void test_a_shot_that_never_reaches_target_times_out(void)
{
    /* A target nobody will reach in a minute. It must pour steadily throughout,
     * or the no-progress abort would catch it first and this would stop testing
     * the ceiling — 200 g at 2 g/s needs 100 s, so 60 s cuts it off cleanly. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 200.0f, 2.0f, 0.01f, 0.0f);

    CHECK(r.ended == SHOT_END_TIMEOUT);
    CHECK(r.elapsed_ms >= SHOT_MAX_MS);
    CHECK(r.elapsed_ms < SHOT_MAX_MS + 2 * TICK_MS);
}

static void test_a_frozen_scale_aborts_early(void)
{
    /* jitter 0 and no flow: bit-identical readings, which is exactly what an
     * unplugged HX711 produces. Must not cost a full 60 s of pumping. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 0.0f, 0.0f, 0.0f);

    CHECK(r.ended == SHOT_END_STALLED);
    CHECK(r.elapsed_ms >= SHOT_STALL_MS);
    CHECK(r.elapsed_ms < SHOT_STALL_MS + 2 * TICK_MS);
}

static void test_a_detached_load_cell_aborts_on_no_progress(void)
{
    /* THE test this milestone was missing, and it cost a hardware run to find.
     *
     * A detached load cell does NOT freeze. The HX711 stays powered and keeps
     * converting a floating input into plausible, jittering numbers — measured
     * at 113 counts of noise against a live cell's 146. The liveness check sees
     * a perfectly healthy sensor, the target is never reached, and the machine
     * pumps until the 60 s ceiling. Observed on hardware: it ran 22 s before a
     * host-side abort stopped it.
     *
     * Jitter with no flow must therefore end in NO_PROGRESS, well before the
     * timeout, and must NOT be mistaken for a stall. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 0.0f, 0.05f, 0.0f);

    CHECK(r.ended == SHOT_END_NO_PROGRESS);
    CHECK(r.ended != SHOT_END_STALLED);
    CHECK(r.ended != SHOT_END_TIMEOUT);
    /* Preinfusion AND the soak are exempt, so the clock starts as the soak ends
     * and runs 15 s. The reference is the LAST exempt tick rather than the 10 s
     * mark exactly, hence a tick of slack either side. */
    const uint32_t pre = (uint32_t)((c.preinfusion_s + c.soak_s) * 1000.0f);
    CHECK(pre == 10000u);
    CHECK(r.elapsed_ms > pre + SHOT_PROGRESS_MS - 2 * TICK_MS);
    CHECK(r.elapsed_ms < pre + SHOT_PROGRESS_MS + 2 * TICK_MS);
    /* And symmetric noise must not have ratcheted delivered_g upward. */
    CHECK(fabsf(r.delivered_g) < SHOT_PROGRESS_G);
}

static void test_a_slow_puck_is_not_aborted(void)
{
    /* The false-positive guard for the check above. A genuinely slow extraction
     * still makes progress, just gently — 0.5 g/s reaches 34 g in ~68 s, so it
     * will hit the 60 s ceiling, but it must NOT be called no_progress. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 0.5f, 0.02f, 0.0f);

    CHECK(r.ended == SHOT_END_TIMEOUT);
    CHECK(r.ended != SHOT_END_NO_PROGRESS);
}

static void test_target_beats_timeout_on_the_same_tick(void)
{
    /* Reporting "timeout" for a shot that actually filled the cup sends
     * whoever reads it hunting a fault that is not there. */
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);
    /* The first update only establishes the zero, so prime before delivering. */
    shot_update(&s, &c, 250, 0.0f);

    CHECK(shot_update(&s, &c, SHOT_MAX_MS, 40.0f) == 0);
    CHECK(s.ended == SHOT_END_TARGET);
}

static void test_operator_stop_ends_it(void)
{
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    shot_update(&s, &c, 1000, 0.1f);
    CHECK(shot_active(&s));

    shot_abort(&s, SHOT_END_STOPPED, 2000);
    CHECK(!shot_active(&s));
    CHECK(s.ended == SHOT_END_STOPPED);
    CHECK(shot_update(&s, &c, 2000, 0.2f) == 0);   /* pump stays off after */
}

static void test_stopping_twice_keeps_the_first_reason(void)
{
    /* machine.c aborts on fault and the operator may also press stop. Whichever
     * lands first is the true cause; the second must not overwrite it. */
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    shot_abort(&s, SHOT_END_FAULT, 1500);
    shot_abort(&s, SHOT_END_STOPPED, 2000);
    CHECK(s.ended == SHOT_END_FAULT);
}

/* ---- disturbance rejection ----------------------------------------------- */

static void test_a_knock_cannot_finish_a_shot(void)
{
    /* Observed on hardware: reaching for the scale added ~7 g inside one 250 ms
     * tick and the shot reported "target" about 2 s early. The pump cannot pour
     * 7 g in 250 ms — 4.64 g/s is the measured maximum — so that reading was
     * never coffee. */
    const philcoino_config_t c = cfg_defaults();   /* cuts at 34 g */
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    uint32_t now = 0;
    float weight = 0.0f;
    for (int i = 0; i < 40; i++) {          /* pour normally up to ~10 g */
        now += TICK_MS;
        weight += 0.25f;
        shot_update(&s, &c, now, weight);
    }
    CHECK(shot_active(&s));

    /* The knock. */
    now += TICK_MS;
    weight += 40.0f;
    shot_update(&s, &c, now, weight);

    CHECK(shot_active(&s));                 /* must NOT have finished */
    CHECK(s.disturbed);                     /* but must say something happened */
    CHECK(s.delivered_g < 20.0f);           /* credited at most 3 g of the 40 */
    CHECK(shot_net_g(&s, weight) > 45.0f);  /* while net shows the raw truth */
}

static void test_normal_flow_is_never_clipped(void)
{
    /* The plausibility limit must be invisible in ordinary use. Full tilt is
     * 4.64 g/s measured; the limit is 12. */
    const philcoino_config_t c = cfg_defaults();
    const run_t r = run_shot(&c, 36.0f, 4.64f, 0.05f, 0.0f);

    CHECK(r.ended == SHOT_END_TARGET);
    CHECK(!r.disturbed);
    /* delivered and net must agree when nothing disturbed the cell. */
    CHECK(fabsf(r.delivered_g - r.net_g) < 0.5f);
}

static void test_the_first_tick_is_not_a_disturbance(void)
{
    /* Observed on hardware: EVERY shot reported disturbed=true from its first
     * sample. shot_begin() runs off the command queue, which is drained before
     * the sensors are read, so it gets a weight one control period old and a
     * timestamp a couple of milliseconds before the first update. Dividing an
     * ordinary 0.1 g of noise by 2 ms looks like 50 g/s.
     *
     * A flag that is always set carries no information, which would have made
     * the disturbance report useless exactly when it mattered. */
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 1000, 12.34f, 36.0f, 93.0f, 93.0f);      /* stale weight */
    shot_update(&s, &c, 1002, 12.44f);                      /* 2 ms later, fresh */

    CHECK(!s.disturbed);
    /* And the zero must be the FRESH reading, not the stale one. */
    CHECK_EQF(s.start_weight_g, 12.44f, 0.001f);
    CHECK_EQF(s.delivered_g, 0.0f, 0.001f);
}

static void test_symmetric_noise_does_not_accumulate(void)
{
    /* If the clamp dropped the sign instead of keeping it, noise alone would
     * ratchet delivered_g upward and manufacture a finished shot out of a
     * disconnected sensor. */
    const philcoino_config_t c = cfg_defaults();
    shot_state_t s;
    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);

    uint32_t now = 0;
    for (int i = 0; i < 100; i++) {
        now += TICK_MS;
        shot_update(&s, &c, now, (i % 2) ? 0.3f : -0.3f);
    }
    CHECK(fabsf(s.delivered_g) < 1.0f);
}

/* ---- the temperature flag ------------------------------------------------ */

static void test_off_temperature_is_flagged_not_blocked(void)
{
    shot_state_t s;

    shot_begin(&s, 0, 0.0f, 36.0f, 93.0f, 93.0f);
    CHECK(s.temp_ok);
    CHECK(shot_active(&s));            /* on temperature, running */

    /* 20 C cold: flagged, and still running. Refusing to pull a shot is the
     * more obstructive failure during commissioning. */
    shot_begin(&s, 0, 0.0f, 36.0f, 73.0f, 93.0f);
    CHECK(!s.temp_ok);
    CHECK(shot_active(&s));

    /* Over setpoint counts too — a boiler 10 C hot is as wrong as one 10 C cold. */
    shot_begin(&s, 0, 0.0f, 36.0f, 103.0f, 93.0f);
    CHECK(!s.temp_ok);
}

/* ---- housekeeping -------------------------------------------------------- */

static void test_elapsed_is_zero_before_any_shot(void)
{
    const shot_state_t s = { .phase = SHOT_IDLE };
    CHECK(shot_elapsed_ms(&s, 999999) == 0);
    CHECK(!shot_active(&s));
}

int main(void)
{
    test_stops_short_by_the_lead();
    test_a_shot_ends_near_the_cut_weight();
    test_zero_lead_stops_at_the_target();
    test_lead_cannot_exceed_half_the_target();
    test_a_cup_already_on_the_scale_is_ignored();
    test_preinfusion_soak_then_extraction();
    test_the_soak_is_pump_off_whatever_soak_bar_says();
    test_zero_soak_restores_the_two_phase_shot();
    test_a_soak_longer_than_the_progress_window_does_not_abort();
    test_the_phase_clocks_split_the_shot();
    test_the_clocks_freeze_at_the_ending();
    test_the_clocks_are_zero_before_a_shot();
    test_a_shot_stopped_during_the_soak_has_no_extraction_time();
    test_phase_names();
    test_zero_preinfusion_goes_straight_to_extraction();
    test_pump_percentages_respect_the_cap_and_floor();
    test_a_shot_that_never_reaches_target_times_out();
    test_a_frozen_scale_aborts_early();
    test_a_detached_load_cell_aborts_on_no_progress();
    test_a_slow_puck_is_not_aborted();
    test_target_beats_timeout_on_the_same_tick();
    test_operator_stop_ends_it();
    test_stopping_twice_keeps_the_first_reason();
    test_a_knock_cannot_finish_a_shot();
    test_normal_flow_is_never_clipped();
    test_the_first_tick_is_not_a_disturbance();
    test_symmetric_noise_does_not_accumulate();
    test_off_temperature_is_flagged_not_blocked();
    test_elapsed_is_zero_before_any_shot();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("shot: all checks passed\n");
    return 0;
}
