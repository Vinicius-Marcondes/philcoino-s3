#include "ac_dimmer.h"

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "pins.h"
#include "psm.h"

static const char *TAG = "dimmer";

/* Touched by the ISR. Everything the ISR reads must be in DRAM — no .rodata,
 * no PSRAM — because an NVS commit disables the flash cache and a non-resident
 * access from an IRAM ISR faults. PSM needs no lookup table, which is a large
 * part of why it was chosen over phase-angle control. */
static volatile uint8_t  s_pct;
static volatile uint32_t s_pct_ms;        /* deadman stamp */
static volatile int64_t  s_last_zc_us;
static volatile bool     s_zc_lost;
static volatile uint32_t s_cycles;
static volatile uint32_t s_conducted;
static volatile uint8_t  s_half;          /* toggles: decide on every 2nd edge */
static psm_state_t       s_psm;

static esp_timer_handle_t s_zc_watch;

static inline void IRAM_ATTR gate(bool on)
{
    gpio_set_level(PIN_DIMMER_OUT, on ? 1 : 0);
}

/* PERIODIC staleness check, run from the esp_timer task.
 *
 * Deliberately not a one-shot re-armed by the ISR: esp_timer_start_once() is
 * not ISR-safe. Deliberately not re-armed by ac_dimmer_set_pct() either — that
 * is called every 250 ms by ctrl_task, so a 25 ms one-shot would fire between
 * every pair of calls and false-trip continuously.
 *
 * Running in the esp_timer task also makes it independent of both ctrl_task and
 * heater_task, so it still fires if either dies — which matters, because a gate
 * left high with no zero crossings means the triac keeps conducting. */
static void zc_watch_cb(void *arg)
{
    (void)arg;
    if (s_pct == 0) {
        s_zc_lost = false;      /* not pumping: nothing to lose */
        return;
    }
    const int64_t age_us = esp_timer_get_time() - s_last_zc_us;
    if (age_us > (int64_t)DIMMER_ZC_TIMEOUT_MS * 1000) {
        gate(false);
        if (!s_zc_lost) {
            s_zc_lost = true;
            ESP_LOGE(TAG, "zero-cross lost (%lld ms) — gate forced low",
                     (long long)(age_us / 1000));
        }
    } else if (s_zc_lost) {
        s_zc_lost = false;
        ESP_LOGI(TAG, "zero-cross recovered");
    }
}

static void IRAM_ATTR zc_isr(void *arg)
{
    (void)arg;
    const int64_t now_us = esp_timer_get_time();
    s_last_zc_us = now_us;

    /* Decide once per FULL mains cycle, not per zero crossing.
     *
     * The ULKA has a series diode and strokes once per full cycle, so deciding
     * at 120 Hz runs at twice the rate the pump can respond. At 50 % that gives
     * on,off,on,off — period 2, matching the mains polarity period — and the
     * pump then receives every stroke or none depending on phase. 50 % is also
     * this pump's minimum useful power, so the failure would sit right in the
     * middle of the operating range. */
    s_half ^= 1;
    if (s_half) {
        return;
    }

    /* Deadman. A live ISR faithfully applying a dead task's last command is
     * exactly the hazard closed for the heater in M2. */
    const uint32_t now_ms = (uint32_t)(now_us / 1000);
    if (now_ms - s_pct_ms > DIMMER_DEADMAN_MS) {
        gate(false);
        return;
    }

    s_cycles++;
    const bool on = psm_should_conduct(&s_psm, s_pct);
    if (on) {
        s_conducted++;
    }
    gate(on);
}

/* Claims the ZC pin and installs the dimmer's own handler.
 *
 * Split out of ac_dimmer_init() because zc_probe.c borrows this pin: it
 * reconfigures the interrupt to ANYEDGE and swaps in its own handler, and
 * gpio_isr_handler_remove() at the end of the probe restores NEITHER. Without a
 * way back the pump is dead until reboot — the ISR that fires the triac simply
 * never runs again, and zc_lost latches the moment anything tries to pump.
 *
 * Idempotent, so calling it when nothing was disturbed is harmless. */
