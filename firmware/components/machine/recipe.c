/* Derived from Gaggiuino profiling_phases.cpp, CC BY-NC 4.0.
 * https://github.com/Zer0-bit/gaggiuino/tree/release/stm32-blackpill
 * Weight uses our disturbance-filtered delivered grams. A bounded loop replaces
 * recursion so sixteen immediately satisfied conditions cannot grow the stack. */
#include "recipe.h"
#include "pressure_ramp.h"
#include <math.h>
#include <string.h>
/* Bound cJSON's recursive descent before parsing a 16 KiB network body.
 * A recipe needs four levels. Eight permits harmless extension metadata but
 * prevents a deeply nested invalid document from exhausting the HTTP stack.
 * cJSON stores C strings, so an embedded JSON NUL would silently truncate. */
bool recipe_json_bounded(const char *body) {
    if (!body || strlen(body) >= RECIPE_BODY_MAX) return false;
    bool string = false;
    unsigned depth = 0;
    for (const char *p = body; *p; p++) {
        if (string) {
            if (*p == '\\') {
                if (!p[1]) return false;
                if (p[1] == 'u' && strncmp(p + 2, "0000", 4) == 0) return false;
                p++;
            } else if (*p == '"') string = false;
        } else if (*p == '"') string = true;
        else if (*p == '{' || *p == '[') {
            if (++depth > 8) return false;
        } else if (*p == '}' || *p == ']') {
            if (!depth) return false;
            depth--;
        }
    }
    return !string && depth == 0;
}
static bool range(float v, float lo, float hi) { return isfinite(v) && v >= lo && v <= hi; }
bool recipe_valid(const recipe_t *r) {
    if (!r || !r->name[0] || !r->id[0] || !r->count || r->count > RECIPE_MAX_STEPS ||
        r->extraction_step >= r->count || !range(r->brew_c,20,100) ||
        !range(r->target_g,0.1f,200)) return false;
    for (int i=0;i<r->count;i++) {
        const recipe_step_t *s=&r->steps[i];
        float max=s->mode==RECIPE_FLOW ? 15:10;
        if (!s->name[0] || ((int)s->mode < 0 || s->mode > RECIPE_SOAK) || s->curve>4 ||
            !(s->start == -1 || range(s->start,0,max)) ||
            !range(s->target,0,max) || !range(s->ramp_s,0,60) ||
            !range(s->limit,0,s->mode==RECIPE_FLOW ? 10:15) ||
            !range(s->time_s,0,60) || !range(s->weight_g,0,200) ||
            !range(s->pressure_above,0,10) || !range(s->pressure_below,0,10) ||
            !range(s->flow_above,0,15) || !range(s->flow_below,0,15) ||
            !range(s->volume_ml,0,1000) || !range(s->step_weight_g,0,200)) return false;
        if (s->mode==RECIPE_SOAK && (s->target!=0 || s->limit!=0 || s->ramp_s!=0)) return false;
        if (i+1<r->count && !(s->time_s || s->weight_g || s->pressure_above ||
            s->pressure_below || s->flow_above || s->flow_below || s->volume_ml ||
            s->step_weight_g)) return false;
    }
    return true;
}
void recipe_reset(recipe_run_t *r) { memset(r,0,sizeof(*r)); }
void recipe_tick(recipe_run_t *run,const recipe_t *r,uint32_t now,
                 float pressure,float flow,float weight,float volume) {
    while (run->index<r->count) {
        const recipe_step_t *s=&r->steps[run->index];
        if (!run->entered) {
            run->entered=true; run->started=true; run->entered_ms=now; run->entry_volume=volume;
            run->entry_weight=weight;
            run->anchor=s->start>=0 ? s->start : fmaxf(0,s->mode==RECIPE_FLOW ? flow:pressure);
            /* A PRESSURE anchor of 0 is machine.c's open-loop sentinel, so a ramp
             * that starts there disarms the very loop it exists to soften: the
             * pump reverts to the open-loop percentage for the first ticks and an
             * ease-in curve holds it near zero for much of the ramp.
             * pressure_ramp.h records this firing on a machine with stock
             * calibration, and it reaches here the same way -- pressure_offset_bar
             * defaults to -1.0, a group at rest reads negative, and the fmaxf()
             * above lands exactly on zero.
             *
             * Flooring the anchor rather than calling ramp_setpoint() is
             * deliberate. That function also clamps an anchor ABOVE the target
             * down to the target, which is right for a soft start and wrong here:
             * a recipe step ramping 9 bar down to 4 would begin at 4 and the ramp
             * would vanish. Only the floor is wanted.
             *
             * A target of 0 still means off and is left alone, and flow steps keep
             * a genuine zero -- flow_control arms the loop independently of this. */
            if (s->mode==RECIPE_PRESSURE && s->target>0 && run->anchor<RAMP_MIN_BAR)
                run->anchor=RAMP_MIN_BAR;
        }
        bool done=(s->time_s>0 && (uint32_t)(now-run->entered_ms)>=s->time_s*1000) ||
            (s->weight_g>0 && weight>s->weight_g) ||
            (s->pressure_above>0 && pressure>s->pressure_above) ||
            (s->pressure_below>0 && pressure<s->pressure_below) ||
            (s->flow_above>0 && flow>s->flow_above) ||
            (s->flow_below>0 && flow<s->flow_below) ||
            (s->volume_ml>0 && volume-run->entry_volume>=s->volume_ml) ||
            /* Not in upstream: their weight is shot-cumulative only. The same
             * filtered grams as weight_g, so a cup nudge that the disturbance
             * filter rejects cannot end a step here either. Captured on entry,
             * which in a chained transition is this same tick's weight. */
            (s->step_weight_g>0 && weight-run->entry_weight>s->step_weight_g);
        if (!done) return;
        run->index++; run->entered=false;
    }
    run->finished=true;
}
float recipe_target(const recipe_run_t *run,const recipe_t *r,uint32_t now) {
    if (run->finished || run->index>=r->count) return 0;
    const recipe_step_t *s=&r->steps[run->index];
    if (s->mode==RECIPE_SOAK) return 0;
    return ramp_target(run->anchor,s->target,(uint32_t)(now-run->entered_ms)/1000.0f,
                       s->ramp_s,(pressure_curve_t)s->curve);
}
const char *recipe_mode_str(recipe_mode_t m) {
    return m==RECIPE_FLOW ? "flow" : m==RECIPE_SOAK ? "soak" : "pressure";
}
