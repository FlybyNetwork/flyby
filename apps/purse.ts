// Both ways between the session and Stellar, for one player. Each press moves money once, whatever becomes of the page.

import { dueTo, engineAddress, type Flyby, lasting, needsTokens, NotTaken, oldestKept, openHub, openRpc, playerOf, refill, refusal, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, nativeToScVal, type Operation, scValToNative, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { type ContractAddress, fromBase58, toBase58, UnsupportedRpcValue } from "@thruputchain/client";
import { type Account, type Call, inTurn, keys, olderKeys, toDeposit, toDepositFrom } from "./account.ts";
import { bringMore, type Steps } from "./deposit.ts";
import { MAKE_ROOM, plain, Told } from "./money.ts";
import type { SignedIn } from "./signin.ts";
import { ENOUGH, STORAGE } from "./storage.ts";
import { entryOf, heldThere, isXlm } from "./trust.ts";
import type { Left } from "./wayout.ts";
import { isSure, unanswered, whyNot } from "./why.ts";

const { ExitEvent } = flyby_engine.v0_1;
/** So long a press waits to hear what became of it or of the one before, and a look that nobody waits for. */
const [SETTLES_MS, LOOKS_MS] = [15_000, 3000];
/** Nobody has found out for so long, and the player may know more than this page. */
const OLD_MS = 10 * 60_000;
/** A deposit that got no answer, or an earlier session's hub, is asked about again after this long. */
const AGAIN_MS = 10_000;
/** Of an earlier session, those that ended are kept for so long. */
const PILED_MS = 7 * 86_400_000;
/** A hub that had nothing for the player isn't asked again for so long, and one that had nothing then either for a day. As the player opens the panel
 * it's asked all the same, but for what it said just now. */
const EMPTY_MS = 60 * 60_000, STILL_EMPTY_MS = 86_400_000, RECENT_MS = 2 * 60_000;
/** Three at a time, so that many sessions before don't ask Stellar all at once. */
const rows = [0, 0, 0].map(() => Promise.resolve());
const inThrees = (work: () => Promise<void>) => {
  const done = rows.shift()!.then(work);
  rows.push(done.catch(() => {}));
  return done;
};
/** How many are kept to be looked at. */
const KEPT = 5;
/** The XLM that an account can't send here: what it keeps for itself, and the fee. */
const staysOn = (entry: Awaited<ReturnType<typeof entryOf>>) => (entry ? toDepositFrom(entry, 0n) : toDeposit(0n));
/** Most ledgers that Stellar's servers look through at once, and one is closed about every five seconds. */
const [LEDGERS, LEDGER_MS] = [9000, 5000];
/** And the most events that they give at once. */
const PER_PAGE = 1000;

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
  /** Its contract on Stellar. Missing from before it was kept. */
  token?: string;
  to: string;
  amount: string;
  at: number;
  /** All that were signed for it, noted before they were sent. One is signed again only after the one before surely didn't run. */
  calls: Call[];
  /** All that ever went to that address, this one included. Missing until the session is known to have taken it. */
  total?: string;
  isPaid?: boolean;
  /** It surely never ran. */
  isBack?: boolean;
  /** The operator was closed for good before the hub paid it, and the hub counts less for the player than that. */
  isOver?: boolean;
  /** The session has let go of the blocks that would tell what became of it. */
  isGone?: boolean;
  /** The transaction that paid it. */
  tx?: string;
  /** The player hasn't seen yet what became of it: whoever presses then may only mean to send that one again. Only `saw` ends this. */
  isUntold?: boolean;
  /** Whether a page has said how it ended. Missing from before there was this, when `isUntold` had to do for it. */
  isSaid?: boolean;
}
/** All of an amount in the words of the apps' headers. */
export function amountOf(amount: bigint, symbol: string) {
  if (symbol !== "TESTUSD") return `${plain(amount)} ${symbol}`;
  const [whole, part = ""] = plain(amount).split(".");
  return `$${BigInt(whole!).toLocaleString("en")}.${part.padEnd(2, "0")}`;
}
export const sumOf = ({ amount, symbol }: Pick<Out, "amount" | "symbol">) => amountOf(BigInt(amount), symbol);

/** Whether nobody knows yet if it went out. */
export const isUnknown = ({ total, isBack }: Out) => !total && !isBack;
export const hasEnd = ({ isPaid, isBack, isOver }: Out) => !!(isPaid || isBack || isOver);
/** And that for so long that the player may put an end to it. */
export const isOld = (out: Out) => isUnknown(out) && (!!out.isGone || Date.now() - out.at > OLD_MS);

/** All that the call's player ever sent where it sent something, as its receipt says. */
const totalOf = (receipt: Parameters<typeof ExitEvent.singleFromReceipt>[0], { engine }: Coin) => String(ExitEvent.singleFromReceipt(receipt, { address: engine }).fields.total);

/** Said of a withdrawal or a deposit that may have left without an answer, which has its end told later. Whatever else `withdraw`
 * throws surely moved nothing. `bring` also throws, as it is, what Stellar can't say any more whether it landed. */
export class NoWord extends Told {
  /** The withdrawal it is about. */
  out?: Out;
}
const noWord = (out: Out, text: string) => Object.assign(new NoWord(text), { out });
/** Said while another tab is at it, and only until there is news. */
export class Elsewhere extends Told {}

