import type { Recipe } from "shared";
/* The archive.
 *
 * Four tables for shots, and two at the bottom for the one account. Journal
 * fields live ON the shots row rather than in a side table: the relation is
 * one-to-one and every list query wants them, so a join would buy nothing but
 * a join.
 */

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const recipes = pgTable("recipes", {
  id: uuid("id").primaryKey().defaultRandom(),
  contentHash: text("content_hash").notNull().unique(),
  recipe: jsonb("recipe").$type<Recipe>().notNull(),
  createdAt: timestamp("created_at", {withTimezone:true}).notNull().defaultNow(),
});

export const coffees = pgTable("coffees", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  roaster: text("roaster"),
  origin: text("origin"),
  process: text("process"),
  /* A date, not a timestamp — nobody records the hour a bag was roasted, and a
   * timestamp would invent a midnight and then render it. */
  roastDate: text("roast_date"),
  openedOn: text("opened_on"),
  notes: text("notes"),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const shots = pgTable(
  "shots",
  {
    id: uuid("id").primaryKey().defaultRandom(),

    /* Content hash of the file exactly as uploaded. UNIQUE, and that is what
     * makes bulk upload safe to repeat: drop the same folder in twice and the
     * second run reports duplicates rather than doubling the archive. */
    sha256: text("sha256").notNull().unique(),
    filename: text("filename").notNull(),

    /* The file, verbatim. ~12 KB a shot, and it is the source of truth: every
     * derived column below can be rebuilt from it by `bun run reingest` after a
     * parser or metrics fix, without asking the operator to re-upload. Do not
     * drop this to save space. */
    rawCsv: text("raw_csv").notNull(),
    recipeSnapshot: jsonb("recipe_snapshot").$type<Recipe | null>(),
    recipeHash: text("recipe_hash"),

    /* THE FILENAME IS THE ONLY CLOCK. Nothing inside a philcoino export says
     * when it was pulled — t_ms is milliseconds since boot. `pulledAtSource`
     * records where this came from, because an mtime presented as a pull time
     * is a lie that cannot be seen on a time axis. */
    pulledAt: timestamp("pulled_at", { withTimezone: true }),
    pulledAtSource: text("pulled_at_source"),

    // ---- from the preamble ----
    ended: text("ended"),
    /* WHEN net_g was captured — see app/src/store/chart.ts. Null on a file
     * written before the writer latched it, and that absence is what tells
     * shotYield() the figure was read at save time and may be nonsense. */
    netAt: text("net_at"),
    durationS: real("duration_s"),
    deliveredG: real("delivered_g"),
    netG: real("net_g"),
    sampleCount: integer("sample_count").notNull(),
    truncated: boolean("truncated").notNull().default(false),
    sim: boolean("sim").notNull().default(false),
    /* Which builds produced the shot. Columns rather than a corner of `config`
     * because they are not settings — they say which implementation of the
     * control law and of this very file format the numbers came out of, which
     * is what makes two shots months apart safe to compare. Null on files
     * written before the writer stamped itself. */
    appVersion: text("app_version"),
    firmwareVersion: text("firmware_version"),
    /* The config in force when the shot STARTED, captured by the writer on the
     * start edge rather than read at export time. Kept as jsonb rather than
     * columns: this build must not have an opinion about which config fields
     * exist, or a firmware that adds one silently drops it. */
    config: jsonb("config").$type<Record<string, string> | null>(),
    preamble: text("preamble").array(),
    /* The header row verbatim. Identifies the writing build more precisely than
     * anything else in the file. */
    header: text("header"),
    unknownColumns: text("unknown_columns").array(),
    missingColumns: text("missing_columns").array(),
    warnings: text("warnings").array(),

    // ---- derived at ingest, see shared/src/metrics.ts ----
    peakBar: real("peak_bar"),
    avgExtractBar: real("avg_extract_bar"),
    peakFlowGs: real("peak_flow_gs"),
    avgExtractFlowGs: real("avg_extract_flow_gs"),
    firstDropS: real("first_drop_s"),
    preinfusionS: real("preinfusion_s"),
    extractS: real("extract_s"),
    brewCMean: real("brew_c_mean"),
    brewCSd: real("brew_c_sd"),

    // ---- the journal: what the machine cannot know ----
    coffeeId: uuid("coffee_id").references(() => coffees.id, { onDelete: "set null" }),
    doseG: real("dose_g"),
    /* Numeric so it can be plotted against rating on the dashboard — that
     * scatter is the entire dial-in loop and free text cannot carry it. */
    grind: real("grind"),
    grindNote: text("grind_note"),
    rating: smallint("rating"),
    acidity: smallint("acidity"),
    bitterness: smallint("bitterness"),
    body: smallint("body"),
    notes: text("notes"),
    tags: text("tags").array(),
    journaledAt: timestamp("journaled_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("shots_pulled_at_idx").on(t.pulledAt),
    index("shots_coffee_idx").on(t.coffeeId),
    index("shots_recipe_hash_idx").on(t.recipeHash),
  ],
);

/* One row per sample, ~90–400 per shot at the 4 Hz the snapshot actually moves
 * at. A few thousand shots is a few hundred thousand rows, which is nothing for
 * Postgres and stays queryable — the reason to prefer this over packing each
 * channel into an array column on the shot.
 *
 * THE TS PROPERTY NAMES ARE snake_case ON PURPOSE, which is not this repo's
 * style anywhere else. They are the CSV headers, unchanged, all the way from
 * the file through the row to the JSON the chart reads. The alternative is a
 * camelCase property per column and a header-to-property map to go with it,
 * which is twenty entries of pure restatement and one more place for a column
 * to drift out of step. The parser already emits columnar data keyed by header,
 * so this way a sample row is built by looking each header up in one object.
 *
 * Every value is nullable and means it: an empty field in the file is a sensor
 * that was not reporting, and 0 bar is a legitimate reading on an idle machine.
 */
export const shotSamples = pgTable(
  "shot_samples",
  {
    shot_id: uuid("shot_id")
      .notNull()
      .references(() => shots.id, { onDelete: "cascade" }),
    t_s: real("t_s").notNull(),
    phase: text("phase"),
    pressure_bar: real("pressure_bar"),
    pressure_target_bar: real("pressure_target_bar"),
    brew_c: real("brew_c"),
    setpoint_c: real("setpoint_c"),
    brew_raw_c: real("brew_raw_c"),
    steam_c: real("steam_c"),
    weight_g: real("weight_g"),
    delivered_g: real("delivered_g"),
    net_g: real("net_g"),
    flow_gs: real("flow_gs"),
    flow_gs_ema: real("flow_gs_ema"),
    pump_flow_mls: real("pump_flow_mls"),
    pump_pct: real("pump_pct"),
    /* What the phase commanded is pump_pct; this is what the pump got, after
     * the control law, the min/cap window and the overpressure taper. Two
     * columns because they diverge whenever the pressure loop runs. */
    pump_applied_pct: real("pump_applied_pct"),
    /* 0.0-1.0, the wire's duty. NOT a percentage - only the chart scales it. */
    heater: real("heater"),
    pressure_mv: real("pressure_mv"),
    disturbed: smallint("disturbed"),
    /* Milliseconds since boot. bigint because an espresso controller left on
     * for 25 days passes 2^31 ms, and an overflow there would be silent. */
    t_ms: bigint("t_ms", { mode: "number" }),
    /* Zero-based into the recipe snapshot's steps. smallint and SIGNED on
     * purpose: -1 is the machine running without a recipe, and null is
     * firmware from before the field existed. They are not the same shot. */
    step_index: smallint("step_index"),
    flow_target_mls: real("flow_target_mls"),
    /* Columns this build has never heard of, kept rather than dropped. A future
     * firmware column lands here and columns.ts can learn about it later
     * without a re-upload. */
    extra: jsonb("extra").$type<Record<string, number | string | null> | null>(),
  },
  (t) => [primaryKey({ columns: [t.shot_id, t.t_s] })],
);

/* The one account. Single row, pinned by the CHECK, because there is one
 * person: this is a stored password and a reset address, not a user system.
 *
 * session_epoch is what a sign-in cookie carries. Bumping it — on any password
 * change or reset — makes every cookie already issued stale at once, which is
 * the only revocation a stateless signed cookie can have. */
export const account = pgTable(
  "account",
  {
    id: smallint("id").primaryKey().default(1),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    sessionEpoch: integer("session_epoch").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  () => [check("account_single_row", sql`id = 1`)],
);

/* Reset links. Only the sha256 of the token is stored: the token itself exists
 * in one email and nowhere else, so a read of this table cannot be turned into
 * a sign-in. */
export const passwordResets = pgTable("password_resets", {
  tokenHash: text("token_hash").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* Device tokens: what the machine's panel presents to read and write recipes
 * and to upload a finished shot. Same storage rule as the reset links above —
 * only the sha256 is kept, so a read of this table cannot be turned into
 * access. A token is shown once, at creation, and revoked by deleting its row.
 *
 * Deliberately not a second account and not a session: a token passes ONLY the
 * routes requireSessionOrToken guards (see app.ts). It cannot list the archive,
 * edit a shot or touch the account, so the copy the machine serves to anyone
 * on its Wi-Fi is worth exactly that much. */
export const deviceTokens = pgTable("device_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});
