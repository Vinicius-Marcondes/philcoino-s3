import { describe, expect, test } from "bun:test";
import { basePath, injectBase, machineUrl, stripRequestBase } from "../src/spa.js";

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

describe("stripRequestBase", () => {
  const base = "/platform/p1";
  const strip = (path: string) => new URL(stripRequestBase(`http://h${path}`, base)).pathname;
  test("a prefixed request loses the prefix, query intact", () => {
    expect(strip("/platform/p1/api/shots")).toBe("/api/shots");
    expect(stripRequestBase("http://h/platform/p1/api/shots?x=1", base)).toBe("http://h/api/shots?x=1");
  });
  test("an unprefixed one passes through, so a stripping proxy and the health probe still work", () => {
    expect(strip("/api/health")).toBe("/api/health");
  });
  test("the bare prefix is the root", () => {
    expect(strip("/platform/p1")).toBe("/");
  });
  test("only a whole segment matches", () => {
    expect(strip("/platform/p1x/api")).toBe("/platform/p1x/api");
  });
  test("no base, no change", () => {
    expect(stripRequestBase("http://h/platform/p1/x", "")).toBe("http://h/platform/p1/x");
  });
});

describe("machineUrl", () => {
  test("unset and empty are the advertised mDNS name; off hides the link", () => {
    expect(machineUrl(undefined)).toBe("http://philcoino-s3.local");
    expect(machineUrl("")).toBe("http://philcoino-s3.local");
    expect(machineUrl("off")).toBe("");
  });
  test("a host and port are accepted, a trailing slash dropped", () => {
    expect(machineUrl("http://192.168.1.40:80/")).toBe("http://192.168.1.40:80");
  });
  test("anything that could escape the script tag, or is not http, is refused", () => {
    expect(() => machineUrl(`http://x"</script>`)).toThrow();
    expect(() => machineUrl("javascript:alert(1)")).toThrow();
  });
  test("it is handed to the client next to the base", () => {
    expect(injectBase(built, "", "http://philcoino-s3.local")).toContain(
      `window.__MACHINE_URL__="http://philcoino-s3.local"`,
    );
  });
});