/** Said of one from before that this press found to have left. */
export class Before extends Told {
  out: Out;
  constructor(out: Out) {
    super(`The ${sumOf(out)} from before did go out, so nothing more was sent. Press again to send this too.`);
    this.out = out;
  }
}

/** For a deposit pressed while one is on its way, which nobody should mistake for it. */
export const stillComing = (sum: bigint, symbol: string) => new Told(`Your ${amountOf(sum, symbol)} from before is still on its way. Add more once it's here.`);

/** For what failed before anything was signed: only then can a page that is offline say for sure that nothing left. */
export const unsent = (e: unknown) => navigator.onLine === false && !(e instanceof Told) ? new Told("You're offline, so nothing was sent. Connect and try again.", { cause: e }) : e;

type Player = Pick<Account, "address" | "account" | "held" | "payOut" | "changed">;

const STAYS = `This browser has no room to note which session that was, so the line stays. ${MAKE_ROOM}`;
interface Sum { symbol: string; sum: bigint }

export class Purse {
  readonly coins: Coin[];
  private place: string;
  private comes: string;
  private following = new Set<string>();
  /** The deposits that this page goes on with by itself. */
  private bringing = new Set<string>();
  private isSettling = false;
  private isAsking = false;
  private asked?: Promise<void>;
  /** Has its end told by its own press. */
  private sending?: string;
  /** What this tab's player sees, whatever another one has said since: those that they know the end of, and those that nobody could tell yet.
   * A press counts only while that still holds. */
  private heard: Set<string>;
  private open = new Map<string, Out>();
  /** Those that this page has looked for once at least. */
  private looked = new Set<string>();
  /** Where the browser has no room to keep them. */
  private unkept = new Map<string, Out>();
  private flyby: Flyby;
  private name: string;
  private me: Player;
  private changed: () => void;
  /** Told what became of a deposit from before, and of which coin. */
  private came?: (text: string, symbol: string) => unknown;
  /** Told once, in all tabs together, of each withdrawal that Stellar has paid, or that surely never left. As with `came`, `false` says that
   * nobody was there to hear it. */
  private over: (out: Out) => unknown;
  /** How much has arrived of those that come in parts. */
  readonly arrived = new Map<string, bigint>();
  /** The player's sessions before this one, as far as there is something of them. What is open there is shown and followed, and has no say in
   * anything new. */
  readonly before: Purse[];
  private isBefore: boolean;
  /** Of a session before: whether its hub lets players leave by themselves, which older ones don't. Undefined until Stellar has said so. */
  canLeave?: boolean;
  private counted?: { at: number; listed: string; sums: Sum[]; older: { seed: Uint8Array<ArrayBuffer>; sums: Sum[] }[] };
  /** Cuts the pause before it's asked again. */
  private wake = () => {};
  /** Where it's kept when its hub had nothing for the player, and how long it isn't asked again. */
  private empty: string;
  private isSaved = false;
  private file: string;
  private lists: string;

  constructor(flyby: Flyby, name: string, me: Player, changed = () => {}, over: (out: Out) => unknown = () => {}, isBefore = false) {
    this.flyby = flyby;
    this.name = name;
    this.me = me;
    this.changed = changed;
    this.over = over;
    this.isBefore = isBefore;
    const { hub, operator, tokens } = flyby.status;
    const whose = `${hub}-${operator}-${toBase58(me.address)}`;
    this.coins = tokens.map(({ symbol, engine, stellar }) => ({ symbol, engine: engineAddress(engine), stellar }));
    this.place = `${name}-outs-${whose}`;
    this.comes = `${name}-in-${whose}`;
    this.file = `${name}-file-${whose}`;
    this.lists = `${name}-tokens-${hub}-${operator}`;
    this.empty = `${name}-empty-${whose}`;
    this.heard = new Set(this.outs.filter((out) => !isUnknown(out) && !out.isUntold).map(({ id }) => id));
    // The note of a session's tokens and the mark of the test money that `Account` gave are there also if nothing is on its way. The note doesn't say who played.
    // Keys that were put aside played too.
    const theirs = [toBase58(me.address), ...(isBefore ? [] : olderKeys(name)).map((seed) => toBase58(engineAddress(playerOf(Keypair.fromRawEd25519Seed(seed).rawPublicKey()))))];
    const sessions = Object.keys(localStorage).flatMap((key) => {
      const [, what, hub, operator, ...whose] = key.startsWith(`${name}-`) ? /^(outs|in|more-\d+|back|given|tokens)-(\w+)-(\d+)(?:-(\w+))?(?:-(\w+))?/.exec(key.slice(name.length + 1)) ?? [] : [];
      return (what === "tokens" || whose.some((one) => theirs.includes(one))) && (hub !== flyby.status.hub || Number(operator) !== flyby.status.operator) ? `${hub}-${operator}` : [];
    });
    this.before = isBefore ? [] : [...new Set(sessions)].map((one) => {
      const [hub, operator] = one.split("-");
      const old = new Purse({ ...flyby, status: { ...flyby.status, hub: hub!, operator: Number(operator) } }, name, me, () => this.changed(), (out) => this.over(out), true);
      // The list doesn't show those that ended and were said, so they don't pile up.
      for (const out of old.outs) if (hasEnd(out) && !out.isOver && (out.isSaid ?? !out.isUntold) && Date.now() - out.at > PILED_MS) old.drop(out.id);
      return old;
    });
  }

