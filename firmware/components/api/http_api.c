/* REST handlers. Routes and payloads are defined by docs/03-api.md.
 *
 * These run in the httpd task on core 1. They never call a hal_* function and
 * never mutate machine state directly — reads take a snapshot, writes post a
 * command onto the queue that the control task drains.
 */

#include "api.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "config_store.h"
#include "journal_link_store.h"
#include "cooldown.h"
#include "esp_log.h"
#include "json_api.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hx711.h"
#include "machine.h"
#include "phal.h"
#include "safety.h"
#include "scale_filter.h"
#include "sdkconfig.h"
#include "shot.h"
#if CONFIG_PHILCOINO_FAULT_INJECT
#include "zc_probe.h"
#endif

static const char *TAG = "http";

#define MAX_BODY_LEN 1024
#define HTTPD_CORE    1     /* networking core */

/* ---- helpers ---------------------------------------------------------- */

static esp_err_t send_json(httpd_req_t *req, char *json)
{
    if (json == NULL) {
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "serialise failed");
        return ESP_FAIL;
    }
    httpd_resp_set_type(req, "application/json");
    const esp_err_t err = httpd_resp_sendstr(req, json);
    free(json);
    return err;
}

static esp_err_t send_error(httpd_req_t *req, httpd_err_code_t code, const char *msg)
{
    httpd_resp_send_err(req, code, msg);
    return ESP_FAIL;
}

/* httpd_err_code_t has no 409 or 503 — it only covers the statuses the server
 * itself generates while parsing. docs/03-api.md specifies 409 for acting on a
 * latched fault, and the doc wins, so set the status line directly. */
static esp_err_t send_status(httpd_req_t *req, const char *status, const char *msg)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    char body[160];
    snprintf(body, sizeof(body), "{\"error\":\"%s\"}", msg);
    httpd_resp_sendstr(req, body);
    return ESP_FAIL;
}

#define HTTP_409_CONFLICT  "409 Conflict"
#define HTTP_503_BUSY      "503 Service Unavailable"

/* Read a small request body into buf. Returns ESP_FAIL and answers the client
 * on error, so callers can just bail out. */
static esp_err_t read_body(httpd_req_t *req, char *buf, size_t buf_len)
{
    const size_t len = req->content_len;
    if (len == 0) {
        buf[0] = '\0';
        return ESP_OK;
    }
    if (len >= buf_len) {
        send_error(req, HTTPD_400_BAD_REQUEST, "body too large");
        return ESP_FAIL;
    }

    size_t got = 0;
    while (got < len) {
        const int r = httpd_req_recv(req, buf + got, len - got);
        if (r == HTTPD_SOCK_ERR_TIMEOUT) {
            return send_status(req, "408 Request Timeout", "request body timed out");
        }
        if (r <= 0) {
            send_error(req, HTTPD_400_BAD_REQUEST, "read failed");
            return ESP_FAIL;
        }
        got += (size_t)r;
    }
    buf[got] = '\0';
    return ESP_OK;
}

static esp_err_t post_command(httpd_req_t *req, const machine_cmd_t *cmd)
{
    if (machine_post_command(cmd) != ESP_OK) {
        return send_status(req, HTTP_503_BUSY, "machine busy");
    }
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, "{\"ok\":true}");
}

/* ---- handlers --------------------------------------------------------- */

static esp_err_t get_state(httpd_req_t *req)
{
    machine_snapshot_t s;
    machine_get_snapshot(&s);
    return send_json(req, json_telemetry(&s));
}

static esp_err_t get_config(httpd_req_t *req)
{
    philcoino_config_t c;
    config_store_get(&c);
    return send_json(req, json_config(&c));
}

static esp_err_t patch_config(httpd_req_t *req)
{
    char body[MAX_BODY_LEN];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }

    philcoino_config_t c;
    config_store_get(&c);

    if (json_apply_config_patch(body, &c) != ESP_OK) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "invalid json");
    }
    /* config_store_save clamps, so an out-of-range request is corrected
     * rather than rejected — the response shows what was actually stored. */
    if (config_store_save(&c) != ESP_OK) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "save failed");
    }
    machine_config_changed();

    config_store_get(&c);
    return send_json(req, json_config(&c));
}

