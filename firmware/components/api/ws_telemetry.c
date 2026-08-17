/* WebSocket telemetry — server-push only, 10 Hz.
 *
 * esp_http_server is NOT thread-safe. A task other than the server's own may
 * not touch a client socket directly, so every frame is dispatched through
 * httpd_queue_work(): that posts to the server's internal control socket and
 * runs the callback inside the httpd task, which is the only context where
 * httpd_ws_send_frame_async() is legal. See docs/02-firmware.md.
 */

#include "api.h"

#include <stdlib.h>
#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "json_api.h"
#include "machine.h"

static const char *TAG = "ws";

#define TELEMETRY_PERIOD_MS 100    /* 10 Hz */
#define TELEMETRY_CORE        1    /* networking core */
#define TELEMETRY_PRIO        4
#define MAX_WS_CLIENTS       10    /* must match httpd_config_t.max_open_sockets */

static httpd_handle_t s_server;

/* One of these per client per frame. Owned by the work callback, which frees
 * it — including on the failure path, or a dropped client leaks. */
typedef struct {
    httpd_handle_t hd;
    int            fd;
    char          *payload;
} ws_send_job_t;

/* Runs in the httpd task. */
static void ws_send_job(void *arg)
{
    ws_send_job_t *job = (ws_send_job_t *)arg;

    httpd_ws_frame_t frame = {
        .final   = true,
        .type    = HTTPD_WS_TYPE_TEXT,
        .payload = (uint8_t *)job->payload,
        .len     = strlen(job->payload),
    };
    httpd_ws_send_frame_async(job->hd, job->fd, &frame);

    free(job->payload);
    free(job);
}

/* The handshake handler. A GET on /ws with .is_websocket set is completed by
 * the server itself; after that this only fires for inbound frames, which the
 * client should never send — telemetry is one-way. */
static esp_err_t ws_handler(httpd_req_t *req)
{
    if (req->method == HTTP_GET) {
        ESP_LOGI(TAG, "client connected (fd=%d)", httpd_req_to_sockfd(req));
        return ESP_OK;
    }

    /* Drain and discard anything the client sends, so a stray frame does not
     * desynchronise the connection. */
    httpd_ws_frame_t frame = { .type = HTTPD_WS_TYPE_TEXT };
    esp_err_t err = httpd_ws_recv_frame(req, &frame, 0);
    if (err != ESP_OK) {
        return err;
    }
    if (frame.len > 0 && frame.len < 512) {
        uint8_t *buf = calloc(1, frame.len + 1);
        if (buf != NULL) {
            frame.payload = buf;
            httpd_ws_recv_frame(req, &frame, frame.len);
            free(buf);
        }
    }
    return ESP_OK;
}

static void telemetry_task(void *arg)
{
    (void)arg;
    TickType_t wake = xTaskGetTickCount();

    for (;;) {
        size_t count = MAX_WS_CLIENTS;
        int    fds[MAX_WS_CLIENTS];

        if (httpd_get_client_list(s_server, &count, fds) == ESP_OK && count > 0) {
            machine_snapshot_t snap;
            machine_get_snapshot(&snap);

            char *json = NULL;
            for (size_t i = 0; i < count; i++) {
                if (httpd_ws_get_fd_info(s_server, fds[i]) != HTTPD_WS_CLIENT_WEBSOCKET) {
                    continue;   /* a plain HTTP socket, or a stale fd */
                }
                /* Serialise lazily: most of the time there are no WebSocket
                 * clients at all, and building the frame anyway would burn
                 * a malloc and a print every 100 ms for nothing. */
                if (json == NULL) {
                    json = json_telemetry(&snap);
                    if (json == NULL) {
                        break;
                    }
                }

                ws_send_job_t *job = malloc(sizeof(*job));
                if (job == NULL) {
                    break;
                }
                /* Each job owns its own copy — they are freed independently,
                 * in whatever order the httpd task gets to them. */
                job->hd      = s_server;
                job->fd      = fds[i];
                job->payload = strdup(json);
                if (job->payload == NULL) {
                    free(job);
                    break;
                }
                if (httpd_queue_work(s_server, ws_send_job, job) != ESP_OK) {
                    free(job->payload);
                    free(job);
                }
            }
            free(json);
        }

        vTaskDelayUntil(&wake, pdMS_TO_TICKS(TELEMETRY_PERIOD_MS));
    }
}

esp_err_t ws_telemetry_start(httpd_handle_t server)
{
    s_server = server;

    static const httpd_uri_t ws_route = {
        .uri          = "/ws",
        .method       = HTTP_GET,
        .handler      = ws_handler,
        .user_ctx     = NULL,
        .is_websocket = true,
    };
    const esp_err_t err = httpd_register_uri_handler(server, &ws_route);
    if (err != ESP_OK) {
        return err;
    }

    if (xTaskCreatePinnedToCore(telemetry_task, "telemetry", 4096, NULL,
                                TELEMETRY_PRIO, NULL, TELEMETRY_CORE) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }

    ESP_LOGI(TAG, "telemetry pushing at %d Hz", 1000 / TELEMETRY_PERIOD_MS);
    return ESP_OK;
}
