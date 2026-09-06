/* Database rows to API shapes.
 *
 * One place, so a field cannot be spelled two ways across four routes. Every
 * date becomes an ISO string here — dates go over JSON as strings whatever we
 * do, and doing it deliberately beats letting JSON.stringify decide.
 */

import type { Coffee, ShotDetail, ShotSummary } from "shared";
import type { coffees, shots } from "./schema.js";

type CoffeeRow = typeof coffees.$inferSelect;
type ShotRow = typeof shots.$inferSelect;

export function toCoffee(r: CoffeeRow): Coffee {
  return {
    id: r.id,
    name: r.name,
    roaster: r.roaster,
    origin: r.origin,
    process: r.process,
    roast_date: r.roastDate,
    opened_on: r.openedOn,
    notes: r.notes,
    archived: r.archived,
  };
}

export function toSummary(r: ShotRow, coffee: CoffeeRow | null): ShotSummary {
  /* Brew ratio needs a dose, which only the operator can supply. Null until
   * then rather than 0 — a ratio of zero is not a weak shot, it is no answer. */
  const ratio =
    r.netG !== null && r.doseG !== null && r.doseG > 0
      ? Math.round((r.netG / r.doseG) * 100) / 100
      : null;

  return {
    id: r.id,
    filename: r.filename,
    pulled_at: r.pulledAt?.toISOString() ?? null,
    pulled_at_source: (r.pulledAtSource as ShotSummary["pulled_at_source"]) ?? null,
    ended: r.ended,
    duration_s: r.durationS,
    delivered_g: r.deliveredG,
    net_g: r.netG,
    sample_count: r.sampleCount,
    truncated: r.truncated,
    sim: r.sim,

    peak_bar: r.peakBar,
    avg_extract_bar: r.avgExtractBar,
    peak_flow_gs: r.peakFlowGs,
    avg_extract_flow_gs: r.avgExtractFlowGs,
    first_drop_s: r.firstDropS,
    preinfusion_s: r.preinfusionS,
    extract_s: r.extractS,
    brew_c_mean: r.brewCMean,
    brew_c_sd: r.brewCSd,

    coffee_id: r.coffeeId,
    dose_g: r.doseG,
    grind: r.grind,
    grind_note: r.grindNote,
    rating: r.rating,
    acidity: r.acidity,
    bitterness: r.bitterness,
    body: r.body,
    notes: r.notes,
    tags: r.tags ?? [],
    journaled_at: r.journaledAt?.toISOString() ?? null,

    coffee: coffee === null ? null : toCoffee(coffee),
    ratio,
  };
}

export function toDetail(r: ShotRow, coffee: CoffeeRow | null): ShotDetail {
  return {
    ...toSummary(r, coffee),
    config: r.config ?? null,
    preamble: r.preamble ?? [],
    header: r.header ?? "",
    unknown_columns: r.unknownColumns ?? [],
    missing_columns: r.missingColumns ?? [],
    warnings: r.warnings ?? [],
  };
}
