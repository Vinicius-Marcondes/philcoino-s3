/* The homepage, in one request.
 *
 * One call rather than six, because every panel here is a small aggregate over
 * the same recent slice and six round trips would render the page in stages.
 *
 * The dial-in loop is the point of this screen. The machine can tell you what
 * the pressure did; it cannot tell you that the shot was sour, and it has never
 * heard of the grinder. Those two facts are what the journal adds, and putting
 * them on the same axes is the only thing here that a `curl /api/state` could
 * not eventually have given you.
 */

import { Hono } from "hono";
import { desc, eq, sql } from "drizzle-orm";
import type { DashboardResponse, DialInPoint, Spread } from "shared";

import { db } from "../db.js";
import { coffees, shots, shotSamples } from "../schema.js";
import { toCoffee, toSummary } from "../serialise.js";

export const dashboardRoutes = new Hono();

/** How many recent shots the consistency panel describes. Twenty is about a
 *  week of daily use — long enough for a spread to mean something, short enough
 *  that last month's bean does not widen it. */
const WINDOW = 20;

/** Below this, say nothing. Three points and a straight line through them is
 *  numerology, and a dial-in hint that turns out to be noise costs a bag of
 *  coffee to disprove. */
const MIN_DIAL_IN_POINTS = 4;

/** Rating difference between the two halves that counts as a direction rather
 *  than a wobble. Ratings are whole stars, so half a star of separation across
 *  a group is the least that could mean anything. */
const MIN_RATING_GAP = 0.5;

function spread(label: string, unit: string, values: (number | null)[]): Spread {
  const real = values.filter((v): v is number => v !== null);
  if (real.length === 0) return { label, unit, mean: null, sd: null, values };
  const mean = real.reduce((a, b) => a + b, 0) / real.length;
  const sd = Math.sqrt(real.reduce((a, b) => a + (b - mean) ** 2, 0) / real.length);
  return {
    label,
    unit,
    mean: Math.round(mean * 100) / 100,
    sd: Math.round(sd * 100) / 100,
    values,
  };
}

/** What to change next, or nothing at all.
 *
 * Deliberately conservative. It splits the rated shots at the median grind and
 * compares the two halves; anything less than MIN_RATING_GAP between them is
 * reported as no clear direction rather than dressed up as one. A dashboard
 * that always has an opinion is a dashboard nobody believes twice.
 */
function dialInHint(points: DialInPoint[]): string | null {
  const rated = points.filter(
    (p): p is DialInPoint & { rating: number } => p.rating !== null,
  );
  if (rated.length < MIN_DIAL_IN_POINTS) {
    const need = MIN_DIAL_IN_POINTS - rated.length;
    return `${need} more rated shot${need === 1 ? "" : "s"} on this bean before there is anything honest to say.`;
  }

  const grinds = [...new Set(rated.map((p) => p.grind))].sort((a, b) => a - b);
  if (grinds.length < 2) {
    return "every rated shot on this bean used the same grind — change it by a little to find out which way is better.";
  }

  const sorted = [...rated].sort((a, b) => a.grind - b.grind);
  const mid = Math.floor(sorted.length / 2);
  /* An odd count leaves the median shot out of both halves rather than in one
   * of them, which stops a single shot deciding the direction. */
  const finer = sorted.slice(0, mid);
  const coarser = sorted.slice(sorted.length % 2 === 0 ? mid : mid + 1);
  const mean = (xs: typeof sorted) => xs.reduce((a, b) => a + b.rating, 0) / xs.length;
  const gap = mean(finer) - mean(coarser);

  const best = [...rated].sort((a, b) => b.rating - a.rating)[0]!;
  const at = `Your best so far is ${best.rating}★ at ${best.grind}.`;

  if (Math.abs(gap) < MIN_RATING_GAP) {
    return `No clear direction yet — finer and coarser are scoring within half a star of each other. ${at}`;
  }
  return gap > 0
    ? `Finer is scoring better on this bean, by ${gap.toFixed(1)}★. ${at}`
    : `Coarser is scoring better on this bean, by ${Math.abs(gap).toFixed(1)}★. ${at}`;
}

