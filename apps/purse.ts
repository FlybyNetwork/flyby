// Both ways between the session and Stellar, for one player. Each press moves money once, whatever becomes of the page.

import { blocksIn, engineAddress, type Flyby, fromEngine, openHub, openRpc, refill, refusal } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { type Account, inTurn, toDeposit } from "./account.ts";
import { bringMore, type Steps } from "./deposit.ts";
import { plain, Told } from "./money.ts";
import { past } from "./past.ts";
import type { SignedIn } from "./signin.ts";
import { ENOUGH, STORAGE } from "./storage.ts";
import { entryOf, heldThere, isXlm } from "./trust.ts";
import { isSure, whyNot } from "./why.ts";

const { ExitEvent } = flyby_engine.v0_1;
/** So long a press waits to hear what became of the one before. */
const SETTLES_MS = 15_000;
/** After this long no call can still run, also if the session has forgotten its blocks. */
const OVER_MS = 10 * 60_000;
/** A deposit that got no answer is asked about again after this long. */
const AGAIN_MS = 10_000;
/** How many are kept to be looked at. */
const KEPT = 5;
/** Most ledgers that Stellar's servers look through at once, and one is closed about every five seconds. */
const [LEDGERS, LEDGER_MS] = [9000, 5000];

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export interface Coin {
  symbol: string;
  engine: ContractAddress;
  stellar: string;
}

/** One that left the session, or may have. */
export interface Out {
  id: string;
  symbol: string;
  to: string;
  amount: string;
  /** The session's newest block just before it was sent. */
  from: string;
  at: number;
  /** All that ever went to that address, this one included. Missing until the session is known to have taken it. */
  total?: string;
  isPaid?: boolean;
  /** The transaction that paid it. */
  tx?: string;
}
export const sumOf = ({ amount, symbol }: Pick<Out, "amount" | "symbol">) => `${plain(BigInt(amount))} ${symbol}`;

type Player = Pick<Account, "address" | "account" | "held" | "payOut" | "changed">;

export class Purse {
  readonly coins: Coin[];
  private place: string;
  private comes: string;
  private following = new Set<string>();
  /** Where the browser has no room to keep them. */
  private unkept?: Out[];
  private flyby: Flyby;
  private me: Player;
  private changed: () => void;

  constructor(flyby: Flyby, name: string, me: Player, changed = () => {}) {
    this.flyby = flyby;
    this.me = me;
    this.changed = changed;
    const { hub, operator, tokens } = flyby.status;
    const whose = `${hub}-${operator}-${toBase58(me.address)}`;
    this.coins = tokens.map(({ symbol, engine, stellar }) => ({ symbol, engine: engineAddress(engine), stellar }));
    this.place = `${name}-outs-${whose}`;
    this.comes = `${name}-in-${whose}`;
  }

  private coinOf(symbol: string) {
    return this.coins.find((coin) => coin.symbol === symbol)!;
  }

  /** The last ones that left, the newest first. */
  get outs(): Out[] {
    return this.unkept ?? JSON.parse(localStorage.getItem(this.place) ?? "[]");
  }

  private write(outs: Out[], isNeeded = false) {
    // One that is still open is never pushed out by newer ones.
    const kept = outs.filter((out, i) => i < KEPT || !out.isPaid);
    try {
      localStorage.setItem(this.place, JSON.stringify(kept));
      this.unkept = undefined;
    } catch (e) {
      if (isNeeded) throw new Told("This browser has no room to note where the money goes, so nothing was sent. Clear some site data and try again.", { cause: e });
      this.unkept = kept;
    }
    this.changed();
  }
  private note(id: string, more: Partial<Out>) {
    this.write(this.outs.map((out) => (out.id === id ? { ...out, ...more } : out)));
  }
  private drop(id: string) {
    this.write(this.outs.filter((out) => out.id !== id));
  }

