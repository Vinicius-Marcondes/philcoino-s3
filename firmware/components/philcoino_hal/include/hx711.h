/* HX711 load-cell amplifier.
 *
 * Bit-banged: there is no standard bus here, just a clock and a data line with
 * one hard timing rule.
 *
 * PD_SCK HELD HIGH BEYOND 60 us POWERS THE CHIP DOWN. That is also how you
 * deliberately power it down, so it is not a fault condition — but an
 * unintended power-down mid-read returns garbage and resets the gain setting.
 * The 24 data clocks plus the gain-select pulses therefore run inside a
 * critical section: ~2 us per half-bit, ~55 us total, about 25x margin.
 *
 * The critical section runs on CORE 1. portENTER_CRITICAL() disables
 * interrupts on the calling core only, and the zero-cross ISR lives on core 0,
 * so putting the scale on the other core removes the interaction entirely
 * rather than merely bounding it.
 */

#ifndef PHILCOINO_HX711_H
#define PHILCOINO_HX711_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

/* Total clock pulses. The 25th selects channel A at gain 128 for the NEXT
 * conversion, which is what a load cell wants. */
#define HX711_PULSES_A128 25

esp_err_t hx711_init(void);

/* True when DOUT has gone low, meaning a conversion is ready. Cheap. */
bool hx711_ready(void);

/* Reads one conversion. Returns ESP_ERR_TIMEOUT if no data is ready, so the
 * caller can poll without blocking. The value is sign-extended. */
esp_err_t hx711_read(int32_t *out);

/* Conversions actually completed since boot, for measuring the real sample
 * rate rather than assuming it from how RATE is strapped. */
uint32_t hx711_conversions(void);

#endif /* PHILCOINO_HX711_H */
