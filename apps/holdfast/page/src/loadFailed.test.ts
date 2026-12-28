import { sourceText } from "./sourceText.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Door } from "./play/frontDoor.ts";
import { Lost } from "./core/download.ts";
import { failedSaid, guarded, reloadButton, sayReload, showLoadFailed, showStopped, STUCK_MS } from "./loadFailed.ts";

class El {
  kids: El[] = [];
  className = "";
  textContent = "";
  disabled = false;
  click = async () => {};
  constructor(readonly tag: string) {}
  setAttribute() {}
  append(...k: El[]) {
    this.kids.push(...k);
  }
  replaceChildren(...k: El[]) {
    this.kids = k;
  }
  addEventListener(_: string, f: () => Promise<void>) {
    this.click = f;
  }
  classList = {
    contains: (c: string) => this.className === c,
    remove: (c: string) => {
      if (this.className === c) this.className = "";
    },
  };
}
const RAW = Object.assign(new Error("/packs/index.json: 404 (the packs are not where the page looks)"), {
  status: 404,
});
const LOST = "The game could not load. Check your internet connection, then try again.";
const FAULT = "Something in the game went wrong as it started. Try again, and if it happens again, send us this: ";
function page(bootClass = "") {
  const boot = new El("div"),
    reload = vi.fn();
  boot.className = bootClass;
  vi.stubGlobal("document", { createElement: (t: string) => new El(t), getElementById: () => boot });
  vi.stubGlobal("location", { href: "https://game.test/?play", reload });
  return { boot, reload };
}

