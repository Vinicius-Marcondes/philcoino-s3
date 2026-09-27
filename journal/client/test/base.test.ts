/* The router reads every pathname through stripBase and writes every href
 * through withBase. Getting either wrong under a prefix does not error: a deep
 * link lands on the not-found screen, or a link drops the prefix and 404s at
 * the platform, and at the domain root both look fine. */

import { describe, expect, test } from "bun:test";
import { stripBase, withBase } from "../src/base.js";

describe("base path", () => {
  test("at the root, both are the identity", () => {
    expect(stripBase("/shots/abc", "")).toBe("/shots/abc");
    expect(withBase("/shots", "")).toBe("/shots");
  });

  test("under a prefix, a pathname loses it and a link gains it", () => {
    expect(stripBase("/platform/test/shots/abc", "/platform/test")).toBe("/shots/abc");
    expect(withBase("/shots/abc", "/platform/test")).toBe("/platform/test/shots/abc");
  });

  test("the bare prefix, with or without its slash, is the root", () => {
    expect(stripBase("/platform/test", "/platform/test")).toBe("/");
    expect(stripBase("/platform/test/", "/platform/test")).toBe("/");
  });

  test("a segment that merely starts with the prefix is not under it", () => {
    expect(stripBase("/platform/testing", "/platform/test")).toBe("/platform/testing");
  });
});
