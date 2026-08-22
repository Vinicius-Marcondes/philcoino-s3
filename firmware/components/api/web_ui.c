/* Web UI — the same three screens as the app, served out of flash.
 *
 * app/src is built for web by scripts/build-web.sh (react-native-web, Expo
 * `output: "single"`) and staged into firmware/web/, which CMake turns into a
 * SPIFFS image in the `web` partition. There is no second copy of the screens:
 * the phone and the browser render the same source. See docs/04-app.md.
 *
 * Everything here is read-only and best-effort. A missing, unflashed or corrupt
 * web partition must never affect the API or the machine — this is an espresso
 * machine, and a static asset is not allowed to matter that much.
 */

#include "api.h"

#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "esp_spiffs.h"

static const char *TAG = "web";

#define WEB_BASE_PATH   "/web"
#define WEB_PARTITION   "web"

/* Longest path we will build: base + URI. CONFIG_HTTPD_MAX_URI_LEN is 512, but
 * SPIFFS names are capped at CONFIG_SPIFFS_OBJ_NAME_LEN (160), so anything
 * longer than that cannot exist on disk and is rejected before we touch it. */
#define PATH_MAX_LEN    (sizeof(WEB_BASE_PATH) + CONFIG_SPIFFS_OBJ_NAME_LEN + 8)

/* Streaming chunk. Big enough that a 300 KB bundle is not thousands of reads,
 * small enough to sit in .bss without thought. Static, not on the stack: the
 * httpd task stack is shared with every API handler. */
#define CHUNK_LEN       4096
static char s_chunk[CHUNK_LEN];

/* False when the partition could not be mounted. The route stays registered
 * either way, so the failure is a readable 503 rather than a 404 that looks
 * like a routing bug. */
static bool s_mounted;

/* ---- content types ---------------------------------------------------------
 *
 * Keyed on the extension UNDERNEATH any .gz — the encoding is a transport
 * detail and must not leak into Content-Type. Anything unrecognised is sent as
 * octet-stream rather than guessed at.
 */
static const char *content_type_for(const char *path)
{
    const char *dot = strrchr(path, '.');
    if (dot == NULL) {
        return "application/octet-stream";
    }
    if (strcmp(dot, ".html") == 0) return "text/html; charset=utf-8";
    if (strcmp(dot, ".js")   == 0) return "text/javascript; charset=utf-8";
    if (strcmp(dot, ".css")  == 0) return "text/css; charset=utf-8";
    if (strcmp(dot, ".json") == 0) return "application/json";
    if (strcmp(dot, ".svg")  == 0) return "image/svg+xml";
    if (strcmp(dot, ".png")  == 0) return "image/png";
    if (strcmp(dot, ".jpg")  == 0) return "image/jpeg";
    if (strcmp(dot, ".ico")  == 0) return "image/x-icon";
    if (strcmp(dot, ".woff2") == 0) return "font/woff2";
    if (strcmp(dot, ".txt")  == 0) return "text/plain; charset=utf-8";
    return "application/octet-stream";
}

/* Strip a trailing ".gz" for the purposes of typing the response. */
static void strip_gz(char *path)
{
    const size_t n = strlen(path);
    if (n > 3 && strcmp(path + n - 3, ".gz") == 0) {
        path[n - 3] = '\0';
    }
}

/* ---- sending --------------------------------------------------------------- */

/* Opens `fs_path` and streams it. `gzipped` sets Content-Encoding.
 *
 * The build stores ONLY the compressed copy of every text asset, because the JS
 * bundle is 1.1 MB raw against 306 KB gzipped and keeping both would spend most
 * of the partition on a file nothing requests. Serving it to a client that sent
 * no Accept-Encoding is legal — RFC 9110: an absent Accept-Encoding means any
 * content coding is acceptable. (`curl` sends none by default, hence
 * `curl --compressed` in the smoke tests.) Only a client that explicitly
 * excludes gzip is refused, in send_file's caller.
 *
 * Returns ESP_ERR_NOT_FOUND if the file does not exist — NOTHING has been sent
 * and the caller may try another candidate. ESP_FAIL means the response was
 * already under way and then failed, so the caller must give up immediately:
 * starting a second response on the same request would corrupt the stream.
 */
