import { describe, expect, it } from "vitest";
import { browserOf, dismissSetup, MIN_CHROME, setupDue, setupKey, setupWarnings, type Browser } from "./setup.ts";
import type { GpuReport } from "./gpu.ts";

const WIN_CHROME = (v: number) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
const UA = {
  chrome: WIN_CHROME(131),
  edge: `${WIN_CHROME(131)} Edg/131.0.0.0`,
  linuxChrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  firefox: (v: number, os = "Windows NT 10.0; Win64; x64") =>
    `Mozilla/5.0 (${os}; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`,
  safari: (v: string) =>
    `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Safari/605.1.15`,
  iosSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  iosEdge:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.0 Mobile/15E148 Safari/605.1.15",
};
const card = (r: Partial<GpuReport> = {}): GpuReport => ({
  name: "nvidia ampere",
  vendor: "nvidia",
  architecture: "ampere",
  fallback: false,
  ...r,
});
const ids = (b: Browser, c = card()) => setupWarnings(b, c).map((w) => w.id);
const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  } as Storage;
};

describe("the browser", () => {
  it("reads userAgentData where the browser gives it, over a user agent string that may be frozen or spoofed", () => {
    const data = {
      brands: [
        { brand: "Not.A/Brand", version: "99" },
        { brand: "Chromium", version: "120" },
        { brand: "Microsoft Edge", version: "120" },
      ],
      platform: "Windows",
    };
    expect(browserOf(UA.chrome, data)).toEqual({ name: "Edge", chromium: true, major: 120, os: "windows" });
    expect(browserOf("", { brands: [{ brand: "Chromium", version: "131" }], platform: "Linux" })).toEqual({
      name: null,
      chromium: true,
      major: 131,
      os: "linux",
    });
  });

  it("reads the user agent string where there is no userAgentData", () => {
    expect(browserOf(UA.chrome)).toEqual({ name: "Chrome", chromium: true, major: 131, os: "windows" });
    expect(browserOf(UA.edge)).toEqual({ name: "Edge", chromium: true, major: 131, os: "windows" });
    expect(browserOf(UA.firefox(140, "Macintosh; Intel Mac OS X 10.15"))).toEqual({
      name: "Firefox",
      chromium: false,
      major: 140,
      os: "mac",
    });
    expect(browserOf(UA.safari("18.5"))).toEqual({ name: "Safari", chromium: false, major: 18, os: "mac" });
    expect(browserOf(UA.linuxChrome).os).toBe("linux");
    expect(browserOf("Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile").os).toBe("android");
    expect(browserOf("Something/1")).toEqual({ name: null, chromium: false, major: null, os: null });
  });

  it("reads an iPad that sends the Mac user agent as iOS, and a Mac with no touch screen as a Mac", () => {
    expect(browserOf(UA.safari("18.5"), null, 5)).toEqual({ name: "Safari", chromium: false, major: 18, os: "ios" });
    expect(browserOf(UA.safari("18.5"), null, 0).os).toBe("mac");
    expect(setupWarnings(browserOf(UA.safari("18.5"), null, 5), card())[0].step).toMatch(/Update iOS/);
  });
});

