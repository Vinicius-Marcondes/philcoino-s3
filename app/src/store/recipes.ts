import { create } from "zustand";
import { parseRecipe, parseRecipeFile, recipeContent, type Recipe, type RecipeStep } from "../recipes";
const KEY = "philcoino.recipes";
export const recipeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2,"0")).join("");
export const newStep = (): RecipeStep => ({name:"Extraction", mode:"pressure", start:null, target:9,
  ramp_s:0, curve:3, limit:0, until:{time_s:0,weight_g:0,pressure_above:0,pressure_below:0,flow_above:0,flow_below:0,volume_ml:0}});
export const newRecipe = (): Recipe => ({format:"philcoino.recipe",version:1,id:recipeId(),name:"New recipe",notes:"",
  brew_c:93,target_g:36,extraction_step:0,steps:[newStep()]});
let initial: Recipe[] = [], selected = "", error: string | null = null;
try {
  const raw = localStorage.getItem(KEY);
  if(raw) { const v = JSON.parse(raw); initial = parseRecipeFile(JSON.stringify(v)); selected = typeof v.selected === "string" ? v.selected : ""; }
} catch { error = "Recipes could not be read. Existing browser data has not been overwritten."; }
interface Library {
  recipes: Recipe[]; selected: string; error: string | null;
  save: (recipe: Recipe) => boolean;
  remove: (id: string) => void;
  select: (id: string) => void;
  importFile: (text: string) => number;
}
export const useRecipes = create<Library>((set,get) => {
  const persist = (recipes:Recipe[], selected:string): boolean => {
    if (recipes.length > 256) { set({error:"The library holds at most 256 recipes. Export and remove some before adding more."}); return false; }
    try {
      localStorage.setItem(KEY, JSON.stringify({format:"philcoino.recipes",version:1,recipes,selected}));
      set({recipes,selected,error:null}); return true;
    } catch { set({error:"Browser storage failed. Your editor is still open; export the recipe to keep it."}); return false; }
  };
  return { recipes:initial, selected, error,
    save: raw => { const r=parseRecipe(raw); return persist([...get().recipes.filter(x=>x.id!==r.id),r],get().selected); },
    remove: id => {persist(get().recipes.filter(r=>r.id!==id), get().selected===id?"":get().selected);},
    select: id => {persist(get().recipes,id);},
    importFile: text => {
      const incoming=parseRecipeFile(text), recipes=[...get().recipes]; let added=0;
      for(const r of incoming) {
        if(recipes.some(x=>recipeContent(x)===recipeContent(r))) continue;
        recipes.push(recipes.some(x=>x.id===r.id)?{...r,id:recipeId()}:r); added++;
      }
      if(!persist(recipes,get().selected)) throw new Error(get().error ?? "Storage failed");
      return added;
    },
  };
});
export function downloadRecipes(value: Recipe | Recipe[]): void {
  const body = Array.isArray(value) ? {format:"philcoino.recipes",version:1,recipes:value.map(parseRecipe)} : parseRecipe(value);
  const url=URL.createObjectURL(new Blob([JSON.stringify(body,null,2)],{type:"application/json"}));
  const a=document.createElement("a"); a.href=url; a.download="philcoino-recipes.json"; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
}
