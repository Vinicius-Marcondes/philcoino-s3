#include "recipe.h"
#include "pressure_ramp.h"
#include "shot.h"
#include "pump_pressure.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
static recipe_t base(void) {
    recipe_t r={.id="test",.name="Test",.brew_c=93,.target_g=36,.count=1,.extraction_step=0};
    r.steps[0]=(recipe_step_t){.name="Extract",.mode=RECIPE_PRESSURE,.start=-1,.target=9,.curve=3};
    return r;
}
static shot_state_t begin(recipe_t *r, uint32_t now) {
    shot_state_t s={0}; shot_begin(&s,now,0,r->target_g,93,93);
    s.recipe=r;s.recipe_sensor_ok=true;return s;
}
int main(void) {
    assert(recipe_json_bounded("{\"notes\":\"braces { } [ ]\"}"));
    assert(!recipe_json_bounded("[[[[[[[[[0]]]]]]]]]"));
    assert(!recipe_json_bounded("{\"name\":\"bad\\u0000name\"}"));
    assert(recipe_json_bounded("{\"name\":\"literal \\\\u0000\"}"));
    assert(!recipe_json_bounded("{\"name\":\"unterminated"));
    recipe_t r=base(); assert(recipe_valid(&r));
    r.steps[0].target=NAN;assert(!recipe_valid(&r));r=base();
    r.count=17;assert(!recipe_valid(&r));r=base();
    r.extraction_step=1;assert(!recipe_valid(&r));r=base();
    r.steps[0].ramp_s=10;r.steps[0].start=9;r.steps[0].target=3;
    recipe_run_t run;recipe_reset(&run);recipe_tick(&run,&r,0,0,0,0,0);
    assert(fabsf(recipe_target(&run,&r,5000)-6)<0.001f);
    assert(recipe_target(&run,&r,10000)==3);
    r.steps[0].start=-1;r.steps[0].target=9;recipe_reset(&run);
    recipe_tick(&run,&r,0,3,0,0,0);assert(recipe_target(&run,&r,0)==3);
    assert(fabsf(recipe_target(&run,&r,5000)-6)<0.001f);
    /* A MEASURED pressure anchor may not land on machine.c's open-loop sentinel.
     * pressure_offset_bar defaults to -1.0, so a group at rest reads negative
     * and the anchor would otherwise be zero -- which disarms the pressure loop
     * for the first ticks of the very ramp meant to soften the start. */
    recipe_reset(&run);recipe_tick(&run,&r,0,-0.4f,0,0,0);
    assert(run.anchor>=RAMP_MIN_BAR && recipe_target(&run,&r,0)>=RAMP_MIN_BAR);
    /* The floor is a floor and nothing more: ramp_setpoint() would also clamp an
     * anchor above the target down to it, turning this downward ramp into a step. */
    r.steps[0].start=9;r.steps[0].target=3;recipe_reset(&run);
    recipe_tick(&run,&r,0,0,0,0,0);assert(recipe_target(&run,&r,0)==9);
    /* A flow step keeps a genuine zero -- flow_control arms the loop there. */
    r=base();r.steps[0].mode=RECIPE_FLOW;r.steps[0].start=-1;r.steps[0].target=3;
    r.steps[0].ramp_s=5;recipe_reset(&run);recipe_tick(&run,&r,0,0,0,0,0);
    assert(run.anchor==0);
    r=base();r.count=2;r.steps[0].time_s=8;r.steps[0].pressure_above=6;
    r.steps[1]=(recipe_step_t){.name="Flow",.mode=RECIPE_FLOW,.target=2,.start=-1,.limit=9};
    assert(recipe_valid(&r));recipe_reset(&run);
    recipe_tick(&run,&r,0,0,0,0,0);recipe_tick(&run,&r,1000,7,3,0,0);
    assert(run.index==1 && !run.finished && run.anchor==3);
    r.steps[1].volume_ml=4;recipe_tick(&run,&r,2000,7,3,0,4);assert(run.finished);
    r=base();r.steps[0].time_s=1;recipe_reset(&run);
    recipe_tick(&run,&r,UINT32_MAX-499,0,0,0,0);recipe_tick(&run,&r,500,0,0,0,0);assert(run.finished);
    r.count=16;for(int i=0;i<16;i++){r.steps[i]=r.steps[0];r.steps[i].weight_g=1;}
    recipe_reset(&run);recipe_tick(&run,&r,0,0,0,2,0);assert(run.finished && run.index==16);
    /* step_weight_g counts grams since THIS step began, not since the shot did.
     * 10 g already in the cup at entry must not end a 2 g step. */
    r=base();r.count=2;r.steps[0].step_weight_g=2;r.steps[1]=base().steps[0];
    assert(recipe_valid(&r));recipe_reset(&run);
    recipe_tick(&run,&r,0,0,0,10,0);assert(run.index==0 && run.entry_weight==10);
    recipe_tick(&run,&r,250,0,0,12,0);assert(run.index==0); /* strictly greater */
    recipe_tick(&run,&r,500,0,0,12.1f,0);assert(run.index==1 && !run.finished);
    /* Entry weight re-captures on every step, including steps entered by a chained
     * transition inside one tick: step 1 here enters at 12.1 g and must not
     * inherit step 0's 10 g and fire at once. */
    r.steps[1].step_weight_g=1;r.count=3;r.steps[2]=base().steps[0];
    recipe_reset(&run);recipe_tick(&run,&r,0,0,0,10,0);
    recipe_tick(&run,&r,250,0,0,12.1f,0);assert(run.index==1 && run.entry_weight>12);
    recipe_tick(&run,&r,500,0,0,13,0);assert(run.index==1);
    recipe_tick(&run,&r,750,0,0,13.2f,0);assert(run.index==2);
    /* It counts as an intermediate condition on its own, and is range-checked. */
    r=base();r.count=2;r.steps[1]=base().steps[0];assert(!recipe_valid(&r));
    r.steps[0].step_weight_g=1;assert(recipe_valid(&r));
    r.steps[0].step_weight_g=201;assert(!recipe_valid(&r));
    r.steps[0].step_weight_g=NAN;assert(!recipe_valid(&r));
    /* Zero disables it: a final step with only step_weight_g=0 holds. */
    r=base();recipe_reset(&run);recipe_tick(&run,&r,0,0,0,0,0);
    recipe_tick(&run,&r,250,0,0,50,0);assert(!run.finished);
    philcoino_config_t cfg;config_set_defaults(&cfg);
    r=base();shot_state_t s=begin(&r,0);shot_update(&s,&cfg,0,0);
    s.recipe_sensor_ok=false;shot_update(&s,&cfg,250,0.01f);assert(s.ended==SHOT_END_SENSOR);
    /* Aborting on the FIRST update never reaches recipe_tick, so entered_ms stays
     * 0. machine.c reads `started` before publishing step_elapsed_ms, or a shot
     * that ran no step at all reports milliseconds since boot. */
    s=begin(&r,0);s.recipe_sensor_ok=false;shot_update(&s,&cfg,0,0);
    assert(s.ended==SHOT_END_SENSOR && !s.recipe_run.started && s.recipe_run.entered_ms==0);
    /* It latches: a finished recipe clears `entered` but must keep `started`, or
     * the final step's duration blanks the moment the shot ends. */
    s=begin(&r,0);shot_update(&s,&cfg,0,0);assert(s.recipe_run.started);
    r.steps[0].time_s=1;s=begin(&r,0);shot_update(&s,&cfg,0,0);shot_update(&s,&cfg,1000,0.01f);assert(s.ended==SHOT_END_RECIPE);
    r=base();s=begin(&r,0);shot_update(&s,&cfg,0,0);
    for(uint32_t t=250;t<=15000;t+=250)shot_update(&s,&cfg,t,(t/250)%2?0.01f:0);
    assert(s.ended==SHOT_END_NO_PROGRESS);
    r=base();r.target_g=5;s=begin(&r,0);shot_update(&s,&cfg,0,0);
    for(uint32_t t=250;t<=4000 && shot_active(&s);t+=250)shot_update(&s,&cfg,t,t/1000.0f);
    assert(s.ended==SHOT_END_TARGET);
    r=base();r.count=3;r.extraction_step=0;r.steps[0].time_s=5;
    r.steps[1]=(recipe_step_t){.name="Soak",.mode=RECIPE_SOAK,.start=-1,.time_s=10};
    r.steps[2]=base().steps[0];s=begin(&r,0);
    for(uint32_t t=0;t<=24750;t+=250)shot_update(&s,&cfg,t,(t/250)%2?0.01f:0);
    assert(shot_active(&s));shot_update(&s,&cfg,25000,0);assert(s.ended==SHOT_END_NO_PROGRESS);
    r=base();r.steps[0].mode=RECIPE_SOAK;r.steps[0].target=0;s=begin(&r,0);
    for(uint32_t t=0;t<=60000;t+=250)shot_update(&s,&cfg,t,(t/250)%2?0.01f:0);
    assert(s.ended==SHOT_END_TIMEOUT);
    pump_model_t model;pump_model_init(&model,60,0.2225f);
    pump_sensor_t sensor={.pressure_bar=0,.flow_mls=2};
    assert(pump_pct_for_flow(&model,0,9,&sensor)==0);
    float low=pump_pct_for_flow(&model,3,9,&sensor);assert(low>0 && low<0.5f);
    sensor.pressure_bar=6;
    assert(fabsf(pump_pct_for_flow(&model,3,9,&sensor)-pump_pct_for_pressure(&model,9,3,&sensor))<0.001f);
    puts("recipe transitions, ramps, guards and flow control passed");
}
