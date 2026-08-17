/* MAX6675 K-type thermocouple reader — two modules on a shared clock.
 *
 * Split deliberately: max6675_decode() is pure C with no ESP-IDF dependency so
 * host-tests/ can exercise it, while the bit-banging that produces the raw word
 * lives in max6675.c. Getting the decode wrong is silent and dangerous; getting
 * it tested is cheap.
 */

#ifndef PHILCOINO_MAX6675_H
#define PHILCOINO_MAX6675_H

#include <stdbool.h>
#include <stdint.h>

/* Word layout, MSB first (datasheet):
 *   D15      dummy sign bit, always 0
 *   D14..D3  12-bit temperature, 0.25 C/LSB
 *   D2       thermocouple open flag
 *   D1       device ID, always 0
 *   D0       tri-state
 */
#define MAX6675_OPEN_BIT   0x0004u   /* D2 */
#define MAX6675_DUMMY_BIT  0x8000u   /* D15 */
#define MAX6675_ID_BIT     0x0002u   /* D1 */

/* The probes are FTARB03-K, rated to 250 C. Anything past this is a broken
 * sensor rather than a hot boiler — see docs/01-hardware.md. */
#define MAX6675_SANE_MAX_C 300.0f

typedef struct {
    float temp_c;        /* meaningless unless valid */
    bool  open_circuit;  /* D2 set: no thermocouple attached to the module */
    bool  valid;         /* false when the word cannot be trusted at all   */
} max6675_reading_t;

/* Pure. Decodes one 16-bit word.
 *
 * valid=false is returned for words that cannot have come from a healthy
 * module: 0xFFFF (module absent or data line floating high) and any word with
 * the dummy or device-ID bits set wrong. This is what separates "no module" from
 * "module present, thermocouple unplugged" — the latter sets open_circuit but
 * still reports valid framing. */
max6675_reading_t max6675_decode(uint16_t word);

/* --- hardware half ------------------------------------------------------
 * Guarded so host-tests/ can include this header for max6675_decode() without
 * dragging in ESP-IDF. ESP_PLATFORM is defined by the IDF build system. */
#ifdef ESP_PLATFORM

#include "esp_err.h"

esp_err_t max6675_init(void);

/* Reads both modules in a single shared-clock pass. Returns ESP_OK even when a
 * reading is invalid or open-circuit — the transaction succeeded, the sensor is
 * what is broken. Inspect the per-channel flags. */
esp_err_t max6675_read_pair(max6675_reading_t *brew, max6675_reading_t *steam);

#endif /* ESP_PLATFORM */

#endif /* PHILCOINO_MAX6675_H */
