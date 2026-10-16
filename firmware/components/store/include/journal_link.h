/* Where the shot journal is, and the device token for it.
 *
 * THE FIRMWARE NEVER USES EITHER. It opens no connection to the journal or to
 * anything else; it stores these two strings so every browser that opens the
 * panel finds them without being set up, and hands them over on
 * GET /api/journal. The page makes the calls. See docs/06-roadmap.md for why
 * the line is drawn there, and docs/03-api.md for what the token opens.
 *
 * Kept out of philcoino_config_t on purpose: that blob is all numbers, a
 * field's byte offset is its identity, and a secret in it would ride along on
 * every GET /api/config.
 *
 * journal_link.c is PURE C (host-tested); journal_link_store.{c,h} is the NVS
 * half — the same split as config.c / config_store.c.
 */

#ifndef PHILCOINO_JOURNAL_LINK_H
#define PHILCOINO_JOURNAL_LINK_H

#include <stdbool.h>

/* Room for a Project Hub path prefix (https://host/platform/<id>). */
#define JOURNAL_URL_MAX   128
/* "pjt_" plus 43 base64url characters: 32 random bytes. The journal mints
 * exactly this shape (journal/server/src/tokens.ts); keep the two in step. */
#define JOURNAL_TOKEN_LEN 47

typedef struct {
    char url[JOURNAL_URL_MAX + 1];
    char token[JOURNAL_TOKEN_LEN + 1];
} journal_link_t;

/* Both empty (unlinked) or both well-formed. Strips one trailing slash from the
 * URL in place, so "https://j.example/" and "https://j.example" store alike and
 * the page can append "/api/..." without doubling it. */
bool journal_link_normalise(journal_link_t *l);

#endif /* PHILCOINO_JOURNAL_LINK_H */
