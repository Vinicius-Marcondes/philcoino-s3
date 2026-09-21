import { recipeContent, type Recipe } from "shared";
export async function recipeHash(recipe: Recipe): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(recipeContent(recipe)));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,"0")).join("");
}
