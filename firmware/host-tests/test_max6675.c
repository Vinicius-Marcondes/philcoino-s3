/* Tests for MAX6675 word decoding.
 *
 * The decode is where a silent, dangerous bug lives: an off-by-one on the clock
 * edge or a missing shift produces a temperature that looks fine at room
 * temperature and is badly wrong when hot. These pin the bit layout down.
 */

#include "max6675.h"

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

#define CHECK_EQF(a, b)                                                    \
    do {                                                                   \
        if (fabsf((a) - (b)) > 1e-3f) {                                    \
            printf("FAIL %s:%d  %s == %s  (%f vs %f)\n",                   \
                   __FILE__, __LINE__, #a, #b, (double)(a), (double)(b));  \
            g_failures++;                                                  \
        }                                                                  \
    } while (0)

/* Build a word the way the chip does, so the tests describe the datasheet
 * rather than mirroring the implementation's arithmetic. */
static uint16_t make_word(uint16_t counts_12bit, bool open)
{
    return (uint16_t)((counts_12bit & 0x0FFFu) << 3) | (open ? MAX6675_OPEN_BIT : 0u);
}

static void test_zero_celsius_is_a_wiring_fault(void)
{
    /* 0x0000 is indistinguishable from "line held low". Indoors, a real
     * espresso machine is never at 0 C, so this must not be trusted. */
    max6675_reading_t r = max6675_decode(0x0000);
    CHECK(!r.valid);
}

static void test_all_ones_is_absent_module(void)
{
    /* Pull-up wins when nothing drives the line. Must be reported as invalid
     * rather than as an open thermocouple — different fault, different fix. */
    max6675_reading_t r = max6675_decode(0xFFFF);
    CHECK(!r.valid);
}

static void test_room_temperature(void)
{
    /* 22.75 C = 91 counts at 0.25 C */
    max6675_reading_t r = max6675_decode(make_word(91, false));
    CHECK(r.valid);
    CHECK(!r.open_circuit);
    CHECK_EQF(r.temp_c, 22.75f);
}

static void test_quantisation_is_quarter_degree(void)
{
    CHECK_EQF(max6675_decode(make_word(1, false)).temp_c, 0.25f);
    CHECK_EQF(max6675_decode(make_word(2, false)).temp_c, 0.50f);
    CHECK_EQF(max6675_decode(make_word(3, false)).temp_c, 0.75f);
    CHECK_EQF(max6675_decode(make_word(4, false)).temp_c, 1.00f);
}

static void test_brew_and_steam_setpoints_decode(void)
{
    /* The two temperatures this machine actually cares about. */
    CHECK_EQF(max6675_decode(make_word(372, false)).temp_c, 93.0f);   /* brew  */
    CHECK_EQF(max6675_decode(make_word(540, false)).temp_c, 135.0f);  /* steam */
}

static void test_open_circuit_flag(void)
{
    max6675_reading_t r = max6675_decode(make_word(91, true));
    CHECK(r.valid);          /* framing is fine — the module is talking */
    CHECK(r.open_circuit);   /* it is telling us the probe is unplugged */
}

static void test_framing_errors_rejected(void)
{
    /* D15 must be 0. Set it and the word is misaligned — almost always a
     * clock-edge bug, and every other field is then garbage. */
    CHECK(!max6675_decode(make_word(91, false) | MAX6675_DUMMY_BIT).valid);
    /* D1 (device ID) must be 0 too. */
    CHECK(!max6675_decode(make_word(91, false) | MAX6675_ID_BIT).valid);
}

static void test_d0_tristate_ignored(void)
{
    /* D0 is undefined and must not disturb the temperature. */
    const float a = max6675_decode(make_word(372, false)).temp_c;
    const float b = max6675_decode(make_word(372, false) | 0x0001u).temp_c;
    CHECK_EQF(a, b);
}

static void test_off_by_one_shift_would_be_caught(void)
{
    /* Guards the classic bug directly. If the implementation shifted by 2 or 4
     * instead of 3, this 93 C word would decode to 186 C or 46.5 C. Both are
     * plausible-looking numbers, which is exactly what makes the bug dangerous. */
    max6675_reading_t r = max6675_decode(make_word(372, false));
    CHECK_EQF(r.temp_c, 93.0f);
    CHECK(r.temp_c < 100.0f);
    CHECK(r.temp_c > 90.0f);
}

static void test_full_scale(void)
{
    /* 0x0FFF counts = 1023.75 C, the top of the chip's range. Well past what
     * our probes survive, but it must decode rather than wrap. */
    max6675_reading_t r = max6675_decode(make_word(0x0FFF, false));
    CHECK(r.valid);
    CHECK_EQF(r.temp_c, 1023.75f);
    CHECK(r.temp_c > MAX6675_SANE_MAX_C);   /* safety will reject it */
}

int main(void)
{
    test_zero_celsius_is_a_wiring_fault();
    test_all_ones_is_absent_module();
    test_room_temperature();
    test_quantisation_is_quarter_degree();
    test_brew_and_steam_setpoints_decode();
    test_open_circuit_flag();
    test_framing_errors_rejected();
    test_d0_tristate_ignored();
    test_off_by_one_shift_would_be_caught();
    test_full_scale();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("max6675: all checks passed\n");
    return 0;
}
