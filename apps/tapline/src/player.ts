import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, type Flyby, gas, type Kept, openRpc, run } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import type { ContractAddress } from "@thruputchain/client";
import { COLUMNS, XLM } from "./market.ts";
import { Tapline, tapline } from "./tapline.ts";
import { decodeTap } from "./taps.ts";

const KEY = "tapline-test-keys";
const START = 100n * XLM;

export const STEPS = [
  "Make a test account on Stellar",
  "Deposit 100 test XLM",
  "Wait for it to reach the game",
  "Let the game take your stakes, up to 100,000 test XLM",
];

/** A player with a throwaway Stellar account and a session key, both kept in this browser. */
export class Player {
  readonly address: ContractAddress;
  readonly stellar: Keypair;
  private flyby: Flyby;
  private wallet: ReturnType<Flyby["wallet"]>;
  private app: ContractAddress;
  private coin: ContractAddress;
  private deposit: Kept;
  private queue: Promise<unknown> = Promise.resolve();
  private since = 0n;

  constructor(flyby: Flyby, app: ContractAddress) {
    const { stellar, engine } = keys();
    this.flyby = flyby;
    this.app = app;
    this.coin = engineAddress(flyby.status.tokens[0]!.engine);
    const place = `tapline-deposit-${flyby.status.hub}-${flyby.status.operator}`;
    this.deposit = {
      get: () => localStorage.getItem(place),
      set: (xdr) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
    };
    this.stellar = Keypair.fromRawEd25519Seed(stellar);
    this.wallet = flyby.wallet(engine);
    this.address = this.wallet.account.address;
  }

  /** The balance changed in this block, so no older one will do from now on. */
  changed(block: bigint) {
    if (block > this.since) this.since = block;
  }

  async balance() {
    const now = await this.flyby.balance(this.coin, this.address, this.since);
    // The deposit is here, so the next one is a new one.
    if (now >= XLM) this.deposit.set();
    return now;
  }

  /** What the game may still take from the balance as stakes. */
  async allowed() {
    const args = { owner: this.address, spender: this.app };
    return (await ERC20.v0_1.allowance.view({ client: this.flyby.client, address: this.coin, args })).value;
  }

  /** This player's latest taps, oldest first, and what became of them. */
  async history() {
    const { TapEvent, SettleEvent } = tapline.v0_1;
    const { client } = this.flyby;
    type Seen = { event: NonNullable<ReturnType<typeof decodeTap>>; block: bigint };
    const read = async (kind: typeof TapEvent | typeof SettleEvent, enough: (oldest: Seen, newest: Seen) => boolean) => {
      const filters = [kind.filter({ addresses: [this.app], topics: { player: this.address } })];
      const start = { order: "descending", anchor: { kind: "atEnd" } } as const;
      const seen: Seen[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof client.getEvents>> = await client.getEvents(
          cursor ? { filters, cursor } : { filters, start },
        );
        for (const { event, blockHeight } of page.events) {
          const decoded = decodeTap(event);
          if (decoded) seen.push({ event: decoded, block: blockHeight });
        }
        cursor = page.nextCursor;
      } while (!(seen.length && enough(seen.at(-1)!, seen[0]!)) && cursor);
      return seen;
    };
    // Two minutes back from the newest one, which may be for a column well ahead.
    let since: bigint | undefined;
    const taps = await read(TapEvent, ({ event }, newest) => {
      since = newest.event.fields.column - 24n;
      return event.fields.column < since - BigInt(COLUMNS);
    });
    const recent = taps.filter(({ event }) => event.fields.column >= since!).reverse();
    // Read after the taps, so one settled meanwhile counts as settled.
    const settlements = recent.length ? await read(SettleEvent, ({ block }) => block < recent[0]!.block) : [];
    return [recent, settlements].map((seen) => seen.map(({ event }) => event));
  }

  /** Puts test money in play; `at` is told each step as it starts, `sent` the
   * deposit's transaction. A step an earlier try finished is not done again. */
  async start(at: (step: number) => void, sent: (hash: string) => void) {
    at(0);
    const exists = await openRpc(this.flyby.status.network)
      .getAccount(this.stellar.publicKey())
      .then(() => true, () => false);
    await this.flyby.faucet(this.address, exists ? undefined : this.stellar.publicKey()).catch((e) => {
      // One who was here before may need nothing more, and the next steps tell if not.
      if (!exists) throw e;
      console.warn("No new funds:", e);
    });
    at(1);
    if ((await this.balance()) < XLM) {
      const token = this.flyby.status.tokens[0]!.stellar;
      let end = Number.POSITIVE_INFINITY;
      let arrived = false;
      const deposit = this.flyby.deposit(this.stellar, token, this.address, START, this.deposit).then((hash) => {
        sent(hash);
        if (!arrived) at(2);
        end = Date.now() + 90_000;
      });
      deposit.catch(() => (end = 0));
      const arrival = (async () => {
        while ((await this.balance()) < XLM) {
          if (Date.now() > end) throw new Error("The deposit has not arrived");
          await new Promise((done) => setTimeout(done, 200));
        }
        arrived = true;
      })();
      // Stellar's servers can be slow to show a deposit the session has already.
      await Promise.race([arrival, deposit.then(() => arrival)]);
    }
    at(3);
    if ((await this.allowed()) < START) {
      await this.flyby.approve(this.wallet, this.coin, this.app, START * 1000n);
    }
  }

  tap(column: number, row: number, stake: bigint, least: bigint) {
    const args = { column: BigInt(column), row: BigInt(row), stake, least };
    const { tap } = Tapline.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, tap.invocation(this.app, gas(), args), tap);
      this.changed(receipt.blockHeight);
    });
  }

  cashOut() {
    return this.inTurn(async () => {
      const amount = await this.balance();
      const { receipt } = await this.flyby.withdraw(this.wallet, this.coin, this.stellar.publicKey(), amount);
      this.changed(receipt.blockHeight);
      return amount;
    });
  }

  /** One after another: two in one block would clash over the balance. */
  private inTurn<T>(send: () => Promise<T>) {
    const sent = this.queue.then(send);
    this.queue = sent.catch(() => {});
    return sent;
  }
}

function keys() {
  const saved = localStorage.getItem(KEY);
  if (saved) {
    const { stellar, engine } = JSON.parse(saved);
    return { stellar: Uint8Array.from(stellar), engine: Uint8Array.from(engine) };
  }
  const fresh = {
    stellar: crypto.getRandomValues(new Uint8Array(32)),
    engine: crypto.getRandomValues(new Uint8Array(32)),
  };
  localStorage.setItem(
    KEY,
    JSON.stringify({ stellar: [...fresh.stellar], engine: [...fresh.engine] }),
  );
  return fresh;
}
