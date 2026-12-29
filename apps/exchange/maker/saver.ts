// Keeps a record of our market on Stellar: makes the contract it is from, lends it to the market, and asks the market
// to save itself there. Anyone else may ask too.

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
/** The longest wait after a look that failed, and after a transaction on Stellar, which has a price. */
const AGAIN_MS = 120_000;
const DEAR_MS = 3_600_000;
/** Stellar archives a contract that nobody calls for 30 days. */
const RENEW_MS = 7 * 86_400_000;

export async function makeHome({ status: { network, hub, tokens } }: Flyby, owner: Keypair) {
  const [base, quote] = ["XLM", "TESTUSD"].map((symbol) => tokens.find((t) => t.symbol === symbol)!.stellar) as [string, string];
  const wasmHash = await uploadCode(network, owner, readFileSync(WASM));
  const made = await Home.deploy({ hub, owner: owner.publicKey(), base, quote }, { ...clientOptions(network, owner), wasmHash });
  return (await made.signAndSend()).result.options.contractId;
}

type Kept = Awaited<ReturnType<typeof Exchange.v0_1.kept.view>>["value"];

/** Whether the market has something to tell Stellar. With nobody there that is only what was traded since the last save. */
export function isDue({ tally, record }: Kept, now: number, isAlone = false) {
  const past = record ? now - Number(record.saved) : 0;
  return past > (tally.lots ? SAVE_S : isAlone ? Infinity : QUIET_S);
}

/** What it asks of Stellar itself, one after the other `inTurn` with what else its owner sends, and whether the session still wants a record from there. */
export const stellarOf = ({ url, status: { network, operator } }: Flyby, owner: Keypair, contractId: string, app: ContractAddress, inTurn = <T>(send: () => Promise<T>) => send()) => {
  const home = new Home({ ...clientOptions(network, owner), contractId });
  return {
    isClosing: async () => ((await (await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) })).json()) as { closing?: boolean }).closing === true,
    open: () => inTurn(async () => void (await (await home.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result),
    renew: () => inTurn(async () => void (await (await home.market()).signAndSend({ force: true }))),
  };
};

export interface SaverOptions {
  wallet: ReturnType<Flyby["wallet"]>;
  app: ContractAddress;
  home: string;
  stellar: ReturnType<typeof stellarOf>;
  /** Whether this market had the record before, also in an earlier run. If it is gone then, its owner took it home. */
  hadIt: boolean;
  /** Notes that it has it. */
  came: () => void;
  isAlone?: () => boolean;
  /** Whether a deposit of its owner is signed and not through yet. Anything sent before it would take its number. */
  isPaying?: () => boolean;
  report: (event: Record<string, unknown>) => void;
}

export function startSaver(flyby: Flyby, { wallet, app, home, stellar, hadIt, came, isAlone, isPaying, report }: SaverOptions) {
  const { kept, save } = Exchange.v0_1;
  // Not at once: its owner may have a deposit from before a restart to send, and a renewal would take that one's number.
  let renewAt = Date.now() + DEAR_MS;
  let had = hadIt;
  /** Looks in a row that failed, and times in a row that the record was lent and did not come. */
  let [failed, lent] = [0, 0];
  /** Returns how long to wait. */
  const look = async () => {
    const { value } = await kept.view({ client: flyby.client, address: app, args: undefined });
    if (!value.record) {
      if (had || (await stellar.isClosing())) return AGAIN_MS;
      // One that Stellar has lent already is on its way here, or on its way back.
      if (await flyby.record(home, RECORD)) return Math.min(LOOK_MS * 2 ** lent, AGAIN_MS);
      await flyby.hasRoom();
      if (isPaying?.()) return LOOK_MS;
      const wait = Math.min(LOOK_MS * 2 ** ++lent, DEAR_MS);
      await stellar.open().then(() => report({ kind: "lent", home }), (e) => failing(e));
      return wait;
    }
    if (!had) came();
    [had, lent] = [true, 0];
    if (isDue(value, Date.now() / 1000, isAlone?.())) await run(wallet, save.invocation(app, gas()), save);
    if (Date.now() < renewAt || isPaying?.()) return LOOK_MS;
    renewAt = Date.now() + DEAR_MS;
    await stellar.renew();
    renewAt = Date.now() + RENEW_MS;
    return LOOK_MS;
  };
  const failing = (e: unknown) => report({ kind: "retrying", job: "save to Stellar", why: e instanceof Error ? e.message : String(e) });
  let isOver = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  const turn = async () => {
    const wait = await look().then((ms) => ((failed = 0), ms), (e) => {
      failing(e);
      return Math.min(LOOK_MS * 2 ** ++failed, AGAIN_MS);
    });
    if (!isOver) next = setTimeout(turn, wait);
  };
  void turn();
  return () => {
    isOver = true;
    clearTimeout(next);
  };
}
