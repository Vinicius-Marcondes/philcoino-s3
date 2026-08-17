/* Heater SSR on GPIO21, active high.
 *
 * The SSR is an on/off device; the time-proportional modulation lives in
 * machine.c's heater task. This driver only owns the pin — but it owns it
 * carefully, because this is the output that can boil a machine dry.
 */

#ifndef PHILCOINO_HEATER_SSR_H
#define PHILCOINO_HEATER_SSR_H

#include <stdbool.h>

#include "esp_err.h"

/* Configures GPIO21 as an output with an internal pull-down and drives it LOW
 * before returning. Must be called before anything else in phal_init(), so the
 * window in which the pin is undefined is as short as software can make it.
 *
 * NOTE: between power-on and this call, GPIO21 sits in the ESP32-S3's reset
 * default — input, no pull. A floating input into a 3 V-triggered SSR is
 * indeterminate, and no firmware can cover that window. A 10 kohm pull-down at
 * the SSR input is the hardware backstop; see docs/01-hardware.md. */
esp_err_t heater_ssr_init(void);

void heater_ssr_set(bool on);

/* Current commanded state, for telemetry and for asserting in tests that the
 * fault path really did drive the pin low rather than merely intending to. */
bool heater_ssr_get(void);

#endif /* PHILCOINO_HEATER_SSR_H */