static esp_err_t send_file(httpd_req_t *req, const char *fs_path, bool gzipped,
                           const char *cache_control)
{
    FILE *f = fopen(fs_path, "rb");
    if (f == NULL) {
        return ESP_ERR_NOT_FOUND;
    }

    /* Type comes from the name with .gz removed, not from the stored name. */
    char typed[PATH_MAX_LEN];
    strlcpy(typed, fs_path, sizeof(typed));
    if (gzipped) {
        strip_gz(typed);
    }
    httpd_resp_set_type(req, content_type_for(typed));

    /* httpd_resp_set_hdr does NOT copy: every value here must outlive the
     * response, so they are literals and the caller's static strings. */
    if (gzipped) {
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
    }
    httpd_resp_set_hdr(req, "Cache-Control", cache_control);

    size_t n;
    do {
        n = fread(s_chunk, 1, CHUNK_LEN, f);
        if (n > 0 && httpd_resp_send_chunk(req, s_chunk, n) != ESP_OK) {
            fclose(f);
            /* Abort the response: a half-sent asset must not look complete. */
            httpd_resp_send_chunk(req, NULL, 0);
            return ESP_FAIL;
        }
    } while (n == CHUNK_LEN);

    fclose(f);
    return httpd_resp_send_chunk(req, NULL, 0);
}

/* Content-hashed asset names are immutable by construction — the hash IS the
 * cache key — so they can be cached hard. index.html cannot: it names the
 * current bundle, and a reflashed UI has to be picked up on the next load. */
static const char k_cache_immutable[] = "public, max-age=31536000, immutable";
static const char k_cache_none[]      = "no-cache";

static bool accepts_gzip(httpd_req_t *req)
{
    char hdr[128];
    if (httpd_req_get_hdr_value_str(req, "Accept-Encoding", hdr, sizeof(hdr)) != ESP_OK) {
        /* Absent header: anything is acceptable. See send_file. */
        return true;
    }
    return strstr(hdr, "gzip") != NULL;
}

/* Serve /index.html.gz — the SPA entry point, and the fallback for every route
 * the client router owns. */
static esp_err_t send_index(httpd_req_t *req)
{
    esp_err_t err = send_file(req, WEB_BASE_PATH "/index.html.gz", true, k_cache_none);
    if (err != ESP_ERR_NOT_FOUND) {
        return err;   /* sent, or died mid-stream — either way we are done */
    }
    err = send_file(req, WEB_BASE_PATH "/index.html", false, k_cache_none);
    if (err != ESP_ERR_NOT_FOUND) {
        return err;
    }

    /* Mounted but empty — a fresh clone that has not run the web build. Say so;
     * a bare 404 here reads as a firmware bug. */
    httpd_resp_set_status(req, "503 Service Unavailable");
    httpd_resp_set_type(req, "text/plain; charset=utf-8");
    return httpd_resp_sendstr(req,
        "No web UI flashed.\n\n"
        "Build and flash it with:\n"
        "  ./scripts/build-web.sh\n"
        "  cd firmware && idf.py -p /dev/cu.usbmodem* flash\n\n"
        "The REST API and the WebSocket are unaffected: try /api/state.\n");
}

/* ---- the catch-all --------------------------------------------------------- */

static esp_err_t get_web(httpd_req_t *req)
{
    /* An unmatched /api/ path must 404 as JSON. Falling through to the SPA
     * would hand a client HTML where it expects an object, and the resulting
     * parse error surfaces a long way from the cause. */
    if (strncmp(req->uri, "/api/", 5) == 0 || strcmp(req->uri, "/api") == 0) {
        return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "{\"error\":\"no such endpoint\"}");
    }

    if (!s_mounted) {
        httpd_resp_set_status(req, "503 Service Unavailable");
        httpd_resp_set_type(req, "text/plain; charset=utf-8");
        return httpd_resp_sendstr(req,
            "Web UI storage is not mounted — the `web` partition is missing or corrupt.\n"
            "The REST API and the WebSocket are unaffected: try /api/state.\n");
    }

    /* Drop any query string before it reaches the filesystem. */
    char uri[CONFIG_SPIFFS_OBJ_NAME_LEN];
    const char *q = strchr(req->uri, '?');
    const size_t uri_len = q ? (size_t)(q - req->uri) : strlen(req->uri);
    if (uri_len >= sizeof(uri)) {
        /* Longer than any name SPIFFS can hold, so it cannot exist. Hand it to
         * the router rather than 414-ing a legitimate deep link. */
        return send_index(req);
    }
    memcpy(uri, req->uri, uri_len);
    uri[uri_len] = '\0';

    if (strcmp(uri, "/") == 0) {
        return send_index(req);
    }

    /* ".." can only arrive from something hand-crafted — the bundler never
     * emits one. SPIFFS is flat so there is no parent directory to escape to,
     * but refusing is cheaper than reasoning about it. */
    if (strstr(uri, "..") != NULL) {
        return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "not found");
    }

    char path[PATH_MAX_LEN];
    const bool gz_ok = accepts_gzip(req);
    esp_err_t err;

    if (gz_ok) {
        snprintf(path, sizeof(path), "%s%s.gz", WEB_BASE_PATH, uri);
        err = send_file(req, path, true, k_cache_immutable);
        if (err != ESP_ERR_NOT_FOUND) {
            return err;
        }
    }

    snprintf(path, sizeof(path), "%s%s", WEB_BASE_PATH, uri);
    err = send_file(req, path, false, k_cache_immutable);
    if (err != ESP_ERR_NOT_FOUND) {
        return err;
    }

    /* The asset exists but only compressed, and this client refused gzip. That
     * is a real 406 rather than a 404 — the resource is there. */
    if (!gz_ok) {
        snprintf(path, sizeof(path), "%s%s.gz", WEB_BASE_PATH, uri);
        FILE *f = fopen(path, "rb");
        if (f != NULL) {
            fclose(f);
            httpd_resp_set_status(req, "406 Not Acceptable");
            httpd_resp_set_type(req, "text/plain; charset=utf-8");
            return httpd_resp_sendstr(req,
                "This asset is stored gzip-only. Send Accept-Encoding: gzip.\n");
        }
    }

    /* Not a file: it is a client-side route. This is the rewrite-to-index rule
     * that Expo's `output: "single"` requires, and it must be 200 — a 404 with
     * an HTML body would work in a browser but lies to everything else. */
    return send_index(req);
}

