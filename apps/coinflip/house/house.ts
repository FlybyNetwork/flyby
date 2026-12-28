// Keeps the bank that takes the other side when nobody waits.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, NotTaken, refill, run, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { load, save } from "../../saved.ts";
import { Coinflip } from "../src/coinflip.ts";

const { bank, fund } = Coinflip.v0_1;
/** It gets this much when it has less than `LOW`. The contract puts a tenth of the bank on one flip at most. */
export const PURSE = 2000n * TOKEN;
export const LOW = 1000n * TOKEN;
const FOREVER = 1n << 60n;
const LOOK_MS = 30_000;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The coin that may take its tokens. */
  app?: string;
}

export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
  const store = () => save(file, saved);
  const { client, status } = flyby;
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const me = wallet.account.address;
  const at = { client, address: engineAddress(app) };
  const { stellar, engine } = status.tokens[0]!;
  const coin = engineAddress(engine);

  async function approve() {
    if (saved.app === app) return;
    // One who was here before may need nothing more.
    await flyby.faucet(me, owner.publicKey()).catch((e) => {
      if (!(e instanceof NotTaken)) throw e;
    });
    await flyby.approve(wallet, coin, at.address, FOREVER);
    await lasting(flyby);
    saved.app = app;
    store();
  }

  async function bring() {
    if (!saved.deposit) {
      if ((await flyby.balance(coin, me)) >= PURSE) return;
      await refill(status.network, owner.publicKey(), PURSE + 10n * TOKEN);
    }
    await flyby.deposit(owner, stellar, me, PURSE, {
      get: () => saved.deposit,
      set: (xdr) => {
        saved.deposit = xdr;
        store();
      },
    });
    for (const end = Date.now() + 90_000; (await flyby.balance(coin, me)) < PURSE; await new Promise((done) => setTimeout(done, 500))) {
      if (Date.now() > end) throw new Error("The deposit did not arrive");
    }
    await lasting(flyby);
    saved.deposit = undefined;
    store();
  }

  /** Fills the bank if it is low. */
  async function act() {
    if ((await bank.view({ ...at, args: undefined })).value >= LOW) return;
    await approve();
    await bring();
    await run(wallet, fund.invocation(at.address, gas(), { amount: PURSE }), fund);
    report({ kind: "stocked", symbol: "XLM" });
  }

  let timer: NodeJS.Timeout | undefined, stopped = false;
  async function keep() {
    await act().catch((e) => report({ kind: "retrying", job: "bank", why: e instanceof Error ? e.message : String(e) }));
    if (!stopped) timer = setTimeout(keep, LOOK_MS);
  }
  const opened = keep();
  return Object.assign(() => {
    stopped = true;
    clearTimeout(timer);
  }, { act, opened });
}
