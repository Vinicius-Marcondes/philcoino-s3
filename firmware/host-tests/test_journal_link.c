/* Tests for the journal link validator.
 *
 * What is guarded: the machine hands this URL and token to every page that
 * asks, and the page appends /api/... to the URL and sends the token there. A
 * URL the page cannot use, or half a link, must be refused at PUT rather than
 * discovered by the next browser to load the panel.
 */

#include "journal_link.h"

#include <stdio.h>
#include <string.h>

static int g_failures;

#define CHECK(cond)                                                        \
    do {                                                                   \
        if (!(cond)) {                                                     \
            printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);         \
            g_failures++;                                                  \
        }                                                                  \
    } while (0)

static const char *TOKEN = "pjt_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO-_";

static bool check(const char *url, const char *token)
{
    journal_link_t l;
    memset(&l, 0, sizeof(l));
    strncpy(l.url, url, JOURNAL_URL_MAX);
    strncpy(l.token, token, JOURNAL_TOKEN_LEN);
    return journal_link_normalise(&l);
}

static void test_the_token_constant_is_the_minted_shape(void)
{
    CHECK(strlen(TOKEN) == JOURNAL_TOKEN_LEN);
}

static void test_unlinked_is_valid(void)
{
    CHECK(check("", ""));
}

static void test_a_full_link_is_valid(void)
{
    CHECK(check("https://journal.example", TOKEN));
    CHECK(check("http://192.168.100.20:8811", TOKEN));
    /* Project Hub's path routing mounts the journal under a prefix. */
    CHECK(check("https://hub.example/platform/abc-123", TOKEN));
}

static void test_half_a_link_is_refused(void)
{
    CHECK(!check("https://journal.example", ""));
    CHECK(!check("", TOKEN));
}

static void test_bad_urls_are_refused(void)
{
    CHECK(!check("journal.example", TOKEN));               /* no scheme */
    CHECK(!check("ftp://journal.example", TOKEN));
    CHECK(!check("https://", TOKEN));                      /* no host */
    CHECK(!check("https:///api", TOKEN));
    CHECK(!check("https://journal.example/?x=1", TOKEN));  /* would swallow /api */
    CHECK(!check("https://journal.example/#x", TOKEN));
    CHECK(!check("https://user@journal.example", TOKEN));
    CHECK(!check("https://journal example", TOKEN));
}

static void test_bad_tokens_are_refused(void)
{
    CHECK(!check("https://j.example", "pjt_short"));
    CHECK(!check("https://j.example", "xyz_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNO-_"));
    CHECK(!check("https://j.example", "pjt_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN+/"));
}

static void test_one_trailing_slash_is_stripped(void)
{
    journal_link_t l;
    memset(&l, 0, sizeof(l));
    strcpy(l.url, "https://journal.example/");
    strcpy(l.token, TOKEN);
    CHECK(journal_link_normalise(&l));
    CHECK(strcmp(l.url, "https://journal.example") == 0);
}

static void test_an_unterminated_buffer_does_not_overrun(void)
{
    journal_link_t l;
    memset(&l, 'a', sizeof(l));
    /* Not a valid link, and the point is only that this returns at all. */
    CHECK(!journal_link_normalise(&l));
}

int main(void)
{
    test_the_token_constant_is_the_minted_shape();
    test_unlinked_is_valid();
    test_a_full_link_is_valid();
    test_half_a_link_is_refused();
    test_bad_urls_are_refused();
    test_bad_tokens_are_refused();
    test_one_trailing_slash_is_stripped();
    test_an_unterminated_buffer_does_not_overrun();

    if (g_failures) {
        printf("%d check(s) failed\n", g_failures);
        return 1;
    }
    printf("journal_link: all checks passed\n");
    return 0;
}
