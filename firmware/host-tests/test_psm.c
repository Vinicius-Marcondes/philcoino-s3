/* PSM accumulator tests.
 *
 * The property that matters is that average conducted cycles equals the
 * requested percentage — that is the entire justification for choosing PSM
 * over phase-angle control, since it makes "LINEAR" literally true rather
 * than an approximation needing an RMS correction curve.
 */

#include "psm.h"

#include <stdio.h>

static int g_failures;

#define CHECK(cond)                                                   \
    do {                                                              \
        if (!(cond)) {                                                \
            printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);    \
            g_failures++;                                             \
        }                                                             \
    } while (0)

/* Conducted cycles out of n. */
static int count(uint8_t pct, int n)
{
    psm_state_t s; psm_reset(&s);
    int on = 0;
    for (int i = 0; i < n; i++) {
        if (psm_should_conduct(&s, pct)) on++;
    }
    return on;
}

static void test_average_equals_requested(void)
{
    /* Over 100 cycles the count should equal the percentage exactly — that is
     * what Bresenham buys over naive thresholding. */
    for (uint8_t p = 0; p <= PSM_MAX_PCT; p++) {
        const int on = count(p, 100);
        if (on != p) {
            printf("FAIL  %u%% gave %d/100\n", (unsigned)p, on);
            g_failures++;
        }
    }
    printf("  exact over 100 cycles for every value 0..%d%%\n", PSM_MAX_PCT);
}

static void test_long_run_has_no_drift(void)
{
    /* 10000 cycles is ~3 minutes of pumping at 60 Hz. Rounding must not
     * accumulate into a visible power error over a long shot. */
    for (uint8_t p = 50; p <= 90; p += 10) {
        const int on = count(p, 10000);
        const int want = p * 100;
        CHECK(on == want);
    }
}

static void test_zero_is_off(void)
{
    CHECK(count(0, 1000) == 0);
}

static void test_cap_is_enforced_in_the_driver(void)
{
    /* Even if the config layer were bypassed entirely. */
    CHECK(count(100, 100) == PSM_MAX_PCT);
    CHECK(count(255, 100) == PSM_MAX_PCT);
}

static void test_alternation_near_half_power_is_expected(void)
{
    /* Values near 50% alternate on,off,on,off for a long stretch — at 51% the
     * fractional remainder does not break the pattern until around cycle 100.
     * That is CORRECT: alternating whole cycles is what half power means.
     *
     * It is only dangerous when the decision is taken every HALF cycle, where a
     * period-2 pattern lines up with the mains polarity and the diode-fed pump
     * then sees every stroke or none depending on phase. That hazard belongs to
     * the ISR's calling rate, not to this accumulator — ac_dimmer.c decides once
     * per full cycle.
     *
     * Written down so nobody later "fixes" the alternation and destroys the
     * exact-average property along with it. */
    psm_state_t s; psm_reset(&s);
    int alternations = 0;
    bool prev = psm_should_conduct(&s, 50);
    for (int i = 1; i < 40; i++) {
        const bool cur = psm_should_conduct(&s, 50);
        if (cur != prev) alternations++;
        prev = cur;
    }
    CHECK(alternations == 39);            /* strictly alternating at 50% */
    CHECK(count(50, 100) == 50);          /* and still exactly half power */
    printf("  50%% alternates by design, and still averages exactly 50/100\n");
}

static void test_spread_is_even_not_bursty(void)
{
    /* Bresenham should distribute conducted cycles evenly. A bursty pattern
     * (all on, then all off) would make a vibratory pump surge rather than
     * run smoothly. Check the longest run of consecutive skips at 50%. */
    psm_state_t s; psm_reset(&s);
    int run = 0, worst = 0;
    for (int i = 0; i < 1000; i++) {
        if (psm_should_conduct(&s, 50)) { run = 0; }
        else { run++; if (run > worst) worst = run; }
    }
    printf("  at 50%%, longest skip run = %d cycles (%.0f ms at 60 Hz)\n",
           worst, worst * 16.67);
    CHECK(worst <= 2);
}

static void test_reset_clears_phase(void)
{
    psm_state_t a; psm_reset(&a);
    psm_state_t b; psm_reset(&b);
    for (int i = 0; i < 7; i++) psm_should_conduct(&a, 70);
    psm_reset(&a);
    for (int i = 0; i < 20; i++) {
        CHECK(psm_should_conduct(&a, 70) == psm_should_conduct(&b, 70));
    }
}

int main(void)
{
    test_average_equals_requested();
    test_long_run_has_no_drift();
    test_zero_is_off();
    test_cap_is_enforced_in_the_driver();
    test_alternation_near_half_power_is_expected();
    test_spread_is_even_not_bursty();
    test_reset_clears_phase();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("psm: all checks passed\n");
    return 0;
}