static esp_err_t post_mode(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }

    char mode_str[16];
    if (!json_get_string(body, "mode", mode_str, sizeof(mode_str))) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "expected {\"mode\":...}");
    }

    machine_mode_t mode;
    if (!machine_mode_from_str(mode_str, &mode)) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "mode must be idle, brew or steam");
    }

    machine_snapshot_t s;
    machine_get_snapshot(&s);
    if (s.mode == MACHINE_MODE_FAULT) {
        return send_status(req, HTTP_409_CONFLICT, "fault latched, clear it first");
    }

    const machine_cmd_t cmd = { .type = MACHINE_CMD_SET_MODE, .mode = mode };
    return post_command(req, &cmd);
}

static esp_err_t post_pump(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }

    double pct;
    if (!json_get_number(body, "pct", &pct)) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "expected {\"pct\":...}");
    }

    machine_snapshot_t s;
    machine_get_snapshot(&s);
    if (s.mode == MACHINE_MODE_FAULT) {
        return send_status(req, HTTP_409_CONFLICT, "fault latched, clear it first");
    }

    const machine_cmd_t cmd = { .type = MACHINE_CMD_SET_PUMP, .pump_pct = (int)pct };
    return post_command(req, &cmd);
}

/* Averages several readings rather than taking one. A tare from a single
 * sample bakes in whatever noise that sample happened to carry, and the tare
 * is the reference every later weight is measured against. */
static int32_t average_raw(int n)
{
    int64_t sum = 0;
    for (int i = 0; i < n; i++) {
        sum += phal_scale_raw();
        vTaskDelay(pdMS_TO_TICKS(120));   /* one HX711 conversion at 10 SPS */
    }
    return (int32_t)(sum / n);
}

static esp_err_t post_tare(httpd_req_t *req)
{
    if (!phal_scale_present()) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR,
                          "no scale readings — is the HX711 connected?");
    }
    philcoino_config_t c;
    config_store_get(&c);
    c.scale_offset = average_raw(8);
    if (config_store_save(&c) != ESP_OK) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "save failed");
    }
    machine_config_changed();

    char body[128];
    snprintf(body, sizeof(body), "{\"ok\":true,\"offset\":%ld}", (long)c.scale_offset);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

static esp_err_t post_calibrate(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }
    double known = 0.0;
    if (!json_get_number(body, "known_g", &known)) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "expected {\"known_g\":...}");
    }
    if (!phal_scale_present()) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "no scale readings");
    }

    philcoino_config_t c;
    config_store_get(&c);
    const int32_t at_mass = average_raw(8);

    float factor = 0.0f;
    if (!scale_derive_factor(at_mass, c.scale_offset, (float)known, &factor)) {
        /* Almost always means the mass is not actually on the cell. Saying so
         * beats storing a factor that makes every later reading absurd. */
        return send_error(req, HTTPD_400_BAD_REQUEST,
                          "reading unchanged from tare — is the weight on the scale?");
    }
    c.scale_factor = factor;
    if (config_store_save(&c) != ESP_OK) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "save failed");
    }
    machine_config_changed();

    char out[192];
    snprintf(out, sizeof(out),
             "{\"ok\":true,\"scale_factor\":%.3f,\"offset\":%ld,\"raw_at_mass\":%ld}",
             (double)factor, (long)c.scale_offset, (long)at_mass);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, out);
}

/* ---- POST /api/pump/cal/start and /stop -------------------------------- */

/* The pump-flow calibration window. It measures; it never runs the pump — the
 * operator does that with /api/pump, or a shot does. See docs/05-control.md
 * for the procedure and machine.h for why measuring is all it takes. */
