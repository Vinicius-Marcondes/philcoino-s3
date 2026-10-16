/* Wire format. THE CONTRACT IS docs/03-api.md — keep this file and that
 * document in step, and change both in the same commit.
 */

#ifndef PHILCOINO_JSON_API_H
#define PHILCOINO_JSON_API_H

#include "config.h"
#include "esp_err.h"
#include "journal_link.h"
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

/* GET /api/journal, and the PUT body. The parse fills *out from "url" and
 * "token" (both required, both strings) and REFUSES an over-long one rather
 * than truncating: a URL cut at 128 characters can still look valid and would
 * send the page somewhere else. It does not validate the shape — that is
 * journal_link_normalise(), which the host tests pin. */
char *json_journal_link(const journal_link_t *l);
bool json_journal_link_parse(const char *body, journal_link_t *out);

/* Pull a single numeric field. Returns false if absent or not a number. */
bool json_get_number(const char *body, const char *key, double *out);

#endif /* PHILCOINO_JSON_API_H */
