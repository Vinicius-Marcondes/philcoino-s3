import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { parseRecipeFile } from "shared";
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
recipeRoutes.delete("/:id",async c=>{
  const id=c.req.param("id");
  /* A real UUID shape, not 36 characters drawn from the alphabet: the old
   * pattern accepted 36 hyphens, Postgres raised "invalid input syntax for type
   * uuid", and the 400 this line exists to return came back as an unhandled 500. */
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    return c.json({error:"Invalid recipe id"},400);
  const gone=await db.delete(recipes).where(eq(recipes.id,id)).returning({id:recipes.id});
  return gone.length?c.json({ok:true}):c.json({error:"No such recipe"},404);
});