static esp_err_t post_pump_cal_start(httpd_req_t *req)
{
    /* A window is a weight GAIN over a span of time, so a machine with no
     * working cell has nothing to offer. Refused up front for the same reason
     * /api/scale/calibrate refuses, rather than handing back a NaN later. */
    if (!phal_scale_present()) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "no scale readings");
    }
    machine_pump_cal_start();
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, "{\"ok\":true}");
}

static esp_err_t post_pump_cal_stop(httpd_req_t *req)
{
    pump_cal_t c;
    if (machine_pump_cal_stop(&c) != ESP_OK) {
        return send_status(req, HTTP_409_CONFLICT, "no calibration window is open");
    }

    /* suggest is null rather than a number when the window cannot be fitted.
     * Printed separately because "%.4f" of a NaN gives "nan", which is not
     * JSON — the same trap round_to() sidesteps in json.c. */
    char suggest[24];
    if (isfinite(c.suggest)) {
        snprintf(suggest, sizeof(suggest), "%.4f", (double)c.suggest);
    } else {
        snprintf(suggest, sizeof(suggest), "null");
    }

    /* Deliberately NOT saved. The value is argued from a judgement about
     * whether the window was steady, so the client PATCHes it after a human
     * has seen the numbers it came from. */
    char out[256];
    snprintf(out, sizeof(out),
             "{\"ok\":true,\"seconds\":%.1f,\"strokes\":%u,\"ml_modelled\":%.2f,"
             "\"g_measured\":%.2f,\"mean_bar\":%.2f,\"suggest\":%s,"
             "\"model_changed\":%s}",
             (double)c.seconds, (unsigned)c.strokes, (double)c.ml_modelled,
             (double)c.g_measured, (double)c.mean_bar, suggest,
             c.model_changed ? "true" : "false");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, out);
}

/* Stopping is by WEIGHT ONLY — see shot.h. The `by` field is still accepted so
 * an app written against the original contract gets a clear answer rather than
 * a silently different behaviour. */
static esp_err_t get_shot_recipe(httpd_req_t *req) {
    recipe_t *r=malloc(sizeof(*r)); if(!r) return send_status(req,HTTP_503_BUSY,"out of memory");
    uint32_t sequence; bool present=machine_get_recipe(r,&sequence);
    char *out=json_recipe(present ? r:NULL,sequence); free(r);
    if(!out) return send_status(req,HTTP_503_BUSY,"out of memory");
    httpd_resp_set_type(req,"application/json");
    esp_err_t err=httpd_resp_sendstr(req,out); free(out); return err;
}
static esp_err_t post_recipe_prepare(httpd_req_t *req) {
    char body[128]; if(read_body(req,body,sizeof(body))!=ESP_OK) return ESP_FAIL;
    double temp;
    if(!json_get_number(body,"brew_c",&temp) || !isfinite(temp) ||
       !(temp==0 || (temp>=20 && temp<=100)))
        return send_error(req,HTTPD_400_BAD_REQUEST,"brew_c must be 20-100 C, or 0 to clear");
    machine_snapshot_t state; machine_get_snapshot(&state);
    if(state.mode!=MACHINE_MODE_BREW || state.shot_active)
        return send_status(req,HTTP_409_CONFLICT,"prepare requires brew mode with no active shot");
    const machine_cmd_t cmd={.type=MACHINE_CMD_PREPARE,.target_g=(float)temp};
    return post_command(req,&cmd);
}
/* The journal link. Stored and handed over, never used: the firmware opens no
 * connection to the journal. The page reads this and makes the calls itself.
 * See journal_link.h and docs/06-roadmap.md. No auth, like every route here —
 * anyone on the Wi-Fi can read the token, which is why the journal accepts it
 * for recipes and shot upload only. */
static esp_err_t get_journal(httpd_req_t *req)
{
    journal_link_t l;
    journal_link_get(&l);
    return send_json(req, json_journal_link(&l));
}

