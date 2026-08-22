#include "psm.h"

#ifdef ESP_PLATFORM
#include "esp_attr.h"
#else
#define IRAM_ATTR      /* psm.c also builds in native host-tests/. */
#endif

/* This used to be ordinary flash code after the accumulator was split from
 * zc_isr so host-tests/ could prove its arithmetic. During an NVS commit that
 * made zc_isr jump to 0x420a1f64 with the cache disabled and panic. Keeping the
 * pure routine testable is still useful; pinning its ESP build here makes that
 * factoring safe. */
bool IRAM_ATTR psm_should_conduct(psm_state_t *s, uint8_t power_pct)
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
