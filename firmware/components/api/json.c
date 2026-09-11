#include "json_api.h"

#include <math.h>
#include <string.h>

#include "cJSON.h"
#include "safety.h"

/* cJSON prints doubles with up to 15 significant digits, which turns 93.1 into
 * 93.099999999999994 on the wire. Round to the precision the sensors actually
 * have before adding. */
static double round_to(double v, int dp)
{
    if (isnan(v) || isinf(v)) {
        return 0.0;
    }
    double f = 1.0;
    for (int i = 0; i < dp; i++) {
        f *= 10.0;
    }
    return (double)((long long)(v * f + (v >= 0 ? 0.5 : -0.5))) / f;
}

char *json_telemetry(const machine_snapshot_t *s)
{
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) {
        return NULL;
    }

    cJSON_AddNumberToObject(root, "t", (double)s->uptime_ms);
    cJSON_AddStringToObject(root, "mode", machine_mode_str(s->mode));
    if (s->fault != NULL) {
        cJSON_AddStringToObject(root, "fault", s->fault);
    } else {
        cJSON_AddNullToObject(root, "fault");
    }

    cJSON_AddBoolToObject(root, "sim", s->sim);

    cJSON_AddNumberToObject(root, "brew_c",      round_to(s->brew_c, 2));
    cJSON_AddNumberToObject(root, "steam_c",     round_to(s->steam_c, 2));
    /* Uncorrected sensor values, for calibrating the offsets against a
     * reference thermometer without having to zero and restore them. */
    cJSON_AddNumberToObject(root, "brew_raw_c",  round_to(s->brew_raw_c, 2));
    cJSON_AddNumberToObject(root, "steam_raw_c", round_to(s->steam_raw_c, 2));
    cJSON_AddNumberToObject(root, "setpoint_c",  round_to(s->setpoint_c, 2));
    cJSON_AddNumberToObject(root, "heater",     round_to(s->heater_duty, 3));
    cJSON_AddNumberToObject(root, "pump_pct",   (double)s->pump_pct);
    /* PEAK duty the pump actually got since the last tick. Different from
     * pump_pct whenever the pressure loop is running — see machine.h. */
    cJSON_AddNumberToObject(root, "pump_applied_pct",
                            (double)s->pump_applied_pct);
    cJSON_AddNumberToObject(root, "weight_g",   round_to(s->weight_g, 2));
    cJSON_AddNumberToObject(root, "flow_gs",    round_to(s->flow_gs, 2));
    /* null rather than 0 when the sensor is not reporting. Zero bar is a
     * legitimate reading — an idle machine sits there — so a numeric fallback
     * would be indistinguishable from a working sensor at rest. */
    if (s->pressure_ok) {
        cJSON_AddNumberToObject(root, "pressure_bar", round_to(s->pressure_bar, 2));
    } else {
        cJSON_AddNullToObject(root, "pressure_bar");
    }
    /* Uncorrected, for calibrating the two constants below against a gauge —
     * the same job brew_raw_c does for the thermocouple offsets. */
    cJSON_AddNumberToObject(root, "pressure_mv", (double)s->pressure_mv);
    /* What the loop is holding to. 0 means open loop. */
    cJSON_AddNumberToObject(root, "pressure_target_bar",
                            round_to(s->pressure_target_bar, 2));
    /* MODELLED from stroke count, not measured — see machine.h. */
    cJSON_AddNumberToObject(root, "pump_flow_mls", round_to(s->pump_flow_mls, 2));
    /* Steam water fill. True only while the pump is actually dosing, which is
     * under half the time even when the feature is working — the rest is the
     * settle window. steam_fill_s is the session budget already used. */
    cJSON_AddBoolToObject(root, "steam_fill", s->steam_fill);
    cJSON_AddNumberToObject(root, "steam_fill_s", round_to(s->steam_fill_s, 1));

    /* The pump-flow calibration window: an object while one is open, null
     * otherwise — which is nearly always, so the frame does not grow in the
     * common case. suggest is null rather than a number when there is nothing
     * to fit: no strokes yet, or pump_flow_at_zero changed underneath the
     * window, which model_changed then says. */
    if (s->pump_cal.open) {
        cJSON *cal = cJSON_AddObjectToObject(root, "pump_cal");
        if (cal != NULL) {
            cJSON_AddNumberToObject(cal, "seconds", round_to(s->pump_cal.seconds, 1));
            cJSON_AddNumberToObject(cal, "strokes", (double)s->pump_cal.strokes);
            cJSON_AddNumberToObject(cal, "ml_modelled",
                                    round_to(s->pump_cal.ml_modelled, 2));
            cJSON_AddNumberToObject(cal, "g_measured",
                                    round_to(s->pump_cal.g_measured, 2));
            cJSON_AddNumberToObject(cal, "mean_bar",
                                    round_to(s->pump_cal.mean_bar, 2));
            if (isfinite(s->pump_cal.suggest)) {
                cJSON_AddNumberToObject(cal, "suggest",
                                        round_to(s->pump_cal.suggest, 4));
            } else {
                cJSON_AddNullToObject(cal, "suggest");
            }
            cJSON_AddBoolToObject(cal, "model_changed", s->pump_cal.model_changed);
        }
    } else {
        cJSON_AddNullToObject(root, "pump_cal");
    }

    cJSON *shot = cJSON_AddObjectToObject(root, "shot");
    if (shot != NULL) {
        cJSON_AddBoolToObject(shot, "active", s->shot_active);
        /* Guarded like shot_by and shot_last_end below: the snapshot is zeroed
         * until the first control tick has run. */
        cJSON_AddStringToObject(shot, "phase",
                                s->shot_phase ? s->shot_phase : "idle");
        /* All three freeze at the ending and keep reporting the finished shot
         * until the next one starts — see machine.h. preinfusion_ms covers the
         * soak too, so the two halves sum to elapsed_ms. */
        cJSON_AddNumberToObject(shot, "elapsed_ms", (double)s->shot_elapsed_ms);
        cJSON_AddNumberToObject(shot, "preinfusion_ms",
                                (double)s->shot_preinfusion_ms);
        cJSON_AddNumberToObject(shot, "extraction_ms",
                                (double)s->shot_extraction_ms);
        cJSON_AddStringToObject(shot, "by", s->shot_by ? s->shot_by : "weight");
        cJSON_AddNumberToObject(shot, "target", round_to(s->shot_target, 2));
        cJSON_AddNumberToObject(shot, "delivered_g", round_to(s->shot_delivered_g, 2));
        cJSON_AddNumberToObject(shot, "net_g", round_to(s->shot_net_g, 2));
        cJSON_AddBoolToObject(shot, "disturbed", s->shot_disturbed);
        cJSON_AddBoolToObject(shot, "temp_ok", s->shot_temp_ok);
        cJSON_AddStringToObject(shot, "last_end",
                                s->shot_last_end ? s->shot_last_end : "none");
    }

    char *out = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return out;
}

