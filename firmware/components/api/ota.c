/* Over-the-air firmware updates — push, over the local network.
 *
 * The client POSTs a raw app image to /api/ota; it lands in whichever of
 * ota_0/ota_1 is not running, and the board reboots into it. A boot that fails
 * to reach the end of app_main is rolled back by the bootloader — see
 * ota_mark_valid() at the bottom and CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE.
 *
 * Only the app slot. The `web` SPIFFS partition is still flashed over serial.
 *
 * TWO THINGS THIS BLOCKS WHILE IT RUNS, both accepted because the machine must
 * be IDLE before an upload is accepted at all:
 *
 *   - esp_http_server has ONE task. For the ~10-20 s of the upload, /api/state,
 *     the web UI and the /ws telemetry push all wait. With
 *     CONFIG_HTTPD_QUEUE_WORK_BLOCKING the telemetry task blocks rather than
 *     dropping frames, and resumes afterwards.
 *   - Writing flash disables the cache on BOTH cores, so the control tasks on
 *     core 0 stall in bursts. CONFIG_SPI_FLASH_ERASE_YIELD_DURATION_MS caps each
 *     burst at 20 ms, well inside the 5 s task watchdog, but the 10 ms heater and
 *     pump ticks do jitter. The zero-cross ISR is IRAM_ATTR and installed with
 *     ESP_INTR_FLAG_IRAM (ac_dimmer.c), so it keeps running through a cache
 *     disable regardless.
 */

#include "api.h"

#include <stddef.h>
#include <stdio.h>
#include <string.h>

#include "esp_app_desc.h"
#include "esp_app_format.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "machine.h"

static const char *TAG = "ota";

/* Streaming chunk. Static, not on the stack: the httpd task stack is 6144 bytes
 * and shared with every API handler. Same reasoning as s_chunk in web_ui.c.
 *
 * Aligned because header_ok() reads a uint32_t out of it — an unaligned 32-bit
 * load faults on Xtensa. */
#define CHUNK_LEN   4096
static __attribute__((aligned(4))) char s_chunk[CHUNK_LEN];

/* Consecutive httpd_req_recv() timeouts tolerated before giving up, at
 * CONFIG_HTTPD_REQ_RECV_TIMEOUT (5 s) each.
 *
 * This bound is not optional. A client that announces a Content-Length and then
 * stops sending — a dropped Wi-Fi link mid-upload is enough — would otherwise
 * spin this loop forever, and esp_http_server has ONE task: the machine's whole
 * API, web UI and telemetry would be wedged until somebody power-cycled it. */
#define MAX_RECV_TIMEOUTS   12

/* Long enough for the response to flush and the socket to close, short enough
 * that the client is not left guessing whether the reboot happened. */
#define REBOOT_DELAY_MS  1000

/* ---- helpers ---------------------------------------------------------- */

/* httpd_err_code_t has no 409, and docs/03-api.md specifies one. Set the status
 * line directly, exactly as http_api.c does — its helper is static there, and
 * web_ui.c sets its own statuses inline too. Per-file is the house style. */
static esp_err_t send_status(httpd_req_t *req, const char *status, const char *msg)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    char body[192];
    snprintf(body, sizeof(body), "{\"error\":\"%s\"}", msg);
    httpd_resp_sendstr(req, body);
    return ESP_FAIL;
}

#define HTTP_409_CONFLICT  "409 Conflict"

static esp_err_t send_error(httpd_req_t *req, httpd_err_code_t code, const char *msg)
{
    httpd_resp_send_err(req, code, msg);
    return ESP_FAIL;
}

static const char *label_of(const esp_partition_t *p)
{
    return p != NULL ? p->label : "none";
}

/* The states esp_ota_get_state_partition() can report, as stable strings. An
 * image flashed over serial has no otadata entry at all, which is ESP_OK-less
 * and reported as "unknown" — not an error, just how a bench flash looks. */
static const char *state_str(esp_ota_img_states_t st)
{
    switch (st) {
    case ESP_OTA_IMG_NEW:            return "new";
    case ESP_OTA_IMG_PENDING_VERIFY: return "pending_verify";
    case ESP_OTA_IMG_VALID:          return "valid";
    case ESP_OTA_IMG_INVALID:        return "invalid";
    case ESP_OTA_IMG_ABORTED:        return "aborted";
    default:                         return "undefined";
    }
}

