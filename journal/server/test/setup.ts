/* Point every test at a database of its own, before anything can connect.
 *
 * THIS EXISTS BECAUSE THE TESTS DESTROYED A REAL ARCHIVE.
 *
 * ingest.test.ts wipes `shots` and `shot_samples` around every run, which is
 * right for a test and catastrophic against the running app. It reached the
 * database the same way the server does — src/db.ts, reading DATABASE_URL — so
 * `bun test` with an ordinary development environment set pointed that wipe at
 * the operator's own shots and emptied them. Every run, silently, because a
 * passing suite looks identical either way.
 *
 * A guard in the test file would not have been enough: ingestFile() writes
 * through src/db.ts, so the inserts follow DATABASE_URL no matter what handle
 * the test itself holds. The only place to fix it is BEFORE ANY MODULE LOADS.
 *
 * bunfig.toml preloads this. It rewrites DATABASE_URL to <name>_test, creates
 * that database if it is missing and migrates it — all idempotent — so `bun
 * test` simply works and CANNOT be aimed at the app's data even deliberately.
 */

import { SQL } from "bun";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const SUFFIX = "_test";

const raw = process.env["DATABASE_URL"];
if (raw === undefined || raw === "") {
  throw new Error(
    "DATABASE_URL is not set, so there is nothing to derive a test database " +
      "from. Copy .env.example to .env — see journal/AGENTS.md.",
  );
}

const url = new URL(raw);
const appDb = url.pathname.replace(/^\//, "");
if (appDb === "") throw new Error(`DATABASE_URL names no database: ${raw}`);

/* Idempotent: a URL that already points at the test database is left alone,
 * rather than growing a second suffix on a re-entrant load. */
const testDb = appDb.endsWith(SUFFIX) ? appDb : `${appDb}${SUFFIX}`;
url.pathname = `/${testDb}`;

/* Everything downstream — src/db.ts, ingest.ts, the tests' own queries — reads
 * this. There is now no handle in the process pointing at the app's data. */
process.env["DATABASE_URL"] = url.toString();

/* The same move for the cookie-signing secret, for a quieter reason. auth.ts
 * refuses an unset SESSION_SECRET and the .env.example value alike, so the
 * auth tests passed only where a developer had already put a real secret in
 * .env — and answered 500 on a fresh clone and on the CI runner, which is
 * where this was found. Set unconditionally rather than defaulted: a suite
 * that signs with the operator's own secret is reading production config it
 * has no business with, and one that depends on it is not reproducible. */
process.env["SESSION_SECRET"] = "journal-test-suite-session-secret";

/* Fixed for the same reason: tokens.test.ts asserts which origins CORS lets
 * in, and that must not depend on what a developer's .env happens to list. */
process.env["MACHINE_ORIGINS"] = "http://philcoino-s3.local";

/* CREATE DATABASE cannot run inside a transaction and has no IF NOT EXISTS, so
 * it is asked for only when absent, from the maintenance database. */
const admin = new URL(url);
admin.pathname = "/postgres";
const sql = new SQL(admin.toString());
try {
  const existing = await sql`select 1 from pg_database where datname = ${testDb}`;
  if (existing.length === 0) {
    /* The name is derived from DATABASE_URL and constrained above, never from
     * a test's input, so the interpolation here is not reachable by anything
     * user-supplied. */
    await sql.unsafe(`create database "${testDb}"`);
    console.log(`created ${testDb}`);
  }
} finally {
  await sql.close();
}

await migrate(drizzle(url.toString()), {
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
});
