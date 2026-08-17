#include "scale_filter.h"

#include <math.h>
#include <stddef.h>

int32_t scale_decode24(uint32_t raw)
{
    raw &= 0x00FFFFFFu;
    /* Bit 23 set means negative: fill the top byte so int32 sees the right
     * value. Without this a reading of -1 comes back as 16777215. */
    if (raw & 0x00800000u) {
        raw |= 0xFF000000u;
    }
    return (int32_t)raw;
}

void median3_reset(median3_t *m)
{
    m->v[0] = m->v[1] = m->v[2] = 0;
    m->n = 0;
    m->i = 0;
}

int32_t median3_push(median3_t *m, int32_t sample)
{
    m->v[m->i] = sample;
    m->i = (uint8_t)((m->i + 1) % 3);
    if (m->n < 3) {
        m->n++;
    }

    /* Before three samples exist there is nothing to take a median of, and
     * inventing one would report a weight that was never measured. */
    if (m->n == 1) {
        return sample;
    }
    if (m->n == 2) {
        const int32_t a = m->v[0], b = m->v[1];
        return a < b ? a : b;      /* either is defensible; be deterministic */
    }

    const int32_t a = m->v[0], b = m->v[1], c = m->v[2];
    if ((a <= b && b <= c) || (c <= b && b <= a)) return b;
    if ((b <= a && a <= c) || (c <= a && a <= b)) return a;
    return c;
}

float scale_to_grams(int32_t raw, int32_t offset, float factor)
{
    if (!(fabsf(factor) > 1e-6f) || isnan(factor)) {
        return 0.0f;               /* uncalibrated: report nothing, not garbage */
    }
    return (float)(raw - offset) / factor;
}

bool scale_derive_factor(int32_t raw_at_mass, int32_t offset,
                         float known_g, float *out_factor)
{
    if (out_factor == NULL || isnan(known_g) || known_g <= 0.0f) {
        return false;
    }
    const int32_t delta = raw_at_mass - offset;
    /* No change means the mass never landed on the cell, or the cell is dead.
     * Storing a near-zero factor here would make every later reading enormous. */
    if (delta > -1000 && delta < 1000) {
        return false;
    }
    *out_factor = (float)delta / known_g;
    return true;
}