  private coinOf(symbol: string) {
    return this.coins.find((coin) => coin.symbol === symbol)!;
  }
  /** The tokens of this session, as a page noted them while it ran. */
  private get noted() {
    return localStorage.getItem(this.lists)?.split(" ") ?? [];
  }
  /** The contract on Stellar of what one is of. */
  tokenOf(out: Out): string | undefined {
    return out.token ?? (this.from(out) ?? this).known(this.coinOf(out.symbol));
  }
  /** Each session has test dollars of its own, so without a note only XLM's contract is known of an earlier one. */
  private known({ stellar }: Coin) {
    if (!this.isBefore || isXlm(this.flyby.status.network, stellar)) return stellar;
    const dollars = this.noted.filter((token) => !isXlm(this.flyby.status.network, token));
    return dollars.length === 1 ? dollars[0] : undefined;
  }
  /** The contract of what a deposit on its way brings, also as the kept call to the hub names it. */
  private brings(coin: Coin): string | undefined {
    const xdr = this.deposit(coin).get(), known = this.known(coin);
    if (known || !xdr) return known;
    try {
      const { func } = (TransactionBuilder.fromXdr(xdr, this.flyby.status.network.passphrase) as Transaction).operations[0] as Operation.InvokeHostFunction;
      return func.type === "hostFunctionTypeInvokeContract" ? scValToNative(func.invokeContract.args[2]!) as string : undefined;
    } catch (e) {
      console.warn("Could not read a kept deposit:", e);
      return undefined;
    }
  }

  /** What the file for leaving this session names. All of its tokens are known only if a page noted them while it ran. */
  get session(): Left {
    const { network, hub, operator } = this.flyby.status;
    if (!this.isBefore) return this.flyby;
    const xlm = this.coins.map(({ stellar }) => stellar).filter((token) => isXlm(network, token));
    const all = new Set([...xlm, ...this.noted, ...this.outs.flatMap((out) => this.tokenOf(out) ?? []), ...this.coins.flatMap((coin) => this.brings(coin) ?? [])]);
    return { status: { network, hub, operator, tokens: [...all].map((stellar) => ({ stellar })) }, ...(all.size < this.coins.length && { partial: true }) };
  }
  /** Whether that names all of its tokens, as far as this browser can tell. */
  get isWhole() {
    return !this.session.partial;
  }
  /** Whether the player has it, saved in any tab. */
  get hasFile() {
    return this.isSaved || !!localStorage.getItem(this.file);
  }
  /** The player has just saved it. */
  saved() {
    this.isSaved = true;
    try {
      localStorage.setItem(this.file, "saved");
    } catch (e) {
      console.warn("This browser has no room to note it:", e);
    }
    this.changed();
  }
  /** What the panel has lines for of this session before: withdrawals without an end, and deposits that nobody can tell of. */
  get listed() {
    return [...this.outs.filter((out) => !hasEnd(out) || out.isOver).map(({ id }) => id), ...this.unclear.map(({ place }) => place)].join();
  }
  /** What this session's hub counted for the player and their account as it was last asked. Undefined until it has answered, and once something of it has ended or was removed since. */
  get due() {
    return this.counted?.listed === this.listed ? this.counted.sums : undefined;
  }
  /** The same for each of the player's keys that were put aside, if it has something there. */
  get older() {
    return this.due ? this.counted!.older : [];
  }
  /** Asks the hubs of the sessions before what the player still has there, where that isn't known, and once more as the player opens the panel or comes back to it.
   * As they log out, what was known is forgotten first. Done once all have answered. */
  async lookBefore(why?: "opened" | "back" | "out") {
    await Promise.all(this.before.map((old) => {
      if (why) old.wake();
      const [at = 0, ms = 0] = (localStorage.getItem(old.empty) ?? "").split(" ").map(Number), age = Date.now() - at;
      // What a hub had since counts for more.
      if (!old.listed && (old.counted?.at ?? 0) <= at && age >= 0 && age < (why === "opened" || why === "out" ? RECENT_MS : ms)) return void (old.counted = { at, listed: "", sums: [], older: [] });
      if (why === "out") old.counted = undefined;
      if (!old.due || why === "opened" || (why && Math.abs(Date.now() - old.counted!.at) > RECENT_MS)) return old.asksHub();
    }));
  }
  private asksHub() {
    return this.isAsking ? this.asked : (this.asked = this.asks());
  }
  private async asks() {
    const { network, hub, operator } = this.flyby.status;
    this.isAsking = true;
    for (let wait = AGAIN_MS; this.isAsking; ) {
      const { listed } = this;
      try {
        await inThrees(async () => {
          const { simulation } = await openHub(network, hub).standing({ operator });
          const error = !simulation ? "none" : "error" in simulation ? simulation.error : "";
          // An older hub lacks the function. Anything else may pass.
          if (error && !error.includes("MissingValue")) throw new Error(error);
          this.canLeave = !error;
          const tokens = this.canLeave ? this.session.status.tokens.map(({ stellar }) => stellar) : [];
          const count = async (whose: Parameters<typeof dueTo>[1]) => (await dueTo({ network, hub, operator, tokens }, whose))
            .flatMap(({ token, amount }) => (amount > 0n ? [{ symbol: isXlm(network, token) ? "XLM" : "TESTUSD", sum: amount }] : []));
          const [seed, others] = [keys(`${this.name}-test-keys`).engine, olderKeys(this.name)];
          const older = await Promise.all(others.filter((one) => `${one}` !== `${seed}`).map(async (seed) => ({ seed, sums: await count({ seed }) })));
          this.counted = { at: Date.now(), listed, sums: await count({ seed, to: this.me.account }), older: older.filter(({ sums }) => sums.length) };
        });
        this.isAsking = !this.due;
      } catch (e) {
        console.warn("Stellar does not say what the hub of an earlier session has:", e);
        await Promise.race([pause(wait), new Promise<void>((done) => { this.wake = done; })]);
        wait = Math.min(2 * wait, 60_000);
      }
    }
    if (this.due?.length || this.older.length) localStorage.removeItem(this.empty);
    else if (!this.listed && (this.isWhole || !this.canLeave)) {
      const at = Number(localStorage.getItem(this.empty)?.split(" ")[0] ?? NaN);
      this.tryNote(this.empty, `${Date.now()} ${Date.now() - at >= EMPTY_MS ? STILL_EMPTY_MS : EMPTY_MS}`);
    }
    this.changed();
  }
  /** Whether the browser had room for it. */
  private tryNote(place: string, text: string) {
    try {
      localStorage.setItem(place, text);
      return true;
    } catch (e) {
      console.warn(`This browser has no room to note ${place}:`, e);
      return false;
    }
  }

