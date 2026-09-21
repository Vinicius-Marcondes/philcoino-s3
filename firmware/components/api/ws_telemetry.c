/* WebSocket telemetry — server-push only, 10 Hz.
 *
 * esp_http_server is NOT thread-safe. A task other than the server's own may
 * not touch a client socket directly, so every frame is dispatched through
 * httpd_queue_work(): that posts to the server's internal control socket and
 * runs the callback inside the httpd task, which is the only context where
 * httpd_ws_send_frame_async() is legal. See docs/02-firmware.md.
 *
 * That makes every send a blocking send() INSIDE the one task that also
 * accepts connections and serves every other route. A client that stops
 * reading — a phone that slept or walked off the Wi-Fi with the page open,
 * which machine.ts deliberately does not drop on hide — fills its TCP window
 * in about a second, and from then on each send sits out the full
 * send_wait_timeout. Before the rules below, frames were queued at 10 Hz per
 * client whatever happened to the last one, and the send result was ignored:
 * the httpd task spent its whole life timing out on the dead socket, stopped
 * reaching accept(), and the board answered ping but refused every browser
 * until lwIP gave up retransmitting, minutes later. Heater control carried
 * on, which is what made it look like a network fault. So:
 *
 *   - at most ONE frame is in flight per client; a client still holding the
 *     last one simply misses this one, which the UI tolerates because t is
 *     monotonic;
 *   - a failed send marks the client, and the telemetry task closes it.
 */

#include "api.h"

#include <stdatomic.h>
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
#define MAX_WS_CLIENTS       20    /* must match httpd_config_t.max_open_sockets */

static httpd_handle_t s_server;

/* Per-client send state. lwIP hands out socket descriptors from one contiguous
 * block of CONFIG_LWIP_MAX_SOCKETS starting at LWIP_SOCKET_OFFSET, so
 * fd % CONFIG_LWIP_MAX_SOCKETS is unique among live sockets without pulling in
 * lwIP's headers for the offset. Set by the telemetry task, cleared by the
 * httpd task, hence atomic. */
enum { SLOT_IDLE, SLOT_IN_FLIGHT, SLOT_FAILED };
static atomic_int s_slot[CONFIG_LWIP_MAX_SOCKETS];

static atomic_int *slot_of(int fd)
{
    return &s_slot[(unsigned)fd % CONFIG_LWIP_MAX_SOCKETS];
}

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
    const esp_err_t err = httpd_ws_send_frame_async(job->hd, job->fd, &frame);

    /* NOT httpd_sess_trigger_close() here. It goes through httpd_queue_work(),
     * and under CONFIG_HTTPD_QUEUE_WORK_BLOCKING that takes one of
     * CONFIG_LWIP_UDP_RECVMBOX_SIZE semaphore tokens which are only given back
     * after a work item has RUN. This work item still holds its own token, so
     * with the telemetry task holding the rest, queueing from here blocks the
     * httpd task on itself forever. Leave the close to the telemetry task,
     * which holds no token while it waits. */
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "send to fd=%d failed (%s), dropping client",
                 job->fd, esp_err_to_name(err));
        atomic_store(slot_of(job->fd), SLOT_FAILED);
    } else {
        atomic_store(slot_of(job->fd), SLOT_IDLE);
    }

    free(job->payload);
    free(job);
}

/* The handshake handler. A GET on /ws with .is_websocket set is completed by
 * the server itself; after that this only fires for inbound frames, which the
 * client should never send — telemetry is one-way. */
static esp_err_t ws_handler(httpd_req_t *req)
{
    if (req->method == HTTP_GET) {
        const int fd = httpd_req_to_sockfd(req);
        /* A reused descriptor must not inherit a dead client's state. */
        atomic_store(slot_of(fd), SLOT_IDLE);
        ESP_LOGI(TAG, "client connected (fd=%d)", fd);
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
                atomic_int *slot = slot_of(fds[i]);
                const int state = atomic_load(slot);
                if (state == SLOT_FAILED) {
                    /* Its last send failed. Safe to queue the close from here
                     * — see ws_send_job. Back to IDLE whatever the result: if
                     * the session is already gone, so is the problem. */
                    httpd_sess_trigger_close(s_server, fds[i]);
                    atomic_store(slot, SLOT_IDLE);
                    continue;
                }
                if (state == SLOT_IN_FLIGHT) {
                    continue;   /* still sending the last frame; skip this one */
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
                atomic_store(slot, SLOT_IN_FLIGHT);
                if (httpd_queue_work(s_server, ws_send_job, job) != ESP_OK) {
                    atomic_store(slot, SLOT_IDLE);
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
