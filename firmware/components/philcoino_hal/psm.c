#include "psm.h"

bool psm_should_conduct(psm_state_t *s, uint8_t power_pct)
{
    /* Off is off. Returning early also stops the accumulator drifting while
     * idle, so the first cycle after a restart is not arbitrarily early. */
    if (power_pct == 0) {
        s->acc = 0;
        return false;
    }

    if (power_pct > PSM_MAX_PCT) {
        power_pct = PSM_MAX_PCT;
    }

    s->acc += power_pct;
    if (s->acc >= 100) {
        s->acc -= 100;
        return true;
    }
    return false;
}
