import { Keypair, scValToNative, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { addressOf, blocksIn, type ContractSigner, engineAddress, type Flyby, friendbot, gas, NotTaken, openRpc, refill, refusal, run, type StellarSigner, TOKEN, toEngine } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { blockHeight, type ContractAddress, isThruputError, toBase58 } from "@thruputchain/client";
import { type Arrival, type Places, SHORT } from "./arrival.ts";
import { keptAt } from "./kept.ts";
import { Told, xlm } from "./money.ts";
import { playAs } from "./names.ts";
import { onlyTheirs } from "./passkey.ts";
import { fund, STORAGE } from "./storage.ts";
import { inTime, tied } from "./trust.ts";
import { brief, know, playsFor } from "./who.ts";

/** How a player pays: from a throwaway account of this page, a wallet, or a passkey's account. */
export type How = "test" | "wallet" | "passkey";

/** Beside its own reserve, an account pays the fee of its deposit. */
const FEES = TOKEN;
const RESERVE = TOKEN / 2n;
/** What an account that holds this many other things needs to deposit `sum`. */
export const toDeposit = (sum: bigint, holds = 0) => sum + FEES + RESERVE * BigInt(2 + holds);
/** The same for one that Stellar has told of. */
export const toDepositFrom = (entry: Parameters<typeof tied>[0], sum: bigint) => sum + FEES + tied(entry);
/** After this long, no payment that a wallet was asked for can still land. */
const TOO_OLD_MS = 15 * 60_000;
/** So long a call that sends money can run once it is signed, in blocks of 10 ms, as for any other call. */
const CALL_BLOCKS = 300n;
/** A signed call as the session knows it, and the blocks it can run in: after `from` and up to `until`. */
export interface Call { hash: string; from: string; until: string }
/** What the faucet gave, or may have given, is waited for this long, however often the page is opened again. */
export const COMES_MS = 120_000;
/** After this long it is said that it takes longer. */
const SLOW_MS = 10_000;

const last = new Map<string, Promise<unknown>>();
/** One after the other in all tabs, or where a browser has no locks, as on a page without https, in this one. Gives what the work
 * gives. With `ifFree` it does nothing if another tab is at it, and gives nothing. It waits for other tabs for `ms` at most, if that is
 * given, and throws then: a browser may let one sleep. */
export function inTurn<T>(name: string, work: () => Promise<T>, ifFree?: false, ms?: number): Promise<T>;
export function inTurn<T>(name: string, work: () => Promise<T>, ifFree: boolean): Promise<T | undefined>;
export function inTurn<T>(name: string, work: () => Promise<T>, ifFree = false, ms?: number): Promise<T | undefined> {
  if (navigator.locks) return navigator.locks.request(name, ms ? { signal: AbortSignal.timeout(ms) } : { ifAvailable: ifFree }, async (lock) => (lock ? await work() : undefined));
  const mine = (last.get(name) ?? Promise.resolve()).then(work);
  last.set(name, mine.catch(() => {}));
  return mine;
}
/** What the faucet gives at once, at most. */
const MOST_XLM = 1000n * TOKEN;
/** So many times what a player starts with an app may take, before it is let take more. */
export const TIMES = 10n;
/** So long after that failed it is not tried again. */
const RENEW_AGAIN_MS = 60_000;
/** So long it waits for another tab that is at it. */
const RENEW_WAIT_MS = 10_000;

/** What the faucet gave, or may have given, is not here after all that time. */
export class Late extends Told {
  constructor() {
    super("Your test XLM hasn't come in two minutes. Try again to ask for it once more.");
  }
}

/** The faucet said that it gives nothing. */
class Refused extends Error {}

/** The wallet's account has too little for a deposit. */
export class TooLittle extends Told {
  constructor() {
    super("Your account on Stellar has too little XLM for this deposit. Add some and try again.");
  }
}

export interface AccountOptions {
  /** Names what is kept in the browser. */
  name: string;
  /** XLM a player starts with, in its smallest unit. */
  start: bigint;
  /** With less XLM than this a player has nothing to play with, and `start` brings more. 1 XLM unless said otherwise. */
  least?: bigint;
  /** Tokens the app takes from the player. */
  spends: ContractAddress[];
}

type Older = ReturnType<Flyby["wallet"]>;
const behindOf = ({ account }: Older, engine: string) => `${engine}-${toBase58(account.address)}`;

/** A player with a session key and a throwaway Stellar account, both kept in this
 * browser. A wallet's account can take the place of the throwaway one. */
export class Account {
  readonly address: ContractAddress;
  protected stellar: Keypair;
  protected flyby: Flyby;
  protected wallet: ReturnType<Flyby["wallet"]>;
  protected app: ContractAddress;
  private options: AccountOptions;
  private coin: ContractAddress;
  private deposits: string;
  private chosenAt: string;
  private askedAt: string;
  private queue: Promise<unknown> = Promise.resolve();
  /** From when on what the app may take of a token can be brought back again. */
  private renewAt = new Map<string, number>();
  /** The tokens that this page has seen the app allowed to take. */
  private wasLet = new Set<string>();
  protected since = 0n;
  /** What each key that was put aside had here at the last reading, for each token. Without an amount the session hasn't told it yet. */
  readonly behind = new Map<string, { token: string; amount?: bigint }>();

  constructor(flyby: Flyby, app: ContractAddress, options: AccountOptions) {
    const { name } = options;
    const { stellar, engine } = keys(`${name}-test-keys`);
    // Or a browser that runs out of room may drop the only key to what is on the session.
    void navigator.storage?.persist?.().catch(() => {});
    this.options = options;
    this.flyby = flyby;
    this.app = app;
    this.coin = engineAddress(flyby.status.tokens[0]!.engine);
    this.deposits = `${name}-deposit-${options.start}-${flyby.status.hub}-${flyby.status.operator}`;
    this.chosenAt = `${name}-account-${flyby.status.hub}`;
    this.askedAt = `${name}-asked-${flyby.status.hub}`;
    this.stellar = Keypair.fromRawEd25519Seed(stellar);
    this.wallet = flyby.wallet(engine);
    this.address = this.wallet.account.address;
    playAs(flyby, this.wallet);
    gathers = () => void this.gather();
    gathers();
  }

  /** Brings here what keys that were put aside in this browser still have, as nobody plays with them any more. They are kept all the same: a
   * bet of theirs may still pay. */
  private async gather() {
    for (const { wallet, engine } of this.putAside()) {
      const amount = await this.readBehind(wallet, engine);
      if (!amount) continue;
      try {
        const { receipt } = await run(wallet, ERC20.v0_1.transfer.invocation(engineAddress(engine), gas(), { receiver: this.address, amount }));
        this.behind.delete(behindOf(wallet, engine));
        this.changed(receipt.blockHeight);
      } catch (e) {
        console.warn("What an older key has stays with it for now:", e);
        // Another tab may have brought it, and one without an answer may have come all the same.
        await this.readBehind(wallet, engine);
      }
    }
  }
  /** Each key that was put aside, with each token. */
  private putAside() {
    return olderKeys(this.options.name).flatMap((seed) => {
      try {
        const wallet = this.flyby.wallet(seed), isMine = toBase58(wallet.account.address) === toBase58(this.address);
        return isMine ? [] : this.flyby.status.tokens.map(({ engine }) => ({ wallet, engine }));
      } catch (e) {
        console.warn("An older key can't be used:", e instanceof Error ? e.name : "");
        return [];
      }
    });
  }
  /** Reads anew what they have, and forgets what they had. */
  async askBehind() {
    this.behind.clear();
    await Promise.all(this.putAside().map(({ wallet, engine }) => this.readBehind(wallet, engine)));
  }
  private async readBehind(wallet: Older, engine: string) {
    const place = behindOf(wallet, engine), now: { token: string; amount?: bigint } = { ...this.behind.get(place), token: engine };
    this.behind.set(place, now);
    try {
      return (now.amount = await this.flyby.balance(engineAddress(engine), wallet.account.address));
    } catch (e) {
      console.warn("The session doesn't say what an older key has:", e);
    }
  }

  /** For a loop of the page, before it asks: see `flyby.turn`. */
  turn() {
    return this.flyby.turn();
  }

  /** The wallet's account, if the player chose one. */
  get chosen() {
    return localStorage.getItem(this.chosenAt) ?? undefined;
  }

  /** The player's own account on Stellar: that of whoever signed in. Money goes there unless they confirm another address. */
  get account() {
    return owner() ?? this.chosen ?? this.stellar.publicKey();
  }

  /** The place in this browser for something of this player alone. What an app kept at `place` for its only player moves
   * there. If there is something already, `both` makes one of the two, and without it the earlier one stays where it is. */
  protected mine(place: string, both?: (mine: string, earlier: string) => string) {
    const mine = `${place}-${toBase58(this.address)}`;
    const earlier = localStorage.getItem(place);
    if (earlier === null) return mine;
    const now = localStorage.getItem(mine);
    if (now === null || both) {
      localStorage.setItem(mine, now === null ? earlier : both!(now, earlier));
      localStorage.removeItem(place);
    }
    return mine;
  }

  private kept(account: string) {
    const place = `${this.deposits}-${account}`;
    return {
      get: () => localStorage.getItem(place),
      set: (xdr?: string) => (xdr ? localStorage.setItem(place, xdr) : localStorage.removeItem(place)),
    };
  }

  /** The balance changed in this block, so no older one will do from now on. */
  changed(block: bigint) {
    if (block > this.since) this.since = block;
  }

  async balance() {
    const asked = localStorage.getItem(this.coming);
    const now = await this.flyby.balance(this.coin, this.address, this.since);
    // The gift is here, if it was asked for before this was read.
    if (now >= this.least && asked && asked === localStorage.getItem(this.coming)) localStorage.removeItem(this.coming);
    return now;
  }

  /** Forgets the account's deposit once it is no longer on its way: the session has it, or Stellar refused it or takes it no more. Other
   * money that came first says nothing about that, and the deposit goes on then instead of a second one. */
  private async clearDeposit(account: string) {
    const kept = this.kept(account), xdr = kept.get();
    if (!xdr) return;
    const { network, port } = this.flyby.status;
    const isOver = async () => {
      let tx: Transaction;
      try {
        tx = TransactionBuilder.fromXdr(xdr, network.passphrase) as Transaction;
      } catch {
        // It could not be sent either.
        return true;
      }
      const found = await openRpc(network).getTransaction(Array.from(tx.hash(), (byte) => byte.toString(16).padStart(2, "0")).join(""));
      if (found.status === "FAILED") return true;
      // As long as whoever sends it allows for a server that is behind.
      if (found.status !== "SUCCESS") return found.latestLedgerCloseTime > Number(tx.timeBounds!.maxTime) + 30;
      const { value: next } = await FlybyPort.v0_1.nextArrival.view({ client: this.flyby.client, address: engineAddress(port), args: undefined });
      return next > (scValToNative(found.returnValue!) as bigint);
    };
    if ((await isOver()) && kept.get() === xdr) kept.set();
  }

  /** Whether the app holds more of this player's than their balances show, for apps that take wallets. */
  protected async inPlay() {
    return false;
  }

  private async holds() {
    // Before the balances, which have what leaves the app meanwhile.
    if (await this.inPlay()) return true;
    const held = this.options.spends.map((token) => this.flyby.balance(token, this.address, this.since));
    return (await Promise.all(held)).some((amount) => amount >= TOKEN);
  }

  /** Whether a view failed because the contract is gone. One that is there can fail with the same error. */
  protected async isGone(app: ContractAddress, e: unknown) {
    return isThruputError(e, "contractViewFailed") && this.flyby.client.getContractDeployment({ address: app }).then(({ deployment }) => !deployment, () => false);
  }

  private async mayTake(token: ContractAddress) {
    const args = { owner: this.address, spender: this.app };
    return (await ERC20.v0_1.allowance.view({ client: this.flyby.client, address: token, args })).value;
  }

  /** What the app may still take of a token. That is `TIMES` as much as they `start` with, or all they hold if that is more. It is brought
   * back there behind this, once half of it is used up or they hold more than it, so that play never stops for it, and also where it is far more. */
  async allowed(token = this.coin, start = this.options.start) {
    if (!start) return this.mayTake(token);
    const name = toBase58(token), read = async () => {
      const [may, held] = await Promise.all([this.mayTake(token), this.flyby.balance(token, this.address, this.since)]);
      const most = start * TIMES > held ? start * TIMES : held;
      // Before the first time, `start` does it.
      if (may > 0n) this.wasLet.add(name);
      const isOff = this.wasLet.has(name) && (may < (held > most / 2n ? held : most / 2n) || may > 2n * most);
      return { may, more: isOff ? most - may : 0n };
    };
    const { may, more } = await read();
    if (more && Date.now() > (this.renewAt.get(name) ?? 0)) {
      this.renewAt.set(name, Number.POSITIVE_INFINITY);
      // Read again, as another tab may have done it: a call only adds or takes away. The player's calls don't wait for that tab.
      const renew = async () => {
        const { more } = await read();
        if (more) await this.flyby.approve(this.wallet, token, this.app, more);
      };
      void inTurn(`${this.options.name}-allowance-${toBase58(this.address)}-${name}`, () => this.inTurn(renew), false, RENEW_WAIT_MS).then(() => this.renewAt.delete(name), (e) => {
        console.warn("What the app may take stays as it is:", e);
        this.renewAt.set(name, Date.now() + RENEW_AGAIN_MS);
      });
    }
    return may;
  }

  /** Whether the app may take what a player starts with. If not, `start` lets it. */
  async approved() {
    const allowed = await Promise.all(this.options.spends.map((token) => this.allowed(token)));
    return allowed.every((amount) => amount >= this.options.start);
  }

  /** Marks an account that had test money. */
  private get given() {
    return `${this.options.name}-given-${this.flyby.status.hub}-${this.flyby.status.operator}-${toBase58(this.address)}`;
  }

  /** With less than this, a press for test money brings more. */
  protected get least() {
    return this.options.least ?? TOKEN;
  }

  /** They have test money now, or had it. No more comes unasked. */
  protected had() {
    localStorage.setItem(this.given, "yes");
  }

  /** Keeps when the faucet was asked for XLM, from before it is until the XLM is here, or the faucet refused. */
  private get coming() {
    return `${this.options.name}-xlm-coming-${this.flyby.status.hub}-${this.flyby.status.operator}-${toBase58(this.address)}`;
  }

  /** For the sign-in: the test money that a new player starts with. Once they had it, more comes only if they ask. */
  arrival(beside: HTMLElement): Arrival {
    const long: Places = [["Friendbot", "Stellar's test faucet"], ["Stellar", brief(this.stellar.publicKey())], ["Flyby", "Your balance"]];
    return {
      beside,
      amount: Number(this.options.start / TOKEN),
      text: (amount) => `${xlm(BigInt(amount) * TOKEN)} XLM`,
      isHere: async () => {
        if (localStorage.getItem(this.given)) return true;
        if ((await this.balance()) < this.least) return false;
        this.had();
        return true;
      },
      bring: async (at, say, isPressed) => {
        let way = SHORT;
        at(0, way);
        await this.start((step) => {
          if (step === 1) at(1, way);
          if (step === 3) at(way.length - 1, way);
        }, () => {}, undefined, () => at(0, (way = long)), { say, isPressed });
        this.had();
      },
    };
  }

  /** Puts test money in play, from a wallet or a passkey's account if there is one; `at` is told each step
   * as it starts, `sent` the deposit's transaction. A step an earlier try finished is
   * not done again. Without a wallet it comes from the faucet at once, or if that has none, from Stellar: then `far` is told.
   * `isPressed` is for a person's own press only: if a gift is `Late`, the faucet is asked once more. */
  start(
    at: (step: number) => void, sent: (hash: string) => void, wallet?: StellarSigner | ContractSigner, far = () => {},
    { say = () => {}, isPressed = false }: { say?: (text: string) => void; isPressed?: boolean } = {},
  ): Promise<void> {
    // Not when its turn comes: another tab may have been told only then that the gift is late.
    const pressed = isPressed ? Date.now() : 0;
    // Of two tabs the second finds the money there. A wallet may take minutes to answer, and nobody waits for that.
    return wallet ? this.putIn(at, sent, far, wallet) : inTurn(`${this.deposits}-${toBase58(this.address)}`, () => this.putIn(at, sent, far, undefined, () => this.stocked(pressed, say)));
  }

  /** Test XLM from the faucet's stock on the session. False if it gives none. Once it gave some, or nobody knows whether it did, this
   * only looks for it. After `COMES_MS` a new press asks again: if both come then, that is one gift too many. */
  private async stocked(pressed: number, say: (text: string) => void) {
    let asked = Number(localStorage.getItem(this.coming));
    // Also if this device's clock was set back since.
    const isLate = (now: number) => Math.abs(now - asked) > COMES_MS;
    if (!asked || (pressed && isLate(pressed))) {
      localStorage.setItem(this.coming, String((asked = Date.now())));
      const isOff = !navigator.onLine;
      const isRefused = await this.flyby.faucet(this.address, undefined, STORAGE, Number(this.options.start / TOKEN)).then((gave) => !gave, (e) => {
        // Nothing can have left a browser that was offline before and after.
        if (isOff && !navigator.onLine) {
          localStorage.removeItem(this.coming);
          throw e;
        }
        if (!(e instanceof NotTaken)) return void console.warn("No answer from the faucet:", e);
        localStorage.removeItem(this.coming);
        throw new Refused("The faucet gave nothing", { cause: e });
      });
      if (isRefused) {
        localStorage.removeItem(this.coming);
        return false;
      }
    }
    for (let isSlow = false; (await this.balance()) < this.least; ) {
      if (isLate(Date.now())) throw new Late();
      if (Date.now() - asked > SLOW_MS && !isSlow) {
        isSlow = true;
        say("Your test XLM takes longer than usual, up to two minutes");
      }
      await new Promise((done) => setTimeout(done, isSlow ? 500 : 50));
    }
    this.had();
    return true;
  }

  private async putIn(
    at: (step: number) => void, sent: (hash: string) => void, far: () => void, wallet?: StellarSigner | ContractSigner,
    stocked = async () => false,
  ) {
    const { start } = this.options;
    const { network } = this.flyby.status;
    const from = wallet ?? this.stellar;
    const account = addressOf(from);
    at(0);
    let isSaid = true;
    await Promise.all([account, this.chosen ?? account].map((one) => inTime(this.clearDeposit(one)).catch((e) => {
      isSaid = false;
      console.warn("Nobody knows whether a deposit is still on its way:", e);
    })));
    const stellar = openRpc(network);
    // A contract is not listed as an account; a passkey's was made and filled just before.
    const contract = !!wallet && "payer" in wallet;
    const isThere = async () => contract || stellar.getAccount(account).then(() => true, () => false);
    const allow = async () => {
      for (const token of this.options.spends) {
        if ((await this.mayTake(token)) < start) await this.flyby.approve(this.wallet, token, this.app, start * TIMES);
      }
    };
    // It can leave only to an account that is there, as that of whoever signed in, and this page's own is made on the long way.
    // Test money that may still be on its way waits for Stellar, and the faucet doesn't. It is kept, so it goes on later.
    if (!wallet && owner() && start <= MOST_XLM && (!isSaid || !this.kept(account).get())) {
      const isHere = (await this.balance()) >= this.least;
      if (isHere) {
        this.had();
        await fund(this.flyby, this.address).catch((e) => console.warn("No new funds:", e));
      }
      const isGiven = isHere || (await stocked().catch(async (e) => {
        if (!(e instanceof Refused) || !(await isThere())) throw e instanceof Refused ? e.cause : e;
        console.warn("No XLM from the faucet:", e.cause);
        return false;
      }));
      if (isGiven) {
        at(3);
        return allow();
      }
    }
    far();
    const exists = await isThere();
    const storage = fund(this.flyby, this.address).catch((e) => {
      // One who was here before may need nothing more, and the next steps tell if not.
      if (!exists) throw e;
      console.warn("No new funds:", e);
    });
    // Beside the deposit, as it takes only the session: that the app may take the money.
    const allowing = storage.then(allow);
    allowing.catch(() => {});
    await Promise.all([storage, exists ? undefined : friendbot(network, account)]);
    // Asked before the balance, as its arrival ends the wait for it.
    const coming = !!this.chosen
      && (!!this.kept(this.chosen).get() || Date.now() - Number(localStorage.getItem(this.askedAt)) < TOO_OLD_MS);
    const empty = (await this.balance()) < this.least;
    // Only now, as a cash-out to an account that does not exist would fail.
    if (wallet) localStorage.setItem(this.chosenAt, account);
    // What came from the wallet, or still may, goes back there, whatever it was traded for.
    else if (this.chosen && !coming && !(await this.holds())) localStorage.removeItem(this.chosenAt);
    const kept = this.kept(account);
    at(1);
    if (empty) {
      const token = this.flyby.status.tokens[0]!.stellar;
      if (wallet && !contract && !kept.get()) {
        const entry = await stellar.getAccountEntry(account);
        if (entry.balance < toDepositFrom(entry, start)) throw new TooLittle();
      }
      // The page's own account is used up after some hundred lost deposits.
      if (!wallet && exists && !kept.get()) await refill(network, account, toDeposit(start));
      let end = Number.POSITIVE_INFINITY;
      let arrived = false;
      // The wallet may answer late, and other money may arrive first and end what is kept.
      if (wallet) localStorage.setItem(this.askedAt, String(Date.now()));
      let signed = !!kept.get();
      const watched = { get: kept.get, set: (xdr?: string) => ((signed = !!xdr), kept.set(xdr)) };
      const answered = () => wallet && localStorage.removeItem(this.askedAt);
      const deposit = this.flyby.deposit(from, token, this.address, start, watched).then((hash) => {
        answered();
        know(this.options.name, account);
        sent(hash);
        if (!arrived) at(2);
        end = Date.now() + 90_000;
      });
      deposit.catch(() => {
        end = 0;
        if (!signed) answered();
      });
      const arrival = (async () => {
        while ((await this.balance()) < this.least) {
          if (Date.now() > end) throw new Error("The deposit has not arrived");
          await new Promise((done) => setTimeout(done, 200));
        }
        arrived = true;
      })();
      deposit.then(() => arrival).then(() => this.clearDeposit(account)).catch(() => {});
      // Stellar's servers can be slow to show a deposit the session has already.
      await Promise.race([arrival, deposit.then(() => arrival)]);
    }
    at(3);
    await allowing;
  }

  /** What this player holds of a token on the session. */
  held(token = this.coin) {
    return token === this.coin ? this.balance() : this.flyby.balance(token, this.address, this.since);
  }

  /** Sends `amount` of a token to an address that the player confirmed. `before` is told how much and by which call, once that is signed. If it
   * throws, nothing is sent. It asks nothing of Stellar, so that nobody has to wait for that. */
  payOut(to: string, token: ContractAddress, amount: bigint, before: (sum: bigint, call: Call) => Promise<void>) {
    return this.inTurn(async () => {
      const { client, status } = this.flyby;
      const send = async (sum: bigint) => {
        const { blockHeight: from } = await client.getChainTip(), until = from + blocksIn(CALL_BLOCKS, status.blockMs);
        let no: { why: unknown } | undefined;
        // The last moment before it leaves.
        const onSigned = async (hash: Uint8Array) => {
          try {
            onlyTheirs(to);
            await before(sum, { hash: toBase58(hash), from: String(from), until: String(until) });
          } catch (why) {
            no = { why };
            throw why;
          }
        };
        const executeAndWait: typeof this.wallet.executeAndWait = ({ expiryBlocks: _, ...call }, wait) =>
          this.wallet.executeAndWait({ ...call, blockExpiryHeight: blockHeight(until) } as never, { ...wait, onSigned });
        const { receipt } = await run({ ...this.wallet, executeAndWait }, FlybyToken.v0_1.exit.invocation(token, gas(), { to: toEngine(to), amount: sum }))
          .catch((e) => { throw no ? no.why : e; });
        this.changed(receipt.blockHeight);
        return receipt;
      };
      const held = await this.held(token);
      if (held < amount) throw new Told("You have less than that here by now, so nothing was sent.");
      try {
        return await send(amount);
      } catch (e) {
        // A refusal surely sent nothing, and a call of another tab may have come first. Whoever sends all they have to themselves wants the rest too.
        if (!refusal(e) || amount < held || to !== this.account) throw e;
        const left = await this.held(token);
        if (!left || left >= amount) throw e;
        return send(left);
      }
    });
  }

  /** Sends one call to the app; a refusal has the name the contract gives it. */
  protected call(invocation: Parameters<typeof run>[1], method: Parameters<typeof run>[2], timeoutMs?: number) {
    return this.inTurn(() => this.callNow(invocation, method, timeoutMs));
  }

  /** The same beside whatever else is on its way, for one that cannot wait: a cash-out can take a while. */
  protected async callNow(invocation: Parameters<typeof run>[1], method: Parameters<typeof run>[2], timeoutMs?: number) {
    const { receipt } = await run(this.wallet, invocation, method, timeoutMs);
    this.changed(receipt.blockHeight);
  }

  /** One after another: two in one block would clash over the balance. */
  protected inTurn<T>(send: () => Promise<T>) {
    const sent = this.queue.then(send);
    this.queue = sent.catch(() => {});
    return sent;
  }
}

/** Two secret keys of the player, made on the first visit and kept in this browser under `<app>-test-keys`, or for whoever
 * signed in. */
export function keys(place: string) {
  const { stellar, engine } = JSON.parse(playerKeys(place, () => {
    const secret = () => [...crypto.getRandomValues(new Uint8Array(32))];
    return JSON.stringify({ stellar: secret(), engine: secret() });
  }));
  return { stellar: Uint8Array.from(stellar), engine: Uint8Array.from(engine) };
}

/** An app keeps the keys that nobody has signed in for at one of these. */
const FREE = ["-test-keys", "-test-key"];
const placeOf = (app: string, account: string) => `${app}-keys-${account}`;
/** Whether this browser has what an account played with. */
export const hasKeys = (app: string, account: string) => !!keptAt(placeOf(app, account));

/** The keys that this page plays with, by the place they were asked for. */
const inUse = new Map<string, string>();
/** Counts how often an account has got the keys that nobody had. */
const countOf = (app: string) => localStorage.getItem(`${app}-claims`);
/** How often that was when this page read its keys. */
const before = new Map<string, string | null>();
/** The app and the account that they belong to, once someone signed in. */
let claimed: { app: string; account: string } | undefined;
const owner = () => claimed?.account;
/** Collects what put-aside keys still have, for whoever plays on this page now. */
let gathers = () => {};

/** What the browser had no room for yet, and has to come before the keys are read: whoever plays may get other ones by it. */
let unclaimed: (() => void) | undefined;
export const claimLater = (claims: () => void) => { unclaimed = claims; };
/** Throws while there is still no room for it. */
function settleClaim() {
  unclaimed?.();
  unclaimed = undefined;
}

/** The player's keys as an app writes them: those of whoever signed in, or those at `free` that nobody has yet, made with
 * `fresh` if there are none. For apps that do not use `Account`; `free` is `<app>-test-key` or `<app>-test-keys`. */
export function playerKeys(free: string, fresh: () => string) {
  settleClaim();
  const isOurs = claimed && FREE.some((end) => free === claimed!.app + end);
  const place = isOurs ? placeOf(claimed!.app, claimed!.account) : free;
  // Another tab may have moved them since, and this page goes on with those it began with.
  const played = inUse.get(free);
  if (played !== undefined) {
    // Where all was cleared, this page has the only copy.
    if (localStorage.getItem(place) === null && !Object.values(localStorage).includes(played)) localStorage.setItem(place, played);
    return played;
  }
  let text = localStorage.getItem(place);
  if (text === null) localStorage.setItem(place, (text = fresh()));
  inUse.set(free, text);
  for (const end of FREE) if (free.endsWith(end)) before.set(free, countOf(free.slice(0, -end.length)));
  return text;
}

/** Throws if the player of this page has no keys yet and the browser no room to keep any. */
export function roomForKeys() {
  settleClaim();
  tryRoom();
}
/** The same, with a sign-in that waits for room left alone. An app has a browser's storage to itself. */
export function tryRoom() {
  const isTheirs = (place: string) => (claimed ? place === placeOf(claimed.app, claimed.account) : FREE.some((end) => place.endsWith(end)));
  if (Object.keys(localStorage).some(isTheirs)) return;
  localStorage.setItem("room", "0".repeat(500));
  localStorage.removeItem("room");
}

const isTaken = (app: string, text: string) => Object.keys(localStorage).some((key) => key.startsWith(placeOf(app, "")) && localStorage.getItem(key) === text);

/** The session keys that were put aside for whoever plays now. */
export function olderKeys(app: string) {
  const whose = [owner() ?? "guest", "guest"].map((one) => `${app}-older-${one}-`);
  return Object.entries(localStorage).filter(([place]) => whose.some((start) => place.startsWith(start))).flatMap(([place, text]) => {
    try {
      return [Uint8Array.from(JSON.parse(text as string).engine as number[])];
    } catch (e) {
      console.warn(`Could not read ${place}:`, e instanceof Error ? e.name : "");
      return [];
    }
  });
}
/** Puts keys that no other place has aside, as what they hold on Stellar would be out of reach for good. */
function putAside(app: string, text: string, whose = owner() ?? "guest") {
  const place = `${app}-older-${whose}`;
  localStorage.setItem(`${place}-${Object.keys(localStorage).filter((key) => key.startsWith(place)).length}`, text);
}
/** Has the keys that this page plays with outlast it, also where all was cleared and another tab has made others since. */
export function saveKeys(app: string) {
  for (const end of FREE) {
    const text = inUse.get(app + end);
    if (text !== undefined && !Object.values(localStorage).includes(text)) putAside(app, text);
  }
}

/** Whether other tabs have given the keys that this page plays with to an account, or put others in their place. */
export function isOutdated(app: string) {
  return FREE.some((end) => {
    const text = inUse.get(app + end);
    if (text === undefined) return false;
    const now = localStorage.getItem(claimed ? placeOf(app, claimed.account) : app + end);
    if (now !== null) return now !== text;
    // An account has them or had them, unless all was cleared: then this page has the only copy.
    const count = countOf(app);
    return !claimed && count !== null && count !== before.get(app + end);
  });
}

/** Gives the keys that nobody has to an account that has none in this browser yet. True if the page can go on with the keys
 * it plays with, false if the account's are others, and the page has to start over with those. With `goesAlong` the keys that
 * the page plays with replace the account's. */
export function claim(app: string, account: string, goesAlong = false) {
  const [theirs, places] = [placeOf(app, account), FREE.map((end) => app + end)];
  // Where all was cleared, only this page still has them.
  if (!claimed && !isOutdated(app)) for (const free of places) if (inUse.has(free)) localStorage.setItem(free, inUse.get(free)!);
  for (const free of places) {
    const text = localStorage.getItem(free);
    if (text === null) continue;
    const taken = isTaken(app, text);
    const older = localStorage.getItem(theirs);
    if (!taken && (older === null || (goesAlong && inUse.get(free) === text))) {
      if (older !== null) putAside(app, older, account);
      localStorage.setItem(theirs, text);
    }
    // Written before it is removed, so a crash between the two leaves a copy, which nobody else may have.
    if (!taken && localStorage.getItem(theirs) !== text) continue;
    localStorage.setItem(`${app}-claims`, String(Number(countOf(app)) + 1));
    localStorage.removeItem(free);
  }
  const playing = FREE.map((end) => inUse.get(app + end)).find((text) => text !== undefined);
  if (playing !== undefined && playing !== localStorage.getItem(theirs)) return false;
  claimed = { app, account };
  playsFor(account);
  gathers();
  return true;
}
