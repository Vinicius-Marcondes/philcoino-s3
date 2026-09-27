CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"content_hash" text NOT NULL,
	"recipe" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipes_content_hash_unique" UNIQUE("content_hash")
);
--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "recipe_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "shots" ADD COLUMN "recipe_hash" text;--> statement-breakpoint
CREATE INDEX "shots_recipe_hash_idx" ON "shots" USING btree ("recipe_hash");