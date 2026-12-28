import { afterEach, describe, expect, it, vi } from "vitest";
import { RELEASE_WAIT_MS, tidy, updatedSinceLoad } from "./errors.ts";

/** The page's HTML, with the release meta tag the build puts in (vite.config.ts) or none, as in dev. */
const built = (release: string | null) =>
  vi.stubGlobal("document", {
    querySelector: (q: string) =>
      release !== null && q === 'meta[name="holdfast-release"]' ? { content: release } : null,
  });

describe("page error reports", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { hfBootErrors?: unknown }).hfBootErrors;
  });

  it("cuts addresses to their path and drops queries, which can carry a name", () => {
    expect(tidy("at f (https://holdfast.example.com/assets/main-1a.js?v=3:10:5)\n  then ?name=kit&play")).toBe(
      "at f (/assets/main-1a.js:10:5) then",
    );
    expect(tidy("x".repeat(400))).toHaveLength(300);
  });

  it("does not call a page out of date when either release is unknown (the dev server builds none in, nor serves one)", async () => {
    const site = (release: unknown) =>
      vi.stubGlobal("fetch", () =>
        Promise.resolve({
          json: () => (release === undefined ? Promise.reject(new Error("not json")) : Promise.resolve({ release })),
        }),
      );
    built(null);
    site("r2");
    expect(await updatedSinceLoad()).toBeNull();
    built("");
    site("r2");
    expect(await updatedSinceLoad()).toBeNull();
    built("r1");
    site(undefined);
    expect(await updatedSinceLoad()).toBeNull();
    built("r1");
    site("r1");
    expect(await updatedSinceLoad()).toBe(false);
    built("r1");
    site("r2");
    expect(await updatedSinceLoad()).toBe(true);
  });

  it("takes a release check with no answer in time as no new release", async () => {
    vi.useFakeTimers();
    built("r1");
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const asked = updatedSinceLoad();
    await vi.advanceTimersByTimeAsync(RELEASE_WAIT_MS);
    expect(await asked).toBeNull();
    vi.useRealTimers();
  });
});
