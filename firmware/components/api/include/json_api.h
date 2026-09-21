/* Wire format. THE CONTRACT IS docs/03-api.md — keep this file and that
 * document in step, and change both in the same commit.
 */

#ifndef PHILCOINO_JSON_API_H
#define PHILCOINO_JSON_API_H

#include "config.h"
#include "esp_err.h"
#include "machine.h"

/* Both return a malloc'd string the caller must free(), or NULL on failure. */
char *json_telemetry(const machine_snapshot_t *s);
bool json_recipe_parse(const char *body, recipe_t *r);
char *json_recipe(const recipe_t *r, uint32_t sequence);
char *json_config(const philcoino_config_t *c);

/* Apply a partial config body onto cfg. Absent fields are left alone.
 * Does not clamp — config_store_save() does that. */
esp_err_t json_apply_config_patch(const char *body, philcoino_config_t *cfg);

/* Pull a single string field out of a small request body, e.g. {"mode":"brew"}.
 * Returns false if absent or not a string. */
bool json_get_string(const char *body, const char *key, char *out, size_t out_len);

/* Pull a single numeric field. Returns false if absent or not a number. */
bool json_get_number(const char *body, const char *key, double *out);

#endif /* PHILCOINO_JSON_API_H */
