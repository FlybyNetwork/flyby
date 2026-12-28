// Keeps a record of our market on Stellar: makes the contract it is from, lends it to the market, and asks the market
// to save itself there. Anyone else may ask too, and no order waits for any of this.

import { readFileSync } from "node:fs";
import { clientOptions, type Flyby, gas, run, uploadCode } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/exchange/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Exchange } from "../src/exchange.ts";

export const WASM = new URL("../../../contracts/stellar/flyby_exchange.wasm", import.meta.url);
const RECORD = new TextEncoder().encode("market");
/** Seconds between two saves: the contract's own limit, and what is enough while nobody trades. */
const SAVE_S = 60;
const QUIET_S = 600;
const LOOK_MS = 5000;
/** Stellar archives a contract that nobody calls for 30 days. */
const RENEW_MS = 7 * 86_400_000;

export async function makeHome({ status: { network, hub } }: Flyby, owner: Keypair) {
  const wasmHash = await uploadCode(network, owner, readFileSync(WASM));
  const made = await Home.deploy({ hub, owner: owner.publicKey() }, { ...clientOptions(network, owner), wasmHash });
  return (await made.signAndSend()).result.options.contractId;
}

type Kept = Awaited<ReturnType<typeof Exchange.v0_1.kept.view>>["value"];

/** Whether the market has something to tell Stellar. With nobody there that is only what was traded since the last save. */
export function isDue({ tally, record }: Kept, now: number, isAlone = false) {
  const past = record ? now - Number(record.saved) : 0;
  return past > (tally.lots ? SAVE_S : isAlone ? Infinity : QUIET_S);
}

/** What it asks of Stellar itself. */
export const stellarOf = ({ status: { network, operator } }: Flyby, owner: Keypair, contractId: string, app: ContractAddress) => {
  const home = new Home({ ...clientOptions(network, owner), contractId });
  return {
    open: async () => void (await (await home.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result,
    renew: async () => void (await (await home.market()).signAndSend({ force: true })),
  };
};

export function startSaver(flyby: Flyby, wallet: ReturnType<Flyby["wallet"]>, app: ContractAddress, home: string, stellar: ReturnType<typeof stellarOf>, report: (event: Record<string, unknown>) => void, isAlone = () => false) {
  const { kept, save } = Exchange.v0_1;
  let renewed = 0;
  /** Tries in a row that brought no record and no save. */
  let vain = 0;
  const look = async () => {
    const { value } = await kept.view({ client: flyby.client, address: app, args: undefined });
    if (!value.record) {
      vain++;
      // One that Stellar has lent already is on its way here, or on its way back.
      if (await flyby.record(home, RECORD)) return;
      await flyby.hasRoom();
      await stellar.open();
      return report({ kind: "lent", home });
    }
    if (isDue(value, Date.now() / 1000, isAlone())) await run(wallet, save.invocation(app, gas()), save);
    vain = 0;
    if (Date.now() < renewed + RENEW_MS) return;
    renewed = Date.now();
    await stellar.renew();
  };
  let isOver = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  const turn = async () => {
    await look().catch((e) => {
      vain++;
      report({ kind: "retrying", job: "save to Stellar", why: e instanceof Error ? e.message : String(e) });
    });
    // Each time later, up to an hour: a transaction on Stellar has a price.
    if (!isOver) next = setTimeout(turn, Math.min(LOOK_MS * 2 ** vain, 3_600_000));
  };
  void turn();
  return () => {
    isOver = true;
    clearTimeout(next);
  };
}
