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

#endif /* PHILCOINO_API_H */
