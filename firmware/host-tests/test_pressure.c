/* Pressure transducer scaling tests.
 *
 * Two things here earn their place. The first is the PLAUSIBILITY WINDOW: it
 * is the only thing that tells a disconnected sensor from a working one, and
 * it has to let a genuinely saturated sensor through — otherwise an
 * over-pressure event would silently disable the very interlock meant to catch
 * it. The second is that a slightly-off zero must be allowed to read NEGATIVE,
 * because clamping it would hide the miscalibration.
 */

#include "pressure_decode.h"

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

#define NOM_OFF   PRESSURE_NOMINAL_OFFSET_MV
#define NOM_SCALE PRESSURE_NOMINAL_SCALE_MV_BAR

/* ---- the nominal scale ---------------------------------------------------- */

static void test_zero_reads_zero_bar(void)
{
    CHECK_EQF(pressure_bar_from_mv(250, NOM_OFF, NOM_SCALE), 0.0f, 0.01f);
}

static void test_nine_bar_lands_where_the_datasheet_says(void)
{
    /* 250 mV zero + 9 x 145.03 = 1555.3 mV. This is the number to expect on a
     * gauge-verified 9 bar extraction. */
    CHECK_EQF(pressure_bar_from_mv(1555, NOM_OFF, NOM_SCALE), 9.0f, 0.01f);
}

static void test_full_scale_lands_at_the_sensor_rail(void)
{
    /* 4.5 V at the sensor is 2250 mV at the pin, and must decode to the
     * sensor's full 13.79 bar rather than something short of it. */
    CHECK_EQF(pressure_bar_from_mv(2250, NOM_OFF, NOM_SCALE),
              PRESSURE_SENSOR_FS_BAR, 0.02f);
}

static void test_scale_is_linear(void)
{
    const float a = pressure_bar_from_mv(1000, NOM_OFF, NOM_SCALE);
    const float b = pressure_bar_from_mv(2000, NOM_OFF, NOM_SCALE);
    CHECK_EQF(b - a, 1000.0f / NOM_SCALE, 0.01f);
}

/* ---- calibration is honoured ---------------------------------------------- */

static void test_a_trimmed_zero_shifts_the_reading(void)
{
    /* Measured zero 8 mV high: every reading must come down by 8/145.03 bar. */
    CHECK_EQF(pressure_bar_from_mv(1555, 258.0f, NOM_SCALE), 9.0f - 8.0f / NOM_SCALE, 0.01f);
}

static void test_a_different_divider_ratio_changes_the_span(void)
{
    /* 5 % resistor mismatch: 138 mV/bar instead of 145.03. The whole reason
     * both constants live in config rather than being compiled in. */
    CHECK_EQF(pressure_bar_from_mv(1630, 250.0f, 138.0f), 10.0f, 0.01f);
}

/* ---- a bad zero must read negative, not zero ------------------------------- */

static void test_slightly_low_reading_is_reported_negative(void)
{
    /* An uncalibrated machine sits a little under its nominal zero. Clamping
     * this to 0 would make a miscalibrated sensor look perfect at rest, which
     * is exactly when it is easiest to notice and fix. */
    const float bar = pressure_bar_from_mv(240, NOM_OFF, NOM_SCALE);
    CHECK(bar < 0.0f);
    CHECK_EQF(bar, -10.0f / NOM_SCALE, 0.01f);
}

/* ---- corrupt calibration must not produce inf or NaN ----------------------- */

static void test_zero_span_does_not_divide_by_zero(void)
{
    const float bar = pressure_bar_from_mv(1555, NOM_OFF, 0.0f);
    CHECK(!isinf(bar) && !isnan(bar));
    CHECK_EQF(bar, 0.0f, 0.001f);
}

static void test_negative_span_is_rejected_not_inverted(void)
{
    /* A negative span would silently invert the sensor: rising pressure would
     * read as falling, and the overpressure interlock would never trip. */
    CHECK_EQF(pressure_bar_from_mv(1555, NOM_OFF, -145.03f), 0.0f, 0.001f);
}

static void test_nan_calibration_does_not_propagate(void)
{
    CHECK(!isnan(pressure_bar_from_mv(1555, NAN, NOM_SCALE)));
    CHECK(!isnan(pressure_bar_from_mv(1555, NOM_OFF, NAN)));
}

/* ---- plausibility ---------------------------------------------------------- */

static void test_a_resting_sensor_is_plausible(void)
{
    CHECK(pressure_mv_plausible(250));
}

static void test_a_saturated_sensor_is_still_plausible(void)
{
    /* THE IMPORTANT ONE. Full scale is 2250 mV. If the window rejected that,
     * a real over-pressure would present as "no sensor", the machine would
     * fall back to open loop, and the interlock built to catch it would never
     * see it. */
    CHECK(pressure_mv_plausible(2250));
    CHECK_EQF(pressure_bar_from_mv(2250, NOM_OFF, NOM_SCALE),
              PRESSURE_SENSOR_FS_BAR, 0.02f);
}

