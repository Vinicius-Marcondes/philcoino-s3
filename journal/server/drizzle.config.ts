import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env["DATABASE_URL"] ?? "postgres://journal:journal@localhost:5432/journal",
  },
  /* Migrations are generated and COMMITTED, then applied by src/migrate.ts on
   * boot. Never `drizzle-kit push` at a database that holds real shots — it
   * diffs the schema and will happily drop a column it cannot account for. */
  strict: true,
});