static esp_err_t put_journal(httpd_req_t *req)
{
    char body[384];
    if (read_body(req, body, sizeof(body)) != ESP_OK) return ESP_FAIL;
    journal_link_t l;
    if (!json_journal_link_parse(body, &l))
        return send_error(req, HTTPD_400_BAD_REQUEST, "url and token must both be strings, url at most 128 characters");
    if (!journal_link_normalise(&l))
        return send_error(req, HTTPD_400_BAD_REQUEST,
                          "url must be http(s)://host[/path] and token pjt_ plus 43 characters, or both empty");
    if (journal_link_save(&l) != ESP_OK)
        return send_status(req, HTTP_503_BUSY, "could not save");
    return send_json(req, json_journal_link(&l));
}

/* Recipes have their own bounded body allowance. The recipe is copied into the
 * machine's staging slot before this returns, so the request's memory is
 * released before any actuator can consume it -- machine_post_recipe() carries
 * the argument for why the payload no longer rides in the command itself. */
static esp_err_t post_recipe_start(httpd_req_t *req) {
    if(req->content_len<=0 || req->content_len>=RECIPE_BODY_MAX)
        return send_error(req,HTTPD_400_BAD_REQUEST,"recipe body too large or empty");
    char *body=malloc(req->content_len+1);
    recipe_t *recipe=calloc(1,sizeof(*recipe));
    if(!body || !recipe) { free(body); free(recipe); return send_status(req,HTTP_503_BUSY,"out of memory"); }
    if(read_body(req,body,req->content_len+1)!=ESP_OK) {free(body);free(recipe);return ESP_FAIL;}
    bool valid=json_recipe_parse(body,recipe); free(body);
    if(!valid) {free(recipe);return send_error(req,HTTPD_400_BAD_REQUEST,"invalid recipe version, steps or values");}
    machine_snapshot_t state; machine_get_snapshot(&state);
    if(state.mode!=MACHINE_MODE_BREW || state.shot_active || !state.pressure_ok || !phal_scale_present()) {
        free(recipe); return send_status(req,HTTP_409_CONFLICT,"recipe requires brew mode, pressure and scale, with no active shot");
    }
    esp_err_t err=machine_post_recipe(recipe); free(recipe);
    if(err==ESP_ERR_INVALID_STATE)
        return send_status(req,HTTP_409_CONFLICT,"a recipe start is already in flight");
    if(err!=ESP_OK) return send_status(req,HTTP_503_BUSY,"machine busy");
    httpd_resp_set_type(req,"application/json");
    return httpd_resp_sendstr(req,"{\"ok\":true}");
}

static esp_err_t post_shot_start(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }

    char by[16];
    if (json_get_string(body, "by", by, sizeof(by)) && strcmp(by, "weight") != 0) {
        return send_error(req, HTTPD_400_BAD_REQUEST,
                          "only \"weight\" is supported; brew-by-time was dropped");
    }

    philcoino_config_t c;
    config_store_get(&c);

    double target = (double)c.shot_target_g;      /* omitted -> configured default */
    (void)json_get_number(body, "target", &target);
    if (target <= 0.0 || target > 200.0) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "target must be 0-200 g");
    }

    machine_snapshot_t s;
    machine_get_snapshot(&s);
    if (s.mode == MACHINE_MODE_FAULT) {
        return send_status(req, HTTP_409_CONFLICT, "fault latched, clear it first");
    }
    if (s.mode != MACHINE_MODE_BREW) {
        return send_status(req, HTTP_409_CONFLICT, "brew mode required");
    }
    if (s.shot_active) {
        return send_status(req, HTTP_409_CONFLICT, "a shot is already running");
    }
    if (!phal_scale_present()) {
        /* Weight is the only stop condition now, so starting without a scale
         * means starting something that can only end on the 60 s abort. */
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR,
                          "no scale readings — is the HX711 connected?");
    }

    const machine_cmd_t cmd = {
        .type = MACHINE_CMD_SHOT_START, .target_g = (float)target,
    };
    if (machine_post_command(&cmd) != ESP_OK) {
        return send_status(req, HTTP_503_BUSY, "machine busy");
    }

    /* Off temperature warns but does not block — during commissioning,
     * refusing to pull a shot is the more obstructive failure. */
    const bool temp_ok = fabsf(s.brew_c - s.setpoint_c) <= SHOT_TEMP_TOLERANCE_C;

    char out[224];
    snprintf(out, sizeof(out),
             "{\"ok\":true,\"by\":\"weight\",\"target\":%.2f,\"stop_at\":%.2f,"
             "\"temp_ok\":%s,\"warning\":%s}",
             target, (double)shot_cut_weight_g(&c, (float)target),
             temp_ok ? "true" : "false",
             temp_ok ? "null" : "\"boiler off setpoint\"");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, out);
}