esp_err_t ac_dimmer_zc_rearm(void)
{
    /* Measured push-pull, so no pull needed. Falling edge: the pulse is ~480 us
     * wide and either edge would do for whole-cycle PSM, but picking one keeps
     * the half-cycle toggle deterministic. */
    const gpio_config_t in = {
        .pin_bit_mask = BIT64(PIN_DIMMER_ZC),
        .mode         = GPIO_MODE_INPUT,
        .pull_up_en   = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type    = GPIO_INTR_NEGEDGE,
    };
    esp_err_t err = gpio_config(&in);
    if (err != ESP_OK) {
        return err;
    }

    /* ESP_INTR_FLAG_IRAM so the handler survives a flash-cache disable during
     * any nvs_commit(). NOTE: esp_intr_alloc() binds to the calling core, so
     * this must run on the control core. */
    err = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        return err;
    }
    err = gpio_isr_handler_add(PIN_DIMMER_ZC, zc_isr, NULL);
    if (err != ESP_OK) {
        return err;
    }

    /* The watchdog measures "time since the last edge", and while the probe
     * held the pin our ISR saw none. Without this the very next 5 ms tick
     * reports zc_lost for an outage that is already over. */
    s_last_zc_us = esp_timer_get_time();
    s_half       = 0;
    return ESP_OK;
}

esp_err_t ac_dimmer_init(void)
{
    /* Output first and low, before the interrupt can ever fire. */
    const gpio_config_t out = {
        .pin_bit_mask = BIT64(PIN_DIMMER_OUT),
        .mode         = GPIO_MODE_OUTPUT,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .pull_up_en   = GPIO_PULLUP_DISABLE,
        .intr_type    = GPIO_INTR_DISABLE,
    };
    esp_err_t err = gpio_config(&out);
    if (err != ESP_OK) {
        return err;
    }
    gpio_set_level(PIN_DIMMER_OUT, 0);
    /* The DIM input needs >10 mA, which is above the S3's default drive. */
    gpio_set_drive_capability(PIN_DIMMER_OUT, GPIO_DRIVE_CAP_3);

    psm_reset(&s_psm);
    s_pct = 0;
    s_pct_ms = 0;
    s_zc_lost = false;
    s_cycles = s_conducted = 0;

    const esp_timer_create_args_t targs = {
        .callback = zc_watch_cb,
        .name     = "zc_watch",
    };
    err = esp_timer_create(&targs, &s_zc_watch);
    if (err != ESP_OK) {
        return err;
    }
    /* Periodic, started once and left running. Checking every 5 ms bounds the
     * worst-case detection at ~30 ms, or two mains cycles. */
    s_last_zc_us = esp_timer_get_time();
    err = esp_timer_start_periodic(s_zc_watch, 5000);
    if (err != ESP_OK) {
        return err;
    }

    err = ac_dimmer_zc_rearm();
    if (err != ESP_OK) {
        return err;
    }

    ESP_LOGI(TAG, "PSM dimmer: zc=GPIO%d dim=GPIO%d, cap %d%%, deadman %dms",
             PIN_DIMMER_ZC, PIN_DIMMER_OUT, PSM_MAX_PCT, DIMMER_DEADMAN_MS);
    return ESP_OK;
}

void ac_dimmer_set_pct(uint8_t pct)
{
    if (pct > PSM_MAX_PCT) {
        pct = PSM_MAX_PCT;
    }
    s_pct    = pct;
    s_pct_ms = (uint32_t)(esp_timer_get_time() / 1000);

    /* The staleness check runs on its own periodic timer; nothing to arm here.
     * Going to zero drops the gate immediately rather than waiting for the next
     * zero crossing. */
    if (pct == 0) {
        gate(false);
    }
}

bool ac_dimmer_zc_lost(void)
{
    return s_zc_lost;
}

uint32_t ac_dimmer_take_clicks(void)
{
    /* A 32-bit read-and-clear against an ISR that only increments. A stroke
     * landing between the two lines is lost rather than double-counted, which
     * at 60 strokes/s over a 50 ms window is under 2 % worst case and always
     * in the direction of under-reporting flow. Under-reporting makes the
     * controller ask for MORE pump, so the error is self-correcting rather
     * than runaway. Not worth a critical section on the zero-cross path. */
    const uint32_t n = s_conducted;
    s_conducted = 0;
    return n;
}

void ac_dimmer_stats(uint32_t *cycles, uint32_t *conducted)
{
    if (cycles)    *cycles    = s_cycles;
    if (conducted) *conducted = s_conducted;
}
