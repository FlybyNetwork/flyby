import { beforeEach, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => [] as unknown[]);
vi.mock("../../../src/arenas.ts", () => ({ choose: (region: string) => void loaded.push(region) }));
vi.mock("./visit.ts", () => ({ loadAs: (to: unknown) => void loaded.push(to) }));
const { net } = await import("../link/chip.ts");
const { departure } = await import("./depart.ts");
const settle = () => new Promise((done) => setTimeout(done));
beforeEach(() => {
  loaded.length = 0;
  delete net.leave;
});

it("gives up the seat first, and loads the page only once the session has let the player go", async () => {
  const did: string[] = [];
  let letGo!: () => void, soon: ((isHit: boolean) => void) | undefined;
  const depart = departure(
    () => {
      did.push("closed");
      // As the link does it: what waits is there once it is closed.
      net.leave = (told) => {
        did.push("asked");
        soon = told;
        return new Promise((done) => (letGo = done));
      };
    },
    (isHit) => did.push(isHit ? "hit" : "waits"),
  );
  void depart({ play: true });
  // A second press, for somewhere else, changes nothing.
  void depart({});
  await settle();
  expect([did, loaded]).toEqual([["closed", "asked"], []]);
  soon!(false);
  soon!(true);
  expect(did).toEqual(["closed", "asked", "waits", "hit"]);
  letGo();
  await settle();
  expect(loaded).toEqual([{ play: true }]);
});

it("goes at once where no seat was ever taken", async () => {
  const waits = vi.fn();
  await departure(() => {}, waits)({ idle: true });
  expect([loaded, waits.mock.calls.length]).toEqual([[{ idle: true }], 0]);
});

it("keeps the region that was picked last at once, and goes there also if the way back into the old one ends while the player waits", async () => {
  let letGo!: () => void;
  const depart = departure(() => (net.leave = () => new Promise((done) => (letGo = done))), () => {});
  void depart({ play: true }, "asia");
  void depart({ play: true }, "us");
  // At once, as a reload may come before the contract lets them go.
  expect(loaded).toEqual(["asia", "us"]);
  await settle();
  // The old region, as it is kept once somebody is in.
  loaded.push("eu");
  letGo();
  await settle();
  expect(loaded).toEqual(["asia", "us", "eu", "us", { play: true }]);
});
