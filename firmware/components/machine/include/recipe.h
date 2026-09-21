/* Step execution follows Gaggiuino release/stm32-blackpill profiling_phases.
 * Attribution: https://github.com/Zer0-bit/gaggiuino — CC BY-NC 4.0.
 * Bounded C storage replaces their vector; no allocation occurs during a shot. */
#ifndef PHILCOINO_RECIPE_H
#define PHILCOINO_RECIPE_H
#include <stdbool.h>
#include <stdint.h>
#define RECIPE_MAX_STEPS 16
#define RECIPE_BODY_MAX 16384
#define RECIPE_TEXT 64
#define RECIPE_NOTES 256
typedef enum { RECIPE_PRESSURE, RECIPE_FLOW, RECIPE_SOAK } recipe_mode_t;
typedef struct {
    char name[RECIPE_TEXT];
    recipe_mode_t mode;
    float start; /* -1 = measured at entry; zero is an explicit zero */
    float target, ramp_s, limit;
    uint8_t curve;
    float time_s, weight_g, pressure_above, pressure_below;
    float flow_above, flow_below, volume_ml;
    /* Filtered delivered grams since THIS step began. Upstream has no such
     * condition -- its weight is shot-cumulative -- see docs/10-recipes.md. */
    float step_weight_g;
} recipe_step_t;
typedef struct {
    char id[RECIPE_TEXT], name[RECIPE_TEXT], notes[RECIPE_NOTES];
    float brew_c, target_g;
    uint8_t count, extraction_step;
    recipe_step_t steps[RECIPE_MAX_STEPS];
} recipe_t;
typedef struct {
    uint8_t index;
    uint32_t entered_ms;
    float anchor, entry_volume, entry_weight;
    /* `entered` is per step and recipe_tick() clears it on every transition, so
     * it says nothing about whether a step ever ran. `started` latches on the
     * first entry and is cleared only by recipe_reset(): without it, a shot that
     * aborts before its first tick leaves entered_ms at 0 and machine.c
     * publishes milliseconds-since-boot as the step's elapsed time. */
    bool entered, started, finished;
} recipe_run_t;
bool recipe_json_bounded(const char *body);
bool recipe_valid(const recipe_t *r);
void recipe_reset(recipe_run_t *r);
void recipe_tick(recipe_run_t *run, const recipe_t *r, uint32_t now,
                 float pressure, float flow, float weight, float volume);
float recipe_target(const recipe_run_t *run, const recipe_t *r, uint32_t now);
const char *recipe_mode_str(recipe_mode_t mode);
#endif
