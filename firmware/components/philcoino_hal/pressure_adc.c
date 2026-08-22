#include "pressure_adc.h"

#include "esp_adc/adc_cali.h"
#include "esp_adc/adc_cali_scheme.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "pins.h"

static const char *TAG = "pressure";

/* 12 dB attenuation puts the full-scale input around 3100 mV. The divided
 * sensor spans 250-2250 mV, so it sits inside that with real headroom — and
 * the headroom is the point: it leaves room to TELL APART a full-scale reading
 * from a stuck-high one, which is what pressure_mv_plausible() relies on. */
#define PRESSURE_ATTEN     ADC_ATTEN_DB_12

/* Back-to-back samples, averaged. This is aimed at the ADC's own noise, which
 * is the dominant error on a single read.
 *
 * It does NOT touch the pump's 60 Hz stroke ripple: 16 reads take about half a
 * millisecond, so they all land at effectively the same point in the mains
 * cycle. That ripple is real signal rather than noise, and it is filtered
 * downstream — see the Kalman in the pump loop. */
#define PRESSURE_OVERSAMPLE 16

/* Fallback slope when the chip has no calibration eFuse burnt. Nominal
 * full-scale for 12 dB at 12-bit; good to a few percent, which is enough to
 * read a sensible number and notice that calibration is missing. */
#define PRESSURE_FALLBACK_FS_MV 3100

static adc_oneshot_unit_handle_t s_adc;
static adc_cali_handle_t         s_cali;      /* NULL when uncalibrated */
static bool                      s_ready;

esp_err_t pressure_adc_init(void)
{
    const adc_oneshot_unit_init_cfg_t unit = {
        .unit_id = ADC_UNIT_1,
    };
    esp_err_t err = adc_oneshot_new_unit(&unit, &s_adc);
    if (err != ESP_OK) {
        return err;
    }

    const adc_oneshot_chan_cfg_t chan = {
        .atten    = PRESSURE_ATTEN,
        .bitwidth = ADC_BITWIDTH_DEFAULT,
    };
    err = adc_oneshot_config_channel(s_adc, ADC_CH_PRESSURE, &chan);
    if (err != ESP_OK) {
        return err;
    }

#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
    const adc_cali_curve_fitting_config_t cali = {
        .unit_id  = ADC_UNIT_1,
        .chan     = ADC_CH_PRESSURE,
        .atten    = PRESSURE_ATTEN,
        .bitwidth = ADC_BITWIDTH_DEFAULT,
    };
    /* Not fatal if it fails — an unburnt eFuse is a manufacturing variation,
     * not a wiring fault, and a few percent of slope error is absorbed by
     * calibrating pressure_scale_mv_bar against a real gauge anyway. */
    if (adc_cali_create_scheme_curve_fitting(&cali, &s_cali) != ESP_OK) {
        s_cali = NULL;
    }
#endif

    s_ready = true;
    ESP_LOGI(TAG, "ADC1 ch%d on GPIO%d, %s",
             (int)ADC_CH_PRESSURE, (int)PIN_PRESSURE_ADC,
             s_cali ? "curve-fitted" : "UNCALIBRATED (no eFuse) — slope is nominal");
    return ESP_OK;
}

esp_err_t pressure_adc_read_mv(int *mv)
{
    if (!s_ready) {
        return ESP_ERR_INVALID_STATE;
    }

    int32_t sum = 0;
    for (int i = 0; i < PRESSURE_OVERSAMPLE; i++) {
        int one = 0;
        esp_err_t err = s_cali
            ? adc_oneshot_get_calibrated_result(s_adc, s_cali, ADC_CH_PRESSURE, &one)
            : adc_oneshot_read(s_adc, ADC_CH_PRESSURE, &one);
        if (err != ESP_OK) {
            return err;
        }
        sum += one;
    }

    const int avg = (int)(sum / PRESSURE_OVERSAMPLE);
    /* Calibrated reads already come back in mV; raw ones are counts. */
    *mv = s_cali ? avg : (avg * PRESSURE_FALLBACK_FS_MV) / 4095;
    return ESP_OK;
}