/* ---- startup --------------------------------------------------------------- */

/* Mount, or report why not. Safe to call again after web_ui_unmount() — which
 * is exactly what ota.c does after rewriting the partition. */
esp_err_t web_ui_mount(void)
{
    esp_vfs_spiffs_conf_t conf = {
        .base_path              = WEB_BASE_PATH,
        .partition_label        = WEB_PARTITION,
        /* Read-only from the server's side: the image is built on the host and
         * written wholesale, either by esptool or by ota.c. Never format on
         * failure — that would silently discard a UI we could have diagnosed,
         * and there is nothing to write file-by-file anyway. */
        .max_files              = 4,
        .format_if_mount_failed = false,
    };

    const esp_err_t err = esp_vfs_spiffs_register(&conf);
    if (err != ESP_OK) {
        /* Deliberately not fatal. See the file header. */
        ESP_LOGW(TAG, "no web UI: %s (api and machine unaffected)", esp_err_to_name(err));
        s_mounted = false;
        return err;
    }

    s_mounted = true;
    size_t total = 0, used = 0;
    if (esp_spiffs_info(WEB_PARTITION, &total, &used) == ESP_OK) {
        ESP_LOGI(TAG, "mounted %s: %u/%u bytes used",
                 WEB_BASE_PATH, (unsigned)used, (unsigned)total);
    }
    return ESP_OK;
}

/* Let go of the partition so it can be erased underneath us.
 *
 * The catch-all keeps answering throughout — s_mounted goes false and it
 * returns the same readable 503 as an unflashed board, rather than trying to
 * fopen() a filesystem that is being overwritten. Safe only because
 * esp_http_server is single-tasked: no other request can hold an open FILE*
 * while the handler that called this is running. */
void web_ui_unmount(void)
{
    if (!s_mounted) {
        return;
    }
    s_mounted = false;
    const esp_err_t err = esp_vfs_spiffs_unregister(WEB_PARTITION);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "unmount: %s", esp_err_to_name(err));
    }
}

/* Does the mounted filesystem actually carry a UI? Mounting proves the SPIFFS
 * structures are intact, not that anything useful is in them — a freshly
 * formatted partition mounts perfectly and serves nothing. */
bool web_ui_has_index(void)
{
    if (!s_mounted) {
        return false;
    }
    FILE *f = fopen(WEB_BASE_PATH "/index.html.gz", "rb");
    if (f == NULL) {
        f = fopen(WEB_BASE_PATH "/index.html", "rb");
    }
    if (f == NULL) {
        return false;
    }
    fclose(f);
    return true;
}

esp_err_t web_ui_start(httpd_handle_t server)
{
    (void)web_ui_mount();

    /* MUST BE THE LAST ROUTE REGISTERED.
     *
     * httpd_register_uri_handler() rejects a duplicate by running the server's
     * matcher over the existing table, and with httpd_uri_match_wildcard set
     * this template matches EVERYTHING. Any registration after this one comes
     * back ESP_ERR_HTTPD_HANDLER_EXISTS — and since main.c wraps those in
     * ESP_ERROR_CHECK, the board would panic on boot. Add new routes before
     * web_ui_start(), never after. */
    static const httpd_uri_t route = {
        .uri     = "/*",
        .method  = HTTP_GET,
        .handler = get_web,
    };
    return httpd_register_uri_handler(server, &route);
}
