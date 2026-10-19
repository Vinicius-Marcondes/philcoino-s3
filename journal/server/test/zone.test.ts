import { describe, expect, test } from "bun:test";
import { shotTimeZone } from "../src/zone.js";

describe("JOURNAL_TZ", () => {
  test("unset is São Paulo", () => {
    expect(shotTimeZone("")).toBe("America/Sao_Paulo");
    expect(shotTimeZone("  ")).toBe("America/Sao_Paulo");
  });

  test("a real zone is taken as given", () => {
    expect(shotTimeZone("Europe/Lisbon")).toBe("Europe/Lisbon");
  });

  test("a typo fails loudly", () => {
    expect(() => shotTimeZone("America/SaoPaulo")).toThrow(/JOURNAL_TZ/);
  });
});
