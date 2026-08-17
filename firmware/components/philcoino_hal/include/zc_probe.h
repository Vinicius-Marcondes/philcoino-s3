/* Zero-cross signal diagnostic — commissioning only.
 *
 * docs/01-hardware.md flags the RobotDyn ZC pulse polarity and width as
 * unverified and varying by board revision. Guessing would mean discovering the
 * truth by firing a triac at the wrong time, so this measures the signal first:
 * edge rate, polarity balance and pulse width, with nothing driven.
 *
 * If the rate is not ~120 Hz at 60 Hz mains, everything downstream is wrong and
 * there is no point continuing.
 *
 * Behind CONFIG_PHILCOINO_FAULT_INJECT, which already gates commissioning-only
 * endpoints and defaults off.
 */

#ifndef PHILCOINO_ZC_PROBE_H
#define PHILCOINO_ZC_PROBE_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

typedef struct {
    float    edges_per_s;
    uint32_t rising;
    uint32_t falling;
    uint32_t high_us_mean;   /* time the line spends high, if pulsed */
    uint32_t gap_us_mean;    /* between successive edges of the same polarity */
    uint32_t gap_us_min;
    uint32_t gap_us_max;
    bool     present;        /* any edges at all in the sample window */
} zc_stats_t;

/* Installs an IRAM ISR on both edges of the ZC pin and samples for window_ms.
 * Blocks for that duration. Removes the handler before returning, so it cannot
 * interfere with the real dimmer ISR afterwards. */
esp_err_t zc_probe_run(uint32_t window_ms, zc_stats_t *out);

#endif /* PHILCOINO_ZC_PROBE_H */