  /** Whether the browser had no room for its record, which is gone with the page then. */
  isUnkept(out: Out): boolean {
    return this.unkept.has(out.id) || this.before.some((old) => old.isUnkept(out));
  }

  /** The last ones that left, the newest first. Each is kept by itself: a tab may not have another one's newest yet, and would write a list back
   * without it. */
  get outs(): Out[] {
    const start = `${this.place}-`;
    const kept = Object.keys(localStorage).filter((key) => key.startsWith(start) && !this.unkept.has(key.slice(start.length)))
      .flatMap((key) => localStorage.getItem(key) ?? []).map((text) => JSON.parse(text) as Out);
    return [...kept, ...this.unkept.values()].sort((a, b) => b.at - a.at);
  }

  /** Those of the sessions before too, which come last. */
  get all(): Out[] {
    return [...this.outs, ...this.before.flatMap(({ outs }) => outs)];
  }

  private keep(out: Out, isNeeded = false) {
    this.put(hasEnd(out) && !hasEnd(this.now(out, {})) ? { ...out, isSaid: false } : out, isNeeded);
    this.tellEnds();
    this.changed();
  }
  private put(out: Out, isNeeded = false) {
    try {
      localStorage.setItem(`${this.place}-${out.id}`, JSON.stringify(out));
      this.unkept.delete(out.id);
    } catch (e) {
      if (isNeeded) throw new Told(`This browser has no room to note where the money goes, so nothing was sent. ${MAKE_ROOM}`, { cause: e });
      this.unkept.set(out.id, out);
    }
  }
  private drop(id: string) {
    this.unkept.delete(id);
    return this.clear(`${this.place}-${id}`);
  }
  /** Removes a record. One of a session before may be all that names it or a token of it, so the note has that first, and without room for it the record stays. Gives whether it's gone. */
  private clear(place: string) {
    if (localStorage.getItem(place) === null) return true;
    const tokens = this.session.status.tokens.map(({ stellar }) => stellar);
    if (this.isBefore && !tokens.every((one) => this.noted.includes(one)) && !this.tryNote(this.lists, tokens.join(" "))) return false;
    localStorage.removeItem(place);
    return true;
  }
  /** What is known of it by now, also if its record is gone. */
  private now(out: Out, or: Partial<Out> = out) {
    return this.outs.find(({ id }) => id === out.id) ?? or as Out;
  }
  /** One that the player removed meanwhile stays away. */
  private note(out: Out, more: Partial<Out>) {
    if (out.id === this.sending || this.outs.some(({ id }) => id === out.id)) this.keep({ ...this.now(out), ...more });
  }
  /** Says what has ended, if nobody has yet and somebody looks at this tab. */
  tellEnds() {
    const says = (tell: () => unknown) => {
      try {
        return tell() !== false;
      } catch (e) {
        console.warn("The page could not say what became of it:", e);
        return false;
      }
    };
    const { came } = this;
    for (const old of this.before) {
      if (came) old.came = (text, symbol) => came(`${text} That was in an earlier session.`, symbol);
      old.tellEnds();
    }
    for (const out of this.outs) {
      if (out.id === this.sending) continue;
      if (isUnknown(out)) this.open.set(out.id, out);
      if (hasEnd(out) && !(out.isSaid ?? !out.isUntold) && says(() => this.over(out))) this.put({ ...this.now(out), isSaid: true });
    }
    for (const key of Object.keys(localStorage)) {
      if (came && key.startsWith(this.ends) && says(() => came(localStorage.getItem(key)!, key.split("-").at(-1)!))) localStorage.removeItem(key);
    }
  }
  /** Where a deposit that no press waited for leaves what became of it. */
  private get ends() {
    return `${this.comes}-${this.me.account}-end-`;
  }
  private ended({ symbol }: Coin, text: string) {
    try {
      localStorage.setItem(`${this.ends}${Date.now()}-${symbol}`, text);
    } catch {
      this.came?.(text, symbol);
    }
    this.tellEnds();
  }
  /** Those that left, or surely didn't, without the player having seen that here, the oldest first. */
  get untold(): Out[] {
    return [...this.before.flatMap(({ untold }) => untold), ...this.mine];
  }
  private get mine() {
    return this.outs.filter((out) => !isUnknown(out) && !this.heard.has(out.id)).reverse();
  }
  /** The player has seen what became of these. */
  saw(outs: Out[]) {
    for (const out of outs) {
      const old = this.from(out);
      if (old) {
        old.saw([out]);
        continue;
      }
      this.heard.add(out.id);
      this.open.delete(out.id);
      this.put({ ...this.now(out), isUntold: false, ...(hasEnd(out) && { isSaid: true }) });
    }
  }
  /** Whether nobody could tell for so long that the player may put an end to it. */
  isLost(out: Out) {
    return this.from(out) ? isUnknown(out) : isOld(out) && this.looked.has(out.id);
  }
  /** The session before that it is of. */
  from(out: Out) {
    const holds = ({ outs }: Purse) => outs.some(({ id }) => id === out.id);
    return holds(this) ? undefined : this.before.find(holds);
  }
  /** The player looked for themselves, and wants no more word of it. */
  dismiss(id: string) {
    if (![this, ...this.before].map((one) => one.drop(id)).every((isGone) => isGone)) throw new Told(STAYS);
    this.open.delete(id);
    this.changed();
  }