/* Idempotent by contract: stopping when nothing is running succeeds and does
 * nothing. The machine makes that decision, not this handler. */
static esp_err_t post_shot_stop(httpd_req_t *req)
{
    const machine_cmd_t cmd = { .type = MACHINE_CMD_SHOT_STOP };
    return post_command(req, &cmd);
}

/* Pump cold water through a steam-hot boiler until it can brew again.
 *
 * Explicitly requested, never automatic — the pump does not start on its own,
 * which is the rule that came out of putting 350 ml through the machine during
 * M3. Bounded three ways inside the control task: a target temperature, a 90 s
 * cap, and an early abort if the boiler stops cooling. */
static esp_err_t post_cooldown(httpd_req_t *req)
{
    machine_snapshot_t s;
    machine_get_snapshot(&s);
    if (s.mode == MACHINE_MODE_FAULT) {
        return send_status(req, HTTP_409_CONFLICT, "fault latched, clear it first");
    }
    if (s.mode == MACHINE_MODE_COOLDOWN) {
        return send_status(req, HTTP_409_CONFLICT, "already cooling down");
    }

    philcoino_config_t c;
    config_store_get(&c);
    /* The plain setpoint: the stop is a prediction now (machine/cooldown.h),
     * so the target carries no margin. Starting one still does — see
     * COOLDOWN_MIN_EXCESS_C. */
    const float target = c.brew_setpoint_c;
    if (s.brew_c <= target + COOLDOWN_MIN_EXCESS_C) {
        /* Not an error — there is simply nothing to do, and running the pump
         * anyway would waste water and cool below setpoint. */
        char out[160];
        snprintf(out, sizeof(out),
                 "{\"ok\":true,\"cooling\":false,\"brew_c\":%.2f,\"target_c\":%.2f,"
                 "\"note\":\"already at brew temperature\"}",
                 (double)s.brew_c, (double)target);
        httpd_resp_set_type(req, "application/json");
        return httpd_resp_sendstr(req, out);
    }

    const machine_cmd_t cmd = { .type = MACHINE_CMD_COOLDOWN };
    if (machine_post_command(&cmd) != ESP_OK) {
        return send_status(req, HTTP_503_BUSY, "machine busy");
    }

    char out[224];
    snprintf(out, sizeof(out),
             "{\"ok\":true,\"cooling\":true,\"brew_c\":%.2f,\"target_c\":%.2f,"
             "\"lead_s\":%.1f,\"pump_pct\":%u,\"max_s\":%u}",
             (double)s.brew_c, (double)target, (double)c.cooldown_lead_s,
             (unsigned)config_resolve_pump_pct(&c, c.extract_pct),
             (unsigned)(COOLDOWN_MAX_MS / 1000u));
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, out);
}

static esp_err_t post_clear_fault(httpd_req_t *req)
{
    const machine_cmd_t cmd = { .type = MACHINE_CMD_CLEAR_FAULT };
    return post_command(req, &cmd);
}

/* Open-loop heater, for step tests and for driving a known power while
 * exercising interlocks. Deliberately fenced: idle-only, time-capped,
 * self-cancelling, and the safety layer still gates it. */
