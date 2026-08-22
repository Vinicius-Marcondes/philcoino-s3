/* The peripheral boundary.
 *
 * Everything above this line talks espresso; everything below talks GPIO.
 * CONFIG_PHILCOINO_SIM selects hal_sim.c (a modelled boiler and scale) over
 * hal_real.c (the actual drivers) at build time — see docs/02-firmware.md.
 *
 * Temperatures returned here are RAW. Per-sensor offsets are applied one layer
 * up, in machine.c, so exactly one corrected number circulates through the
 * system (docs/05-control.md).
 */

#ifndef PHILCOINO_PHAL_H
#define PHILCOINO_PHAL_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

esp_err_t phal_init(void);

/* Read both thermocouples. In the real driver these are clocked out together
 * on a shared clock, so they always come as a pair.
 *
 * A fault flag means the thermocouple reads open-circuit; the corresponding
 * temperature is then meaningless. Returns ESP_OK even when a fault is set —
 * the read succeeded, the sensor is what is broken. */
esp_err_t phal_read_temps(float *brew_raw_c, float *steam_raw_c,
                         bool *brew_fault, bool *steam_fault);

/* The SSR is an on/off device; the heater task does the time-proportional
 * modulation. Safe to call at any rate. */
void phal_heater_set(bool on);

/* Pump power as an already-resolved percentage. The driver applies its own
 * hard cap regardless of what is passed here. */
void phal_pump_set_pct(uint8_t pct);

/* True when the mains zero-cross signal has stopped. A gate left high with no
 * zero crossings keeps the triac conducting, so this feeds the fault path. */
bool phal_pump_zc_lost(void);

/* Millivolts at the pressure transducer's ADC pin, divider included.
 *
 * RAW, like the thermocouples above: scaling to bar needs the per-machine
 * calibration in config, and that is applied one layer up in machine.c so
 * exactly one converted number circulates. pressure_decode.h has both the
 * conversion and the plausibility check. */
esp_err_t phal_read_pressure_mv(int *mv);

/* Pump strokes since the last call, and reset. One conducted mains cycle is
 * one stroke. Feeds the modelled flow rate — this machine has no flowmeter. */
uint32_t phal_pump_take_clicks(void);

/* Filtered weight in grams, already scaled and tared. */
esp_err_t phal_read_weight(float *grams);

/* Zero the scale at the current reading. */
void phal_scale_tare(void);

/* Raw plumbing between the scale task (core 1) and everything else. */
void    phal_scale_publish_raw(int32_t raw);
int32_t phal_scale_raw(void);
bool    phal_scale_present(void);

#endif /* PHILCOINO_PHAL_H */
