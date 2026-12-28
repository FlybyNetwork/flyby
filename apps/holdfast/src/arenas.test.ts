import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { choose, inviteTo, keep, type Look, nearest, offer, titleOf, wanted, willed } from "./arenas.ts";

const look = (ms: number, people: string[] = [], isShut = false): Look => ({ ms, people, bots: 6, isShut });
const looks = (all: Record<string, Look | null>) => new Map(Object.entries(all));

const storage = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};
/** A browser's address, and what it keeps for this visit and for later ones. */
function visit(search = "", localStorage = storage()) {
  const location = { href: `https://holdfast.example/${search}`, origin: "https://holdfast.example", get search() { return new URL(this.href).search; } };
  const history = { state: null, replaceState: (_: unknown, __: string, to: URL) => void (location.href = to.href) };
  Object.assign(globalThis, { location, history, sessionStorage: storage(), localStorage });
  return { location, localStorage };
}
const first = () => wanted().find(Boolean);
const own = Object.getOwnPropertyDescriptors(globalThis);
beforeEach(() => void visit());
afterEach(() => {
  for (const name of ["location", "history", "sessionStorage", "localStorage"]) {
    Reflect.deleteProperty(globalThis, name);
    const had = Reflect.get(own, name) as PropertyDescriptor | undefined;
    if (had) Object.defineProperty(globalThis, name, had);
  }
});

test("the region a player chose is wanted again on later visits, and is in the address to send on", () => {
  const { location, localStorage } = visit("?play&online=flyby");
  assert.equal(first(), undefined);
  choose("us");
  assert.equal(location.search, "?play=&online=flyby&region=us");
  visit("", localStorage);
  assert.equal(first(), "us");
});

test("an invitation counts before the player's own choice, and does not change it", () => {
  const { localStorage } = visit();
  choose("us");
  visit("?region=eu", localStorage);
  assert.equal(first(), "eu");
  keep("eu");
  visit("", localStorage);
  assert.equal(first(), "us");
});

test("a region that the page found for a player is not one that they picked", () => {
  const arenas = ["eu", "us"].map((name) => ({ name, gateway: "", site: "" }));
  assert.equal(willed(arenas), undefined);
  keep("eu", true);
  assert.equal(willed(arenas), undefined);
  choose("eu");
  assert.equal(willed(arenas)?.name, "eu");
  visit("?region=us");
  assert.equal(willed(arenas)?.name, "us");
  visit("?region=mars");
  assert.equal(willed(arenas), undefined);
});

test("an invitation leads to the region it was copied in", () => {
  assert.equal(inviteTo("us"), "https://holdfast.example/?region=us");
  assert.equal(inviteTo(), "https://holdfast.example/");
});

test("the nearest region is the one that answers fastest and has room", () => {
  assert.equal(nearest(looks({ eu: look(150), us: look(40) })), "us");
  assert.equal(nearest(looks({ eu: look(150), us: null })), "eu");
  assert.equal(nearest(looks({ eu: look(150), us: look(40, [], true) })), "eu");
  assert.equal(nearest(looks({ eu: null, us: null })), undefined);
});

test("a region with people is offered to whoever chose one without any", () => {
  const people = looks({ eu: look(150, ["a", "b", "c"]), us: look(40), asia: look(10, ["d"]) });
  assert.deepEqual(offer(people, "us"), { region: "eu", people: 3 });
  assert.equal(offer(people, "asia"), undefined);
  // Alone with the computer players.
  assert.equal(offer(people, "asia", "d")?.region, "eu");
  // Whoever looks at another region from their match is not to join themselves.
  assert.equal(offer(looks({ eu: look(150, ["d"]), us: look(40) }), "us", "d"), undefined);
});

test("of two regions with as many people the nearer is offered, and never one that is gone or full", () => {
  assert.equal(offer(looks({ us: look(40), eu: look(150, ["a"]), asia: look(90, ["b"]) }), "us")?.region, "asia");
  assert.equal(offer(looks({ us: look(40), eu: null, asia: look(90, ["b"], true) }), "us"), undefined);
  // Before the region chosen is known, nobody knows whether it is empty.
  assert.equal(offer(looks({ eu: look(150, ["a"]) }), "us"), undefined);
});

test("a region goes by its title, or else by its name", () => {
  const at = { gateway: "", site: "" };
  assert.equal(titleOf({ name: "us", title: "US West", ...at }), "US West");
  assert.equal(titleOf({ name: "us", ...at }), "US");
});
