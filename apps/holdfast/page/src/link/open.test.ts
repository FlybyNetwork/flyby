import { expect, it, vi } from "vitest";
import { KeptOut } from "../play/rejoin.ts";

const refuse = vi.hoisted(() => ({ why: "", with: undefined as unknown }));
const Unfunded = vi.hoisted(() => class extends Error {});
const order = vi.hoisted(() => [] as string[]);
vi.mock("./signIn.ts", () => ({ signing: () => order.push("sign-in"), playing: () => order.push("playing") }));
vi.mock("../../../src/session.ts", () => ({
  Unfunded,
  ready: () => order.push("key"),
  enter: (_: unknown, on: { connected(): void }) => {
    order.push("key");
    connects.now = () => on.connected();
    if (refuse.with) return Promise.reject(refuse.with);
    if (!refuse.why) return Promise.resolve({ match: {}, player, seat: 0, bots: [], region: near.region });
    return Promise.reject(new (/^(Too many new|The session is nearly)/.test(refuse.why) ? Unfunded : Error)(refuse.why));
  },
}));
const connects = vi.hoisted(() => ({ now: () => {} }));
const player = vi.hoisted(() => ({ name: "me", winsOf: async () => 0 }));
const won = vi.hoisted(() => [] as string[]);
vi.mock("./firstWin.ts", () => ({ wonRound: (who: string) => won.push(who) }));
vi.mock("./link.ts", () => ({ ContractLink: class {} }));
const at = (name: string) => ({ name, title: name === "us" ? "US West" : "Europe", gateway: "", site: "" });
vi.mock("../../../src/arenas.ts", async (own) => ({ ...(await own<object>()), ARENAS: arenas }));
const arenas = vi.hoisted(() => [] as { name: string }[]);
const near = { region: "" };
vi.stubGlobal("localStorage", { getItem: () => null });
vi.stubGlobal("sessionStorage", { getItem: (k: string) => (k.endsWith("near") ? near.region : null) });
vi.stubGlobal("location", { search: "?region=us" });
vi.mock("./solid.ts", () => ({ dock: () => ({ blocks: [] }) }));

it("reads the player's key only after the sign-in, which may hand it to an account", async () => {
  const { contractLink, early } = await import("./open.ts");
  refuse.why = "no";
  early();
  await contractLink({} as never).catch(() => {});
  expect(order).toEqual(["sign-in", "playing", "key", "sign-in", "playing", "key"]);
});

it("tells a player why the session keeps them out, and nothing of what only a developer reads", async () => {
  const { contractLink } = await import("./open.ts");
  const of = async (why: string) => {
    refuse.why = why;
    return contractLink({} as never).catch((e: unknown) => e as Error);
  };
  const twice = await of("You are playing in another window.");
  expect([twice instanceof KeptOut, twice instanceof Error && twice.message]).toEqual([
    true,
    "You are playing in another window. A private window plays as somebody else",
  ]);
  expect(await of("All the places are taken.")).toBeInstanceOf(KeptOut);
  for (const why of ["Too many new players from your network. Try again in 5 minutes", "The session is nearly full and gives nothing away for now"]) {
    const e = await of(why);
    expect([e instanceof KeptOut, e instanceof Error && e.message]).toEqual([true, why]);
  }
  expect(await of("Failed to fetch")).not.toBeInstanceOf(KeptOut);
});

it("names the region that a player picked and that keeps them out, and none that the page found for them", async () => {
  const { contractLink } = await import("./open.ts");
  const of = async (why: string) => {
    refuse.why = why;
    const e = await contractLink({} as never).catch((e: unknown) => e as KeptOut);
    return e instanceof KeptOut ? [e.message, e.region] : e;
  };
  arenas.push(at("eu"), at("us"));
  expect(await of("All the places are taken.")).toEqual(["US West doesn't let you in. The match is full", "us"]);
  expect(await of("Failed to fetch")).toEqual(["Can't get into US West right now", "us"]);
  expect((await of("You are playing in another window.")) as unknown[]).toHaveProperty("1", undefined);
  near.region = "us";
  expect(await of("All the places are taken.")).toEqual(["The match is full", undefined]);
});

it("tells a player whose browser keeps no key why, and never that the region or the server is away", async () => {
  const { contractLink } = await import("./open.ts");
  near.region = "";
  const of = async (name: string) => {
    refuse.with = new DOMException("no", name);
    const e = await contractLink({} as never).catch((e: unknown) => e as KeptOut);
    return e instanceof KeptOut ? [e.message, e.region] : e;
  };
  expect(await of("QuotaExceededError")).toEqual(["This browser's storage is full, so the site can't keep your key and you can't play. Free some space on this device, and this page goes on by itself.", undefined]);
  expect(await of("SecurityError")).toEqual(["This browser doesn't let the site keep your key, so you can't play. Allow site data and reload.", undefined]);
  refuse.with = undefined;
  near.region = "us";
});

it("forgets the block of the last shot on getting in or connecting again, as a later one may have gone unheard", async () => {
  const { contractLink } = await import("./open.ts");
  const { net } = await import("./chip.ts");
  refuse.why = "";
  await contractLink({} as never);
  net.block = 41;
  connects.now();
  expect(net.block).toBe(undefined);
  net.block = 41;
  const keep = (net.keep = vi.fn());
  await contractLink({} as never);
  expect([net.block, keep.mock.calls.length]).toEqual([undefined, 1]);
});

it("notes a win of a round that ended while the line was down, on getting in again and on connecting again", async () => {
  const { contractLink } = await import("./open.ts");
  refuse.why = "";
  const settle = () => new Promise((done) => setTimeout(done));
  await contractLink({} as never);
  await settle();
  expect(won).toEqual([]);
  player.winsOf = async () => 1;
  connects.now();
  await settle();
  expect(won).toEqual(["me"]);
  await contractLink({} as never);
  await settle();
  expect(won).toEqual(["me", "me"]);
  player.winsOf = async () => Promise.reject(new Error("Failed to fetch"));
  connects.now();
  await settle();
  expect(won.length).toBe(2);
});
