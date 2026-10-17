import { useEffect, useState } from "react";
import { Body, Chip, ErrorBanner, Header, Hint, Screen } from "../components/Common";
import * as I from "../components/Icons";
import { RecipeChart } from "../components/RecipeChart";
import { parseRecipe, withContractVersion, type Recipe, type RecipeStep } from "../recipes";
import { describeExit } from "../recipePreview";
import { downloadRecipes, newRecipe, newStep, recipeId, useRecipes } from "../store/recipes";

const input = "mt-1.5 w-full rounded-[10px] border border-line bg-surface-2 px-3 py-2 text-sm text-text outline-none focus:border-accent";
const button = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[10px] border border-line-strong bg-card px-3 py-2 text-sm font-medium text-text hover:border-dim disabled:opacity-40";
const primary = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[10px] bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink hover:bg-accent-hover disabled:opacity-40";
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
  return <label className="block text-xs text-dim">{label}<input className={`${input} font-mono tabular-nums`} type="number" step="any" min={min} max={max} value={Number.isNaN(value)?"":value} onChange={e=>onChange(e.target.value===""?NaN:Number(e.target.value))}/></label>;
}
export function Recipes() {
  const library=useRecipes();
  /* The one Live is set to, marked in the list so "which of these will run?"
   * needs no trip back to Live. */
  const selected=useRecipes(s=>s.selected);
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
  /* The same, for the store's journal-backed actions, which are async in both
   * modes so this screen does not have to know which one it is in. */
  const run=(fn:()=>Promise<unknown>)=>{setMessage("");void fn().catch(e=>setMessage(e instanceof Error?e.message:"Recipe failed"));};
  const journalMode=library.source==="journal", ro=journalMode&&library.readOnly;
  const update=(patch:Partial<Recipe>)=>setDraft(r=>r?{...r,...patch}:r);
  const step=(i:number,patch:Partial<RecipeStep>)=>{if(draft)update({steps:draft.steps.map((s,n)=>n===i?{...s,...patch}:s)});};
  const move=(i:number,d:number)=>{
    if(!draft)return; const steps=[...draft.steps], j=i+d;
    if(j<0 || j>=steps.length)return;
    [steps[i],steps[j]]=[steps[j]!,steps[i]!];
    update({steps,extraction_step:draft.extraction_step===i?j:draft.extraction_step===j?i:draft.extraction_step});
  };
  return <Screen>
    <Header title="Recipes" />
    <ErrorBanner />
    <Body>
    <Hint>{journalMode
      ? <>Saved in the journal{library.syncing?" — syncing…":""}. This browser keeps the last synced copy so a shot can be pulled offline.</>
      : <>Saved in this browser only. Clearing site data removes them — export to keep a backup, or link the journal under Settings → Journal.</>}</Hint>
    {journalMode&&!ro&&library.unsynced>0&&<div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card px-3.5 py-2.5">
      <p className="min-w-0 flex-1 text-sm text-text">{library.unsynced} recipe{library.unsynced>1?"s":""} saved in this browser {library.unsynced>1?"are":"is"} not in the journal.</p>
      <button className={button} onClick={()=>run(async()=>setMessage(`Uploaded ${await library.uploadBrowserRecipes()} recipes to the journal`))}><I.Upload size={14}/>Upload to journal</button>
      <button className={button} onClick={()=>{if(confirm(`Discard ${library.unsynced} recipe${library.unsynced>1?"s":""} stored only in this browser? This cannot be undone.`))library.discardBrowserRecipes();}}>Discard</button>
    </div>}
    {(message || library.error)&&<p role="alert" className="rounded-xl bg-hot/10 px-3.5 py-2.5 text-sm text-hot-ink">{message || library.error}</p>}
    {library.blocked&&<button className={button} onClick={()=>{if(confirm("Discard the unreadable recipe data stored in this browser? This cannot be undone."))library.discard();}}>Discard stored recipes</button>}
    <div className="flex flex-wrap gap-2">
      <button className={primary} disabled={ro} onClick={()=>setDraft(newRecipe())}><I.Plus size={14}/>New recipe</button>
      <button className={button} onClick={()=>act(()=>downloadRecipes(library.recipes))}><I.Download size={14}/>Export library</button>
      <label className={`${button} cursor-pointer ${ro?"pointer-events-none opacity-40":""}`}><I.Upload size={14}/>Import<input className="hidden" type="file" accept=".json,application/json" multiple disabled={ro} onChange={e=>{
        const files=Array.from(e.target.files??[]);e.target.value="";
        void (async()=>{try{let added=0;for(const file of files){if(file.size>1048576)throw new Error("File exceeds 1 MB");added+=await library.importFile(await file.text());}setMessage(`Imported ${added} recipes`);}catch(err){setMessage(err instanceof Error?err.message:String(err));}})();
      }}/></label>
    </div>
    {library.recipes.length===0&&!draft&&<p className="rounded-2xl border border-dashed border-line-strong px-4 py-8 text-center text-sm text-dim">No recipes yet. Start one, or import a file exported from here or from the journal.</p>}
    {library.recipes.map(r=><section key={r.id} className={`flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-raised ${r.id===selected?"border-accent":"border-line"}`}>
      <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><div className="truncate text-base font-semibold">{r.name}</div><p className="mt-0.5 font-mono text-xs text-dim">{r.brew_c} °C · {r.target_g} g · {r.steps.length} steps</p></div>{r.id===selected&&<Chip>on Live</Chip>}</div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <button className={button} disabled={ro} onClick={()=>setDraft(structuredClone(r))}>Edit</button>
        <button className={button} disabled={ro} onClick={()=>setDraft({...structuredClone(r),id:recipeId(),name:r.name.slice(0,40)+" copy"})}>Duplicate</button>
        <button className={button} onClick={()=>act(()=>downloadRecipes(r))}>Export</button>
        <button className={button} disabled={ro} onClick={()=>{if(confirm(`Delete “${r.name}” from ${journalMode?"the journal":"this browser"}?`))run(()=>library.remove(r.id));}}>Delete</button>
      </div>
    </section>)}
    {draft&&<form className="flex flex-col gap-4 rounded-2xl border border-line bg-card p-4 shadow-raised" onSubmit={e=>{e.preventDefault();run(async()=>{if(await library.save(parseRecipe(withContractVersion(draft))))setDraft(null);});}}>
      <h2 className="label">Recipe editor</h2>
      {shown&&<RecipeChart recipe={shown}/>}
      {invalid&&<p className="text-xs text-hot-ink">Graph paused: {invalid}</p>}
      <label className="block text-sm">Name<input className={input} value={draft.name} onChange={e=>update({name:e.target.value})}/></label>
      <label className="block text-sm">Notes<textarea className={input} value={draft.notes} onChange={e=>update({notes:e.target.value})}/></label>
      <div className="grid grid-cols-2 gap-3"><NumberField label="Brew temperature (°C)" min={20} max={100} value={draft.brew_c} onChange={brew_c=>update({brew_c})}/><NumberField label="Target yield (g)" min={0.1} max={200} value={draft.target_g} onChange={target_g=>update({target_g})}/></div>
      <p className="text-xs text-dim">The shot stops at target yield or completion of the final step. The machine always enforces a 60 s safety ceiling.</p>
      <label className="block text-sm">First extraction step<select className={input} value={draft.extraction_step} onChange={e=>update({extraction_step:Number(e.target.value)})}>{draft.steps.map((s,i)=><option key={i} value={i}>{i+1}. {s.name}</option>)}</select></label>
      {draft.steps.map((s,i)=><fieldset key={i} className="space-y-3 rounded-xl border border-line bg-surface-2 p-3">
        <legend className={`px-1 font-mono text-xs ${i===draft.extraction_step?"text-accent":"text-dim"}`}>STEP {String(i+1).padStart(2,"0")}{i===draft.extraction_step?" · EXTRACTION":""}</legend>
        <div className="flex gap-2"><button type="button" className={button} disabled={i===0} onClick={()=>move(i,-1)}>↑</button><button type="button" className={button} disabled={i===draft.steps.length-1} onClick={()=>move(i,1)}>↓</button><button type="button" className={button} disabled={draft.steps.length===1} onClick={()=>update({steps:draft.steps.filter((_,n)=>n!==i),extraction_step:Math.max(0,draft.extraction_step-(i<=draft.extraction_step?1:0))})}>Remove</button></div>
        <label className="block text-xs">Step name<input className={input} value={s.name} onChange={e=>step(i,{name:e.target.value})}/></label>
        <label className="block text-xs">Control<select className={input} value={s.mode} onChange={e=>{const mode=e.target.value as RecipeStep["mode"];step(i,{mode,...(mode==="soak"?{target:0,limit:0,ramp_s:0,start:null}:{})});}}><option value="pressure">Pressure (bar)</option><option value="flow">Modelled pump flow (ml/s)</option><option value="soak">Soak — pump off</option></select></label>
        {s.mode!=="soak"&&<><div className="grid grid-cols-2 gap-3"><NumberField label={s.mode==="flow"?"Target (ml/s)":"Target (bar)"} max={s.mode==="flow"?15:10} value={s.target} onChange={target=>step(i,{target})}/><NumberField label={s.mode==="flow"?"Pressure limit (bar; 0 = none)":"Flow limit (ml/s; 0 = none)"} max={s.mode==="flow"?10:15} value={s.limit} onChange={limit=>step(i,{limit})}/></div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={s.start===null} onChange={e=>step(i,{start:e.target.checked?null:0})}/>Start ramp from measured value</label>
        {s.start!==null&&<NumberField label="Ramp start" max={s.mode==="flow"?15:10} value={s.start} onChange={start=>step(i,{start})}/>}
        <NumberField label="Ramp duration (s; 0 = instant)" max={60} value={s.ramp_s} onChange={ramp_s=>step(i,{ramp_s})}/>
        <label className="block text-xs">Curve<select className={input} value={s.curve} onChange={e=>step(i,{curve:Number(e.target.value)})}>{["Ease in/out","Ease in","Ease out","Linear","Instant"].map((v,n)=><option key={n} value={n}>{v}</option>)}</select></label></>}
        <details><summary className="cursor-pointer text-sm">Next step when: <span className="font-mono text-dim">{describeExit(s.until,i===draft.steps.length-1,draft.target_g)}</span></summary>
          <p className="my-2 text-xs text-dim">The first condition reached wins. Zero switches a condition off.{i===draft.steps.length-1?" The last step may have none: it then holds until target yield.":""}</p>
          {conditionGroups.map(g=><div key={g.title} className="mt-3"><h3 className="label text-[10px]">{g.title}</h3>{g.note&&<p className="text-xs text-dim">{g.note}</p>}
            <div className="mt-1 grid grid-cols-2 gap-3">{g.fields.map(([k,label,max])=><NumberField key={k} label={label} max={max} value={s.until[k]??0} onChange={v=>step(i,{until:{...s.until,[k]:v}})}/>)}</div></div>)}
        </details>
      </fieldset>)}
      <button type="button" className={`${button} border-dashed`} disabled={draft.steps.length>=16} onClick={()=>update({steps:[...draft.steps,newStep()]})}><I.Plus size={14}/>Add step</button>
      <div className="flex flex-wrap gap-2"><button type="submit" className={primary} disabled={ro}>Save recipe</button><button type="button" className={button} onClick={()=>act(()=>downloadRecipes(withContractVersion(draft)))}>Export draft</button><button type="button" className={button} onClick={()=>setDraft(null)}>Close editor</button></div>
    </form>}
    </Body>
  </Screen>;
}
