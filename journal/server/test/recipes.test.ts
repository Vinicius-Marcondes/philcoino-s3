import { shotRoutes } from "../src/routes/shots.js";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "../src/db.js";
import { recipes, shots } from "../src/schema.js";
import { recipeRoutes } from "../src/routes/recipes.js";
import { ingestFile } from "../src/ingest.js";
import type { RecipeEntry, Recipe } from "shared";
const recipe:Recipe={format:"philcoino.recipe",version:1,id:"journal-test",name:"Journal test",notes:"snapshot",
 brew_c:93,target_g:36,extraction_step:0,steps:[{name:"Extract",mode:"flow",start:null,target:2,ramp_s:0,curve:3,limit:9,
 until:{time_s:30,weight_g:0,pressure_above:0,pressure_below:0,flow_above:0,flow_below:0,volume_ml:0}}]};
const post=(value:unknown)=>recipeRoutes.request("/",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});
test("recipe import, dedupe, shot association and deletion preserve the exact shot",async()=>{
  let entryId:string|undefined, shotId:string|null=null;
  try {
    const first=await post(recipe);expect(first.status).toBe(200);expect(((await first.json()) as {imported:number}).imported).toBe(1);
    const duplicate=await post({...recipe,id:"different-local-id"});expect(((await duplicate.json()) as {duplicates:number}).duplicates).toBe(1);
    const list=await (await recipeRoutes.request("/")).json() as {recipes:RecipeEntry[]};
    const entry=list.recipes.find(r=>r.recipe.id===recipe.id)!;entryId=entry.id;expect(entry.recipe).toEqual(recipe);
    const csv=readFileSync(new URL("./fixtures/shot-2026-09-06-1637-19s-15.3g-target.csv",import.meta.url),"utf8");
    const result=await ingestFile({filename:"shot-2026-09-06-1637-19s-15.3g-target.csv",text:csv.replace("\n",`\n# recipe_json=${JSON.stringify(recipe)}\n`)});
    shotId=result.id;expect(result.outcome).toBe("imported");
    const linked=await (await recipeRoutes.request("/")).json() as {recipes:RecipeEntry[]};
    expect(linked.recipes.find(r=>r.id===entryId)!.shot_count).toBe(1);
    const filtered=await (await shotRoutes.request(`/?recipe=${entry.content_hash}`)).json() as {shots:{id:string}[]};
    expect(filtered.shots.map(s=>s.id)).toEqual([shotId!]);
    expect((await recipeRoutes.request(`/${entryId}`,{method:"DELETE"})).status).toBe(200);
    const [stored]=await db.select().from(shots).where(eq(shots.id,shotId!));
    expect(stored!.recipeSnapshot).toEqual(recipe);expect(stored!.recipeHash).toBe(entry.content_hash);
  } finally {
    if(shotId)await db.delete(shots).where(eq(shots.id,shotId));
    if(entryId)await db.delete(recipes).where(eq(recipes.id,entryId));
  }
});
test("bad recipe requests return 400 without changing the library",async()=>{
  expect((await post({...recipe,version:7})).status).toBe(400);
  expect((await post({...recipe,brew_c:130})).status).toBe(400);
  expect((await recipeRoutes.request("/invalid",{method:"DELETE"})).status).toBe(400);
  /* 36 characters from the id's alphabet but not a uuid. The old pattern let
   * this through to Postgres, which raised and turned the 400 into a 500. */
  expect((await recipeRoutes.request(`/${"-".repeat(36)}`,{method:"DELETE"})).status).toBe(400);
  expect((await recipeRoutes.request(`/${"a".repeat(36)}`,{method:"DELETE"})).status).toBe(400);
  /* A well-formed uuid that is not in the library is a 404, not a 400. */
  expect((await recipeRoutes.request("/00000000-0000-4000-8000-000000000000",{method:"DELETE"})).status).toBe(404);
});
