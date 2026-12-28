import { afterEach, beforeEach, expect, it, vi } from "vitest";

const arenas = vi.hoisted(() => [] as { name: string }[]);
vi.mock("../../../src/arenas.ts", () => ({ ARENAS: arenas }));

/** A browser's tab: its entries, and the page that a load or a reload starts afresh. */
function tab(address: string) {
  const at = { search: "", pathname: "/", hash: "" },
    entries: { state: unknown; url: URL }[] = [];
  let now = 0,
    loads = 0,
    heard: (() => void)[] = [],
    page: typeof import("./visit.ts");
  const show = () => Object.assign(at, { search: entries[now].url.search, pathname: entries[now].url.pathname, hash: entries[now].url.hash });
  const put = (n: number) => (state: unknown, _: string, url?: string) => {
    entries.splice((now += n), n ? Infinity : 1, { state: structuredClone(state), url: new URL(url ?? "", entries[now - n].url) });
    show();
  };
  let reloading = false;
  vi.stubGlobal("location", Object.assign(at, { reload: () => (reloading = true) }));
  vi.stubGlobal("history", {
    get state() {
      return structuredClone(entries[now].state);
    },
    replaceState: put(0),
    pushState: put(1),
  });
  vi.stubGlobal("addEventListener", (_: string, f: () => void) => heard.push(f));
  let credits = false;
  const load = async () => {
    loads++;
    reloading = false;
    heard = [];
    vi.resetModules();
    page = await import("./visit.ts");
    credits = page.arrive();
  };
  const settle = async () => void (reloading && (await load()));
  const open = async (url: string) => {
    entries.splice(entries.length ? ++now : 0, Infinity, { state: null, url: new URL(url, "https://holdfast.example/") });
    show();
    await load();
  };
  return {
    open: () => open(address),
    type: open,
    /** What the tab shows: the address after the host, the page and how often one was loaded. */
    get is() {
      return [`${at.pathname}${at.search}${at.hash}`, page.visit().play ? "match" : "door", loads];
    },
    get visit() {
      return page.visit();
    },
    get credits() {
      return credits;
    },
    reload: load,
    go: async (n: number) => {
      now += n;
      show();
      for (const f of heard) f();
      await settle();
    },
    goIn: () => page.goIn(),
    wasIdle: () => page.wasIdle(),
    loadAs: async (next: Parameters<typeof page.loadAs>[0]) => {
      page.loadAs(next);
      await settle();
    },
  };
}
const opened = async (address: string) => {
  const t = tab(address);
  await t.open();
  return t;
};
beforeEach(() => void arenas.splice(0, Infinity, { name: "eu" }, { name: "us" }));
afterEach(() => vi.unstubAllGlobals());

it("opens what an old address or a typed one asks for, and leaves only the region in it", async () => {
  for (const [address, is, page] of [
    ["/", "/", "door"],
    ["/?door&online=flyby", "/", "door"],
    ["/?door&play&online=flyby&region=us", "/?region=us", "door"],
    ["/?play&online=flyby&region=eu&preset=high&name=Old", "/?region=eu", "match"],
    ["/?play=&match=ffa&fbclid=x", "/", "match"],
    ["/?region=us", "/?region=us", "door"],
    ["/?region=mars", "/", "door"],
  ])
    expect((await opened(address)).is, address).toEqual([is, page, 1]);
  arenas.pop();
  expect((await opened("/?region=eu")).is, "with one region there is none to tell").toEqual(["/", "door", 1]);
});

it("keeps a typed tier over a reload, and shows the credits and the word on being idle once", async () => {
  const t = await opened("/?door&idle&preset=low&credits");
  expect([t.visit, t.credits]).toEqual([{ idle: true, preset: "low" }, true]);
  await t.reload();
  expect([t.visit, t.credits, t.is[0]]).toEqual([{ idle: true, preset: "low" }, false, "/"]);
  expect([t.wasIdle(), t.wasIdle()]).toEqual([true, false]);
  await t.reload();
  expect([t.wasIdle(), t.visit]).toEqual([false, { preset: "low" }]);
  t.goIn();
  expect(t.visit).toEqual({ play: true, preset: "low" });
});

it("a reload in a match comes back to the match, and Back from there leads to the door", async () => {
  const t = await opened("/");
  t.goIn();
  expect(t.is, "without a load").toEqual(["/", "match", 1]);
  await t.reload();
  expect(t.is).toEqual(["/", "match", 2]);
  await t.go(-1);
  expect(t.is).toEqual(["/", "door", 3]);
  await t.reload();
  expect(t.is).toEqual(["/", "door", 4]);
});

it("Back after leaving a match leads to the door, and to no match", async () => {
  const t = await opened("/?region=us");
  t.goIn();
  await t.loadAs({ idle: true });
  expect([t.is, t.visit.idle]).toEqual([["/", "door", 2], true]);
  await t.go(-1);
  expect(t.is, "a door that is shown already is not loaded again").toEqual(["/?region=us", "door", 2]);
  await t.go(1);
  expect(t.is).toEqual(["/", "door", 2]);
});

it("another region is another match in the same entry", async () => {
  const t = await opened("/?region=us");
  t.goIn();
  await t.loadAs({ play: true });
  expect(t.is).toEqual(["/?region=us", "match", 2]);
  await t.go(-1);
  expect(t.is).toEqual(["/?region=us", "door", 3]);
});

it("an address typed into the tab of a match opens the door", async () => {
  const t = await opened("/?play");
  await t.type("/");
  expect(t.is).toEqual(["/", "door", 2]);
});