char *json_config(const philcoino_config_t *c)
{
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) {
        return NULL;
    }

    cJSON_AddNumberToObject(root, "brew_setpoint_c",  round_to(c->brew_setpoint_c, 2));
    cJSON_AddNumberToObject(root, "steam_setpoint_c", round_to(c->steam_setpoint_c, 2));
    cJSON_AddNumberToObject(root, "brew_offset_c",    round_to(c->brew_offset_c, 2));
    cJSON_AddNumberToObject(root, "steam_offset_c",   round_to(c->steam_offset_c, 2));
    cJSON_AddNumberToObject(root, "pump_cap_pct",     (double)c->pump_cap_pct);
    cJSON_AddNumberToObject(root, "pump_min_pct",     (double)c->pump_min_pct);
    cJSON_AddNumberToObject(root, "preinfusion_pct",  (double)c->preinfusion_pct);
    cJSON_AddNumberToObject(root, "preinfusion_s",    round_to(c->preinfusion_s, 2));
    cJSON_AddNumberToObject(root, "extract_pct",      (double)c->extract_pct);
    cJSON_AddNumberToObject(root, "shot_target_g",    round_to(c->shot_target_g, 2));
    cJSON_AddNumberToObject(root, "shot_target_s",    round_to(c->shot_target_s, 2));
    cJSON_AddNumberToObject(root, "scale_factor",     round_to(c->scale_factor, 4));
    /* Exposed so a calibration can be backed up and restored over the API.
     * It used to be write-only via /api/scale/tare, which meant a config reset
     * could only be recovered by physically emptying the scale and re-taring. */
    cJSON_AddNumberToObject(root, "scale_offset",     (double)c->scale_offset);
    cJSON_AddNumberToObject(root, "stop_lead_g",      round_to(c->stop_lead_g, 2));
    cJSON_AddNumberToObject(root, "pid_kp",           round_to(c->pid_kp, 4));
    cJSON_AddNumberToObject(root, "pid_ki",           round_to(c->pid_ki, 5));
    cJSON_AddNumberToObject(root, "pid_kd",           round_to(c->pid_kd, 4));
    cJSON_AddNumberToObject(root, "pid_kff",          round_to(c->pid_kff, 4));
    cJSON_AddNumberToObject(root, "pid_steam_kp",     round_to(c->pid_steam_kp, 4));
    cJSON_AddNumberToObject(root, "pid_steam_ki",     round_to(c->pid_steam_ki, 5));
    cJSON_AddNumberToObject(root, "pid_steam_kd",     round_to(c->pid_steam_kd, 4));
    cJSON_AddNumberToObject(root, "pressure_offset_mv",
                            round_to(c->pressure_offset_mv, 1));
    cJSON_AddNumberToObject(root, "pressure_scale_mv_bar",
                            round_to(c->pressure_scale_mv_bar, 2));
    cJSON_AddNumberToObject(root, "pressure_offset_bar",
                            round_to(c->pressure_offset_bar, 2));
    cJSON_AddNumberToObject(root, "preinfusion_bar",   round_to(c->preinfusion_bar, 2));
    cJSON_AddNumberToObject(root, "extract_bar",       round_to(c->extract_bar, 2));
    cJSON_AddNumberToObject(root, "pump_flow_at_zero", round_to(c->pump_flow_at_zero, 4));
    cJSON_AddNumberToObject(root, "soak_s",            round_to(c->soak_s, 2));
    cJSON_AddNumberToObject(root, "soak_bar",          round_to(c->soak_bar, 2));
    cJSON_AddNumberToObject(root, "preinfusion_flow_mls",
                            round_to(c->preinfusion_flow_mls, 2));
    cJSON_AddNumberToObject(root, "soak_flow_mls",
                            round_to(c->soak_flow_mls, 2));
    cJSON_AddNumberToObject(root, "extract_flow_mls",
                            round_to(c->extract_flow_mls, 2));
    cJSON_AddNumberToObject(root, "preinfusion_ramp_s",
                            round_to(c->preinfusion_ramp_s, 2));
    cJSON_AddNumberToObject(root, "extract_ramp_s",
                            round_to(c->extract_ramp_s, 2));
    cJSON_AddNumberToObject(root, "ramp_curve",        (double)c->ramp_curve);
    cJSON_AddNumberToObject(root, "steam_fill_pct",    (double)c->steam_fill_pct);
    cJSON_AddNumberToObject(root, "steam_fill_on_bar", round_to(c->steam_fill_on_bar, 2));
    cJSON_AddNumberToObject(root, "steam_fill_dose_s", round_to(c->steam_fill_dose_s, 2));
    cJSON_AddNumberToObject(root, "steam_fill_max_s",  round_to(c->steam_fill_max_s, 1));

    /* NOT a config field, and not writable: this is safety.h's compile-time
     * SAFETY_STEAM_IDLE_MS riding along on the payload the client already
     * fetches at connect. It is here so the app can SAY how long steam mode
     * may run instead of hard-coding a figure that silently drifts out of step
     * with the interlock. json_apply_config_patch() has no key for it. */
    cJSON_AddNumberToObject(root, "steam_timeout_s",
                            (double)SAFETY_STEAM_IDLE_MS / 1000.0);

    char *out = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return out;
}

