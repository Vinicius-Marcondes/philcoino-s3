import { Hono } from "hono";
import { and, eq, ne, sql } from "drizzle-orm";
import { parseRecipe, parseRecipeFile } from "shared";
import { db } from "../db.js";
import { recipes, shots } from "../schema.js";
import { recipeHash } from "../recipeHash.js";
export const recipeRoutes = new Hono();
recipeRoutes.get("/", async c => {
  const rows=await db.select({id:recipes.id,content_hash:recipes.contentHash,recipe:recipes.recipe,
    shot_count:sql<number>`count(${shots.id})::int`}).from(recipes)
    .leftJoin(shots,eq(shots.recipeHash,recipes.contentHash)).groupBy(recipes.id).orderBy(recipes.createdAt);
  return c.json({recipes:rows});
});
recipeRoutes.post("/", async c => {
  let incoming;
  try { incoming=parseRecipeFile(await c.req.text()); }
  catch(e) {return c.json({error:e instanceof Error?e.message:"Invalid recipe file"},400);}
  let imported=0;
  await db.transaction(async tx=>{
    for(const recipe of incoming) {
      const inserted=await tx.insert(recipes).values({recipe,contentHash:await recipeHash(recipe)})
        .onConflictDoNothing().returning({id:recipes.id});
      imported+=inserted.length;
    }
  });
  return c.json({imported,duplicates:incoming.length-imported});
});
/* A real UUID shape, not 36 characters drawn from the alphabet: the old
 * pattern accepted 36 hyphens, Postgres raised "invalid input syntax for type
 * uuid", and the 400 this exists to return came back as an unhandled 500. */
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/* Edit in place. The machine's panel edits a recipe and expects it to stay the
 * same entry; identity here is the content hash, so without this an edit was
 * an import plus a delete. Shots keep their own recipe_snapshot and hash, so
 * replacing a row's content rewrites no history: a shot pulled on the old
 * version still shows the old version, and simply stops counting toward this
 * row. Content another row already holds is a 409, not a silent merge. */
recipeRoutes.put("/:id",async c=>{
  const id=c.req.param("id");
  if(!UUID.test(id)) return c.json({error:"Invalid recipe id"},400);
  let recipe;
  try { recipe=parseRecipe(await c.req.json()); }
  catch(e) {return c.json({error:e instanceof Error?e.message:"Invalid recipe"},400);}
  const contentHash=await recipeHash(recipe);
  const [clash]=await db.select({id:recipes.id}).from(recipes)
    .where(and(eq(recipes.contentHash,contentHash),ne(recipes.id,id)));
  if(clash) return c.json({error:"Another recipe already has this content",id:clash.id},409);
  const done=await db.update(recipes).set({recipe,contentHash}).where(eq(recipes.id,id)).returning({id:recipes.id});
  return done.length?c.json({ok:true,content_hash:contentHash}):c.json({error:"No such recipe"},404);
});
recipeRoutes.delete("/:id",async c=>{
  const id=c.req.param("id");
  if(!UUID.test(id)) return c.json({error:"Invalid recipe id"},400);
  const gone=await db.delete(recipes).where(eq(recipes.id,id)).returning({id:recipes.id});
  return gone.length?c.json({ok:true}):c.json({error:"No such recipe"},404);
});
