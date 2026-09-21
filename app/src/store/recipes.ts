import { create } from "zustand";
import { parseRecipe, parseRecipeFile, recipeContent, type Recipe, type RecipeStep } from "../recipes";
const KEY = "philcoino.recipes";
/* parseRecipeFile's ceiling, enforced on the way OUT as well as in. 256 recipes
 * of up to 16 KB each is 4 MB: it writes without complaint and then fails to
 * read back, which used to mean the library was gone. Refuse the write instead. */
const LIBRARY_BYTES = 1048576;
const LIBRARY_COUNT = 256;
export const recipeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2,"0")).join("");
export const newStep = (): RecipeStep => ({name:"Extraction", mode:"pressure", start:null, target:9,
  ramp_s:0, curve:3, limit:0, until:{time_s:0,weight_g:0,pressure_above:0,pressure_below:0,flow_above:0,flow_below:0,volume_ml:0}});
export const newRecipe = (): Recipe => ({format:"philcoino.recipe",version:1,id:recipeId(),name:"New recipe",notes:"",
  brew_c:93,target_g:36,extraction_step:0,steps:[newStep()]});
const BLOCKED_MESSAGE = "Recipes could not be read, so nothing can be saved. The stored data has not been overwritten — recover it from developer tools if you need it, then discard it below.";
/* A FAILED READ MUST NEVER BECOME A WRITE. This used to leave the in-memory list
 * empty and let persist() overwrite the stored blob on the very next select(),
 * which destroyed the library for good and made the error message above a lie.
 * A hard failure now latches `blocked` and every write refuses until the user
 * discards explicitly. An unreadable single recipe is not a hard failure — it
 * costs that recipe and nothing else, because one bad entry taking all 256 with
 * it was the other half of the same bug. */
let initial: Recipe[] = [], selected = "", error: string | null = null, blocked = false;
let raw: string | null = null;
/* The accessor itself throws in some privacy modes — the philcoino.chart and
 * philcoino.host precedent. That is not unreadable DATA and must not latch
 * `blocked`: there is nothing stored to protect, and persist() reports the
 * failure accurately when the user first tries to save. */
try { raw = localStorage.getItem(KEY); } catch { raw = null; }
try {
  if (raw) {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not a library");
    const lib = v as Record<string, unknown>;
    /* An unrecognised format or version is a hard failure rather than an empty
     * read: a library written by a future build must not be silently replaced
     * with this one's idea of empty. */
    if (lib.format !== "philcoino.recipes" || lib.version !== 1 || !Array.isArray(lib.recipes))
      throw new Error("unrecognised library format");
    selected = typeof lib.selected === "string" ? lib.selected : "";
    let dropped = 0;
    for (const row of lib.recipes) {
      try { initial.push(parseRecipe(row)); } catch { dropped++; }
    }
    if (dropped) error = `${dropped} recipe${dropped>1?"s":""} could not be read and ${dropped>1?"were":"was"} left out.`;
  }
} catch { initial = []; selected = ""; blocked = true; error = BLOCKED_MESSAGE; }
interface Library {
  recipes: Recipe[]; selected: string; error: string | null; blocked: boolean;
  save: (recipe: Recipe) => boolean;
  remove: (id: string) => void;
  select: (id: string) => void;
  importFile: (text: string) => number;
  discard: () => void;
}
export const useRecipes = create<Library>((set,get) => {
  const persist = (recipes:Recipe[], selected:string): boolean => {
    if (blocked) { set({error:BLOCKED_MESSAGE}); return false; }
    if (recipes.length > LIBRARY_COUNT) { set({error:`The library holds at most ${LIBRARY_COUNT} recipes. Export and remove some before adding more.`}); return false; }
    const body = JSON.stringify({format:"philcoino.recipes",version:1,recipes,selected});
    if (new TextEncoder().encode(body).length > LIBRARY_BYTES) {
      set({error:"The library is too large to store. Export and remove some recipes before adding more."}); return false;
    }
    try {
      localStorage.setItem(KEY, body);
      set({recipes,selected,error:null}); return true;
    } catch { set({error:"Browser storage failed. Your editor is still open; export the recipe to keep it."}); return false; }
  };
  return { recipes:initial, selected, error, blocked,
    save: raw => { const r=parseRecipe(raw); return persist([...get().recipes.filter(x=>x.id!==r.id),r],get().selected); },
    remove: id => {persist(get().recipes.filter(r=>r.id!==id), get().selected===id?"":get().selected);},
    select: id => {persist(get().recipes,id);},
    importFile: text => {
      const incoming=parseRecipeFile(text), recipes=[...get().recipes]; let added=0;
      /* One hash per recipe, not one per comparison. recipeContent() is a full
       * parseRecipe plus a TextEncoder pass, and the nested some() ran it on
       * both sides of every pair — importing 256 into 256, both limits this
       * code allows, was ~130k parses on the main thread. */
      const seen=new Set(recipes.map(recipeContent)), ids=new Set(recipes.map(r=>r.id));
      for(const r of incoming) {
        const content=recipeContent(r);
        if(seen.has(content)) continue;
        const kept=ids.has(r.id)?{...r,id:recipeId()}:r;
        recipes.push(kept); seen.add(content); ids.add(kept.id); added++;
      }
      if(!persist(recipes,get().selected)) throw new Error(get().error ?? "Storage failed");
      return added;
    },
    discard: () => {
      try { localStorage.removeItem(KEY); } catch { /* unreachable storage has nothing to remove */ }
      blocked = false;
      set({recipes:[],selected:"",error:null,blocked:false});
    },
  };
});
export function downloadRecipes(value: Recipe | Recipe[]): void {
  const body = Array.isArray(value) ? {format:"philcoino.recipes",version:1,recipes:value.map(parseRecipe)} : parseRecipe(value);
  const url=URL.createObjectURL(new Blob([JSON.stringify(body,null,2)],{type:"application/json"}));
  const a=document.createElement("a"); a.href=url; a.download="philcoino-recipes.json"; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
}
