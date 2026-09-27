import { useState } from "react";
import { api } from "../api/client";
import { useMachine } from "../store/machine";
import { useRecipes } from "../store/recipes";
export function RecipeSelector() {
  const recipes=useRecipes(s=>s.recipes), selected=useRecipes(s=>s.selected), select=useRecipes(s=>s.select);
  const host=useMachine(s=>s.host), tel=useMachine(s=>s.telemetry), cfg=useMachine(s=>s.config);
  const storageError=useRecipes(s=>s.error);
  const [error,setError]=useState(""), [busy,setBusy]=useState(false);
  const r=recipes.find(x=>x.id===selected);
  const prepare=async(id:string)=>{
    setBusy(true);setError("");
    try {const next=recipes.find(x=>x.id===id);await api.prepareRecipe(host,next?.brew_c??0);select(id);}
    catch(e){setError(e instanceof Error?e.message:"Preparation failed");}
    finally{setBusy(false);}
  };
  return <section className="rounded-2xl border border-line bg-card p-4 space-y-4">
    <label className="block">
      <span className="mb-2 block text-xs font-semibold uppercase tracking-widest text-dim">Recipe</span>
      <span className="relative block">
        <select className="min-h-12 w-full appearance-none rounded-xl border border-line bg-bg py-3 pl-4 pr-12 text-base font-medium text-text transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50" value={r?.id??""} disabled={busy||tel?.shot.active} onChange={e=>{
      if(tel?.mode==="brew")void prepare(e.target.value);else select(e.target.value);
    }}><option value="">Machine settings</option>{recipes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute right-4 top-1/2 size-5 -translate-y-1/2 text-dim"><path d="m7 10 5 5 5-5" /></svg>
      </span>
    </label>
    {r&&<>
      <dl className="grid grid-cols-3 divide-x divide-line rounded-xl border border-line bg-bg/50 py-3">
        <div className="px-3"><dt className="text-xs text-dim">Temperature</dt><dd className="mt-1 text-sm font-medium tabular-nums text-text">{r.brew_c} <span className="font-normal text-dim">°C</span></dd></div>
        <div className="px-3"><dt className="text-xs text-dim">Yield</dt><dd className="mt-1 text-sm font-medium tabular-nums text-text">{r.target_g} <span className="font-normal text-dim">g</span></dd></div>
        <div className="px-3"><dt className="text-xs text-dim">Steps</dt><dd className="mt-1 text-sm font-medium tabular-nums text-text">{r.steps.length}</dd></div>
      </dl>
      <button type="button" className="min-h-11 w-full rounded-xl border border-accent/25 bg-accent/10 px-4 py-2.5 text-sm font-semibold text-accent transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-line disabled:bg-bg disabled:text-dim" disabled={busy||tel?.mode!=="brew"||tel.shot.active} onClick={()=>void prepare(r.id)}>{busy?"Preparing…":`Prepare at ${r.brew_c} °C`}</button>
      {r.steps.some(s=>s.mode==="flow"||(s.mode==="pressure"&&s.limit>0))&&(cfg?.pump_min_pct??0)>0&&<p className="text-xs text-dim">Pump minimum is {cfg?.pump_min_pct}%. Low modelled-flow targets can leave this pump off. Check calibration and pump settings before brewing.</p>}
      {tel?.pressure_bar===null&&<p className="text-xs text-hot">Recipe brewing requires the pressure sensor.</p>}
    </>}
    {(tel?.prepared_brew_c??0)>0&&<p className="text-xs text-dim">Machine prepared at {tel?.prepared_brew_c} °C <button className="text-accent" disabled={busy||tel?.shot.active} onClick={()=>void prepare("")}>Clear</button></p>}
    {tel?.shot.recipe_id&&<p className="text-sm">{tel.shot.active?"Running":"Last recipe"}: step {(tel.shot.step_index??0)+1} · {tel.shot.step_name} · {tel.shot.control}{tel.shot.control==="flow"?` → ${tel.flow_target_mls??0} ml/s`:""}</p>}
    {(error||storageError)&&<p role="alert" className="text-xs text-hot">{error||storageError}</p>}
  </section>;
}