dashboardRoutes.get("/", async (c) => {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      week: sql<number>`count(*) filter (where ${shots.pulledAt} >= ${weekAgo})::int`,
      /* "Needs notes" is no rating AND no written note. A note without a star
       * has still been dealt with. */
      unjournaled: sql<number>`count(*) filter (where ${shots.rating} is null and ${shots.notes} is null)::int`,
    })
    .from(shots);

  const recentRows = await db
    .select({ shot: shots, coffee: coffees })
    .from(shots)
    .leftJoin(coffees, eq(shots.coffeeId, coffees.id))
    .orderBy(sql`${shots.pulledAt} desc nulls last`, desc(shots.createdAt))
    .limit(WINDOW);

  const recent = recentRows.map((r) => toSummary(r.shot, r.coffee));
  const lastShot = recent[0] ?? null;

  /* The bean in play. The most recent shot may not have been journalled yet, so
   * fall back to the most recent one that names a coffee — otherwise the panel
   * empties itself the moment you pull a shot and have not written it up, which
   * is exactly when you want to see it. */
  const withCoffee = await db
    .select({ coffee: coffees })
    .from(shots)
    .innerJoin(coffees, eq(shots.coffeeId, coffees.id))
    .where(eq(coffees.archived, false))
    .orderBy(sql`${shots.pulledAt} desc nulls last`)
    .limit(1);
  const currentCoffee = withCoffee[0]?.coffee ?? null;

  let dialIn: DialInPoint[] = [];
  let currentCoffeeShots = 0;
  let bestShot = null;

  if (currentCoffee !== null) {
    const onBean = await db
      .select({ shot: shots, coffee: coffees })
      .from(shots)
      .leftJoin(coffees, eq(shots.coffeeId, coffees.id))
      .where(eq(shots.coffeeId, currentCoffee.id))
      .orderBy(sql`${shots.pulledAt} desc nulls last`);

    currentCoffeeShots = onBean.length;

    dialIn = onBean
      .filter((r) => r.shot.grind !== null)
      .map((r) => ({
        id: r.shot.id,
        grind: r.shot.grind!,
        rating: r.shot.rating,
        duration_s: r.shot.durationS,
        net_g: r.shot.netG,
        dose_g: r.shot.doseG,
        pulled_at: r.shot.pulledAt?.toISOString() ?? null,
      }));

    const rated = onBean
      .filter((r) => r.shot.rating !== null)
      .sort((a, b) => (b.shot.rating ?? 0) - (a.shot.rating ?? 0));
    bestShot = rated[0] === undefined ? null : toSummary(rated[0].shot, rated[0].coffee);
  }

  /* A sparkline for the last shot. Only pressure and only its own samples —
   * the hero card wants a shape, not a chart, and pulling nine series for a
   * 60 px strip would be the most expensive thing on the page. */
  let lastPressure: DashboardResponse["last_shot_pressure"] = null;
  if (lastShot !== null) {
    const rows = await db
      .select({ t: shotSamples.t_s, p: shotSamples.pressure_bar })
      .from(shotSamples)
      .where(eq(shotSamples.shot_id, lastShot.id))
      .orderBy(shotSamples.t_s);
    lastPressure = { t_s: rows.map((r) => r.t), pressure_bar: rows.map((r) => r.p) };
  }

  const body: DashboardResponse = {
    total_shots: counts?.total ?? 0,
    shots_this_week: counts?.week ?? 0,
    unjournaled: counts?.unjournaled ?? 0,
    current_coffee: currentCoffee === null ? null : toCoffee(currentCoffee),
    current_coffee_shots: currentCoffeeShots,
    dial_in: dialIn,
    dial_in_hint: currentCoffee === null ? null : dialInHint(dialIn),
    best_shot: bestShot,
    last_shot: lastShot,
    last_shot_pressure: lastPressure,
    consistency: [
      spread("shot time", "s", recent.map((s) => s.duration_s)),
      spread("yield", "g", recent.map((s) => s.yield_g)),
      spread("peak pressure", "bar", recent.map((s) => s.peak_bar)),
      spread("brew temp", "°C", recent.map((s) => s.brew_c_mean)),
    ],
    recent,
  };
  return c.json(body);
});
