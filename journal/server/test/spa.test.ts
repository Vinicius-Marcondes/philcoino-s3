import { describe, expect, test } from "bun:test";
import { basePath, injectBase } from "../src/spa.js";

const built = `<html><head>
    <script type="module" crossorigin src="./assets/index-abc.js"></script>
    <link rel="stylesheet" crossorigin href="./assets/index-def.css">
  </head></html>`;

describe("basePath", () => {
  test("unset and empty are the root", () => {
    expect(basePath("")).toBe("");
    expect(basePath("/")).toBe("");
  });
  test("a trailing slash is dropped", () => {
    expect(basePath("/platform/p1/")).toBe("/platform/p1");
  });
  test("anything that could escape the script tag is refused", () => {
    expect(() => basePath(`/x"</script>`)).toThrow();
    expect(() => basePath("platform")).toThrow();
  });
});

describe("injectBase", () => {
  test("asset URLs become absolute under the prefix, and the client is told", () => {
    const out = injectBase(built, "/platform/test");
    expect(out).toContain(`src="/platform/test/assets/index-abc.js"`);
    expect(out).toContain(`href="/platform/test/assets/index-def.css"`);
    expect(out).toContain(`window.__BASE__="/platform/test"`);
  });
  test("at the root, asset URLs are absolute from /", () => {
    expect(injectBase(built, "")).toContain(`src="/assets/index-abc.js"`);
  });
});