describe("a game that did not load", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("says so in plain words with a button, and no more in a development build", () => {
    for (const dev of [true, false]) {
      vi.stubEnv("DEV", dev);
      const { boot } = page();
      showLoadFailed(null, RAW);
      const said = boot.kids[0].kids.map((k) => [k.tag, k.textContent]);
      expect(said.slice(0, 2)).toEqual([
        ["p", `${FAULT}a file could not be fetched (error 404)`],
        ["button", "Try again"],
      ]);
      expect(JSON.stringify(said.slice(2))).toBe("[]");
    }
  });
  it("gives a page out of date, and play that stopped, a button that loads the page again", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true }));
    vi.stubEnv("DEV", false);
    for (const [show, said] of [
      [() => sayReload(null), "The game has been updated: reload the page to play."],
      [
        () => showStopped(new Error("no such clip")),
        "The game ran into a problem and stopped. Reload to play again, and if it happens again, send us this: no such clip",
      ],
    ] as const) {
      const { boot, reload } = page("done");
      show();
      expect([boot.className, boot.kids[0].kids.map((k) => k.textContent)]).toEqual(["", [said, "Reload"]]);
      await boot.kids[0].kids[1].click();
      expect(reload).toHaveBeenCalledOnce();
    }
  });
  it("gives play up only once every frame has failed for a second, each fault still thrown", () => {
    let now = 0,
      bad = false;
    const stuck = vi.fn(),
      f = guarded(
        () => {
          if (bad) throw new Error("bad frame");
        },
        stuck,
        () => 0,
        () => now,
      );
    const run = (ms: number) => {
      let thrown = 0;
      for (const end = now + ms; now < end; now += 10)
        try {
          f();
        } catch {
          thrown++;
        }
      return thrown;
    };
    bad = true;
    expect(run(STUCK_MS - 100)).toBe((STUCK_MS - 100) / 10);
    bad = false;
    expect(run(50)).toBe(0);
    bad = true;
    run(STUCK_MS - 100);
    expect(stuck).not.toHaveBeenCalled();
    run(200);
    expect(stuck).toHaveBeenCalled();
  });
  it("gives play up under any frame cap and screen rate: a screen frame the cap skips is not a good one", () => {
    for (const cap of [0, 30, 60, 120, 144])
      for (const hz of [60, 120, 144, 240]) {
        let now = 0,
          drawn = 0,
          at: number | null = null;
        const f = guarded(
          () => {
            drawn++;
            throw new Error("bad frame");
          },
          () => {
            at ??= now;
          },
          () => cap,
          () => now,
        );
        for (let i = 0; at === null && i < 5 * hz; i++) {
          now = (i * 1000) / hz;
          try {
            f();
          } catch {
            /* the page's error */
          }
        }
        expect(at, `cap ${cap} at ${hz} Hz`).toBeGreaterThanOrEqual(STUCK_MS);
        expect(at, `cap ${cap} at ${hz} Hz`).toBeLessThan(STUCK_MS + 100);
        expect(drawn).toBeLessThanOrEqual((cap || hz) * 1.2 + 2);
      }
  });
  it("does not give play up on two bad frames with a hidden tab between them", () => {
    let now = 0;
    const stuck = vi.fn(),
      f = guarded(
        () => {
          throw new Error("bad frame");
        },
        stuck,
        () => 0,
        () => now,
      );
    expect(f).toThrow();
    now = 5000;
    expect(f).toThrow();
    expect(stuck).not.toHaveBeenCalled();
  });
  it("shows at the door while the door covers the loading screen, and there when it does not", () => {
    const fail = vi.fn(),
      door = { fail } as unknown as Door;
    const behind = page("done");
    showLoadFailed(door, RAW);
    expect([fail.mock.calls.length, behind.boot.kids.length]).toEqual([1, 0]);
    const { boot } = page();
    showLoadFailed(null, RAW);
    expect(boot.kids).toHaveLength(1);
  });
  it("blames the connection only for a download it lost, the server for its own errors, and the game for the rest", () => {
    const loaded: { name: string; responseStatus: number }[] = [];
    vi.stubGlobal("performance", { getEntriesByType: () => loaded });
    const code = new TypeError("Failed to fetch dynamically imported module: https://game.test/assets/game-1a2b.js");
    const busy = "The game could not load: its server has a problem (error 503). Wait a moment, then try again.";
    expect([new Lost("Failed to fetch"), code].map(failedSaid)).toEqual([LOST, LOST]);
    expect(failedSaid(Object.assign(new Error("/packs/a.hfp: 503"), { status: 503 }))).toBe(busy);
    loaded.push({ name: "https://game.test/assets/game-1a2b.js", responseStatus: 503 });
    expect(failedSaid(code)).toBe(busy);
    loaded[0].responseStatus = 404;
    expect(failedSaid(code)).toBe(`${FAULT}a file could not be fetched (error 404)`);
    expect(
      failedSaid(new Error("no hand bone in soldier\n    at rig (https://game.test/assets/game-1a2b.js?t=secret:1:2)")),
    ).toBe(`${FAULT}no hand bone in soldier`);
    expect(failedSaid(new Error("x".repeat(500)))).toHaveLength(FAULT.length + 120);
  });
  it("brings the loading screen back to say it when there is no door and it had gone", () => {
    const { boot } = page("done");
    showLoadFailed(null, RAW);
    expect([boot.kids.length, boot.className]).toEqual([1, ""]);
  });
  it("loads the page again only once the server answers, and says when it still does not", async () => {
    const { boot, reload } = page();
    showLoadFailed(null, RAW);
    const [words, again] = boot.kids[0].kids;
    for (const [answer, said] of [
      [
        () => Promise.reject(new TypeError("Failed to fetch")),
        "Still no connection. Wait a moment, then press Try again.",
      ],
      [
        async () => new Response("", { status: 503 }),
        "The page could not load: its server has a problem (error 503). Wait a moment, then press Try again.",
      ],
    ] as const) {
      vi.stubGlobal("fetch", answer);
      await again.click();
      expect([reload.mock.calls.length, again.disabled, words.textContent]).toEqual([0, false, said]);
    }
    vi.stubGlobal("fetch", async () => new Response(""));
    await again.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("names the button pressed when the page cannot be loaded again yet", async () => {
    page();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    const said: string[] = [];
    await (reloadButton("Reload", (words) => said.push(words)) as unknown as { click(): Promise<void> }).click();
    expect(said).toEqual(["Still no connection. Wait a moment, then press Reload."]);
  });
  it("is what a failed start shows, and the packs and loose files are fetched with the limit", () => {
    const game = sourceText(new URL("./game.ts", import.meta.url));
    expect(game).toContain("if (!gpuTold) { showLoadFailed(door, err);");
    expect(game).toContain("servePacks(slimPin, dropHung(net), fetchAgain(net));");
    expect(sourceText(new URL("../../index.html", import.meta.url))).toContain(
      '<div id="boot">Loading the game…</div>',
    );
  });
});
