// Runs a Holdfast arena through a public Flyby gateway: deploys the game once and opens its room. After that the
// game needs no host. The keys of its computer players are made and funded here, for whoever plays them.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { type Signs, silent } from "../../alive.ts";
import { keepRenewed, renew } from "../../renew.ts";
import { openRoom, type Room, WASM } from "../../room.ts";
import { load, save } from "../../saved.ts";
import { SEATS } from "../src/game.ts";
import { Holdfast } from "../src/holdfast.ts";

const CODE = new URL("../../../contracts/engine/holdfast.rv32a", import.meta.url);

/** `isMatch` opens an arena for computer players alone: one for every seat, and the contract knows them as any other player, so their wins count. */
export async function startHost(flyby: Flyby, file: string, report: (event: Record<string, unknown>) => void, isMatch = false, signs: Signs = silent) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Room & { since?: string }>(file, () => ({ stellar: seed(), engine: seed(), bots: Array.from({ length: isMatch ? SEATS : SEATS - 1 }, seed) }));
  const bots = saved.bots.map((key) => flyby.wallet(Buffer.from(key, "hex")).account.address);
  // Kept with the app's address, and unknown of one that was there before.
  if (!saved.app) saved.since = new Date().toISOString();
  const { home, app, code } = await openRoom(flyby, saved, () => save(file, saved), report, {
    code: CODE,
    more: [WASM],
    start: (home) => (at) =>
      Holdfast.v0_1.initialize.invocation(at, gas(), { config: { port: engineAddress(flyby.status.port), home, bots: isMatch ? [] : bots } }),
  });
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  return { app, home, code, since: saved.since, bots: bots.map(toBase58), stop: keepRenewed(() => renew(flyby.status.network, owner, [home]), report, signs) };
}
