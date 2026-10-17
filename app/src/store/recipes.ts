import { create } from "zustand";
import { api } from "../api/client";
import { journal, JournalFailure, linked } from "../api/journal";
import type { JournalLink } from "../api/types";
import { parseRecipe, parseRecipeFile, recipeContent, type Recipe, type RecipeStep } from "../recipes";
/* TWO libraries, and the split is the point.
 *
 * KEY is the browser-owned library this store always had. CACHE_KEY is the last
 * copy synced from the journal, once the machine is linked to one. They are
 * kept apart so that linking can never overwrite browser recipes nobody has
 * uploaded yet, and unlinking hands back whatever the journal never took. In
 * journal mode the journal is the source of truth; the cache exists only so a
 * shot can still be pulled when it cannot be reached, and is read-only then. */
const KEY = "philcoino.recipes";
const CACHE_KEY = "philcoino.recipes.journal";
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
/* The journal cache. Its own format tag: it is not a library file anyone
 * should import, and `rows` maps each recipe id to the journal row that holds
 * it, which PUT and DELETE need. */
interface Cache { recipes: Recipe[]; selected: string; rows: Record<string,string>; }
const readCache = (): Cache => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {recipes:[],selected:"",rows:{}};
    const v = JSON.parse(raw) as {format?:unknown; recipes?:unknown; selected?:unknown; rows?:unknown};
    if (v.format !== "philcoino.journal-cache" || !Array.isArray(v.recipes)) return {recipes:[],selected:"",rows:{}};
    const recipes: Recipe[] = [];
    for (const r of v.recipes) { try { recipes.push(parseRecipe(r)); } catch { /* a bad row costs that row */ } }
    return {recipes, selected: typeof v.selected === "string" ? v.selected : "",
      rows: v.rows && typeof v.rows === "object" ? v.rows as Record<string,string> : {}};
  } catch { return {recipes:[],selected:"",rows:{}}; }
};
const writeCache = (c: Cache) => {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({format:"philcoino.journal-cache",version:1,...c})); }
  catch { /* a cache that cannot be written only costs the offline copy */ }
};
let rows: Record<string,string> = {};
/* The browser library, held aside while journal mode shows the journal's. */
let browser = { recipes: initial, selected };
const reason = (e: unknown) => e instanceof Error ? e.message : "Journal request failed";
const OFFLINE = "The journal cannot be reached, so this is the last synced copy and it is read-only. Brewing from it still works.";

