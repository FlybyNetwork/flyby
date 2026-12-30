// The way home for a record while no session answers: a request on Stellar, and about an hour later `rollback`. Neither needs anything of a session.

import { type ContractSigner, openHub, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Address, type contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { hasKeys } from "./account.ts";
import { sendAs } from "./agree.ts";
import { $, buttons, whyNot } from "./buttons.ts";
import { type Contracts, join } from "./join.ts";
import { recordOf, standing } from "./lent.ts";
import type { SignedIn } from "./signin.ts";
import { noteSaved, saveWayOut } from "./wayout.ts";
import { isSure } from "./why.ts";

const LOOK_MS = 5000;
/** So long a page whose session is back waits for a wallet that still asks. */
const WALLET_MS = 10_000;

/** How it stands with a record: its number if the player may have several, and once none is lent, whether Stellar took each
 * of those that were back without the session. */
type Lent = Awaited<ReturnType<typeof standing>> & { id?: bigint; taken?: (boolean | undefined)[] };

/** A record that may be lent, by whichever session. */
export interface Loan {
  loan(): Promise<Lent>;
  ask(of: Lent): Promise<void>;
  takeBack(of: Lent): Promise<void>;
}

/** What a page says of its record, and the buttons it has for this. */
interface Says {
  /** Such as "your record". */
  what: string;
  lent: string;
  /** What else there is to know once it's back. */
  after?: (taken: (boolean | undefined)[]) => string;
  /** Who has to agree to a call, if that isn't the page's own key. */
  signs?: string;
  ask: string;
  take: string;
  /** Shows those of the two that there is a use for. */
  draw(free: string[]): void;
}

const HAS = "Stellar has your request.";

/** The ways out for a page whose session hasn't answered since it was opened. `tell` says where the player's record is, and has the
 * buttons there once Stellar says that it's lent, both only while the session is away. `end` waits for a press that is at work, `longest`
 * at most, and says whether there were any buttons. */
export function waysOut(loan: Loan, { what, lent, after = () => "", signs = "", ask, take, draw }: Says) {
  let now: Lent | undefined;
  let page: ReturnType<typeof buttons> | undefined;
  let [looks, shown] = [0, 0];
  /** The last one that a press worked for, and what that did. */
  let did: { id?: bigint; text: string } | undefined;
  /** What the last press said, and how things stood then. */
  let [lookedAt, said, saidOf] = [-Infinity, "", ""];
  let working: Promise<unknown> | undefined;
  let [isAway, isOver] = [false, false];
  let leave = () => {};
  const left = new Promise<string>((done) => { leave = () => done(""); });

  const isBack = `${what[0]!.toUpperCase()}${what.slice(1)} is back on Stellar.`;
  const stands = () => `${!now?.away ? "there" : now.late ? "late" : now.asked ? "asked" : "lent"} ${now?.id}`;
  const free = () => (!isAway || isOver || !now?.away || (now.asked && !now.late) ? [] : [now.late ? take : ask]);
  async function look() {
    lookedAt = performance.now();
    const nth = ++looks, found = await loan.loan();
    // A slow one is older than what the page shows by now.
    if (nth < shown) return;
    [shown, now] = [nth, found];
    // Nor may it put these buttons on a page that has its session.
    if (isOver) return;
    if (now.away) page ??= start();
    page?.draw();
  }
  function start() {
    const made = buttons(free, () => draw(free()));
    const on = (id: string, doing: string, call: (of: Lent) => Promise<void>, text: string) => made.on(id, doing, () => {
      const of = now!;
      [said, saidOf] = [doing, stands()];
      const work = call(of).then(() => {
        did = { id: of.id, text };
        return "";
      }, whyNot).then(async (text) => {
        said = text;
        await look().catch(console.warn);
        working = undefined;
        return text;
      });
      working = work;
      // One that ends after the page went on has no say in that.
      return Promise.race([work, left]);
    });
    on(ask, `Asking Stellar for ${what}${signs}`, (of) => loan.ask(of), HAS);
    on(take, `Taking back ${what}${signs}`, (of) => loan.takeBack(of), `${isBack.slice(0, -1)}, and its money comes separately.`);
    return made;
  }

  function next({ late, asked, wait }: Lent) {
    if (late) return `You can take back ${what}, as it last reached Stellar.`;
    return asked ? `${HAS} If the session is still away in about ${Math.ceil(wait / 60)} min, a button here takes back ${what}.` : lent;
  }

  return {
    tell(away: boolean) {
      isAway = away;
      page?.draw();
      if (!away) return working ? said : "";
      if (performance.now() - lookedAt > LOOK_MS) void look().catch(console.warn);
      // An answer can be lost, and then only Stellar says whether the call went through.
      if (said && (working || stands() === saidOf)) return said;
      if (!now?.away) return page ? `${isBack}${after(now?.taken ?? [])}` : "";
      // That one was asked for is no news any more once the other was too.
      const isNews = did && did.id !== now.id && (did.text !== HAS || !now.asked);
      return `${isNews ? `${did!.text} There's one more. ` : ""}${next(now)}`;
    },
    async end(longest?: number) {
      isOver = true;
      if (working && longest) $("notice").textContent = "The session is back. This page goes on in a few seconds. If your wallet or passkey still asks, you can say no.";
      await Promise.race([working, ...(longest ? [new Promise((done) => setTimeout(done, longest))] : [])]);
      leave();
      if (page) draw([]);
      return !!page;
    },
  };
}

type On = Pick<Contracts, "network" | "hub" | "operator" | "home" | "app">;
type Call = (from: StellarSigner | ContractSigner, owner: string, id: bigint) => Promise<contract.AssembledTransaction<contract.Result<unknown>>>;
/** The contract of an app on Stellar that numbers each owner's records from 0. */
export interface Numbered {
  count(owner: string): Promise<bigint>;
  end: Call;
  rollback: Call;
}
/** So many records are asked for at once. */
const ABREAST = 5;

/** The records of whoever is signed in, one after the other: first one that can be taken back, then one that nobody asked for yet, then
 * the one that is ready first. */
export function lentBy(who: () => SignedIn | undefined, on: On, { count, end, rollback }: Numbered): Loan & { operator?: number } {
  /** Those that are home. None of them is ever lent again. */
  const home = new Set<string>();
  /** Those that were lent. */
  const were = new Map<bigint, { operator: number; delegation: bigint }>();
  /** Whose the one is that was shown last. */
  let operator: number | undefined;
  async function sign(call: Call, { id }: Lent) {
    const by = who()!, from = await by.signer(() => { /* The page says already that a passkey may have to confirm. */ });
    (await sendAs(await call(from, by.address, id!), from)).unwrap();
  }
  return {
    get operator() { return operator; },
    async loan() {
      const by = who(), found: (Lent & { operator: number; delegation: bigint; id: bigint })[] = [];
      const ids = by ? Array.from({ length: Number(await count(by.address)) }, (_, i) => BigInt(i)).filter((id) => !home.has(`${by.address} ${id}`)).reverse() : [];
      while (ids.length) {
        await Promise.all(ids.splice(0, ABREAST).map(async (id) => {
          const key = xdr.ScVal.scvVec([new Address(by!.address).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr();
          const record = await recordOf(on, on.home, key);
          if (record) found.push({ ...await standing(on.network, record), id, operator: record.operator, delegation: record.delegation });
          else home.add(`${by!.address} ${id}`);
        }));
      }
      for (const { id, operator, delegation } of found) were.set(id, { operator, delegation });
      // Nobody waits for one that wasn't asked for yet. Of those the newest is always first, in whatever order they came.
      found.sort((a, b) => a.wait - b.wait || Number(b.id - a.id));
      const one = found.find(({ late }) => late) ?? found[0];
      if (one) {
        operator = one.operator;
        return one;
      }
      const hub = openHub(on.network, on.hub);
      // An older hub can't say, and then the page doesn't either. Nor does it promise that another session comes back.
      const taken = await Promise.all([...were.values()].map((its) => hub.taken_back(its).then(({ result }) => (result && its.operator !== on.operator ? undefined : result), () => undefined)));
      return { ...await standing(on.network, undefined), taken };
    },
    ask: (of) => sign(end, of),
    takeBack: (of) => sign(rollback, of),
  };
}

/** Where the money of those that came home is, by whether Stellar took each back without the session. */
function moneyOf(taken: (boolean | undefined)[]) {
  const all = new Set(taken);
  if (!all.size || all.has(undefined)) return "Its money comes separately.";
  if (all.size > 1) return "You had several. The session pays out those it ended, and those you took back once it's back.";
  return all.has(true) ? "Its money comes once the session is back." : "The session ended it and pays out what's left.";
}

/** What "Your money" says of the file too. */
const SECRET = "Keep the file to yourself: whoever has it can use your money here.";

/** Joins the session as `join` does, for a page whose player signs in. While it's away, they get home what they lent, and can save the file
 * that gets their money. `name` is what the app's keys start with. `network` comes with the session, or after the first
 * try that failed. `idle` is said while nothing is lent, and `ended` hears that an end was
 * signed, or may have been. */
export function joinOrLeave({ name, who, records, idle, ended = () => {}, ...says }: { name: string; who: () => SignedIn | undefined; records: (on: On) => Numbered; idle: (isAway: boolean) => string; ended?: (on: On) => void } & Pick<Says, "what" | "lent" | "ask" | "take">) {
  let out: ReturnType<typeof waysOut> | undefined, loan: ReturnType<typeof lentBy> | undefined;
  let status: Contracts | undefined;
  let isKnown!: (network: StellarNetwork) => void;
  const network = new Promise<StellarNetwork>((done) => { isKnown = done; });
  const file = Object.assign(document.createElement("button"), { type: "button", hidden: true, textContent: "Save the file for your money", onclick: () => {
    // A record may be lent to a session before this one.
    const left = { status: { ...status!, operator: loan?.operator ?? status!.operator } };
    saveWayOut(left, name);
    noteSaved(left, name);
  } });
  $("said").append(file);
  const joined = join((on, isAway) => {
    status = on;
    isKnown(on.network);
    loan ??= lentBy(who, on, records(on));
    const { ask, ...rest } = loan;
    out ??= waysOut({ ...rest, ask: (of) => ask(of).then(() => ended(on), (e) => {
      if (!isSure(e)) ended(on);
      throw e;
    }) }, {
      ...says, signs: ". Confirm it in your wallet or with your passkey. If your wallet shows nothing, reload this page.",
      after: (taken) => ` ${moneyOf(taken)} If it never comes, see "What you have to trust" below.`,
      draw: (free) => { for (const id of [says.ask, says.take]) $(id).hidden = !free.includes(id); },
    });
    const text = out.tell(isAway), by = isAway ? who() : undefined;
    // Only a browser that this account has played in has its keys.
    file.hidden = !by || !hasKeys(name, by.address);
    return [text || idle(isAway), file.hidden ? "" : SECRET].filter(Boolean).join(" ");
  }, name).then(async (there) => {
    file.remove();
    await out?.end(WALLET_MS);
    return there;
  });
  void joined.then(({ flyby }) => isKnown(flyby.status.network));
  return { joined, network };
}