static esp_err_t post_heater(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }

    double duty = 0.0, seconds = 0.0;
    if (!json_get_number(body, "duty", &duty)) {
        return send_error(req, HTTPD_400_BAD_REQUEST,
                          "expected {\"duty\":0.0-1.0,\"seconds\":n}");
    }
    (void)json_get_number(body, "seconds", &seconds);   /* 0 cancels */

    if (duty < 0.0 || duty > 1.0) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "duty must be 0.0-1.0");
    }

    machine_snapshot_t s;
    machine_get_snapshot(&s);
    if (s.mode == MACHINE_MODE_FAULT) {
        return send_status(req, HTTP_409_CONFLICT, "fault latched, clear it first");
    }
    /* Only from idle or from manual itself. Refusing to interrupt brew or steam
     * keeps open-loop power from silently replacing a running control loop. */
    if (s.mode != MACHINE_MODE_IDLE && s.mode != MACHINE_MODE_MANUAL) {
        return send_status(req, HTTP_409_CONFLICT, "only from idle");
    }

    const machine_cmd_t cmd = {
        .type = MACHINE_CMD_MANUAL_DUTY,
        .manual = { .duty = (float)duty, .seconds = (uint32_t)seconds },
    };
    return post_command(req, &cmd);
}

#if CONFIG_PHILCOINO_FAULT_INJECT
/* TESTING ONLY. Deliberately breaks the control task so the deadman, the task
 * watchdog and tc_stale can be proven rather than assumed — none of the three
 * can be triggered by a failure you can stage on the bench. Compiled out
 * unless CONFIG_PHILCOINO_FAULT_INJECT is set, which defaults off. */
static esp_err_t post_inject(httpd_req_t *req)
{
    char body[128];
    if (read_body(req, body, sizeof(body)) != ESP_OK) {
        return ESP_FAIL;
    }
    char what[24];
    if (!json_get_string(body, "what", what, sizeof(what))) {
        return send_error(req, HTTPD_400_BAD_REQUEST,
                          "expected {\"what\":\"stall|hang|read_fail|none\"}");
    }
    machine_inject_t inj;
    if (!machine_inject_from_str(what, &inj)) {
        return send_error(req, HTTPD_400_BAD_REQUEST, "unknown injection");
    }
    ESP_LOGW(TAG, "FAULT INJECTION: %s", what);
    machine_inject(inj);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, "{\"ok\":true}");
}
#endif

#if CONFIG_PHILCOINO_FAULT_INJECT
/* Raw scale state, and the ACTUAL conversion rate — RATE is strapped on the
 * breakout and we would otherwise be assuming 10 SPS from convention. */
static esp_err_t get_scale(httpd_req_t *req)
{
    const uint32_t c0 = hx711_conversions();
    vTaskDelay(pdMS_TO_TICKS(1000));
    const uint32_t c1 = hx711_conversions();

    philcoino_config_t cfg;
    config_store_get(&cfg);
    float g = 0.0f;
    phal_read_weight(&g);

    char body[256];
    snprintf(body, sizeof(body),
             "{\"present\":%s,\"conversions_per_s\":%u,\"raw\":%ld,"
             "\"offset\":%ld,\"factor\":%.3f,\"grams\":%.2f}",
             phal_scale_present() ? "true" : "false", (unsigned)(c1 - c0),
             (long)phal_scale_raw(), (long)cfg.scale_offset,
             (double)cfg.scale_factor, (double)g);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

/* Which over-temperature cutoffs are actually ARMED.
 *
 * Swapping limit sets is a one-line edit in machine.c that is easy to forget to
 * revert, and the difference is invisible from outside until something faults —
 * or fails to. Read this before trusting a steam run to be protected. */
static esp_err_t get_limits(httpd_req_t *req)
{
    safety_limits_t l;
    machine_get_limits(&l);
    const bool production = (l.steam_max_c >= SAFETY_MAX_STEAM_C) &&
                            (l.brew_max_c  >= SAFETY_BREW_MAX_BREW_C);
    char body[256];
    snprintf(body, sizeof(body),
             "{\"brew_max_c\":%.1f,\"brew_max_when_hot_c\":%.1f,\"steam_max_c\":%.1f,"
             "\"production\":%s,\"note\":\"%s\"}",
             (double)l.brew_max_c, (double)l.brew_max_steam_c, (double)l.steam_max_c,
             production ? "true" : "false",
             production ? "production limits"
                        : "COMMISSIONING limits — tighter than production");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}

/* Measures the zero-cross signal without driving anything. The RobotDyn pulse
 * polarity and width vary by board revision and are unverified in our docs, and
 * the alternative to measuring is discovering the truth by firing a triac at
 * the wrong moment. */
static esp_err_t get_zc(httpd_req_t *req)
{
    zc_stats_t z;
    if (zc_probe_run(1000, &z) != ESP_OK) {
        return send_error(req, HTTPD_500_INTERNAL_SERVER_ERROR, "probe failed");
    }
    char body[340];
    snprintf(body, sizeof(body),
             "{\"present\":%s,\"edges_per_s\":%.1f,\"rising\":%u,\"falling\":%u,"
             "\"high_us_mean\":%u,\"gap_us_mean\":%u,\"gap_us_min\":%u,\"gap_us_max\":%u,"
             "\"expect\":\"120 edges/s at 60Hz; ~16667us between same-polarity edges\"}",
             z.present ? "true" : "false", (double)z.edges_per_s,
             (unsigned)z.rising, (unsigned)z.falling, (unsigned)z.high_us_mean,
             (unsigned)z.gap_us_mean, (unsigned)z.gap_us_min, (unsigned)z.gap_us_max);
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, body);
}
#endif