describe("the warnings", () => {
  it("finds nothing on an up-to-date browser with a discrete card on Windows or macOS", () => {
    expect(ids(browserOf(UA.chrome))).toEqual([]);
    expect(
      ids(browserOf(UA.macChrome), card({ name: "apple metal-3", vendor: "apple", architecture: "metal-3" })),
    ).toEqual([]);
    expect(ids(browserOf(UA.firefox(146)))).toEqual([]);
    expect(ids(browserOf(UA.safari("26.1")))).toEqual([]);
  });

  it("names the browser version found and the one needed, for each browser", () => {
    const [chrome] = setupWarnings(browserOf(WIN_CHROME(MIN_CHROME - 1)), card());
    expect(chrome).toMatchObject({
      id: "old-browser",
      title: `Chrome ${MIN_CHROME - 1} is older than Holdfast needs: Chrome ${MIN_CHROME} or newer.`,
    });
    expect(chrome.step).toMatch(/Update Chrome/);
    expect(ids(browserOf(WIN_CHROME(MIN_CHROME)))).toEqual([]);
    expect(setupWarnings(browserOf(UA.firefox(140)), card())[0].title).toMatch(/^Firefox 140 .* Firefox 141 or newer/);
    expect(setupWarnings(browserOf(UA.firefox(146, "Macintosh; Intel Mac OS X 10.15")), card())[0].title).toMatch(
      /Firefox 147 or newer/,
    );
    const [safari] = setupWarnings(browserOf(UA.safari("18.5")), card());
    expect(safari.title).toMatch(/^Safari 18 .* Safari 26 or newer/);
    expect(safari.step).toMatch(/macOS/);
    expect(ids(browserOf("Something/1"))).toEqual([]);
  });

  it("tells an iOS player, in Safari or another iOS browser, to update iOS, never macOS or Chrome", () => {
    for (const ua of [UA.iosSafari, UA.iosEdge]) {
      const [w] = setupWarnings(browserOf(ua), card({ name: "apple", vendor: "apple", architecture: "" }));
      expect(w.id).toBe("old-browser");
      expect(`${w.title} ${w.step}`).toMatch(/iOS 26/);
      expect(w.step).toMatch(/Update iOS/);
      expect(`${w.title} ${w.step}`).not.toMatch(/macOS|Chrome/);
    }
  });

  it("finds a software adapter by its flag or its name, and says where acceleration is turned on", () => {
    const chrome = browserOf(UA.chrome);
    const flagged = setupWarnings(chrome, card({ name: "", vendor: "", architecture: "", fallback: true }));
    expect(flagged.map((w) => w.id)).toEqual(["software"]);
    expect(flagged[0].step).toMatch(/chrome:\/\/settings\/system.*chrome:\/\/gpu/);
    for (const name of ["google swiftshader", "mesa llvmpipe", "microsoft basic render driver"])
      expect(ids(chrome, card({ name, vendor: name.split(" ")[0], architecture: "" }))).toEqual(["software"]);
    expect(setupWarnings(browserOf(UA.edge), card({ fallback: true }))[0].step).toMatch(/edge:\/\/settings\/system/);
    expect(setupWarnings(browserOf(UA.firefox(146)), card({ fallback: true }))[0].step).not.toMatch(/chrome/);
  });

  it("finds Intel's built-in chip under Chrome or Edge on Windows, which ignore the ask for the faster card, and not elsewhere", () => {
    const intel = card({ name: "intel gen-12lp", vendor: "intel", architecture: "gen-12lp" });
    const [w] = setupWarnings(browserOf(UA.chrome), intel);
    expect(w.id).toBe("power-saving");
    expect(w.step).toMatch(/Windows Settings, System, Display, Graphics, Chrome, High performance/);
    expect(w.step).toMatch(/chrome:\/\/flags\/#force-high-performance-gpu/);
    expect(setupWarnings(browserOf(UA.edge), intel)[0].step).toMatch(/edge:\/\/flags/);
    // As Dawn names them: gen-9 (Skylake), gen-12lp (Tiger Lake), xe-lpg (Meteor Lake) are built in; gen-12hp (Arc A) and xe-2hpg (Arc B) are cards.
    for (const architecture of ["gen-9", "gen-12lp", "xe-lpg"])
      expect(ids(browserOf(UA.chrome), card({ vendor: "intel", architecture }))).toEqual(["power-saving"]);
    for (const architecture of ["gen-12hp", "xe-2hpg"])
      expect(ids(browserOf(UA.chrome), card({ vendor: "intel", architecture }))).toEqual([]);
    expect(ids(browserOf(UA.macChrome), intel)).toEqual([]);
    expect(ids(browserOf(UA.firefox(146)), intel)).toEqual([]);
  });

  it("warns on Linux, where WebGPU covers few cards", () => {
    expect(ids(browserOf(UA.linuxChrome))).toEqual(["linux"]);
    expect(ids(browserOf("Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile"))).toEqual([]);
  });

  it("finds software drawing and an old browser", () => {
    expect(
      setupWarnings(browserOf(UA.chrome), card({ name: "google swiftshader", fallback: true })).map((w) => w.id),
    ).toEqual(["software"]);
    expect(setupWarnings(browserOf(WIN_CHROME(120)), card()).map((w) => w.id)).toEqual(["old-browser"]);
  });
});

describe("showing it once a setup", () => {
  it("shows a setup with warnings until dismissed, then again when the browser, its version, the card or the findings change", () => {
    const store = mem(),
      b = browserOf(WIN_CHROME(120)),
      c = card(),
      found = setupWarnings(b, c),
      key = setupKey(b, c, found);
    expect(setupDue(found, key, store)).toBe(true);
    expect(setupDue(found, key, store)).toBe(true);
    dismissSetup(key, store);
    expect(setupDue(found, setupKey(b, c, found), store)).toBe(false);
    const newer = browserOf(WIN_CHROME(121)),
      other = card({ name: "intel gen-12lp", vendor: "intel", architecture: "gen-12lp" });
    expect(setupDue(setupWarnings(newer, c), setupKey(newer, c, setupWarnings(newer, c)), store)).toBe(true);
    expect(setupDue(setupWarnings(b, other), setupKey(b, other, setupWarnings(b, other)), store)).toBe(true);
  });

  it("shows nothing for a setup with nothing found, dismissed or not", () => {
    const b = browserOf(UA.chrome),
      c = card();
    expect(setupDue([], setupKey(b, c, []), mem())).toBe(false);
  });

  it("shows it on each visit where the browser keeps nothing", () => {
    const b = browserOf(WIN_CHROME(120)),
      found = setupWarnings(b, card()),
      key = setupKey(b, card(), found);
    dismissSetup(key, null);
    expect(setupDue(found, key, null)).toBe(true);
  });
});
