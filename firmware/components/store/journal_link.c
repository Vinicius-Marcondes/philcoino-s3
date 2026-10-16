/* Pure validation for the journal link — see journal_link.h. No ESP-IDF here. */

#include "journal_link.h"

#include <string.h>

static bool url_char(char c)
{
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
           c == '.' || c == '-' || c == '_' || c == '~' || c == '/' || c == ':';
}

static bool token_char(char c)
{
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
           c == '-' || c == '_';
}

static bool url_ok(const char *u)
{
    const char *rest;
    if (strncmp(u, "https://", 8) == 0)      rest = u + 8;
    else if (strncmp(u, "http://", 7) == 0)  rest = u + 7;
    else return false;
    /* A host, at least: "https://" alone, or "https:///x", is not an address.
     * No query, fragment, credentials or spaces — the page appends /api/... and
     * anything after a ? or # would swallow it. */
    if (*rest == '\0' || *rest == '/' || *rest == ':') return false;
    for (const char *p = rest; *p; p++) {
        if (!url_char(*p)) return false;
    }
    return true;
}

static bool token_ok(const char *t)
{
    if (strlen(t) != JOURNAL_TOKEN_LEN || strncmp(t, "pjt_", 4) != 0) return false;
    for (const char *p = t + 4; *p; p++) {
        if (!token_char(*p)) return false;
    }
    return true;
}

bool journal_link_normalise(journal_link_t *l)
{
    /* The buffers are fixed-size; a caller that filled one to the brim without
     * a terminator is a bug upstream, and reading past it would be worse. */
    l->url[JOURNAL_URL_MAX] = '\0';
    l->token[JOURNAL_TOKEN_LEN] = '\0';

    size_t n = strlen(l->url);
    if (n > 0 && l->url[n - 1] == '/') l->url[n - 1] = '\0';

    const bool no_url = l->url[0] == '\0', no_token = l->token[0] == '\0';
    if (no_url && no_token) return true;     /* unlinked */
    /* Half a link is refused rather than stored: a URL with no token can do
     * nothing, and a token with no URL is a secret with nowhere to go. */
    if (no_url || no_token) return false;
    return url_ok(l->url) && token_ok(l->token);
}