  /** Sends `amount` to an address that the player confirmed, or to their own account what is left if that was all they had. Done once the session took it, and `outs` says when Stellar has paid. `still` throws
   * if they don't want it any more, and is asked right before it goes. */
  async withdraw(coin: Coin, to: string, amount: bigint, step: (text: string) => void = () => {}, still = () => {}) {
    const isOwn = to === this.me.account, id = toBase58(crypto.getRandomValues(new Uint8Array(16)));
    const sent = await inTurn(this.place, async () => {
      const gone = [...this.open.values()].find(({ id }) => !this.outs.some((out) => out.id === id));
      if (gone) {
        this.open.delete(gone.id);
        throw new Told(`The ${sumOf(gone)} from before ended or was removed in another tab, so nothing more was sent. Look at your balance, and press again to send this too.`);
      }
      for (const earlier of [...this.outs.filter(isUnknown), ...this.mine]) {
        step("One moment, looking up an earlier withdrawal");
        const went = await this.settle(earlier);
        if (went) throw new Before(earlier);
        // To their own account nothing can be lost, so they need not wait.
        if (went === undefined && !isOwn) {
          throw noWord(earlier, `We don't know yet what became of the ${sumOf(earlier)} from before, so nothing more was sent. ${this.now(earlier).isGone ? "It is older than this session keeps. " : ""}${isOld(this.now(earlier)) ? "Look at the account it was for, and remove it from the list below once you know." : "Try again in a minute."}`);
        }
      }
      // Whoever never had any can't pay for the call. All others are asked by the session itself, or in `send`.
      await this.fund(1n);
      // Until it has its end no other tab looks for one, also while the faucet is asked before it is signed again.
      return inTurn(`${this.place}-${id}`, () => this.send(id, coin, to, amount, step, still));
    }, true);
    if (!sent) throw new Elsewhere("Your other tab is withdrawing right now, so nothing was sent from this one.");
    void this.follow(sent);
    return sent;
  }

  private async send(id: string, coin: Coin, to: string, amount: bigint, step: (text: string) => void, still: () => void) {
    let out: Out | undefined;
    const send = () => this.me.payOut(to, coin.engine, amount, async (sum, call) => {
      still();
      const next = { id, symbol: coin.symbol, token: coin.stellar, to, amount: String(sum), at: Date.now(), calls: [...(out?.calls ?? []), call], isUntold: true };
      this.keep(next, to !== this.me.account);
      out = next;
      // Only now, so that every tab has heard the end of those. One that is still open, or that only the file gets out, is never pushed out by newer ones.
      for (const old of this.outs.slice(KEPT)) if (hasEnd(old) && !old.isOver) this.drop(old.id);
    });
    this.sending = id;
    step("Sending it");
    let lost: unknown;
    try {
      await send().catch(async (e) => {
        // Only one that surely wasn't taken goes once more.
        if (!needsTokens(e) || !(e instanceof NotTaken)) throw e;
        await this.fund();
        return send();
      }).catch((e) => {
        if (!out) throw unsent(e);
        // What the page itself says came before the call was sent, and none before it ran.
        if (isSure(e) || e instanceof Told) {
          this.note(out, { isBack: true });
          throw refusal(e) ? new Told("The session refused it, so nothing was sent. Your money is still here.", { cause: e }) : e;
        }
        console.warn("No answer to the cash-out:", e);
        lost = e;
        step("No answer yet. Looking up whether it went out");
      });
      const went = await this.look(out!, SETTLES_MS);
      // Its record may be gone, and it is asked about all the same.
      this.note(out!, {});
      if (went === undefined) throw noWord(out!, unanswered(lost, `No answer yet for your ${sumOf(out!)}, so we can't tell whether it went out. This page goes on asking while this session runs. Look at your balance before you send it again.`));
      // With enough for the call and too little for what it stores the session doesn't say why it ended, and the next press would end the same.
      if (!went) await this.fund(ENOUGH);
      if (!went) throw new Told("It didn't go through, so nothing was sent. Your money is still here. Try again.");
    } finally {
      this.sending = undefined;
      // That it didn't leave is said by this press.
      if (out && this.now(out).isBack) this.saw([this.now(out)]);
      this.tellEnds();
      void this.settleAll();
    }
    return this.now(out!);
  }