/* ---- registration ----------------------------------------------------- */

static const httpd_uri_t k_routes[] = {
    { .uri = "/api/state",           .method = HTTP_GET,   .handler = get_state },
    { .uri = "/api/config",          .method = HTTP_GET,   .handler = get_config },
    { .uri = "/api/config",          .method = HTTP_PATCH, .handler = patch_config },
    { .uri = "/api/mode",            .method = HTTP_POST,  .handler = post_mode },
    { .uri = "/api/pump",            .method = HTTP_POST,  .handler = post_pump },
    { .uri = "/api/pump/cal/start",  .method = HTTP_POST,  .handler = post_pump_cal_start },
    { .uri = "/api/pump/cal/stop",   .method = HTTP_POST,  .handler = post_pump_cal_stop },
    { .uri = "/api/heater",          .method = HTTP_POST,  .handler = post_heater },
    { .uri = "/api/scale/tare",      .method = HTTP_POST,  .handler = post_tare },
    { .uri = "/api/fault/clear",     .method = HTTP_POST,  .handler = post_clear_fault },
    { .uri = "/api/cooldown",        .method = HTTP_POST,  .handler = post_cooldown },
    { .uri = "/api/scale/calibrate", .method = HTTP_POST,  .handler = post_calibrate },
    { .uri = "/api/shot/recipe", .method = HTTP_GET, .handler = get_shot_recipe },
    { .uri = "/api/shot/recipe", .method = HTTP_POST, .handler = post_recipe_start },
    { .uri = "/api/recipe/prepare", .method = HTTP_POST, .handler = post_recipe_prepare },
    { .uri = "/api/journal",         .method = HTTP_GET,   .handler = get_journal },
    { .uri = "/api/journal",         .method = HTTP_PUT,   .handler = put_journal },
    { .uri = "/api/shot/start",      .method = HTTP_POST,  .handler = post_shot_start },
    { .uri = "/api/shot/stop",       .method = HTTP_POST,  .handler = post_shot_stop },
#if CONFIG_PHILCOINO_FAULT_INJECT
    { .uri = "/api/debug/inject",    .method = HTTP_POST,  .handler = post_inject },
    { .uri = "/api/debug/zc",        .method = HTTP_GET,   .handler = get_zc },
    { .uri = "/api/debug/scale",     .method = HTTP_GET,   .handler = get_scale },
    { .uri = "/api/debug/limits",    .method = HTTP_GET,   .handler = get_limits },
#endif
};

