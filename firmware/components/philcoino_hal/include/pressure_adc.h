/* Pressure transducer ADC — the target half.
 *
 * ESP-IDF oneshot ADC on ADC1. Scaling and plausibility live in the pure
 * pressure_decode.c; this file only turns a pin into millivolts.
 *
 * ADC1, NOT ADC2. On the ESP32-S3 the ADC2 controller is arbitrated with the
 * Wi-Fi driver, and Wi-Fi is up permanently here — ADC2 reads would fail
 * intermittently and unpredictably. See docs/01-hardware.md.
 */

#ifndef PHILCOINO_PRESSURE_ADC_H
#define PHILCOINO_PRESSURE_ADC_H

#include "esp_err.h"

esp_err_t pressure_adc_init(void);

/* Millivolts at the pin, oversampled. Returns ESP_ERR_INVALID_STATE before
 * init. The value is meaningless until pressure_mv_plausible() agrees. */
esp_err_t pressure_adc_read_mv(int *mv);

#endif /* PHILCOINO_PRESSURE_ADC_H */
