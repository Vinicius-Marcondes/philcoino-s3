import { describe, expect, test } from "bun:test";
import { PREVIEW_TAIL_S, PREVIEW_UNTIMED_S, previewRecipe, rampTarget } from "../src/recipePreview.js";
import { example } from "./recipes.test.js";
import type { Recipe, RecipeStep } from "../src/recipes.js";

const none={time_s:0,weight_g:0,pressure_above:0,pressure_below:0,flow_above:0,flow_below:0,volume_ml:0};
const step=(p:Partial<RecipeStep>):RecipeStep=>({name:"s",mode:"pressure",start:null,target:9,ramp_s:0,curve:3,limit:0,until:none,...p});
const recipe=(steps:RecipeStep[]):Recipe=>({...example,steps});

describe("ramp curves match pressure_ramp.c",()=>{
  test("known points",()=>{
    expect(rampTarget(0,10,5,10,3)).toBeCloseTo(5);          /* linear */
    expect(rampTarget(0,10,5,10,0)).toBeCloseTo(5);          /* ease in/out is symmetric */
    expect(rampTarget(0,10,5,10,1)).toBeCloseTo(10*0.5**1.675);
    expect(rampTarget(0,10,5,10,2)).toBeCloseTo(10*(1-0.5**1.675));
    expect(rampTarget(0,10,5,10,4)).toBe(10);                /* instant */
    expect(rampTarget(9,3,10,10,3)).toBe(3);                 /* past the end holds */
    expect(rampTarget(2,8,1,0,3)).toBe(8);                   /* zero duration is a step */
  });
});

describe("previewRecipe",()=>{
  test("timed steps are exact; conditional ones are nominal and flagged",()=>{
    const p=previewRecipe(recipe([
      step({name:"Fill",mode:"flow",target:7,limit:3,until:{...none,pressure_above:2}}),
      step({name:"Soak",mode:"soak",target:0,until:{...none,time_s:6}}),
      step({name:"Extract",target:9,ramp_s:5,until:{...none,time_s:10,step_weight_g:30}}),
      step({name:"Hold",target:6}),
    ]));
    expect(p.steps.map(s=>[s.t0,s.t1,s.estimated])).toEqual([
      [0,PREVIEW_UNTIMED_S,true],[PREVIEW_UNTIMED_S,PREVIEW_UNTIMED_S+6,false],
      [PREVIEW_UNTIMED_S+6,PREVIEW_UNTIMED_S+16,true],[PREVIEW_UNTIMED_S+16,PREVIEW_UNTIMED_S+16+PREVIEW_TAIL_S,true]]);
    expect(p.steps[2]!.exit).toBe("10 s or 30 g this step");
    expect(p.steps[3]!.exit).toBe(`target yield ${example.target_g} g`);
    /* x strictly increasing, or uPlot draws garbage */
    for(let i=1;i<p.t.length;i++) expect(p.t[i]!).toBeGreaterThan(p.t[i-1]!);
    const at=(t:number)=>p.t.findIndex(x=>x>=t);
    expect(p.flow[at(1)]).toBe(7); expect(p.pressureCap[at(1)]).toBe(3); expect(p.pressure[at(1)]).toBeNull();
    expect(p.pressure[at(PREVIEW_UNTIMED_S+1)]).toBeNull(); expect(p.flow[at(PREVIEW_UNTIMED_S+1)]).toBeNull();
  });
  test("a measured start is drawn from the previous target",()=>{
    const p=previewRecipe(recipe([step({target:9,until:{...none,time_s:5}}),step({target:4,ramp_s:10,until:{...none,time_s:10}})]));
    const first=p.t.findIndex(x=>x>5);
    expect(p.pressure[first]).toBeCloseTo(9,1);
    expect(p.pressure[p.t.findIndex(x=>x>=10)]).toBeCloseTo(6.5,1);
  });
  test("an explicit start wins over the previous target",()=>{
    const p=previewRecipe(recipe([step({start:2,target:9,ramp_s:4,until:{...none,time_s:4}})]));
    expect(p.pressure[0]).toBe(2);
  });
});
