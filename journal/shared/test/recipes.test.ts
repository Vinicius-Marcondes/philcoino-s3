import { shotMetrics } from "../src/metrics.js";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseRecipe, parseRecipeFile, recipeContent, type Recipe } from "../src/recipes.js";
import { parseShotCsv, stepIndexOf } from "../src/parseShotCsv.js";
export const example: Recipe = {
  format:"philcoino.recipe",version:1,id:"test-recipe",name:"Declining pressure",notes:"18 g dose; café = good",
  brew_c:93.1,target_g:36,extraction_step:0,
  steps:[{name:"Extract",mode:"pressure",start:9,target:6,ramp_s:20,curve:3,limit:3,
    until:{time_s:30,weight_g:0,pressure_above:0,pressure_below:0,flow_above:0,flow_below:0,volume_ml:0}}],
};
describe("recipe files",()=>{
  test("single files and libraries round trip",()=>{
    expect(parseRecipeFile(JSON.stringify(example))).toEqual([example]);
    expect(parseRecipeFile(JSON.stringify({format:"philcoino.recipes",version:1,recipes:[example]}))).toEqual([example]);
  });
  test("ids do not change content matching; targets do",()=>{
    expect(recipeContent({...example,id:"copy"})).toBe(recipeContent(example));
    expect(recipeContent({...example,target_g:40})).not.toBe(recipeContent(example));
  });
  test("unsupported versions, non-finite numbers and oversized fields are rejected",()=>{
    expect(()=>parseRecipe({...example,version:3})).toThrow();
    expect(()=>parseRecipe({...example,target_g:NaN})).toThrow();
    expect(()=>parseRecipe({...example,brew_c:Infinity})).toThrow();
    expect(()=>parseRecipe({...example,name:"é".repeat(32)})).toThrow();
    expect(()=>parseRecipe({...example,extraction_step:0.5})).toThrow();
    expect(()=>parseRecipe({...example,name:"bad\0name"})).toThrow();
    expect(()=>parseRecipe({...example,steps:Array(17).fill(example.steps[0])})).toThrow();
  });
  test("a library is validated entirely before import",()=>{
    expect(()=>parseRecipeFile(JSON.stringify({format:"philcoino.recipes",version:1,recipes:[example,{...example,version:9}]}))).toThrow();
  });
  test("intermediate steps need an exit; pump-off soak cannot drive the pump",()=>{
    const step={...example.steps[0]!,until:{...example.steps[0]!.until,time_s:0}};
    expect(()=>parseRecipe({...example,steps:[step,step]})).toThrow();
    expect(()=>parseRecipe({...example,steps:[{...step,mode:"soak"}]})).toThrow();
  });
});
describe("step weight and version 2",()=>{
  const step=example.steps[0]!;
  const v2:Recipe={...example,version:2,steps:[{...step,until:{...step.until,time_s:0,step_weight_g:4}},step]};
  /* The reason v2 exists instead of a zero in every file: the journal matches
   * shots to recipes by content hash, so a v1 file must hash as it always did. */
  test("a v1 recipe keeps exactly its seven keys and its canonical content",()=>{
    expect(Object.keys(parseRecipe(example).steps[0]!.until)).toHaveLength(7);
    expect(recipeContent(example)).toBe(JSON.stringify((({id:_,...rest})=>rest)(example)));
  });
  test("v2 round-trips, and the step weight alone is an exit condition",()=>{
    expect(parseRecipeFile(JSON.stringify(v2))).toEqual([v2]);
    expect(recipeContent(v2)).not.toBe(recipeContent(example));
  });
  test("there is one spelling of each recipe",()=>{
    const zero={...v2,steps:[{...step,until:{...step.until,step_weight_g:0}},step]};
    expect(()=>parseRecipe(zero)).toThrow();
    expect(()=>parseRecipe({...v2,version:1})).toThrow();
    expect(()=>parseRecipe({...example,version:2})).toThrow();
    expect(()=>parseRecipe({...v2,steps:[{...step,until:{...step.until,step_weight_g:201}}]})).toThrow();
  });
});
describe("recipe snapshots in genuine shot files",()=>{
  const csv=readFileSync(new URL("../../server/test/fixtures/shot-2026-09-06-1637-19s-15.3g-target.csv",import.meta.url),"utf8");
  const embed=(raw:string)=>csv.replace("\n",`\n# recipe_json=${raw}\n`);
  test("JSON with spaces and equals signs never contaminates settings",()=>{
    const old=parseShotCsv(csv), parsed=parseShotCsv(embed(JSON.stringify(example)));
    expect(parsed.recipe).toEqual(example);expect(parsed.config).toEqual(old.config);
    expect(parsed.samples).toEqual(old.samples);
  });
  test("old and unavailable recipes stay null",()=>{
    expect(parseShotCsv(csv).recipe).toBeNull();
    expect(parseShotCsv(embed("unavailable")).recipe).toBeNull();
  });
  test("an unknown version keeps the shot with an explicit warning",()=>{
    const parsed=parseShotCsv(embed(JSON.stringify({...example,version:9})));
    expect(parsed.recipe).toBeNull();expect(parsed.warnings.some(w=>w.includes("Recipe snapshot"))).toBe(true);
    expect(parsed.preamble.some(l=>l.includes('"version":9'))).toBe(true);
  });
});

/* THROUGH THE PARSER, NOT AROUND IT.
 *
 * This used to hand shotMetrics the step array as a literal, which is exactly
 * why it went on passing while the only real call site read that array out of
 * `extra` — a place it stopped being the moment columns.ts learned the name.
 * A metrics test that never parses a file cannot see a column move. */
const twoStep={...example,extraction_step:1,steps:[example.steps[0]!,example.steps[0]!]};
const stepCsv=(step:readonly (number|string)[])=>
  `# recipe_json=${JSON.stringify(twoStep)}\n`+
  "t_s,phase,pressure_bar,step_index\n"+
  [0,5,10,20].map((t,i)=>`${t},${["preinfusion","soak","extracting","done"][i]},${[1,2,9,0][i]},${step[i]}`).join("\n")+"\n";

test("a recipe extraction boundary can begin with soak without shifting its timer",()=>{
  const parsed=parseShotCsv(stepCsv([0,1,2,2]));
  /* A first-class column now, so nothing is left in extra to find. */
  expect(parsed.samples["step_index"]).toEqual([0,1,2,2]);
  expect(parsed.extra).toBeNull();
  const metrics=shotMetrics(parsed.samples,parsed.recipe?.extraction_step,stepIndexOf(parsed));
  expect(metrics.preinfusion_s).toBe(5);expect(metrics.extract_s).toBe(15);
  expect(metrics.avg_extract_bar).toBe(9);
});

test("a recipe shot whose file carries no step column falls back to the phases",()=>{
  /* The all-null case stepIndexOf exists for. A known column absent from a
   * file reads as nulls for every row rather than as a missing key, so without
   * that guard this shot would hand metrics a full-length array of nothing and
   * never reach the phase column — reporting no preinfusion at all. */
  const parsed=parseShotCsv(stepCsv(["","","",""]));
  expect(parsed.samples["step_index"]).toEqual([null,null,null,null]);
  expect(stepIndexOf(parsed)).toBeUndefined();
  const metrics=shotMetrics(parsed.samples,parsed.recipe?.extraction_step,stepIndexOf(parsed));
  expect(metrics.preinfusion_s).toBe(10);
});
