import { afterEach, describe, expect, it, vi } from "vitest";
import { finishedFor, finishedKeeper, finishedView, keepFinished, lostView, type Finished } from "./finishedMatch.ts";
import type { Summary } from "./matchSummary.ts";
import { Cover, JOINING } from "./onlinePlay.ts";

const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};
const PLAY = "?play&online&match=ffa&tester=bob&name=bob",
  T = 1_800_000_000_000;
const summary = { result: { text: "2nd of 12", tone: "level" }, next: 9, tables: [], guns: [] } as unknown as Summary;
const over = (o: Partial<Finished> = {}): Finished => ({
  where: " ffa",
  release: "r1",
  next: T + 9000,
  match: 4,
  run: "7",
  seen: { run: "7", match: 4, who: [1, 2] },
  summary,
  ...o,
});

describe("the finished match kept for a player who reloads in the break", () => {
  it("is there for the same match while its break or the load after it runs, and for no other", () => {
    const store = memory();
    keepFinished(over(), store);
    expect(finishedFor(PLAY, "r1", T + 3000, store)).toEqual(over());
    // The load outlasts the 10 s break: the result still shows as the next match gets under way.
    expect(finishedFor(PLAY, "r1", T + 40_000, store)).toEqual(over());
    expect(finishedFor(PLAY, "r1", T + 10 * 60_000, store)).toBeNull();
    expect(finishedFor("?play&online&name=bob", "r1", T, store)).toBeNull();
    expect(finishedFor("?door&match=ffa", "r1", T, store)).toBeNull();
    expect(finishedFor(PLAY, "r2", T, store)).toBeNull();
  });
  it("is nothing where nothing is kept, or what is kept cannot be read", () => {
    const store = memory();
    expect(finishedFor(PLAY, "r1", T, store)).toBeNull();
    store.setItem("holdfast.finished", '{"where":" ff');
    expect(finishedFor(PLAY, "r1", T, store)).toBeNull();
  });
  it("is written as the end is heard and again with its gun table, and forgotten once a match is played", () => {
    const put: (Finished | null)[] = [],
      keeper = finishedKeeper((f) => put.push(f));
    // A page's first live board clears what an earlier match left.
    keeper(false, "1", () => over());
    keeper(false, "2", () => over());
    expect(put).toEqual([null]);
    keeper(true, "3:no guns", () => over());
    keeper(true, "3:no guns", () => over());
    keeper(true, "3:guns", () => over({ match: 5 }));
    expect(put.slice(1).map((f) => f!.match)).toEqual([4, 5]);
    keeper(false, "4", () => over());
    expect(put.at(-1)).toBeNull();
  });
  it("counts down to the next match, then says it is under way, with how far the load is", () => {
    expect(finishedView(over(), T + 1500, "43%")).toMatchObject({
      result: { text: "2nd of 12" },
      next: 8,
      back: { line: "43%", begun: false },
    });
    expect(finishedView(over(), T + 12_000, "90%")).toMatchObject({ next: 0, back: { line: "90%", begun: true } });
  });
  it("shows up to 60 s from the next match's start, and no longer", () => {
    const store = memory(),
      f = over();
    keepFinished(f, store);
    for (const [at, there] of [
      [60_000, true],
      [60_001, false],
      [-60_000, true],
      [-60_001, false],
    ] as const) {
      expect(finishedFor(PLAY, "r1", f.next + at, store) !== null, `${at} ms`).toBe(there);
      expect(lostView(f, f.next + at) !== null, `lost link, ${at} ms`).toBe(there);
    }
  });
  it("stays with its clock running over a link lost in the break, and is nothing over one lost in play", () => {
    expect(lostView(over(), T + 1500)).toMatchObject({
      result: { text: "2nd of 12" },
      next: 8,
      back: { line: "", begun: false },
    });
    expect(lostView(over(), T + 12_000)).toMatchObject({ next: 0, back: { begun: true } });
    expect(lostView(null, T)).toBeNull();
  });
});