esp_err_t http_api_start(httpd_handle_t *out)
{
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();

    /* Pin the server to the networking core — the machine owns core 0. */
    cfg.core_id = HTTPD_CORE;
    /* The server reserves 3 sockets internally, and httpd_start() REJECTS the
     * whole config if this exceeds CONFIG_LWIP_MAX_SOCKETS - 3, which is 24 in
     * sdkconfig.defaults. 20 here leaves 17 real clients.
     *
     * RAISED FROM 10 FOR THE WEB UI. A browser opens several parallel
     * connections for the page and its assets on top of its own telemetry
     * socket, and with lru_purge_enable the socket evicted when the pool fills
     * is the LEAST RECENTLY USED — the phone's quiet server-push telemetry
     * socket. At 10 (7 usable), loading the web UI silently killed the phone's
     * live view. See the note in sdkconfig.defaults. */
    cfg.max_open_sockets = 20;
    cfg.lru_purge_enable = true;
    /* Every send() runs in the one task that also accepts connections, so
     * this is how long a single client that has stopped reading can freeze the
     * whole server. The IDF default of 5 s, paid once per telemetry frame to a
     * phone that had slept with the page open, is what left the board
     * answering ping and refusing every browser (see ws_telemetry.c). 2 s is
     * still an age for a SPIFFS chunk to a healthy client beside the router. */
    cfg.send_wait_timeout = 2;
    /* Off by default. Without it, a peer that vanishes while its socket is
     * idle — nothing unacknowledged, so no retransmit timer — holds its session
     * and its lwIP control block indefinitely. 5 s idle, then 3 probes 5 s
     * apart: a dead client is reaped in about 20 s. lwIP compiles keepalive in
     * unconditionally (LWIP_TCP_KEEPALIVE in the port's lwipopts.h). */
    cfg.keep_alive_enable   = true;
    cfg.keep_alive_idle     = 5;
    cfg.keep_alive_interval = 5;
    cfg.keep_alive_count    = 3;
    /* Routes above, plus the three /api/ota routes from ota_register(), /ws
     * from ws_telemetry_start() and the catch-all from web_ui_start(). Five of
     * the eight spare slots are used; httpd_register_uri_handler() returns
     * ESP_ERR_HTTPD_HANDLERS_MAX_CNT once they run out, and main.c wraps those
     * in ESP_ERROR_CHECK, so overshooting is a boot panic rather than a
     * missing route. Grow this when adding one. */
    cfg.max_uri_handlers = sizeof(k_routes) / sizeof(k_routes[0]) + 8;
    /* Wildcard matching, for the catch-all web_ui_start() registers. Safe for
     * every route above: httpd_uri_match_wildcard only treats a template as a
     * pattern when it ENDS IN an asterisk or question mark, and all of them are
     * literals, so they keep matching exactly as under the default matcher. */
    cfg.uri_match_fn = httpd_uri_match_wildcard;
    /* Raised for the recipe routes. The original reason given -- the by-value
     * queue item -- no longer applies, since the recipe now reaches the machine
     * through a staging slot and the handler heap-allocates. What is left is
     * cJSON's recursive descent over a body up to RECIPE_BODY_MAX, which has not
     * been measured. NOT reduced on the strength of a stale comment: the cost of
     * being wrong is an HTTP-task stack overflow. Measure with
     * uxTaskGetStackHighWaterMark() under a 16-step POST before touching it. */
    cfg.stack_size = 12288;

    httpd_handle_t server = NULL;
    const esp_err_t err = httpd_start(&server, &cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "httpd_start: %s", esp_err_to_name(err));
        return err;
    }

    for (size_t i = 0; i < sizeof(k_routes) / sizeof(k_routes[0]); i++) {
        ESP_ERROR_CHECK(httpd_register_uri_handler(server, &k_routes[i]));
    }

    ESP_LOGI(TAG, "http api up on port %d (core %d)", cfg.server_port, cfg.core_id);
    *out = server;
    return ESP_OK;
}
