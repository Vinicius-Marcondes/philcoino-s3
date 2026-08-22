/* Networking — core 1.
 *
 * Nothing in here touches an actuator or mutates machine state. Reads take a
 * snapshot; writes post a command. See docs/02-firmware.md.
 */

#ifndef PHILCOINO_API_H
#define PHILCOINO_API_H

#include <stdbool.h>

#include "esp_err.h"
#include "esp_http_server.h"

/* Wi-Fi station + mDNS. Returns as soon as the association is under way;
 * use net_wait_connected() if you want to block for an address. */
esp_err_t net_start(void);

/* Blocks until an IP is assigned, or the timeout expires. */
bool net_wait_connected(int timeout_ms);

/* Starts the HTTP server pinned to core 1 and registers every route. */
esp_err_t http_api_start(httpd_handle_t *out);

/* Registers the /ws route and starts the telemetry push task. */
esp_err_t ws_telemetry_start(httpd_handle_t server);

/* Registers GET and POST /api/ota — read the running image, or push a new one.
 *
 * CALL THIS BEFORE web_ui_start(), like every other route: the catch-all it
 * registers matches everything, so anything after it is rejected as a
 * duplicate. See the comment in web_ui.c. */
esp_err_t ota_register(httpd_handle_t server);

/* Confirms a freshly-booted OTA image so the bootloader stops holding it on
 * probation. Does nothing when the running image is not PENDING_VERIFY, which
 * is every boot of a serial-flashed build.
 *
 * CALL THIS LAST, after everything else is up. Reaching it is the test: an
 * image that cannot start the machine or the server never gets here, and the
 * bootloader reverts to the previous slot. See ota.c. */
void ota_mark_valid(void);

/* Mounts the `web` SPIFFS partition and registers the wildcard catch-all that
 * serves the web UI, falling back to index.html for client-side routes.
 *
 * CALL THIS LAST. The catch-all matches every URI, so any route registered
 * after it is rejected as a duplicate — see the comment in web_ui.c.
 *
 * Best-effort: a missing or corrupt web partition is logged and the route
 * answers 503. The API and the machine are unaffected, so the return value
 * does not need checking. */
esp_err_t web_ui_start(httpd_handle_t server);

/* Mount lifecycle, for ota.c: the `web` partition cannot be rewritten while
 * SPIFFS holds it. Between unmount and mount the catch-all answers the same
 * readable 503 as an unflashed board.
 *
 * Callable ONLY from the httpd task. esp_http_server is single-tasked, which is
 * the entire reason no request can be holding an open file while the partition
 * goes away underneath it. */
void      web_ui_unmount(void);
esp_err_t web_ui_mount(void);

/* True when the mounted filesystem actually carries a UI. Mounting proves the
 * SPIFFS structures survived; it does not prove anything useful is in them. */
bool web_ui_has_index(void);

#endif /* PHILCOINO_API_H */