describe("the result over the loading screen", () => {
  const shown: (Summary | null)[] = [];
  let clear = 0;
  /** A page opened at PLAY with `f` kept: its loading screen's parts by selector, and the module as that page loads it. */
  const page = async (f: Finished | null = over({ release: "?" })) => {
    vi.resetModules();
    vi.useFakeTimers({ now: T });
    shown.length = 0;
    vi.doMock("./matchSummary.ts", () => ({
      matchSummary: () => ({
        show: (s: Summary | null, top = 0) => {
          shown.push(s);
          clear = top;
        },
      }),
    }));
    const store = memory();
    keepFinished(f, store);
    const boot = {
      done: false,
      line: "43%" as string | null,
      tip: "Reconnecting…",
      asks: [] as { tagName: string; checkVisibility: () => boolean }[],
      children: [
        { offsetTop: 8, offsetHeight: 45 },
        { offsetTop: 8, offsetHeight: 32 },
      ],
      asking: false,
      classList: {
        contains: () => boot.done,
        toggle: (_: string, on: boolean) => {
          boot.asking = on;
        },
      },
      querySelector: (s: string) =>
        (s === ".hf-line" ? boot.line !== null && { textContent: boot.line } : { textContent: boot.tip }) || null,
      querySelectorAll: () => boot.asks,
    };
    vi.stubGlobal("document", { getElementById: () => boot, querySelector: () => null });
    vi.stubGlobal("location", { search: PLAY });
    vi.stubGlobal("sessionStorage", store);
    return { boot, store, ...(await import("./finishedMatch.ts")) };
  };
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock("./matchSummary");
  });

  it("is up on a rejoin in the break, counting down, until the loading screen goes", async () => {
    const { boot, showFinished } = await page();
    showFinished();
    expect(shown.at(-1)).toMatchObject({
      result: { text: "2nd of 12" },
      next: 9,
      back: { line: "Loading: 43%", begun: false },
    });
    boot.line = null;
    vi.advanceTimersByTime(2000);
    expect(shown.at(-1)).toMatchObject({ next: 7, back: { line: "Reconnecting…" } });
    boot.done = true;
    vi.advanceTimersByTime(250);
    expect(shown.at(-1)).toBeNull();
    const n = shown.length;
    vi.advanceTimersByTime(5000);
    expect(shown.length).toBe(n);
  });
  it("stays up under the message and the button of a refused rejoin, until 60 s after the next match began", async () => {
    const { boot, showFinished } = await page(),
      button = {
        tagName: "BUTTON",
        style: { display: "none" },
        checkVisibility: () => button.style.display !== "none",
      };
    boot.asks = [button];
    showFinished();
    expect([boot.asking, clear]).toEqual([false, 0]);
    button.style.display = "";
    vi.advanceTimersByTime(250);
    expect(shown.at(-1)).toMatchObject({ result: { text: "2nd of 12" }, back: { line: "", begun: false } });
    // The room left at the top is the message's, the taller of the two.
    expect([boot.asking, clear]).toEqual([true, 61]);
    vi.advanceTimersByTime(over().next + 60_250 - Date.now());
    expect([shown.at(-1), boot.asking]).toEqual([null, false]);
  });
  it("keeps its own line while the cover only says it is joining, its buttons hidden with the box they are in", async () => {
    const { boot, showFinished } = await page(),
      box = { style: { display: "" } };
    const button = { tagName: "BUTTON", style: { display: "" }, checkVisibility: () => box.style.display !== "none" };
    const cover = new Cover(null, { textContent: "" } as HTMLElement, box as HTMLElement);
    Object.assign(boot, { asks: [button], line: null, tip: JOINING });
    cover.show(JOINING, false);
    showFinished();
    expect(boot.asking).toBe(false);
    expect(shown.at(-1)).toMatchObject({ back: { line: JOINING } });
    cover.show(JOINING, true);
    vi.advanceTimersByTime(250);
    expect(boot.asking).toBe(true);
  });
  it("is off while a failed load needs an answer, and back once it does not", async () => {
    const { boot, showFinished } = await page(),
      failed = { tagName: "DIV", style: { display: "" }, checkVisibility: () => true };
    boot.asks = [failed, { tagName: "BUTTON", checkVisibility: () => true }];
    showFinished();
    expect([shown.at(-1), boot.asking]).toEqual([null, false]);
    boot.asks = [];
    vi.advanceTimersByTime(250);
    expect(shown.at(-1)).toMatchObject({ result: { text: "2nd of 12" } });
  });
  it("is not shown where nothing is kept, or 60 s and a moment after the next match began", async () => {
    (await page(null)).showFinished();
    expect(shown).toEqual([]);
    for (const [late, up] of [
      [60_000, 1],
      [60_001, 0],
    ]) {
      const { showFinished } = await page();
      vi.setSystemTime(over().next + late);
      showFinished();
      expect(shown.length, `${late} ms`).toBe(up);
    }
  });
  it("is decided once a page load: a load that outlasts the 60 s still knows the match it came back to", async () => {
    const { store, showFinished, cameBackTo } = await page();
    showFinished(cameBackTo());
    vi.advanceTimersByTime(5 * 60_000);
    keepFinished(null, store);
    expect(cameBackTo()?.match).toBe(4);
    // One opened with none kept stays with none, whatever is kept since.
    const fresh = await page(null);
    expect(fresh.cameBackTo()).toBeNull();
    keepFinished(over({ release: "?" }), fresh.store);
    expect(fresh.cameBackTo()).toBeNull();
  });
});
