/* Scale arithmetic tests.
 *
 * The one that earns its place is sign extension: a 24-bit two's-complement
 * value widened wrongly turns a reading of -1 g into roughly +16 million, and
 * a tared load cell sits slightly negative much of the time. That is normal
 * operation, not an edge case.
 */

#include "scale_filter.h"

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

/* ---- sign extension ------------------------------------------------------ */

static void test_positive_values_decode(void)
{
    CHECK(scale_decode24(0x000000) == 0);
    CHECK(scale_decode24(0x000001) == 1);
    CHECK(scale_decode24(0x7FFFFF) == 8388607);      /* full positive scale */
}

static void test_negative_values_sign_extend(void)
{
    /* THE test. 0xFFFFFF is -1, not 16777215. */
    CHECK(scale_decode24(0xFFFFFF) == -1);
    CHECK(scale_decode24(0xFFFFFE) == -2);
    CHECK(scale_decode24(0x800000) == -8388608);     /* full negative scale */
    /* A tared cell reading slightly light — the everyday case. */
    CHECK(scale_decode24(0xFFF000) == -4096);
}

static void test_high_byte_is_ignored(void)
{
    /* The driver shifts in 24 bits; anything above must not leak through. */
    CHECK(scale_decode24(0xAB000001u) == 1);
}

/* ---- median -------------------------------------------------------------- */

static void test_median_rejects_a_single_spike(void)
{
    median3_t m; median3_reset(&m);
    median3_push(&m, 1000);
    median3_push(&m, 1000);
    CHECK(median3_push(&m, 999999) == 1000);   /* spike ignored */
    CHECK(median3_push(&m, 1000)   == 1000);   /* and it stays ignored */
}

static void test_median_tracks_a_real_ramp(void)
{
    /* A shot is a ramp, not a step. The filter must follow it, only one
     * sample behind — not smooth it away. */
    median3_t m; median3_reset(&m);
    int32_t last = 0;
    for (int32_t v = 0; v <= 1000; v += 100) {
        last = median3_push(&m, v);
    }
    CHECK(last == 900);        /* one sample of lag, as designed */
}

static void test_median_before_three_samples(void)
{
    /* Must not invent a value it never measured. */
    median3_t m; median3_reset(&m);
    CHECK(median3_push(&m, 500) == 500);
    const int32_t two = median3_push(&m, 600);
    CHECK(two == 500 || two == 600);
}

static void test_median_handles_negatives(void)
{
    median3_t m; median3_reset(&m);
    median3_push(&m, -50);
    median3_push(&m, -40);
    CHECK(median3_push(&m, -45) == -45);
}

/* ---- calibration --------------------------------------------------------- */

static void test_calibration_round_trips(void)
{
    /* The real reference mass. */
    const float KNOWN = 121.6f;
    const int32_t offset = 12345;
    const int32_t at_mass = offset + 243200;      /* 2000 counts per gram */

    float factor = 0.0f;
    CHECK(scale_derive_factor(at_mass, offset, KNOWN, &factor));
    CHECK_EQF(factor, 2000.0f, 0.5f);
    CHECK_EQF(scale_to_grams(at_mass, offset, factor), KNOWN, 0.01f);
    CHECK_EQF(scale_to_grams(offset, offset, factor), 0.0f, 0.01f);

    /* A double shot, well below the calibration point — the range that matters. */
    CHECK_EQF(scale_to_grams(offset + 72000, offset, factor), 36.0f, 0.05f);
}

static void test_calibration_rejects_a_missing_mass(void)
{
    /* Nothing placed on the cell: delta is noise. Storing a near-zero factor
     * would make every later reading enormous. */
    float factor = 1.0f;
    CHECK(!scale_derive_factor(12345, 12345, 121.6f, &factor));
    CHECK(!scale_derive_factor(12400, 12345, 121.6f, &factor));
    CHECK(factor == 1.0f);          /* left untouched */
}

static void test_calibration_rejects_nonsense_reference(void)
{
    float factor = 1.0f;
    CHECK(!scale_derive_factor(500000, 0, 0.0f, &factor));
    CHECK(!scale_derive_factor(500000, 0, -5.0f, &factor));
    CHECK(!scale_derive_factor(500000, 0, NAN, &factor));
}

static void test_negative_weight_is_reported_not_clamped(void)
{
    /* Lifting the cup off after taring gives a genuine negative. Clamping it
     * to zero would hide a bad tare, which is worth seeing. */
    CHECK(scale_to_grams(0, 2000, 100.0f) < 0.0f);
    CHECK_EQF(scale_to_grams(0, 2000, 100.0f), -20.0f, 0.01f);
}

static void test_uncalibrated_factor_does_not_divide_by_zero(void)
{
    CHECK(scale_to_grams(50000, 0, 0.0f) == 0.0f);
    CHECK(!isnan(scale_to_grams(50000, 0, NAN)));
}

int main(void)
{
    test_positive_values_decode();
    test_negative_values_sign_extend();
    test_high_byte_is_ignored();
    test_median_rejects_a_single_spike();
    test_median_tracks_a_real_ramp();
    test_median_before_three_samples();
    test_median_handles_negatives();
    test_calibration_round_trips();
    test_calibration_rejects_a_missing_mass();
    test_calibration_rejects_nonsense_reference();
    test_negative_weight_is_reported_not_clamped();
    test_uncalibrated_factor_does_not_divide_by_zero();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("scale: all checks passed\n");
    return 0;
}
