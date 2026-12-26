// A computer that takes the empty side of a round, so that nobody has to play alone.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, run, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { gather, load, save } from "../../saved.ts";
import { LEAST } from "../src/player.ts";
import { Predict } from "../src/predict.ts";

const { market, pots, stakeOf, result, stake, claim } = Predict.v0_1;
/** The most it stakes on a round. */
export const MOST = 25n * TOKEN;
/** What it brings from Stellar when it has less than `MOST` left. */
const PURSE = 1000n * TOKEN;
const FOREVER = 1n << 60n;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The market that may take its tokens, and the rounds of it that may owe it something. */
  app?: string;
  rounds: string[];
}

type Pair = readonly [bigint, bigint];

/** What it stakes on a round, and on which side: as much as others have on one while the other is empty. */
export function reply([up, down]: Pair, [mineUp, mineDown]: Pair, balance: bigint) {
  if (mineUp || mineDown || !up === !down) return;
  const amount = [up || down, MOST, balance].reduce((a, b) => (a < b ? a : b));
  return amount < LEAST ? undefined : { up: !up, amount };
}

export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed(), rounds: [] }));
  const store = () => save(file, saved);
  const { client, status } = flyby;
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const me = wallet.account.address;
  const at = { client, address: engineAddress(app) };
  const { stellar, engine } = status.tokens[0]!;
  const coin = engineAddress(engine);

  async function fill() {
    if (!saved.deposit) {
      await flyby.faucet(me, owner.publicKey());
      await gather(status.network, owner, PURSE);
    }
    const before = await flyby.balance(coin, me);
    await flyby.deposit(owner, stellar, me, PURSE, {
      get: () => saved.deposit,
      set: (xdr) => {
        saved.deposit = xdr;
        store();
      },
    });
    for (const end = Date.now() + 90_000; (await flyby.balance(coin, me)) <= before; await new Promise((done) => setTimeout(done, 500))) {
      if (Date.now() > end) throw new Error("The deposit did not arrive");
    }
    await lasting(flyby);
    saved.deposit = undefined;
    store();
    report({ kind: "stocked", symbol: "XLM" });
  }

  async function setUp() {
    if (saved.app !== app) {
      await flyby.faucet(me);
      await flyby.approve(wallet, coin, at.address, FOREVER);
      await lasting(flyby);
      Object.assign(saved, { app, rounds: [] });
      store();
    }
    if (saved.deposit || (await flyby.balance(coin, me)) < MOST) await fill();
  }

  async function collect() {
    for (const round of [...saved.rounds]) {
      if (!(await result.view({ ...at, args: { round: BigInt(round) } })).value) continue;
      const mine = (await stakeOf.view({ ...at, args: { round: BigInt(round), player: me } })).value as Pair;
      // Also a lost one, for the contract to forget it.
      if (mine[0] || mine[1]) await run(wallet, claim.invocation(at.address, gas(), { round: BigInt(round) }), claim);
      saved.rounds = saved.rounds.filter((other) => other !== round);
      store();
    }
  }

  async function answer() {
    const now = (await market.view({ ...at, args: undefined })).value;
    if (!now) return;
    const round = now.open;
    const [all, mine, balance] = await Promise.all([
      pots.view({ ...at, args: { round } }),
      stakeOf.view({ ...at, args: { round, player: me } }),
      flyby.balance(coin, me),
    ]);
    const mark = reply(all.value as Pair, mine.value as Pair, balance);
    if (!mark) return;
    // Kept before it is sent, as a stake nobody remembers is never claimed.
    if (!saved.rounds.includes(String(round))) {
      saved.rounds.push(String(round));
      store();
    }
    await run(wallet, stake.invocation(at.address, gas(), { round, ...mark }), stake);
  }

  let isReady = false;
  let busy = false;
  let again = false;
  /** One thing after another, and once more if something happened meanwhile. */
  async function act() {
    if (busy) return void (again = true);
    busy = true;
    try {
      do {
        again = false;
        if (!isReady) await setUp();
        isReady = true;
        await answer();
        await collect();
        if ((await flyby.balance(coin, me)) < MOST && !saved.rounds.length) isReady = false;
      } while (again);
    } catch (e) {
      // Too late for the round, or the session is away. The next event or tick tries again.
      report({ kind: "retrying", why: e instanceof Error ? e.message : String(e) });
    } finally {
      busy = false;
    }
  }
  const unfollow = flyby.follow({ contracts: [at.address], connected: act, take: () => void act() });
  const tick = setInterval(act, 15_000);
  return () => {
    unfollow();
    clearInterval(tick);
  };
}