  /** Gets what calls are paid with. Test dollars come along with it, so with `least` only if the session says that they have less. */
  private async fund(least?: bigint) {
    const { client } = this.flyby, { address } = this.me;
    try {
      if (least === undefined || (await client.getBalance({ address })).rawBalance < least) await this.flyby.faucet(address, undefined, STORAGE);
    } catch (e) {
      console.warn("No new funds:", e);
    }
  }

  /** Whether one without an answer went out after all, or undefined if nobody can tell yet. One tab looks at a time, and the others take what it found. */
  private settle(out: Out, ms = SETTLES_MS) {
    const known = () => {
      const now = this.now(out);
      return isUnknown(now) ? undefined : !now.isBack;
    };
    return inTurn(`${this.place}-${out.id}`, async () => known() ?? this.look(this.now(out), ms), false, ms).catch((e) => {
      console.warn("Another tab is looking and doesn't come to an end:", e);
      return known();
    }).finally(() => {
      if (this.looked.has(out.id)) return;
      this.looked.add(out.id);
      this.changed();
    });
  }

  /** What the session says of itself now. Throws if another one answers there, as its blocks and receipts say nothing of this one's calls. */
  async stillHere() {
    const { url, status: { hub, operator } } = this.flyby;
    const answer = await fetch(`${url}/status`, { signal: AbortSignal.timeout(10_000) });
    const now = await answer.json() as Partial<Flyby["status"]>;
    if (now.hub !== hub || now.operator !== operator) throw new Error("Another session runs here now");
    return now;
  }

