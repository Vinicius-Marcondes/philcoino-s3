import { useEffect, useState } from "react";
import { RecipeChart } from "../components/RecipeChart";
import { parseRecipe, withContractVersion, type Recipe, type RecipeStep } from "../recipes";
import { describeExit } from "../recipePreview";
import { downloadRecipes, newRecipe, newStep, recipeId, useRecipes } from "../store/recipes";

const input = "w-full rounded-lg border border-line bg-card px-3 py-2 text-sm";
const button = "rounded-lg border border-line px-3 py-2 text-sm disabled:opacity-40";
/* Grouped by what is being measured, because "flow" meant two different things
 * in one flat grid: the scale sees what reaches the cup, while pump flow and
 * pumped volume are modelled from pump strokes and say nothing about the puck. */
type Condition = keyof RecipeStep["until"];
const conditionGroups: {title:string; note?:string; fields:[Condition,string,number][]}[] = [
  {title:"Scale — weight in the cup",note:"Disturbance-filtered, so bumping the cup does not count.",fields:[
    ["weight_g","Total since the shot started (g)",200],["step_weight_g","During this step (g)",200]]},
  {title:"Time",fields:[["time_s","Time in this step (s)",60]]},
  {title:"Pressure",fields:[["pressure_above","Above (bar)",10],["pressure_below","Below (bar)",10]]},
  {title:"Pump — modelled, not cup flow",note:"Estimated from pump strokes. Below the shower spring’s opening pressure it is not what reaches the puck.",fields:[
    ["flow_above","Flow above (ml/s)",15],["flow_below","Flow below (ml/s)",15],["volume_ml","Pumped in this step (ml)",1000]]},
];
function NumberField({label,value,onChange,min=0,max=1000}:{label:string;value:number;onChange:(n:number)=>void;min?:number;max?:number}) {
  return <label className="block text-xs text-dim">{label}<input className={input} type="number" step="any" min={min} max={max} value={Number.isNaN(value)?"":value} onChange={e=>onChange(e.target.value===""?NaN:Number(e.target.value))}/></label>;
}
export function Recipes() {
  const library=useRecipes();
  const [draft,setDraft]=useState<Recipe|null>(null), [message,setMessage]=useState("");
  /* The graph follows the draft once an edit settles, and only while the draft
   * is a valid recipe: a half-typed field is NaN, and a chart of NaN is noise.
   * The last good graph stays up with the reason beside it instead. */
  const [shown,setShown]=useState<Recipe|null>(null), [invalid,setInvalid]=useState("");
  useEffect(()=>{
    if(!draft){setShown(null);setInvalid("");return;}
    const id=setTimeout(()=>{try{setShown(parseRecipe(withContractVersion(draft)));setInvalid("");}catch(e){setInvalid(e instanceof Error?e.message:"Invalid recipe");}},150);
    return ()=>clearTimeout(id);
  },[draft]);
  const act=(fn:()=>void)=>{try{fn();setMessage("");}catch(e){setMessage(e instanceof Error?e.message:"Recipe failed");}};
  const update=(patch:Partial<Recipe>)=>setDraft(r=>r?{...r,...patch}:r);
  const step=(i:number,patch:Partial<RecipeStep>)=>{if(draft)update({steps:draft.steps.map((s,n)=>n===i?{...s,...patch}:s)});};
  const move=(i:number,d:number)=>{
    if(!draft)return; const steps=[...draft.steps], j=i+d;
    if(j<0 || j>=steps.length)return;
    [steps[i],steps[j]]=[steps[j]!,steps[i]!];
    update({steps,extraction_step:draft.extraction_step===i?j:draft.extraction_step===j?i:draft.extraction_step});
  };
  return <main className="min-h-0 flex-1 overflow-y-auto p-4 space-y-4">
    <h1 className="text-xl font-semibold">Recipes</h1>
    <p className="text-sm text-dim">Saved in this browser. Clearing site data removes recipes. Export files to keep a backup or store them in your journal.</p>
    {(message || library.error)&&<p role="alert" className="text-sm text-hot">{message || library.error}</p>}
    {library.blocked&&<button className={button} onClick={()=>{if(confirm("Discard the unreadable recipe data stored in this browser? This cannot be undone."))library.discard();}}>Discard stored recipes</button>}
    <div className="flex flex-wrap gap-2">
      <button className={button} onClick={()=>setDraft(newRecipe())}>New recipe</button>
      <button className={button} onClick={()=>act(()=>downloadRecipes(library.recipes))}>Export library</button>
      <label className={button}>Import<input className="hidden" type="file" accept=".json,application/json" multiple onChange={e=>{
        const files=Array.from(e.target.files??[]);e.target.value="";
        void (async()=>{try{let added=0;for(const file of files){if(file.size>1048576)throw new Error("File exceeds 1 MB");added+=library.importFile(await file.text());}setMessage(`Imported ${added} recipes`);}catch(err){setMessage(String(err));}})();
      }}/></label>
    </div>
    {library.recipes.map(r=><section key={r.id} className="rounded-xl border border-line bg-card p-3 space-y-2">
      <div className="font-medium">{r.name}</div><p className="text-xs text-dim">{r.steps.length} steps · {r.brew_c} °C · {r.target_g} g</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} onClick={()=>setDraft(structuredClone(r))}>Edit</button>
        <button className={button} onClick={()=>setDraft({...structuredClone(r),id:recipeId(),name:r.name.slice(0,40)+" copy"})}>Duplicate</button>
        <button className={button} onClick={()=>act(()=>downloadRecipes(r))}>Export</button>
        <button className={button} onClick={()=>{if(confirm(`Delete “${r.name}” from this browser?`))library.remove(r.id);}}>Delete</button>
      </div>
    </section>)}
    {draft&&<form className="space-y-4 border-t border-line pt-4" onSubmit={e=>{e.preventDefault();act(()=>{if(library.save(parseRecipe(withContractVersion(draft))))setDraft(null);});}}>
      <h2 className="font-semibold">Recipe editor</h2>
      {shown&&<RecipeChart recipe={shown}/>}
      {invalid&&<p className="text-xs text-hot">Graph paused: {invalid}</p>}
      <label className="block text-sm">Name<input className={input} value={draft.name} onChange={e=>update({name:e.target.value})}/></label>
      <label className="block text-sm">Notes<textarea className={input} value={draft.notes} onChange={e=>update({notes:e.target.value})}/></label>
      <div className="grid grid-cols-2 gap-3"><NumberField label="Brew temperature (°C)" min={20} max={100} value={draft.brew_c} onChange={brew_c=>update({brew_c})}/><NumberField label="Target yield (g)" min={0.1} max={200} value={draft.target_g} onChange={target_g=>update({target_g})}/></div>
      <p className="text-xs text-dim">The shot stops at target yield or completion of the final step. The machine always enforces a 60 s safety ceiling.</p>
      <label className="block text-sm">First extraction step<select className={input} value={draft.extraction_step} onChange={e=>update({extraction_step:Number(e.target.value)})}>{draft.steps.map((s,i)=><option key={i} value={i}>{i+1}. {s.name}</option>)}</select></label>
      {draft.steps.map((s,i)=><fieldset key={i} className="rounded-xl border border-line p-3 space-y-3">
        <legend className="px-1 font-medium">Step {i+1}</legend>
        <div className="flex gap-2"><button type="button" className={button} disabled={i===0} onClick={()=>move(i,-1)}>↑</button><button type="button" className={button} disabled={i===draft.steps.length-1} onClick={()=>move(i,1)}>↓</button><button type="button" className={button} disabled={draft.steps.length===1} onClick={()=>update({steps:draft.steps.filter((_,n)=>n!==i),extraction_step:Math.max(0,draft.extraction_step-(i<=draft.extraction_step?1:0))})}>Remove</button></div>
        <label className="block text-xs">Step name<input className={input} value={s.name} onChange={e=>step(i,{name:e.target.value})}/></label>
        <label className="block text-xs">Control<select className={input} value={s.mode} onChange={e=>{const mode=e.target.value as RecipeStep["mode"];step(i,{mode,...(mode==="soak"?{target:0,limit:0,ramp_s:0,start:null}:{})});}}><option value="pressure">Pressure (bar)</option><option value="flow">Modelled pump flow (ml/s)</option><option value="soak">Soak — pump off</option></select></label>
        {s.mode!=="soak"&&<><div className="grid grid-cols-2 gap-3"><NumberField label={s.mode==="flow"?"Target (ml/s)":"Target (bar)"} max={s.mode==="flow"?15:10} value={s.target} onChange={target=>step(i,{target})}/><NumberField label={s.mode==="flow"?"Pressure limit (bar; 0 = none)":"Flow limit (ml/s; 0 = none)"} max={s.mode==="flow"?10:15} value={s.limit} onChange={limit=>step(i,{limit})}/></div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={s.start===null} onChange={e=>step(i,{start:e.target.checked?null:0})}/>Start ramp from measured value</label>
        {s.start!==null&&<NumberField label="Ramp start" max={s.mode==="flow"?15:10} value={s.start} onChange={start=>step(i,{start})}/>}
        <NumberField label="Ramp duration (s; 0 = instant)" max={60} value={s.ramp_s} onChange={ramp_s=>step(i,{ramp_s})}/>
        <label className="block text-xs">Curve<select className={input} value={s.curve} onChange={e=>step(i,{curve:Number(e.target.value)})}>{["Ease in/out","Ease in","Ease out","Linear","Instant"].map((v,n)=><option key={n} value={n}>{v}</option>)}</select></label></>}
        <details><summary className="cursor-pointer text-sm">Next step when: <span className="text-dim">{describeExit(s.until,i===draft.steps.length-1,draft.target_g)}</span></summary>
          <p className="my-2 text-xs text-dim">The first condition reached wins. Zero switches a condition off.{i===draft.steps.length-1?" The last step may have none: it then holds until target yield.":""}</p>
          {conditionGroups.map(g=><div key={g.title} className="mt-3"><h3 className="text-xs font-semibold">{g.title}</h3>{g.note&&<p className="text-xs text-dim">{g.note}</p>}
            <div className="mt-1 grid grid-cols-2 gap-3">{g.fields.map(([k,label,max])=><NumberField key={k} label={label} max={max} value={s.until[k]??0} onChange={v=>step(i,{until:{...s.until,[k]:v}})}/>)}</div></div>)}
        </details>
      </fieldset>)}
      <button type="button" className={button} disabled={draft.steps.length>=16} onClick={()=>update({steps:[...draft.steps,newStep()]})}>Add step</button>
      <div className="flex flex-wrap gap-2"><button type="submit" className={button}>Save recipe</button><button type="button" className={button} onClick={()=>act(()=>downloadRecipes(withContractVersion(draft)))}>Export draft</button><button type="button" className={button} onClick={()=>setDraft(null)}>Close editor</button></div>
    </form>}
  </main>;
}