interface Library {
  recipes: Recipe[]; selected: string; error: string | null; blocked: boolean;
  /** "journal" once the machine reports a link; "browser" otherwise. */
  source: "browser" | "journal";
  link: JournalLink | null;
  /** Journal mode with no fresh sync: the cache is showing. */
  readOnly: boolean;
  syncing: boolean;
  /** Browser recipes whose content the journal does not hold yet. */
  unsynced: number;
  save: (recipe: Recipe) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  select: (id: string) => void;
  importFile: (text: string) => Promise<number>;
  discard: () => void;
  /** Ask the machine for its journal link and switch source to match. */
  loadLink: (host: string) => Promise<void>;
  setLink: (host: string, link: JournalLink) => Promise<void>;
  sync: () => Promise<void>;
  uploadBrowserRecipes: () => Promise<number>;
  /** Journal mode: drop the browser recipes the journal lacks instead of uploading them. */
  discardBrowserRecipes: () => void;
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
      browser = {recipes, selected};
      set({recipes,selected,error:null}); return true;
    } catch { set({error:"Browser storage failed. Your editor is still open; export the recipe to keep it."}); return false; }
  };
  const importBrowser = (text: string): number => {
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
  };
  /* Every journal write is followed by a fresh list rather than patched in
   * locally: the journal dedups by content and may answer "duplicate", and the
   * row ids only exist over there. */
  const writable = () => {
    const {link, readOnly} = get();
    if (!linked(link)) throw new Error("No journal linked");
    if (readOnly) throw new Error(OFFLINE);
    return link;
  };
  /* A browser recipe the journal holds is HANDED OVER: it leaves the browser
   * library on the sync that first sees it there. Counting it and keeping it
   * was the bug — the panel lists the journal's copy, so deleting that copy
   * deleted the only one anyone could see, and the hidden browser original
   * then came back as "not in the journal", a recipe the operator had just
   * deleted. Only content the journal holds is dropped, so nothing that was
   * never uploaded can be lost, and a blocked library is never written. */
  const handOver = (journalRecipes: Recipe[]): number => {
    const held = new Set(journalRecipes.map(recipeContent));
    const kept = browser.recipes.filter(r => !held.has(recipeContent(r)));
    if (!blocked && kept.length !== browser.recipes.length) {
      const sel = kept.some(r => r.id === browser.selected) ? browser.selected : "";
      try {
        if (kept.length) localStorage.setItem(KEY, JSON.stringify({format:"philcoino.recipes",version:1,recipes:kept,selected:sel}));
        else localStorage.removeItem(KEY);
        browser = {recipes:kept, selected:sel};
      } catch { /* storage refused: they stay, and stay counted, until it works */ }
    }
    return browser.recipes.length;
  };
  return { recipes:initial, selected, error, blocked,
    source:"browser", link:null, readOnly:false, syncing:false, unsynced:0,
    save: async raw => {
      const r=parseRecipe(raw);
      if (get().source === "browser") return persist([...get().recipes.filter(x=>x.id!==r.id),r],get().selected);
      try {
        const link = writable(), row = rows[r.id];
        if (row) await journal.putRecipe(link, row, r); else await journal.uploadRecipes(link, r);
        await get().sync(); return true;
      } catch (e) { set({error:reason(e)}); return false; }
    },
    remove: async id => {
      if (get().source === "browser") { persist(get().recipes.filter(r=>r.id!==id), get().selected===id?"":get().selected); return; }
      try {
        const link = writable(), row = rows[id];
        if (row) await journal.deleteRecipe(link, row);
        if (get().selected === id) get().select("");
        await get().sync();
      } catch (e) { set({error:reason(e)}); }
    },
    select: id => {
      if (get().source === "browser") { persist(get().recipes,id); return; }
      set({selected:id}); writeCache({recipes:get().recipes, selected:id, rows});
    },
    importFile: async text => {
      if (get().source === "browser") return importBrowser(text);
      const r = await journal.uploadRecipes(writable(), text);
      await get().sync();
      return r.imported;
    },
    loadLink: async host => {
      let link: JournalLink;
      /* Firmware older than /api/journal answers 404: that is "not linked",
       * not an error worth a banner. Unreachable keeps whatever we had. */
      try { link = await api.journalLink(host); }
      catch (e) { if ((e as {status?:number}).status === 404) link = {url:"",token:""}; else return; }
      const was = get().link;
      /* Unchanged: only worth a trip if the last one failed, which is how a
       * reconnect after the internet comes back turns the cache writable. */
      if (was && was.url === link.url && was.token === link.token) { if (get().readOnly) await get().sync(); return; }
      if (!linked(link)) {
        set({link, source:"browser", readOnly:false, recipes:browser.recipes, selected:browser.selected, unsynced:0});
        return;
      }
      /* The cache first, so there is a library to brew from before the
       * journal answers, or if it never does. */
      const cache = readCache(); rows = cache.rows;
      set({link, source:"journal", readOnly:true, recipes:cache.recipes, selected:cache.selected, error:null});
      await get().sync();
    },
    setLink: async (host, next) => {
      const stored = await api.setJournalLink(host, next);
      set({link:null});           /* force loadLink to treat it as new */
      await get().loadLink(host);
      if (get().link?.url !== stored.url) set({link:stored});
    },
    sync: async () => {
      const link = get().link;
      if (!linked(link)) return;
      set({syncing:true});
      try {
        const {recipes: entries} = await journal.listRecipes(link);
        /* Keyed by the recipe's own id, which selection and the editor use. The
         * journal dedups by CONTENT, so two rows can carry one id — imported
         * from two browsers, say. The second gets its row id instead, so both
         * stay selectable and each PUT finds its own row. */
        const next: Recipe[] = []; const map: Record<string,string> = {};
        for (const e of entries) {
          let r: Recipe;
          try { r = parseRecipe(e.recipe); } catch { continue; }
          if (map[r.id]) r = {...r, id: e.id.replace(/-/g,"")};
          map[r.id] = e.id; next.push(r);
        }
        rows = map;
        const sel = next.some(r=>r.id===get().selected) ? get().selected : "";
        writeCache({recipes:next, selected:sel, rows});
        set({recipes:next, selected:sel, readOnly:false, error:null, unsynced:handOver(next)});
      } catch (e) {
        set({readOnly:true, error: e instanceof JournalFailure && e.status === 401 ? reason(e) : OFFLINE});
      } finally { set({syncing:false}); }
    },
    uploadBrowserRecipes: async () => {
      const r = await journal.uploadRecipes(writable(), {format:"philcoino.recipes",version:1,recipes:browser.recipes.map(parseRecipe)});
      await get().sync();
      return r.imported;
    },
    discardBrowserRecipes: () => {
      try { localStorage.removeItem(KEY); } catch { return; }
      browser = {recipes:[], selected:""};
      set({unsynced:0});
    },
    discard: () => {
      try { localStorage.removeItem(KEY); } catch { /* unreachable storage has nothing to remove */ }
      blocked = false;
      browser = {recipes:[], selected:""};
      if (get().source === "browser") set({recipes:[],selected:"",error:null,blocked:false});
      else set({blocked:false});
    },
  };
});
export function downloadRecipes(value: Recipe | Recipe[]): void {
  const body = Array.isArray(value) ? {format:"philcoino.recipes",version:1,recipes:value.map(parseRecipe)} : parseRecipe(value);
  const url=URL.createObjectURL(new Blob([JSON.stringify(body,null,2)],{type:"application/json"}));
  const a=document.createElement("a"); a.href=url; a.download="philcoino-recipes.json"; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
}