  /** Only what the session has of its calls ends it: the receipt of one, or all blocks that they could run in without any. Whatever fails, or
   * is not there to be read any more, leaves it as it is: undefined. */
  private async look(out: Out, ms: number) {
    const { client } = this.flyby, coin = this.coinOf(out.symbol);
    const blockHeight = BigInt(out.calls[0]!.from);
    const read = async () => {
      // Before the receipts, which are then there for all up to that block.
      const kept = () => client.getEvents({ filters: [{ addresses: [coin.engine] }], limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight } } });
      let gone: unknown;
      const seen = await kept().then((page) => page.latestIndexedBlockHeight, (e) => {
        if (oldestKept(e) === undefined) throw e;
        gone = e;
        return 0n;
      });
      const ends = await Promise.all(out.calls.map(async ({ hash, until }) => {
        const receipt = await client.getTransactionReceipt({ transactionHash: fromBase58(hash, 32) });
        // A call can run some blocks after the one it was made for, and its receipt be there when that one is gone.
        if (!receipt && gone) return "gone";
        if (!receipt) return seen > BigInt(until) ? "never ran" : undefined;
        const { execution } = receipt;
        if (execution instanceof UnsupportedRpcValue || execution.result === "other") return undefined;
        return execution.result === "return" ? { total: totalOf(receipt, coin) } : "refused";
      }));
      // One that went out is all there is to know.
      if (ends.some((one) => typeof one === "object")) return ends;
      if (ends.includes("gone")) throw gone;
      // The session can let old blocks go at any moment, and a receipt that went with them is no sign that it never ran.
      if (ends.includes("never ran")) await kept();
      return ends;
    };
    for (const end = Date.now() + ms; ; await pause(300)) {
      try {
        await this.flyby.turn();
        let ends = await read();
        // A crash can undo a session's newest block, so what is found counts once it is still there after that.
        if (ends.some(Boolean)) {
          await lasting(this.flyby);
          ends = await read();
          // After all that was read, as it can be replaced at any moment.
          await this.stillHere();
        }
        const went = ends.find((one) => typeof one === "object");
        if (went) {
          this.note(out, went);
          void this.follow(this.now(out));
          return true;
        }
        if (ends.every(Boolean)) {
          this.note(out, { isBack: true });
          return false;
        }
      } catch (e) {
        console.warn("The session does not say whether it went out:", e);
        if (oldestKept(e) !== undefined) {
          this.note(out, { isGone: true });
          return undefined;
        }
      }
      if (Date.now() > end) return undefined;
    }
  }

  /** Waits until Stellar has paid it, for as long as the page is open. */
  private async follow(out: Out) {
    const { network, hub, operator } = this.flyby.status, token = this.tokenOf(out);
    if (!out.total || !token || this.following.has(out.id)) return;
    this.following.add(out.id);
    const whose = { operator, token, player: this.me.address };
    let isShort = false;
    // Not once it is off the list, in whichever tab.
    for (let tries = 0, isPaid = false; !isPaid && this.outs.some((one) => one.id === out.id && !hasEnd(one)); tries++) {
      try {
        const on = openHub(network, hub);
        // Both count everything this player ever sent there.
        const { result } = await on.paid({ ...whose, to: out.to });
        if (result >= BigInt(out.total)) {
          isPaid = true;
          this.note(out, { isPaid });
          const tx = await this.paidIn(out, token);
          if (tx) this.note(out, { tx });
          break;
        }
        const part = result - BigInt(out.total) + BigInt(out.amount);
        if (part > 0n) this.arrived.set(out.id, part);
        // A closed operator still pays what the hub counts, and that never grows again. Leaving with the file takes all of it.
        if (tries % 8 === 0 && (await on.standing({ operator })).result.closed) {
          const { deposited, result: won, paid } = (await on.account(whose)).result;
          const wasShort = isShort;
          // The gateway sends all of an address at once, so with the newest the older ones are over too.
          const all = this.outs.filter((one) => one.to === out.to && this.tokenOf(one) === token && one.total && !one.isBack).map((one) => BigInt(one.total!));
          isShort = deposited + won - paid < all.reduce((most, one) => (one > most ? one : most), BigInt(out.total)) - result;
          // The two answers can be of different ledgers, one from before it was paid. So it counts once the next look, some ledgers later, finds the same.
          if (isShort && wasShort) this.note(out, { isOver: true });
        }
      } catch (e) {
        console.warn("Stellar does not say yet whether it has paid:", e);
      }
      await pause(tries < 60 ? 2000 : 15_000);
    }
    this.following.delete(out.id);
  }

  /** Looks once more in each page for the transaction of a paid one, as far back as they are searched. */
  private async link(out: Out) {
    const token = this.tokenOf(out);
    if (out.tx || !token || Date.now() - out.at > LEDGERS * LEDGER_MS || this.following.has(out.id)) return;
    this.following.add(out.id);
    try {
      const tx = await this.paidIn(out, token);
      if (tx) this.note(out, { tx });
    } catch (e) {
      console.warn("Stellar does not show the transaction:", e);
    }
  }

  /** The transaction that paid it. Undefined if Stellar's servers don't show it, or if it came in parts, which the account shows. */
  private async paidIn({ to, at, amount, total }: Out, token: string) {
    const { network, hub, operator } = this.flyby.status;
    const rpc = openRpc(network);
    const topics = [[nativeToScVal("cashed_out", { type: "symbol" }), nativeToScVal(operator, { type: "u32" }), nativeToScVal(token, { type: "address" })].map((topic) => topic.toXdr("base64"))];
    const player = this.me.address.join();
    // A server that is behind shows it a little later.
    for (let tries = 0; tries < 5; tries++, await pause(2000)) {
      try {
        const { oldestLedger, latestLedger } = await rpc.getHealth();
        const back = Math.min(LEDGERS, Math.ceil((Date.now() - at) / LEDGER_MS) * 2 + 20);
        const asked = { filters: [{ type: "contract" as const, contractIds: [hub], topics }], limit: PER_PAGE };
        const theirs: { tx: string; amount: bigint; total: bigint }[] = [];
        let page = await rpc.getEvents({ ...asked, startLedger: Math.max(oldestLedger, latestLedger - back) });
        for (;;) {
          for (const { value, txHash: tx } of page.events) {
            const it = scValToNative(value) as { player: Uint8Array; to: string; amount: bigint; total: bigint };
            if (it.to === to && Uint8Array.from(it.player).join() === player) theirs.push({ tx, ...it });
          }
          const at = theirs.findIndex((it) => it.total >= BigInt(total!) && it.total - it.amount <= BigInt(total!) - BigInt(amount)), found = theirs[at], next = theirs[at + 1];
          if (found && next) return next.total - next.amount === found.total ? found.tx : undefined;
          if (page.events.length < PER_PAGE) {
            if (found) return found.tx;
            break;
          }
          page = await rpc.getEvents({ ...asked, cursor: page.cursor });
        }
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
    // `all` is already without what it offers for sale.
    const entry = await entryOf(network, account), free = (entry?.balance ?? 0n) - staysOn(entry);
    return { all, free: free > 0n ? free : 0n };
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

  /** What was approved to come to the sessions before, and was never seen there. `isNamed` says whether that session's file has its token. */
  get lost() {
    return this.before.flatMap(({ unclear }) => unclear);
  }
  private get unclear(): { symbol: string; sum: bigint; place: string; old: Purse; isNamed: boolean }[] {
    const { hub, operator } = this.flyby.status, start = `${this.name}-more-`, end = `-${hub}-${operator}-${toBase58(this.me.address)}-${this.me.account}`;
    // Of Exchange's own button, with the sum in the name.
    const more = Object.keys(localStorage).filter((key) => key.startsWith(start) && key.endsWith(end))
      .map((place) => ({ symbol: "XLM", sum: BigInt(parseInt(place.slice(start.length)) || 0) * TOKEN, place, old: this, isNamed: true }));
    return [...this.coins.map((coin) => ({ symbol: coin.symbol, sum: this.coming(coin), place: this.deposit(coin).place, old: this, isNamed: !!this.brings(coin) })), ...more].filter(({ sum }) => sum);
  }
  /** The player looked for themselves what became of one of these. */
  forget(place: string) {
    if (this.lost.find((one) => one.place === place)?.old.clear(place) === false) throw new Told(STAYS);
    this.changed();
  }

  /** What was approved to come here, in any tab, and has not been seen on the session yet. */
  coming(coin: Coin) {
    return this.deposit(coin).sum;
  }

  /** Brings `amount` from the player's account on Stellar, or without one only goes on with what is on its way. Returns how much this tab saw come, which
   * can be one from before instead. */
  async bring(who: SignedIn, coin: Coin, amount?: bigint, steps: Steps = {}, fill = refill) {
    const { network } = this.flyby.status;
    const deposit = this.deposit(coin);
    /** What this one signed, or went on with once no other tab was at it, and is not known to have come or failed. A record that was only
     * seen before may have had its end in another tab. */
    let signed: string | undefined, isOurs = false;
    const { set } = deposit;
    deposit.set = (xdr) => {
      set(xdr);
      signed = xdr;
      isOurs = true;
      if (xdr) steps.signed?.();
    };
    const waits = () => {
      const before = this.coming(coin);
      if (before) throw stillComing(before, coin.symbol);
    };
    if (amount !== undefined) waits();
    try {
      const isHere = await bringMore({
        flyby: this.flyby, me: this.me, who, token: coin.stellar, deposit,
        sum: async (signer, isNew) => {
          if (!isNew) {
            [signed, isOurs] = [deposit.get(), true];
            return (deposit.sum = this.coming(coin));
          }
          waits();
          const { free } = await this.there(coin).catch((e) => {
            console.warn("Could not read the account on Stellar:", e);
            throw new Told("Stellar didn't answer, so nothing was sent. Try again in a moment.");
          });
          if (amount! > free) throw new Told("Your account on Stellar has less than that to send, so nothing was sent.");
          await this.fund(ENOUGH);
          // Whoever has a passkey pays no fee.
          if (!("payer" in signer) && !isXlm(network, coin.stellar)) await fill(network, who.address, staysOn(await entryOf(network, who.address)));
          return (deposit.sum = amount!);
        },
        again: "You can add it again.",
        seen: () => this.me.held(coin.engine),
      }, { ...steps, prepare: amount === undefined ? undefined : steps.prepare ?? (async () => {}) });
      return isHere ? deposit.sum : 0n;
    } catch (e) {
      if (signed) {
        console.warn("No answer to the deposit:", e);
        try {
          // Its record may be gone, and it is gone on with all the same.
          if (!this.coming(coin)) set(signed);
        } catch (e) {
          console.warn("It could not be kept again:", e);
        }
        throw new NoWord(`No answer yet for your ${amountOf(deposit.sum, coin.symbol)}. This page goes on asking while this session runs, also if you open it again later.`, { cause: e });
      }
      if (!isOurs) {
        // Another tab's may be on its way.
        if (amount !== undefined) waits();
        throw unsent(e);
      }
      throw e;
    } finally {
      this.changed();
    }
  }

  /** Sees everything that is on its way to its end, for as long as the page is open, whichever tab began it. What runs already goes on.
   * `came` is told once, in all tabs together, what became of a deposit. */
  async resume(who: SignedIn, came = this.came ?? (() => {})) {
    this.came = came;
    for (const one of [this, ...this.before]) one.takeOver();
    this.tellEnds();
    this.tryNote(this.lists, this.coins.map(({ stellar }) => stellar).join(" "));
    for (const one of [this, ...this.before]) for (const out of one.outs) void (out.isPaid ? one.link(out) : one.follow(out));
    void this.settleAll();
    await Promise.all(this.coins.map(async (coin) => {
      const { symbol } = coin;
      if (this.bringing.has(symbol)) return;
      this.bringing.add(symbol);
      while (this.coming(coin)) {
        try {
          const sum = await this.bring(who, coin);
          if (sum) this.ended(coin, `${amountOf(sum, symbol)} from Stellar is here.`);
        } catch (e) {
          console.warn("A deposit from before has no end yet:", e);
          if (!this.coming(coin)) this.ended(coin, whyNot(e));
        }
        if (this.coming(coin)) await pause(AGAIN_MS);
      }
      this.bringing.delete(symbol);
    }));
  }

  /** A deposit that the page kept in another place, before it had this. */
  private takeOver() {
    const { hub, operator } = this.flyby.status, { account } = this.me, player = toBase58(this.me.address);
    const dollars = this.coins.find(({ symbol }) => symbol === "TESTUSD");
    for (const whose of [`${player}-${account}`, `${account}-${player}`]) {
      const old = `${this.name}-back-${hub}-${operator}-${whose}`, text = localStorage.getItem(old);
      if (!text || !dollars) continue;
      const [sum, xdr] = text.startsWith("{") ? [JSON.parse(text).amount, JSON.parse(text).xdr] : text.split(" ");
      const deposit = this.deposit(dollars);
      // With one on its way already it waits until that is through.
      if (deposit.sum) continue;
      localStorage.setItem(deposit.place, `${sum} ${xdr}`);
      localStorage.removeItem(old);
    }
  }

  private async settleAll() {
    if (this.isSettling) return;
    this.isSettling = true;
    while (this.outs.some(isUnknown)) {
      // Not the one that this page is sending right now, which has its own end.
      for (const out of this.outs.filter((out) => isUnknown(out) && out.id !== this.sending)) {
        await this.settle(out, LOOKS_MS);
      }
      if (this.outs.some(isUnknown)) await pause(AGAIN_MS);
    }
    this.isSettling = false;
  }
}