/* ---- GET /api/ota ------------------------------------------------------ */

static esp_err_t get_ota(httpd_req_t *req)
{
    const esp_partition_t *run  = esp_ota_get_running_partition();
    const esp_partition_t *next = esp_ota_get_next_update_partition(NULL);
    const esp_app_desc_t  *desc = esp_app_get_description();

    esp_ota_img_states_t st = ESP_OTA_IMG_UNDEFINED;
    const char *state = "unknown";
    if (run != NULL && esp_ota_get_state_partition(run, &st) == ESP_OK) {
        state = state_str(st);
    }

    char body[512];
    snprintf(body, sizeof(body),
             "{\"running\":\"%s\",\"next\":\"%s\",\"state\":\"%s\","
             "\"project\":\"%s\",\"version\":\"%s\",\"idf\":\"%s\","
             "\"built\":\"%s %s\",\"slot_bytes\":%u}",
             label_of(run), label_of(next), state,
             desc->project_name, desc->version, desc->idf_ver,
             desc->date, desc->time,
             (unsigned)(next != NULL ? next->size : 0));
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

/* ---- POST /api/ota ----------------------------------------------------- */

static void reboot_cb(void *arg)
{
    (void)arg;
    ESP_LOGW(TAG, "rebooting into the new image");
    esp_restart();
}

/* Reboot from a one-shot timer rather than inline, so the 200 actually reaches
 * the client and the socket closes first. esp_restart() inside the handler
 * would drop the response the client is waiting on. */
static void reboot_soon(void)
{
    static esp_timer_handle_t timer;
    const esp_timer_create_args_t args = {
        .callback = reboot_cb,
        .name     = "ota_reboot",
    };
    if (timer == NULL && esp_timer_create(&args, &timer) != ESP_OK) {
        /* Nothing left to do but go now — the boot partition is already set. */
        esp_restart();
    }
    esp_timer_start_once(timer, (uint64_t)REBOOT_DELAY_MS * 1000);
}

/* An upload is only accepted with the machine parked. It is not that a write to
 * the inactive slot is unsafe in itself — it is that this ends in a reboot, and
 * a reboot in the middle of a shot dumps the pump and heater mid-extraction. */
static esp_err_t check_idle(httpd_req_t *req)
{
    machine_snapshot_t s;
    machine_get_snapshot(&s);

    if (s.shot_active) {
        return send_status(req, HTTP_409_CONFLICT, "a shot is running");
    }
    if (s.mode != MACHINE_MODE_IDLE) {
        /* Name the mode. "must be idle" leaves the caller guessing whether the
         * machine is steaming, cooling down or sitting on a latched fault —
         * three different things to do about it. */
        char msg[96];
        snprintf(msg, sizeof(msg), "machine is in %s, must be idle",
                 machine_mode_str(s.mode));
        return send_status(req, HTTP_409_CONFLICT, msg);
    }
    /* Belt and braces: idle already means both off, so either of these being
     * live means something is driving an actuator we did not expect. */
    if (s.heater_duty > 0.0f || s.pump_pct > 0) {
        return send_status(req, HTTP_409_CONFLICT, "heater or pump still running");
    }
    return ESP_OK;
}

/* Sanity-check the first chunk before a single byte is written.
 *
 * esp_ota_write() validates the magic byte itself, but only after esp_ota_begin
 * has already erased the slot — so a mistyped `curl --data-binary @web.bin`
 * would destroy the standby image before failing. Reading the header here costs
 * nothing and turns that into a 400 with the slot untouched.
 *
 * The project name check is the one that catches the realistic mistake: a valid
 * ESP32 image, correctly formed, that belongs to some other project. */
static bool header_ok(const char *buf, size_t len, const char **why)
{
    /* The descriptor sits immediately after the image header and the first
     * segment header — the layout esp_ota_write() itself relies on. */
    const size_t desc_at = sizeof(esp_image_header_t) +
                           sizeof(esp_image_segment_header_t);
    if (len < desc_at + sizeof(esp_app_desc_t)) {
        *why = "too short to be a firmware image";
        return false;
    }
    if ((uint8_t)buf[0] != ESP_IMAGE_HEADER_MAGIC) {
        *why = "not an ESP32 firmware image (bad magic)";
        return false;
    }

    /* The magic word is copied out rather than read through a cast: nothing
     * guarantees a byte buffer is aligned for a uint32_t, and an unaligned load
     * faults on Xtensa. Copying the whole 256-byte descriptor onto the httpd
     * task's 6 KB stack to read two fields would be the worse trade. */
    uint32_t magic;
    memcpy(&magic, buf + desc_at, sizeof(magic));
    if (magic != ESP_APP_DESC_MAGIC_WORD) {
        *why = "no app descriptor — not an IDF application image";
        return false;
    }

    /* project_name is a char array, so reading it in place needs no alignment.
     * This is the check that catches the realistic mistake: a perfectly valid
     * ESP32 image that belongs to some other project. */
    const esp_app_desc_t *running = esp_app_get_description();
    const char *name = buf + desc_at + offsetof(esp_app_desc_t, project_name);
    if (strncmp(name, running->project_name, sizeof(running->project_name)) != 0) {
        *why = "image belongs to a different project";
        return false;
    }
    return true;
}

static esp_err_t post_ota(httpd_req_t *req)
{
    if (check_idle(req) != ESP_OK) {
        return ESP_FAIL;
    }

    const esp_partition_t *target = esp_ota_get_next_update_partition(NULL);
    if (target == NULL) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "no ota slot available");
    }

    const size_t total = req->content_len;
    if (total == 0) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "empty body — send the .bin raw");
    }
    if (total > target->size) {
        char msg[96];
        snprintf(msg, sizeof(msg), "image is %u bytes, slot holds %u",
                 (unsigned)total, (unsigned)target->size);
        return send_error(req, HTTPD_400_BAD_REQUEST, msg);
    }

    /* Read the first chunk BEFORE esp_ota_begin: nothing is erased until the
     * payload has proved it is one of ours. */
    size_t first = 0;
    int stalled = 0;
    while (first < CHUNK_LEN && first < total) {
        const int r = httpd_req_recv(req, s_chunk + first, CHUNK_LEN - first);
        if (r == HTTPD_SOCK_ERR_TIMEOUT) {
            if (++stalled > MAX_RECV_TIMEOUTS) {
                return send_error(req, HTTPD_408_REQ_TIMEOUT, "upload stalled");
            }
            continue;
        }
        if (r <= 0) {
            return send_error(req, HTTPD_400_BAD_REQUEST, "read failed");
        }
        stalled = 0;
        first += (size_t)r;
    }

    const char *why = NULL;
    if (!header_ok(s_chunk, first, &why)) {
        ESP_LOGE(TAG, "rejected upload: %s", why);
        return send_error(req, HTTPD_400_BAD_REQUEST, why);
    }

    ESP_LOGW(TAG, "OTA starting: %u bytes -> %s", (unsigned)total, target->label);

    /* The real size, NOT OTA_SIZE_UNKNOWN. Unknown erases the whole 3 MB slot in
     * one call; the content length erases only the ~1 MB actually needed. */
    esp_ota_handle_t handle = 0;
    esp_err_t err = esp_ota_begin(target, total, &handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_begin: %s", esp_err_to_name(err));
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, esp_err_to_name(err));
    }

    size_t written = 0;
    err = esp_ota_write(handle, s_chunk, first);
    if (err == ESP_OK) {
        written = first;
    }

    stalled = 0;
    while (err == ESP_OK && written < total) {
        const size_t want = (total - written) < CHUNK_LEN ? (total - written) : CHUNK_LEN;
        const int r = httpd_req_recv(req, s_chunk, want);
        if (r == HTTPD_SOCK_ERR_TIMEOUT) {
            if (++stalled > MAX_RECV_TIMEOUTS) {
                esp_ota_abort(handle);
                ESP_LOGE(TAG, "upload stalled at %u/%u bytes",
                         (unsigned)written, (unsigned)total);
                return send_error(req, HTTPD_408_REQ_TIMEOUT, "upload stalled");
            }
            continue;
        }
        if (r <= 0) {
            esp_ota_abort(handle);
            ESP_LOGE(TAG, "upload truncated at %u/%u bytes",
                     (unsigned)written, (unsigned)total);
            return send_error(req, HTTPD_400_BAD_REQUEST, "upload truncated");
        }
        stalled = 0;
        err = esp_ota_write(handle, s_chunk, (size_t)r);
        written += (size_t)r;
    }

    if (err != ESP_OK) {
        esp_ota_abort(handle);
        ESP_LOGE(TAG, "esp_ota_write: %s", esp_err_to_name(err));
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, esp_err_to_name(err));
    }

    /* Validates the image — checksum, SHA256, segment layout. A failure here
     * means the bytes are corrupt, and the slot is left marked invalid, so the
     * running image is unaffected. */
    err = esp_ota_end(handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_end: %s", esp_err_to_name(err));
        return send_error(req, err == ESP_ERR_OTA_VALIDATE_FAILED
                                   ? HTTPD_400_BAD_REQUEST
                                   : HTTPD_500_INTERNAL_SERVER_ERROR,
                          esp_err_to_name(err));
    }

    err = esp_ota_set_boot_partition(target);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_set_boot_partition: %s", esp_err_to_name(err));
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, esp_err_to_name(err));
    }

    ESP_LOGW(TAG, "OTA written to %s (%u bytes) — rebooting in %d ms",
             target->label, (unsigned)written, REBOOT_DELAY_MS);

    char body[192];
    snprintf(body, sizeof(body),
             "{\"ok\":true,\"slot\":\"%s\",\"bytes\":%u,\"reboot_in_ms\":%d}",
             target->label, (unsigned)written, REBOOT_DELAY_MS);
    httpd_resp_set_type(req, "application/json");
    const esp_err_t sent = httpd_resp_sendstr(req, body);

    reboot_soon();
    return sent;
}

