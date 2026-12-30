// Players who tap on a thread of their own, as those in their own browsers do. Signing takes a while, and on the test's thread it would
// hold up the prices, which are too old for a tap after half a second.

import { setTimeout as sleep } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import { type ContractAddress, Ed25519Signer } from "@thruputchain/client";
import { connect, gas, openWallet, run } from "@flyby/sdk";
import { Tapline } from "../../apps/tapline/src/tapline.ts";

const { url, seeds, stake } = workerData as { url: string; seeds: Uint8Array[]; stake: bigint };
const { tap } = Tapline.v0_1;
const client = await connect(url);
const players = seeds.map((seed) => openWallet(client, Ed25519Signer.fromSeed(seed)));

/** Each player taps all squares of a wave at once, and those of the next a second later. */
parentPort!.once("message", async (waves: { app: ContractAddress; column: bigint; row: bigint }[][]) => {
  const taps = await Promise.all(waves.map(async (squares, wave) => {
    await sleep(wave * 1000);
    return Promise.all(players.flatMap((player) => squares.map(({ app, column, row }) =>
      run(player, tap.invocation(app, gas(), { column, row, stake, least: 0n }), tap).then(() => undefined, String))));
  }));
  parentPort!.postMessage(taps.flat());
});
parentPort!.postMessage("ready");
