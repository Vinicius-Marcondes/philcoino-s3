import { linkProps } from "../router.js";
import { useEffect, useState } from "react";
import type { RecipeEntry } from "shared";
import { api } from "../api/client.js";
import { RecipeDetails } from "../components/RecipeDetails.js";
import { Button, ErrorNote } from "../components/Common.js";
export function Recipes() {
  const [entries,setEntries]=useState<RecipeEntry[]>([]),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
  const refresh=()=>api.recipes.list().then(r=>setEntries(r.recipes));
  useEffect(()=>{void refresh().catch(e=>setError(String(e)));},[]);
  return <div className="space-y-4">
    <h1 className="text-lg font-semibold">Recipes</h1>
    <p className="text-sm text-dim">Import recipes exported from the machine browser. Files move between the two libraries; the journal never connects to the machine.</p>
    {error&&<ErrorNote>{error}</ErrorNote>}{message&&<p role="status" className="text-sm">{message}</p>}
    <label className="inline-block cursor-pointer rounded-lg border border-line px-3 py-2 text-sm">Import recipe files<input className="hidden" type="file" accept=".json,application/json" multiple disabled={busy} onChange={e=>{
      const files=Array.from(e.target.files??[]);e.target.value="";setBusy(true);setError("");
      void (async()=>{try{let count=0,duplicates=0;for(const f of files){if(f.size>1048576)throw new Error("File exceeds 1 MB");const r=await api.recipes.upload(await f.text());count+=r.imported;duplicates+=r.duplicates;}await refresh();setMessage(`Imported ${count}; skipped ${duplicates} duplicates`);}catch(err){setError(String(err));}finally{setBusy(false);}})();
    }}/></label>
    {!entries.length&&!busy&&<p className="text-sm text-dim">No recipes stored yet.</p>}
    {entries.map(entry=><section key={entry.id} className="rounded-xl border border-line bg-card p-4 space-y-3">
      <RecipeDetails recipe={entry.recipe}/><a {...linkProps(`/shots?recipe=${entry.content_hash}`)} className="block text-xs text-accent">{entry.shot_count} recorded shots use this recipe</a>
      <Button disabled={busy} onClick={()=>{if(!confirm(`Delete “${entry.recipe.name}” from the library? Recorded shots retain their recipe.`))return;setBusy(true);void api.recipes.remove(entry.id).then(refresh).catch(e=>setError(String(e))).finally(()=>setBusy(false));}}>Delete</Button>
    </section>)}
  </div>;
}
