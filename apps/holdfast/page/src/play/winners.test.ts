import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toBase58 } from "@thruputchain/client";
import { EVERY_MS, LATE_MS, winnersOf } from "./winners.ts";

const key = (n: number) => new Uint8Array(32).fill(n);
const stellar = vi.hoisted(() => ({ passphrase: "Test", asked: [] as string[], read: async (_: string): Promise<{ player: Uint8Array; score: number }[]> => [] }));
vi.mock("@flyby/sdk", () => ({
  openFlyby: async () => ({ status: { network: { passphrase: stellar.passphrase, rpcUrl: "https://rpc.example" } } }),
  readOptions: () => ({}),
}));
vi.mock("@flyby/sdk/bindings/stellar/standings/index.js", () => ({
  Client: class {
    constructor(private readonly of: { contractId: string }) {}
    async standings() {
      stellar.asked.push(this.of.contractId);
      const rows = await stellar.read(this.of.contractId);
      return { result: { unwrap: () => rows } };
    }
  },
}));
vi.mock("../../../../names.ts", () => ({ nameTag: (name: string) => name }));
const named = vi.hoisted(() => ({ in: [] as string[] }));
vi.mock("../link/signIn.ts", () => ({ namedIn: (url: string) => named.in.push(url) }));
vi.mock("../../../../signin.ts", () => ({ pageOf: (address: string) => `https://explorer.example/${address}` }));

class El {
  kids: (El | string)[] = [];
  href?: string;
  append(...k: (El | string)[]) { this.kids.push(...k); }
  replaceChildren(...k: (El | string)[]) { this.kids = k; }
  get text(): string { return this.kids.map((k) => (typeof k === "string" ? k : k.text)).join(" ").replace(/ +/g, " ").trim(); }
  get links(): string[] { return this.kids.flatMap((k) => (typeof k === "string" ? [] : [...(k.href ? [k.href] : []), ...k.links])); }
}
const page = { hidden: false, createElement: () => new El() };
const EU = { name: "eu", title: "Europe", gateway: "https://eu.example", site: "https://eu" }, US = { ...EU, name: "us", title: "US West", gateway: "https://us.example", site: "https://us" };
const shown = () => {
  const box = new El();
  return { box, winners: winnersOf(box as unknown as HTMLElement) };
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", page);
  vi.stubGlobal("fetch", async (url: string) => Response.json({ home: url.includes("us") ? "C-US" : "C-EU", bots: [toBase58(key(2))] }));
  Object.assign(stellar, { passphrase: "Test", asked: [], read: async () => [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const settle = () => vi.advanceTimersByTimeAsync(0);

it("shows the first five of the region's contract on Stellar, computer players marked", async () => {
  stellar.read = async () => [1, 2, 3, 4, 5, 6].map((n) => ({ player: key(n), score: 10 - n }));
  const { box, winners } = shown();
  winners.watch(EU);
  await settle();
  expect(box.text).toContain("Rounds won in Europe See it on Stellar");
  expect(box.links).toEqual(["https://explorer.example/C-EU"]);
  expect(box.text).toContain(`1 ${toBase58(key(1))} 9 2 ${toBase58(key(2))} (bot) 8 3`);
  expect(box.text).toContain(`5 ${toBase58(key(5))} 5`);
  expect(box.text).not.toContain(toBase58(key(6)));
  winners.stop();
  expect(box.text).toBe("");
});

it("shows only the region chosen last, however late another answers", async () => {
  let late!: () => void;
  stellar.read = (home) => (home === "C-US" ? Promise.resolve([]) : new Promise((done) => (late = () => done([{ player: key(1), score: 1 }]))));
  const { box, winners } = shown();
  winners.watch(EU);
  await settle();
  winners.watch(US);
  expect(named.in.slice(-2)).toEqual([EU.gateway, US.gateway]);
  await settle();
  late();
  await settle();
  expect(box.text).toContain("Rounds won in US West");
  expect(box.text).toContain("Nobody has won a round yet.");
  winners.stop();
  const { length } = stellar.asked;
  await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
  expect(stellar.asked).toHaveLength(length);
});

it("stays empty while Stellar does not answer, and keeps what it has if it stops", async () => {
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  let isUp = false;
  stellar.read = async () => {
    if (!isUp) throw new Error("down");
    return [{ player: key(1), score: 1 }];
  };
  const { box, winners } = shown();
  winners.watch(EU);
  await settle();
  expect(box.text).toBe("");
  isUp = true;
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(box.text).toContain(toBase58(key(1)));
  isUp = false;
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(box.text).toContain(toBase58(key(1)));
  expect(warned).toHaveBeenCalledTimes(2);
  winners.stop();
});

it("reads once at a time after going back to a region, and not in a hidden page that has them", async () => {
  const { winners } = shown();
  for (const arena of [EU, US, EU]) winners.watch(arena);
  await settle();
  stellar.asked = [];
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(stellar.asked).toEqual(["C-EU"]);
  page.hidden = true;
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(stellar.asked).toHaveLength(1);
  page.hidden = false;
  winners.stop();
});

it("reads the contract of a new session, and leaves what is the same alone", async () => {
  let home = "C-OLD";
  vi.stubGlobal("fetch", async () => Response.json({ home, bots: [] }));
  const { box, winners } = shown();
  winners.watch(EU);
  await settle();
  const first = box.kids[0];
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(box.kids[0]).toBe(first);
  home = "C-NEW";
  await vi.advanceTimersByTimeAsync(EVERY_MS);
  expect(stellar.asked).toEqual(["C-OLD", "C-OLD", "C-NEW"]);
  expect(box.links).toEqual(["https://explorer.example/C-NEW"]);
  winners.stop();
});

it("has no link where the explorer does not know the network", async () => {
  stellar.passphrase = "Standalone";
  const { box, winners } = shown();
  winners.watch(EU);
  await settle();
  expect(box.links).toEqual([]);
  winners.stop();
});

it("asks again after a question that nothing answers", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let asked = 0;
  vi.stubGlobal("fetch", () => (asked++, new Promise(() => {})));
  const { winners } = shown();
  winners.watch(EU);
  await vi.advanceTimersByTimeAsync(LATE_MS + EVERY_MS);
  expect(asked).toBe(2);
  winners.stop();
});