static void patch_f(const cJSON *root, const char *key, float *dst)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsNumber(n)) {
        *dst = (float)n->valuedouble;
    }
}

static void patch_u8(const cJSON *root, const char *key, uint8_t *dst)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsNumber(n)) {
        double v = n->valuedouble;
        if (v < 0)   { v = 0; }
        if (v > 255) { v = 255; }
        *dst = (uint8_t)v;
    }
}

static void patch_i32(const cJSON *root, const char *key, int32_t *dst)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsNumber(n)) {
        *dst = (int32_t)n->valuedouble;
    }
}

esp_err_t json_apply_config_patch(const char *body, philcoino_config_t *cfg)
{
    cJSON *root = cJSON_Parse(body);
    if (root == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    patch_f(root,  "brew_setpoint_c",  &cfg->brew_setpoint_c);
    patch_f(root,  "steam_setpoint_c", &cfg->steam_setpoint_c);
    patch_f(root,  "brew_offset_c",    &cfg->brew_offset_c);
    patch_f(root,  "steam_offset_c",   &cfg->steam_offset_c);
    patch_u8(root, "pump_cap_pct",     &cfg->pump_cap_pct);
    patch_u8(root, "pump_min_pct",     &cfg->pump_min_pct);
    patch_u8(root, "preinfusion_pct",  &cfg->preinfusion_pct);
    patch_f(root,  "preinfusion_s",    &cfg->preinfusion_s);
    patch_u8(root, "extract_pct",      &cfg->extract_pct);
    patch_f(root,  "shot_target_g",    &cfg->shot_target_g);
    patch_f(root,  "shot_target_s",    &cfg->shot_target_s);
    patch_f(root,  "scale_factor",     &cfg->scale_factor);
    patch_f(root,  "stop_lead_g",      &cfg->stop_lead_g);
    patch_f(root,  "pid_kp",           &cfg->pid_kp);
    patch_f(root,  "pid_ki",           &cfg->pid_ki);
    patch_f(root,  "pid_kd",           &cfg->pid_kd);
    patch_f(root,  "pid_kff",          &cfg->pid_kff);
    patch_f(root,  "pid_steam_kp",     &cfg->pid_steam_kp);
    patch_f(root,  "pid_steam_ki",     &cfg->pid_steam_ki);
    patch_f(root,  "pid_steam_kd",     &cfg->pid_steam_kd);
    patch_f(root,  "pressure_offset_mv",    &cfg->pressure_offset_mv);
    patch_f(root,  "pressure_scale_mv_bar",  &cfg->pressure_scale_mv_bar);
    patch_f(root,  "pressure_offset_bar",     &cfg->pressure_offset_bar);
    patch_f(root,  "preinfusion_bar",        &cfg->preinfusion_bar);
    patch_f(root,  "extract_bar",            &cfg->extract_bar);
    patch_f(root,  "pump_flow_at_zero",      &cfg->pump_flow_at_zero);
    patch_f(root,  "soak_s",                 &cfg->soak_s);
    patch_f(root,  "soak_bar",               &cfg->soak_bar);
    patch_f(root,  "preinfusion_flow_mls",   &cfg->preinfusion_flow_mls);
    patch_f(root,  "soak_flow_mls",          &cfg->soak_flow_mls);
    patch_f(root,  "extract_flow_mls",       &cfg->extract_flow_mls);
    patch_f(root,  "preinfusion_ramp_s",     &cfg->preinfusion_ramp_s);
    patch_f(root,  "extract_ramp_s",         &cfg->extract_ramp_s);
    patch_u8(root, "ramp_curve",             &cfg->ramp_curve);
    patch_u8(root, "steam_fill_pct",         &cfg->steam_fill_pct);
    patch_f(root,  "steam_fill_on_bar",      &cfg->steam_fill_on_bar);
    patch_f(root,  "steam_fill_dose_s",      &cfg->steam_fill_dose_s);
    patch_f(root,  "steam_fill_max_s",       &cfg->steam_fill_max_s);
    patch_i32(root, "scale_offset",    &cfg->scale_offset);

    cJSON_Delete(root);
    return ESP_OK;
}

bool json_get_string(const char *body, const char *key, char *out, size_t out_len)
{
    cJSON *root = cJSON_Parse(body);
    if (root == NULL) {
        return false;
    }
    bool ok = false;
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsString(v) && v->valuestring != NULL) {
        strlcpy(out, v->valuestring, out_len);
        ok = true;
    }
    cJSON_Delete(root);
    return ok;
}

bool json_get_number(const char *body, const char *key, double *out)
{
    cJSON *root = cJSON_Parse(body);
    if (root == NULL) {
        return false;
    }
    bool ok = false;
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsNumber(v)) {
        *out = v->valuedouble;
        ok = true;
    }
    cJSON_Delete(root);
    return ok;
}
