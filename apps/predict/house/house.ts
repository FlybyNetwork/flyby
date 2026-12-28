// Fills the bank that takes the other side of every bet. Bets need no program to end: the contract's timer does that.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, NotTaken, refill, run, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { load, save } from "../../saved.ts";
import { fund as supply } from "../../storage.ts";
import { Predict } from "../src/predict.ts";
import { Predict as Rounds } from "../src/rounds.ts";

const { bank, fund } = Predict.v0_1;
const { market, result, stakeOf, claim } = Rounds.v0_1;
/** The bank gets this much when it has less than `LOW` on no bet. The contract puts a tenth of that on one bet at most.
 * As much as this program brought when it still bet, so that a deposit it had under way is ended here. */
export const PURSE = 1000n * TOKEN;
export const LOW = 2000n * TOKEN;
/** So often an hour at most, as its XLM comes from Friendbot, which every app here needs. */
export const MOST = 10;
const HOUR_MS = 3_600_000;
const FOREVER = 1n << 60n;
const LOOK_MS = 5000;
/** After a filling that failed, as also one that fails may take from the faucet. */
const AGAIN_MS = 60_000;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The market that may take its tokens. */
  app?: string;
  /** When it filled the bank in the last hour. */
  fills?: number[];
  /** What it had on rounds, in the market before this one. */
  stakes: { app: string; round: string }[];
}

export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed(), stakes: [] }));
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

  let [told, next] = [0, 0];
  /** Fills the bank if it is low. */
  async function act() {
    const { value: free } = await bank.view({ ...at, args: undefined }).catch((e: Error) => {
      throw e.message.includes("unknown selector") ? new Error("This market still has the contract with rounds, whose bets nobody covers any more. Run deploy.ts with --replace", { cause: e }) : e;
    });
    if (free >= LOW) return;
    const fills = (saved.fills ?? []).filter((time) => time > Date.now() - HOUR_MS);
    if (fills.length >= MOST) {
      if (told !== fills[0]) report({ kind: "holding back", why: `It filled the bank ${MOST} times in an hour`, until: new Date((told = fills[0]!) + HOUR_MS).toISOString() });
      return;
    }
    if (Date.now() < next) return;
    next = Date.now() + AGAIN_MS;
    await approve();
    await bring();
    await run(wallet, fund.invocation(at.address, gas(), { amount: PURSE }), fund);
    next = 0;
    saved.fills = [...fills, Date.now()];
    store();
    report({ kind: "stocked", symbol: "XLM" });
  }

  const retrying = (job: string) => (e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });

  /** Collects its own stake on a round of the market before, if that can be done yet. */
  async function claimOne(one: Saved["stakes"][number]) {
    const from = { client, address: engineAddress(one.app) }, args = { round: BigInt(one.round) };
    const open = (await market.view({ ...from, args: undefined })).value?.open ?? 0n;
    const [up, down] = (await stakeOf.view({ ...from, args: { ...args, player: me } })).value;
    const isOver = !!(await result.view({ ...from, args })).value;
    if (up || down) {
      // The timer has yet to end it.
      if (!isOver) return;
      await run(wallet, claim.invocation(from.address, gas(), args), claim);
      await lasting(flyby);
    } else if (!isOver && args.round >= open) {
      // A stake on it may still come.
      return;
    }
    saved.stakes = saved.stakes.filter((other) => other !== one);
    store();
  }

  /** So that what is left there is only players'. */
  async function collect() {
    for (const one of saved.stakes) await claimOne(one).catch(retrying(`collect ${one.round}`));
  }

  const jobs = { bank: act, calls: () => supply(flyby, me), collect };
  let timer: NodeJS.Timeout | undefined, stopped = false;
  async function keep() {
    for (const [job, work] of Object.entries(jobs)) {
      await work().catch(retrying(job));
    }
    if (!stopped) timer = setTimeout(keep, LOOK_MS);
  }
  const opened = keep();
  return Object.assign(() => {
    stopped = true;
    clearTimeout(timer);
  }, { opened });
}
