/* Scale arithmetic — the pure half.
 *
 * No ESP-IDF, so host-tests/ can exercise it. hx711.c holds only the
 * bit-banging. Same split that caught real bugs in config.c, safety.c and
 * temp_pid.c.
 */

#ifndef PHILCOINO_SCALE_FILTER_H
#define PHILCOINO_SCALE_FILTER_H

#include <stdbool.h>
#include <stdint.h>

/* Sign-extend a 24-bit two's-complement HX711 word into int32.
 *
 * The bug worth guarding: widen it wrongly and a small negative reading becomes
 * ~16.7 million. A tared load cell sits slightly negative much of the time, so
 * this is normal operation, not an edge case. */
int32_t scale_decode24(uint32_t raw);

/* Median-of-3.
 *
 * Deliberately the lightest useful filter. At 10 SPS every extra sample of
 * averaging is 100 ms of lag, and lag translates directly into overshoot when
 * stopping a shot on weight. This kills single-sample spikes for one sample of
 * delay; anything heavier waits until a real trace with the pump running says
 * it is needed. */
typedef struct {
    int32_t v[3];
    uint8_t n;      /* samples seen, saturating at 3 */
    uint8_t i;      /* ring index */
} median3_t;

void    median3_reset(median3_t *m);
int32_t median3_push(median3_t *m, int32_t sample);

/* Counts -> grams. offset is the tare in raw counts; factor is counts per gram.
 *
 * factor is never allowed to be zero by config_clamp(), but this guards anyway:
 * this runs in the control path and a divide by zero would take the machine
 * down mid-shot. */
float scale_to_grams(int32_t raw, int32_t offset, float factor);

/* Derive counts per gram from a calibration reading. Returns false if the
 * measurement is unusable — same mass as the tare, or a nonsense reference. */
bool scale_derive_factor(int32_t raw_at_mass, int32_t offset,
                         float known_g, float *out_factor);

#endif /* PHILCOINO_SCALE_FILTER_H */
