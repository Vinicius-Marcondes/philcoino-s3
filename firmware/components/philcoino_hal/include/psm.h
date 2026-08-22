/* Pulse-Skip Modulation for the pump — the pure half.
 *
 * No ESP-IDF, so host-tests/ can prove the arithmetic. The ISR in ac_dimmer.c
 * is a thin wrapper around psm_should_conduct().
 *
 * WHOLE MAINS CYCLES, not half-cycles. The ULKA contains a series diode and
 * strokes once per full cycle, so a decision taken on every zero crossing runs
 * at twice the rate the pump can respond. Worse, at 50 % that produces
 * on,off,on,off — period 2, exactly matching the mains polarity period — so
 * depending on phase the pump receives every stroke or none. 50 % is also this
 * pump's minimum useful power, so the failure would land squarely in the
 * operating range. See docs/01-hardware.md.
 *
 * Power is N_on / N_total, exactly linear. No RMS curve, no lookup table — so
 * there is no read-only data to place for the ISR. The implementation is also
 * explicitly IRAM_ATTR: table-free arithmetic alone does not move code out of
 * mapped flash.
 */

#ifndef PHILCOINO_PSM_H
#define PHILCOINO_PSM_H

#include <stdbool.h>
#include <stdint.h>

/* Hard ceiling, enforced here so no API path can exceed it even if the config
 * layer were bypassed. Mirrors PHILCOINO_PUMP_CAP_MAX_PCT. */
#define PSM_MAX_PCT 90

typedef struct {
    uint16_t acc;
} psm_state_t;

static inline void psm_reset(psm_state_t *s) { s->acc = 0; }

/* Call once per FULL mains cycle. Returns true if this cycle should conduct.
 *
 * Bresenham: the accumulator carries the fractional remainder, so the long-run
 * average equals power_pct exactly rather than approximately. */
bool psm_should_conduct(psm_state_t *s, uint8_t power_pct);

#endif /* PHILCOINO_PSM_H */