  /** Sends `amount` to an address that the player confirmed, or to their own account what is left if that was all they had. Done once the session took it, and `outs` says when Stellar has paid. */
  async withdraw(coin: Coin, to: string, amount: bigint, step: (text: string) => void = () => {}) {
    const { client } = this.flyby;
    const isOwn = to === this.me.account;
    const id = await inTurn(this.place, async () => {
      for (const earlier of this.outs.filter(({ total }) => !total)) {
        step("Looking up what became of the last one");
        const went = await this.settle(earlier);
        if (went) throw new Told(`The ${sumOf(earlier)} from before did go out, so nothing more was sent. Press again to send this too.`);
        // To their own account nothing can be lost, so they need not wait.
        if (went === undefined && !isOwn) throw new Told(`We don't know yet what became of the ${sumOf(earlier)} from before, so nothing more was sent. Try again in a minute.`);
      }
      await this.fund();
      step("Sending it");
      const out: Out = { id: crypto.randomUUID(), symbol: coin.symbol, to, amount: String(amount), from: "0", at: Date.now() };
      let isNoted = false;
      try {
        const receipt = await this.me.payOut(to, coin.engine, amount, async (sum) => {
          [out.amount, out.from] = [String(sum), String((await client.getChainTip()).blockHeight)];
          this.write([out, ...this.outs.filter(({ id }) => id !== out.id)], !isOwn);
          isNoted = true;
        });
        this.note(out.id, { total: String(ExitEvent.singleFromReceipt(receipt, { address: coin.engine }).fields.total) });
      } catch (e) {
        if (!isNoted) throw e;
        if (isSure(e)) {
          this.drop(out.id);
          throw refusal(e) ? new Told("The session refused it, so nothing was sent. Your money is still here.", { cause: e }) : e;
        }
        console.warn("No answer to the cash-out:", e);
        step("No answer yet. Looking up whether it went out");
        const went = await this.settle(out);
        if (went === undefined) throw new Told(`No answer yet for your ${sumOf(out)}. This page goes on asking, also if you open it again later.`, { cause: e });
        if (!went) throw new Told("It didn't go through, so nothing was sent. Your money is still here. Try again.", { cause: e });
      }
      return out.id;
    }, true);
    if (!id) throw new Told("Your other tab is sending something right now, so nothing was sent from this one. Try again in a moment.");
    void this.follow(id);
    return id;
  }

  /** Gets what calls are paid with, but only if the session says that they have too little: test dollars come along with it. */
  private async fund() {
    const { client } = this.flyby, { address } = this.me;
    try {
      if ((await client.getBalance({ address })).rawBalance < ENOUGH) await this.flyby.faucet(address, undefined, STORAGE);
    } catch (e) {
      console.warn("No new funds:", e);
    }
  }

