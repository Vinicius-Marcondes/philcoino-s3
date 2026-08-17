/* NVS persistence for philcoino_config_t.
 *
 * Keeps an in-RAM cached copy so REST handlers never touch flash to read.
 * Writes are explicit and commit immediately.
 */

#ifndef PHILCOINO_CONFIG_STORE_H
#define PHILCOINO_CONFIG_STORE_H

#include "config.h"
#include "esp_err.h"

/* Initialise NVS and load the stored config, falling back to defaults if
 * nothing is stored yet or the stored blob is the wrong size (which happens
 * whenever philcoino_config_t gains a field). Always clamps what it loads. */
esp_err_t config_store_init(void);

/* Copy the cached config out. Cheap, no flash access, safe from any task. */
void config_store_get(philcoino_config_t *out);

/* Clamp, update the cache, and commit to NVS.
 *
 * This writes flash, which disables the flash cache for tens of milliseconds
 * and stalls any non-IRAM ISR — see docs/02-firmware.md. Do not call it from a
 * hot path, and expect the caller (the API layer) to debounce. */
esp_err_t config_store_save(const philcoino_config_t *cfg);

#endif /* PHILCOINO_CONFIG_STORE_H */
