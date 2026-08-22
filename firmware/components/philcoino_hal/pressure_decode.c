/* Pure pressure scaling — see pressure_decode.h. No ESP-IDF here. */

#include "pressure_decode.h"

#include <math.h>

bool pressure_mv_plausible(int mv)
{
    return mv >= PRESSURE_MV_MIN && mv <= PRESSURE_MV_MAX;
}

float pressure_bar_from_mv(int mv, float offset_mv, float scale_mv_bar)
{
    /* Also catches NaN, since every comparison against NaN is false. A zero or
     * negative span is a corrupt config rather than a sensor problem, and
     * returning 0 keeps it from propagating an inf into the control path. */
    if (!(scale_mv_bar > 0.0f) || isnan(offset_mv)) {
        return 0.0f;
    }
    return ((float)mv - offset_mv) / scale_mv_bar;
}