  /** Whether one without an answer went out after all. Undefined if nobody can say yet. Only for whoever has the turn: then nothing signs
   * it any more, and what was signed runs in the next 100 blocks or never. */
  private async settle(out: Out) {
    const { client, status } = this.flyby;
    const coin = this.coinOf(out.symbol), from = BigInt(out.from);
    const filters = [ExitEvent.filter({ addresses: [coin.engine], topics: { player: this.me.address } })];
    const known = new Set(this.outs.map(({ total, symbol, to }) => `${total} ${symbol} ${to}`));
    let last: bigint | undefined;
    for (const end = Date.now() + SETTLES_MS; ; await pause(300)) {
      try {
        last ??= (await client.getChainTip()).blockHeight + blocksIn(100n, status.blockMs);
        // Before the look, which then has all up to there.
        const { latestIndexedBlockHeight: seen } = await client.getEvents({ filters, limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: from } } });
        const [total] = await past(client, filters, (event) => {
          const fields = ExitEvent.decode(event)?.fields;
          if (!fields || fields.amount !== BigInt(out.amount) || fromEngine(fields.to) !== out.to) return undefined;
          return known.has(`${fields.total} ${out.symbol} ${out.to}`) ? undefined : fields.total;
        }, () => true, Infinity, undefined, from);
        if (total !== undefined) {
          this.note(out.id, { total: String(total) });
          void this.follow(out.id);
          return true;
        }
        if (seen > last) {
          this.drop(out.id);
          return false;
        }
      } catch (e) {
        console.warn("The session does not say what went out:", e);
        if (Date.now() - out.at > OVER_MS) {
          this.drop(out.id);
          return undefined;
        }
      }
      if (Date.now() > end) return undefined;
    }
  }

  /** Waits until Stellar has paid it, for as long as the page is open. */
  private async follow(id: string) {
    if (this.following.has(id)) return;
    this.following.add(id);
    const { network, hub, operator } = this.flyby.status;
    for (let tries = 0; ; tries++) {
      const out = this.outs.find((one) => one.id === id);
      if (!out || out.isPaid) break;
      const token = this.coinOf(out.symbol).stellar;
      try {
        // Both count everything this player ever sent there.
        const { result } = await openHub(network, hub).paid({ operator, token, player: this.me.address, to: out.to });
        if (result >= BigInt(out.total!)) {
          this.note(id, { isPaid: true });
          const tx = await this.paidIn(out, token);
          if (tx) this.note(id, { tx });
          break;
        }
      } catch (e) {
        console.warn("Stellar does not say yet whether it has paid:", e);
      }
      await pause(tries < 60 ? 2000 : 15_000);
    }
    this.following.delete(id);
  }

  /** The transaction that paid it. Undefined if Stellar's servers don't show it. */
  private async paidIn({ to, at, total }: Out, token: string) {
    const { network, hub, operator } = this.flyby.status;
    const rpc = openRpc(network);
    const topics = [[nativeToScVal("cashed_out", { type: "symbol" }), nativeToScVal(operator, { type: "u32" }), nativeToScVal(token, { type: "address" })].map((topic) => topic.toXdr("base64"))];
    const player = this.me.address.join();
    // A server that is behind shows it a little later.
    for (let tries = 0; tries < 5; tries++, await pause(2000)) {
      try {
        const { oldestLedger, latestLedger } = await rpc.getHealth();
        const back = Math.min(LEDGERS, Math.ceil((Date.now() - at) / LEDGER_MS) * 2 + 20);
        const { events } = await rpc.getEvents({ filters: [{ type: "contract", contractIds: [hub], topics }], startLedger: Math.max(oldestLedger, latestLedger - back), limit: 1000 });
        const found = events.find(({ value }) => {
          const it = scValToNative(value) as { player: Uint8Array; to: string; total: bigint };
          return it.to === to && it.total >= BigInt(total!) && Uint8Array.from(it.player).join() === player;
        });
        if (found) return found.txHash;
      } catch (e) {
        console.warn("Stellar does not show the transaction:", e);
      }
    }
    return undefined;
  }

  /** What the player's account on Stellar has of a coin, and how much of that it can send here. */
  async there({ stellar }: Coin) {
    const { network } = this.flyby.status, { account } = this.me;
    const all = await heldThere(network, account, stellar);
    if (account.startsWith("C") || !isXlm(network, stellar)) return { all, free: all };
    const entry = await entryOf(network, account), more = entry?.ext.type === "v1" && entry.ext.v1.ext.type === "v2" ? entry.ext.v1.ext.v2 : undefined;
    // It also reserves for what it pays for others, and not for what others pay for it.
    const kept = toDeposit(0n, (entry?.numSubEntries ?? 0) + (more?.numSponsoring ?? 0) - (more?.numSponsored ?? 0));
    return { all, free: all > kept ? all - kept : 0n };
  }

  /** The deposit on its way, with the sum it is of: whoever finishes it has to ask for the same. */
  private deposit({ symbol }: Coin) {
    const place = `${this.comes}-${this.me.account}-${symbol}`;
    const kept = () => localStorage.getItem(place)?.split(" ") ?? [];
    const deposit = {
      place,
      sum: BigInt(kept()[0] ?? 0),
      get: () => kept()[1],
      set: (xdr?: string) => (xdr ? localStorage.setItem(place, `${deposit.sum} ${xdr}`) : localStorage.removeItem(place)),
    };
    return deposit;
  }

  /** What was approved to come here, in any tab, and has not been seen on the session yet. */
  coming(coin: Coin) {
    return this.deposit(coin).sum;
  }

  /** Brings `amount` from the player's account on Stellar, or without one only goes on with what is on its way. Returns whether this tab saw it come. */
  async bring(who: SignedIn, coin: Coin, amount?: bigint, steps: Steps = {}, fill = refill) {
    const { network } = this.flyby.status;
    const deposit = this.deposit(coin);
    try {
      return await bringMore({
        flyby: this.flyby, me: this.me, who, token: coin.stellar, deposit,
        sum: async (signer, isNew) => {
          const before = this.coming(coin);
          if (!isNew) return (deposit.sum = before);
          if (before) throw new Told(`Your ${plain(before)} ${coin.symbol} from before is still on its way. Add more once it's here.`);
          const { free } = await this.there(coin).catch((e) => {
            console.warn("Could not read the account on Stellar:", e);
            throw new Told("Stellar didn't answer, so nothing was sent. Try again in a moment.");
          });
          if (amount! > free) throw new Told("Your account on Stellar has less than that to send, so nothing was sent.");
          await this.fund();
          // Whoever has a passkey pays no fee.
          if (!("payer" in signer) && !isXlm(network, coin.stellar)) await fill(network, who.address, toDeposit(0n, (await entryOf(network, who.address))?.numSubEntries));
          return (deposit.sum = amount!);
        },
        again: "You can add it again.",
        seen: () => this.me.held(coin.engine),
      }, { ...steps, prepare: amount === undefined ? undefined : steps.prepare ?? (async () => {}) });
    } finally {
      this.changed();
    }
  }

  /** Goes on with all that was on its way when the page was last open. `came` is told what became of each deposit. */
  async resume(who: SignedIn, came: (text: string) => void = () => {}) {
    for (const { id, total, isPaid } of this.outs) if (total && !isPaid) void this.follow(id);
    if (this.outs.some(({ total }) => !total)) void this.settleAll();
    await Promise.all(this.coins.map(async (coin) => {
      for (let sum = this.coming(coin); sum; sum = this.coming(coin)) {
        try {
          if (await this.bring(who, coin)) return came(`${plain(sum)} ${coin.symbol} from Stellar is here.`);
        } catch (e) {
          console.warn("A deposit from before has no end yet:", e);
          if (!this.coming(coin)) return came(whyNot(e));
        }
        await pause(AGAIN_MS);
      }
    }));
  }

  private async settleAll() {
    while (this.outs.some(({ total }) => !total)) {
      await inTurn(this.place, async () => {
        for (const out of this.outs) if (!out.total) await this.settle(out);
      }, true);
      if (this.outs.some(({ total }) => !total)) await pause(AGAIN_MS);
    }
  }
}