/* ---- registration ------------------------------------------------------ */

static const httpd_uri_t k_routes[] = {
    { .uri = "/api/ota", .method = HTTP_GET,  .handler = get_ota },
    { .uri = "/api/ota", .method = HTTP_POST, .handler = post_ota },
};

esp_err_t ota_register(httpd_handle_t server)
{
    for (size_t i = 0; i < sizeof(k_routes) / sizeof(k_routes[0]); i++) {
        const esp_err_t err = httpd_register_uri_handler(server, &k_routes[i]);
        if (err != ESP_OK) {
            return err;
        }
    }

    const esp_partition_t *run = esp_ota_get_running_partition();
    ESP_LOGI(TAG, "running from %s, next slot %s",
             label_of(run), label_of(esp_ota_get_next_update_partition(NULL)));
    return ESP_OK;
}

/* ---- rollback confirmation --------------------------------------------- */

void ota_mark_valid(void)
{
    const esp_partition_t *run = esp_ota_get_running_partition();
    if (run == NULL) {
        return;
    }

    esp_ota_img_states_t st;
    if (esp_ota_get_state_partition(run, &st) != ESP_OK) {
        return;   /* flashed over serial — no otadata entry, nothing to confirm */
    }
    if (st != ESP_OTA_IMG_PENDING_VERIFY) {
        return;
    }

    /* Called from the END of app_main, and that placement IS the test. Storage,
     * the HAL, the machine and the HTTP server are all ESP_ERROR_CHECK-wrapped
     * above, so an image that cannot bring any of them up aborts, resets, and
     * the bootloader puts the previous firmware back. No extra code, and it
     * covers the failure that actually matters: a push that does not boot.
     *
     * What it does NOT cover is a bug that only appears minutes in. Soaking for
     * N seconds before confirming would, but it buys a new failure mode — a
     * board that boots slowly, or loses power during the soak, reverts a
     * perfectly good image. Not a trade worth making here. */
    const esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
    if (err == ESP_OK) {
        ESP_LOGW(TAG, "new image on %s confirmed — rollback cancelled", run->label);
    } else {
        ESP_LOGE(TAG, "could not confirm image: %s", esp_err_to_name(err));
    }
}
