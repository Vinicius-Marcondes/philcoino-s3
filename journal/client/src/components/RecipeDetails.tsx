import type { Recipe } from "shared";
export function downloadRecipe(recipe:Recipe) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(recipe,null,2)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download="philcoino-recipe.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
}
export function RecipeDetails({recipe}:{recipe:Recipe}) {
  return <div className="space-y-2 text-sm">
    <p className="font-medium">{recipe.name} · {recipe.brew_c} °C · {recipe.target_g} g</p>
    {recipe.notes&&<p className="text-dim whitespace-pre-wrap">{recipe.notes}</p>}
    <ol className="list-decimal pl-5 space-y-2">{recipe.steps.map((s,i)=><li key={i}>
      <span className="font-medium">{s.name}</span> · {s.mode==="soak"?"pump off":`${s.mode} ${s.start===null?"measured":s.start} → ${s.target} ${s.mode==="flow"?"ml/s":"bar"}`}
      {s.ramp_s>0&&` over ${s.ramp_s} s (${["ease in/out","ease in","ease out","linear","instant"][s.curve]})`}
      {s.limit>0&&` · limit ${s.limit} ${s.mode==="flow"?"bar":"ml/s"}`}
      {i===recipe.extraction_step&&<span className="text-accent"> · extraction begins</span>}
      <div className="text-xs text-dim">{Object.entries(s.until).filter(([,v])=>v>0).map(([k,v])=>`${k}: ${v}`).join(" or ")||"Until target yield"}</div>
    </li>)}</ol>
    <button className="text-accent" onClick={()=>downloadRecipe(recipe)}>Export recipe</button>
  </div>;
}