static void test_a_disconnected_sensor_is_not_plausible(void)
{
    /* No supply, or the signal wire off: the divider pulls the pin to ground.
     * The sensor's 0.5 V live zero is the only reason this is detectable —
     * a 0-5 V variant would read 0 mV at 0 bar and be indistinguishable. */
    CHECK(!pressure_mv_plausible(0));
    CHECK(!pressure_mv_plausible(49));
}

static void test_a_ripple_trough_is_plausible(void)
{
    /* Measured 2026-10-16: the lowest trough telemetry caught while the pump
     * filled an empty line. The old 150 mV floor rejected it and ended every
     * recipe shot. Pinned so the floor cannot creep back up past real signal. */
    CHECK(pressure_mv_plausible(148));
}

static void test_an_undivided_sensor_is_not_plausible(void)
{
    /* The divider's lower leg gone open circuit: the pin sees the sensor
     * directly. 4.5 V would read ~2450 mV of the ADC's range at best and is
     * well past anything a divided sensor can produce. */
    CHECK(!pressure_mv_plausible(2401));
    CHECK(!pressure_mv_plausible(3100));
}

static void test_window_edges_are_inclusive(void)
{
    CHECK(pressure_mv_plausible(PRESSURE_MV_MIN));
    CHECK(pressure_mv_plausible(PRESSURE_MV_MAX));
    CHECK(!pressure_mv_plausible(PRESSURE_MV_MIN - 1));
    CHECK(!pressure_mv_plausible(PRESSURE_MV_MAX + 1));
}

static void test_full_scale_sits_inside_the_window(void)
{
    /* Guards the invariant rather than a value: if anyone retunes the nominal
     * constants or the window, full scale must stay reachable. */
    const int fs_mv = (int)(NOM_OFF + PRESSURE_SENSOR_FS_BAR * NOM_SCALE);
    CHECK(fs_mv < PRESSURE_MV_MAX);
    CHECK(pressure_mv_plausible(fs_mv));
}

/* ---- loss debounce -------------------------------------------------------- */

static void test_one_bad_sample_is_not_a_loss(void)
{
    unsigned run = 0;
    CHECK(!pressure_lost_update(&run, false));
    CHECK(!pressure_lost_update(&run, true));
    CHECK(run == 0);
}

static void test_alternating_samples_are_never_a_loss(void)
{
    /* Stroke ripple aliased against the 100 Hz tick: bad, good, bad, good. */
    unsigned run = 0;
    for (int i = 0; i < 100; i++) {
        CHECK(!pressure_lost_update(&run, (i % 2) != 0));
    }
}

static void test_a_short_run_is_not_a_loss(void)
{
    unsigned run = 0;
    for (int i = 0; i < PRESSURE_LOST_TICKS - 1; i++) {
        CHECK(!pressure_lost_update(&run, false));
    }
}

static void test_a_full_run_is_a_loss_and_stays_one(void)
{
    unsigned run = 0;
    for (int i = 0; i < PRESSURE_LOST_TICKS - 1; i++) {
        pressure_lost_update(&run, false);
    }
    CHECK(pressure_lost_update(&run, false));
    /* An unplugged sensor stays lost however long it stays unplugged — the
     * counter saturates instead of wrapping back to "present". */
    for (int i = 0; i < 1000; i++) {
        CHECK(pressure_lost_update(&run, false));
    }
}

static void test_a_good_sample_resets_the_run(void)
{
    unsigned run = 0;
    for (int i = 0; i < PRESSURE_LOST_TICKS - 1; i++) {
        pressure_lost_update(&run, false);
    }
    CHECK(!pressure_lost_update(&run, true));
    for (int i = 0; i < PRESSURE_LOST_TICKS - 1; i++) {
        CHECK(!pressure_lost_update(&run, false));
    }
    CHECK(pressure_lost_update(&run, false));
}

int main(void)
{
    test_zero_reads_zero_bar();
    test_nine_bar_lands_where_the_datasheet_says();
    test_full_scale_lands_at_the_sensor_rail();
    test_scale_is_linear();
    test_a_trimmed_zero_shifts_the_reading();
    test_a_different_divider_ratio_changes_the_span();
    test_slightly_low_reading_is_reported_negative();
    test_zero_span_does_not_divide_by_zero();
    test_negative_span_is_rejected_not_inverted();
    test_nan_calibration_does_not_propagate();
    test_a_resting_sensor_is_plausible();
    test_a_saturated_sensor_is_still_plausible();
    test_a_disconnected_sensor_is_not_plausible();
    test_a_ripple_trough_is_plausible();
    test_an_undivided_sensor_is_not_plausible();
    test_window_edges_are_inclusive();
    test_full_scale_sits_inside_the_window();
    test_one_bad_sample_is_not_a_loss();
    test_alternating_samples_are_never_a_loss();
    test_a_short_run_is_not_a_loss();
    test_a_full_run_is_a_loss_and_stays_one();
    test_a_good_sample_resets_the_run();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("pressure: all checks passed\n");
    return 0;
}
