import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sayReload } from "./loadFailed.ts";

const RELOADED = "The game has been updated: reload the page to play.";
const LOST = "The game could not load. Check your internet connection, then try again.";
const door = vi.hoisted(() => ({ hold: vi.fn(), fail: vi.fn() }));
vi.mock("./errorsFirst", () => ({}));
vi.mock("./play/frontDoor.ts", () => ({
  frontDoor: () => door,
  isHandheld: () => phone.is,
}));
vi.mock("./link/signIn.ts", () => ({ signing: () => ({}) }));
const phone = vi.hoisted(() => ({ is: false }));
const released = vi.hoisted(() => ({ now: false }));
vi.mock("./errors.ts", async (real) => ({ ...(await real<object>()), updatedSinceLoad: async () => released.now }));

class El {
  kids: El[] = [];
  textContent = "";
  disabled = false;
  className = "";
  classes = new Set<string>();
  style = { setProperty() {} };
  classList = {
    add: (c: string) => void this.classes.add(c),
    remove: (c: string) => void this.classes.delete(c),
    contains: (c: string) => this.classes.has(c),
  };
  setAttribute() {}
  addEventListener() {}
  append(...k: El[]) {
    this.kids.push(...k);
  }
  replaceChildren(...k: El[]) {
    this.kids = k;
  }
  said(): string {
    return this.kids.length ? this.kids.map((k) => k.said()).join("|") : this.textContent;
  }
}
let files: (() => void)[], thrown: unknown[], ours: NodeJS.UnhandledRejectionListener[], boot: El;
const note = (e: unknown) => void thrown.push(e);

/** The page's entry run at `search`, the game's code coming in as `game` does. */
async function entry(search: string, game: () => Promise<object>) {
  vi.stubGlobal("location", { search, pathname: "/", hash: "", href: `https://game.test/${search}`, origin: "https://game.test" });
  history.replaceState(null, "");
  vi.doMock("./game.ts", game);
  await import("./main.ts");
}
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  files = [];
  thrown = [];
  released.now = false;
  boot = new El();
  vi.stubEnv("DEV", false);
  const entry = { state: null as unknown, replaceState: (state: unknown) => void (entry.state = state) };
  vi.stubGlobal("history", entry);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", { createElement: () => new El(), getElementById: () => boot });
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(readonly f: () => void) {}
      observe() {
        files.push(this.f);
      }
      disconnect() {
        files.splice(files.indexOf(this.f), 1);
      }
    },
  );
  // The entry throws a failed load on, as the page error a check sees: caught here in place of failing the run.
  ours = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", note);
});
afterEach(() => {
  process.off("unhandledRejection", note);
  for (const l of ours) process.on("unhandledRejection", l);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.doUnmock("./game");
});

describe("the page before the game's code has come", () => {
  it("a phone is told at the door that the game is for a computer, and loads none of it", async () => {
    const load = vi.fn(async () => ({ start: vi.fn() }));
    phone.is = true;
    door.hold.mockClear();
    vi.stubEnv("PROD", true);
    for (const search of ["?door", "?play&online=flyby&region=us"]) {
      vi.resetModules();
      await entry(search, load);
      await vi.advanceTimersByTimeAsync(1000);
    }
    phone.is = false;
    expect([load.mock.calls.length, door.hold.mock.calls.length]).toEqual([0, 0]);
  });

  it("a match's address opened without an account stays there", async () => {
    vi.resetModules();
    const reload = vi.fn(),
      start = vi.fn();
    vi.stubGlobal("location", { search: "?play", pathname: "/", hash: "", reload });
    vi.doMock("./game.ts", async () => ({ start }));
    await import("./main.ts");
    await vi.advanceTimersByTimeAsync(100);
    expect([start.mock.calls.length, reload.mock.calls.length]).toEqual([1, 0]);
  });

  it("fails code that stalls, at the door and with none, and does not start it when it comes late", async () => {
    for (const search of ["?play", "?door"]) {
      vi.resetModules();
      door.fail.mockClear();
      boot = new El();
      const start = vi.fn();
      let come = (_: object) => {};
      await entry(
        search,
        () =>
          new Promise((r) => {
            come = r;
          }),
      );
      await vi.advanceTimersByTimeAsync(59_000);
      expect([boot.said(), door.fail.mock.calls.length], search).toEqual(["", 0]);
      await vi.advanceTimersByTimeAsync(2000);
      const shown = search === "?door" ? (door.fail.mock.calls[0][0] as El) : boot;
      expect(shown.said(), search).toBe(`${LOST}|Try again`);
      come({ start });
      await vi.advanceTimersByTimeAsync(1000);
      expect(start, search).not.toHaveBeenCalled();
    }
    expect(thrown).toHaveLength(2);
  });
  it("waits for slow code for as long as its files keep finishing", async () => {
    const start = vi.fn();
    let come = (_: object) => {};
    await entry(
      "?play",
      () =>
        new Promise((r) => {
          come = r;
        }),
    );
    for (let file = 0; file < 5; file++) {
      await vi.advanceTimersByTimeAsync(50_000);
      for (const f of files) f();
    }
    expect(boot.said()).toBe("");
    come({ start });
    await vi.advanceTimersByTimeAsync(1000);
    expect([start.mock.calls.length, files.length]).toEqual([1, 0]);
  });
  it("says the game was updated, with a door or none, when a new release took its code away", async () => {
    released.now = true;
    for (const search of ["?play", "?door"]) {
      vi.resetModules();
      door.fail.mockClear();
      boot = new El();
      await entry(search, () => Promise.reject(new TypeError("gone")));
      await vi.advanceTimersByTimeAsync(1000);
      expect(boot.said(), search).toBe(`${RELOADED}|Reload`);
      if (search === "?door") expect((door.fail.mock.calls[0][0] as El).said()).toBe(`${RELOADED}|Reload`);
    }
  });
  it("shows the new release over play that had begun", () => {
    boot.classes.add("done");
    sayReload(null);
    expect([boot.said(), boot.classes.has("done")]).toEqual([`${RELOADED}|Reload`, false]);
  });
});
