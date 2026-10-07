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
  return <section className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-raised">
    <label className="flex flex-col gap-1.5">
      <span className="label">Recipe</span>
      <span className="relative block">
        <select className="min-h-12 w-full appearance-none rounded-xl border border-line bg-surface-2 py-3 pl-4 pr-12 text-base font-medium text-text transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-50" value={r?.id??""} disabled={busy||tel?.shot.active} onChange={e=>{
      if(tel?.mode==="brew")void prepare(e.target.value);else select(e.target.value);
    }}><option value="">Machine settings</option>{recipes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-dim"><path d="m6 9 6 6 6-6" /></svg>
      </span>
    </label>
    {r&&<>
      <dl className="grid grid-cols-3 divide-x divide-line rounded-xl border border-line">
        <div className="px-3 py-2.5"><dt className="label text-[10px]">Temp</dt><dd className="mt-0.5 font-mono text-sm tabular-nums text-text">{r.brew_c} <span className="text-dim">°C</span></dd></div>
        <div className="px-3 py-2.5"><dt className="label text-[10px]">Yield</dt><dd className="mt-0.5 font-mono text-sm tabular-nums text-text">{r.target_g} <span className="text-dim">g</span></dd></div>
        <div className="px-3 py-2.5"><dt className="label text-[10px]">Steps</dt><dd className="mt-0.5 font-mono text-sm tabular-nums text-text">{r.steps.length}</dd></div>
      </dl>
      <button type="button" className="min-h-11 w-full rounded-xl border border-line-strong bg-card px-4 py-2.5 text-sm font-medium text-text transition-colors hover:border-dim disabled:cursor-not-allowed disabled:border-dashed disabled:text-faint" disabled={busy||tel?.mode!=="brew"||tel.shot.active} onClick={()=>void prepare(r.id)}>{busy?"Preparing…":`Prepare at ${r.brew_c} °C`}</button>
      {r.steps.some(s=>s.mode==="flow"||(s.mode==="pressure"&&s.limit>0))&&(cfg?.pump_min_pct??0)>0&&<p className="text-xs/[18px] text-dim">Pump minimum is {cfg?.pump_min_pct}%. Low modelled-flow targets can leave this pump off. Check calibration and pump settings before brewing.</p>}
      {tel?.pressure_bar===null&&<p className="text-xs/[18px] text-hot-ink">Recipe brewing requires the pressure sensor.</p>}
    </>}
    {(tel?.prepared_brew_c??0)>0&&<p className="text-xs text-dim">Machine prepared at <span className="font-mono">{tel?.prepared_brew_c} °C</span> <button className="ml-1 font-medium text-accent" disabled={busy||tel?.shot.active} onClick={()=>void prepare("")}>Clear</button></p>}
    {tel?.shot.recipe_id&&<p className="text-[13px]"><span className="label mr-1.5 text-[10px]">{tel.shot.active?"Running":"Last recipe"}</span>step {(tel.shot.step_index??0)+1} · {tel.shot.step_name} · {tel.shot.control}{tel.shot.control==="flow"?<span className="font-mono"> → {tel.flow_target_mls??0} ml/s</span>:""}</p>}
    {(error||storageError)&&<p role="alert" className="text-xs text-hot-ink">{error||storageError}</p>}
  </section>;
}
