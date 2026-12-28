import { expect, it, vi } from "vitest";
import { KeptOut } from "../play/rejoin.ts";

const refuse = vi.hoisted(() => ({ why: "" }));
const order = vi.hoisted(() => [] as string[]);
vi.mock("./signIn.ts", () => ({ signing: () => order.push("sign-in"), playing: () => order.push("playing") }));
vi.mock("../../../src/session.ts", () => ({
  ready: () => order.push("key"),
  enter: () => {
    order.push("key");
    return Promise.reject(new Error(refuse.why));
  },
}));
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
