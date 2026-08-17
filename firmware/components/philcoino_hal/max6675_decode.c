/* Pure MAX6675 word decoding. No ESP-IDF — host-tests/ compiles this directly. */

#include "max6675.h"

max6675_reading_t max6675_decode(uint16_t word)
{
    max6675_reading_t r = { .temp_c = 0.0f, .open_circuit = false, .valid = false };

    /* All ones means nothing is driving the data line and our pull-up won.
     * That is a missing module or a broken wire, not a reading. Checked first
     * because 0xFFFF also happens to set the open-circuit bit, and reporting
     * "thermocouple unplugged" for an absent module would send someone looking
     * at the wrong end of the harness. */
    if (word == 0xFFFFu) {
        return r;
    }

    /* All zeroes means nothing is driving the line either — CS stuck, module
     * unpowered, or data shorted low. A genuine 0 C reading is indistinguishable
     * from this, but an espresso machine indoors is never at 0 C, so treating it
     * as a wiring fault is the safer reading of the same bits. */
    if (word == 0x0000u) {
        return r;
    }

    /* Framing check. D15 is always 0 and D1 (device ID) is always 0 on a real
     * MAX6675. Either being set means we are not aligned to the word boundary —
     * usually a clock-edge bug — and every other field is then meaningless. */
    if ((word & MAX6675_DUMMY_BIT) || (word & MAX6675_ID_BIT)) {
        return r;
    }

    r.valid        = true;
    r.open_circuit = (word & MAX6675_OPEN_BIT) != 0;
    /* D14..D3, 0.25 C per count. */
    r.temp_c       = (float)(word >> 3) * 0.25f;

    return r;
}
