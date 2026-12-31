// The way home for a record while no session answers: a request on Stellar, and about an hour later `rollback`. Neither needs anything of a session.

import { type ContractSigner, NoAnswer, openHub, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Address, type contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { sendAs } from "./agree.ts";
import { $, buttons, whyNot } from "./buttons.ts";
import { type Contracts, join } from "./join.ts";
import { recordOf, standing } from "./lent.ts";
import type { SignedIn } from "./signin.ts";
import { isXlm } from "./trust.ts";
import { noteSaved, saveWayOut } from "./wayout.ts";

const LOOK_MS = 5000;
/** So long a page whose session is back waits for a wallet that still asks. */
export const WALLET_MS = 10_000;

/** Whether Stellar took one back without the session, if that's known. */
type Taken = { id: bigint; taken?: boolean };
/** How it stands with a record: its number if the player may have several, and once none is lent, what became of those
 * that were. */
type Lent = Awaited<ReturnType<typeof standing>> & { id?: bigint; taken?: Taken[] };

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
  after?: (taken: Taken[]) => string;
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
      if (!now?.away) return page || now?.taken?.length ? `${isBack}${after(now?.taken ?? [])}` : "";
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
 * the one that is ready first. Those that were asked for are noted in the browser under `name`, as an hour is long and only their numbers tell
 * what became of them. */
export function lentBy(name: string, who: () => SignedIn | undefined, on: On, { count, end, rollback }: Numbered) {
  /** Those that are home. None of them is ever lent again. The first word on one may be from a server that is behind, and of the newest
   * so may any, so that one is always asked for. */
  const [once, home] = [new Set<string>(), new Set<string>()];
  /** Those that were lent. */
  const were = new Map<bigint, { operator: number; delegation: bigint; asked: boolean }>();
  let place: string | undefined;
  function recall({ address }: SignedIn) {
    if (place !== undefined) return;
    place = `${name}-lent-${on.home}-${address}`;
    try {
      for (const [id, operator, delegation] of JSON.parse(localStorage.getItem(place) ?? "[]") as [string, number, string][]) were.set(BigInt(id), { operator, delegation: BigInt(delegation), asked: true });
    } catch (e) {
      console.warn("Could not read what was lent:", e);
    }
  }
  function note() {
    if (!place) return;
    try {
      localStorage.setItem(place, JSON.stringify([...were].filter(([, { asked }]) => asked).map(([id, { operator, delegation }]) => [`${id}`, operator, `${delegation}`])));
    } catch (e) {
      console.warn("This browser has no room to note what was lent:", e);
    }
  }
  async function sign(call: Call, { id }: Lent) {
    const by = who()!, from = await by.signer(() => { /* The page says already that a passkey may have to confirm. */ });
    (await sendAs(await call(from, by.address, id!), from)).unwrap();
  }
  return {
    /** The sessions that have or had one. */
    get operators() { return [...were.values()].map(({ operator }) => operator); },
    /** A look that comes after this notes nothing any more. */
    stop() { place = ""; },
    async loan(): Promise<Lent> {
      const by = who(), found: (Lent & { operator: number; delegation: bigint; id: bigint })[] = [];
      if (by) recall(by);
      const ids = by ? Array.from({ length: Number(await count(by.address)) }, (_, i) => BigInt(i)).reverse().filter((id, i) => !i || !home.has(`${by.address} ${id}`)) : [];
      while (ids.length) {
        await Promise.all(ids.splice(0, ABREAST).map(async (id) => {
          const key = xdr.ScVal.scvVec([new Address(by!.address).toScVal(), nativeToScVal(id, { type: "u64" })]).toXdr();
          const record = await recordOf(on, on.home, key);
          if (record) found.push({ ...await standing(on.network, record), id, operator: record.operator, delegation: record.delegation });
          else (once.has(`${by!.address} ${id}`) ? home : once).add(`${by!.address} ${id}`);
        }));
      }
      for (const { id, operator, delegation, asked } of found) were.set(id, { operator, delegation, asked });
      if (found.some(({ asked }) => asked)) note();
      // Nobody waits for one that wasn't asked for yet. Of those the newest is always first, in whatever order they came.
      found.sort((a, b) => a.wait - b.wait || Number(b.id - a.id));
      const one = found.find(({ late }) => late) ?? found[0];
      if (one) return one;
      const hub = openHub(on.network, on.hub);
      // An older hub can't say, and then the page doesn't either. Nor does it promise that another session comes back.
      const taken = await Promise.all([...were].map(async ([id, its]) => ({ id, taken: await hub.taken_back(its).then(({ result }) => (result && its.operator !== on.operator ? undefined : result), () => undefined) })));
      return { ...await standing(on.network, undefined), taken };
    },
    ask: (of: Lent) => sign(end, of),
    takeBack: (of: Lent) => sign(rollback, of),
  };
}

/** Where the money of those that came home is. */
function moneyOf(taken: Taken[]) {
  const say = (which: boolean | undefined, text: string) => {
    const ids = taken.filter(({ taken }) => taken === which).map(({ id }) => id);
    return ids.length ? ` ${taken.length > 1 ? `Number ${ids.join(" and ")}: ` : ""}${text}` : "";
  };
  return `${taken.length > 1 ? " You had several." : ""}${say(false, "The session ended it and pays out what's left.")}${say(true, "Its money comes when the session pays it out.")}${say(undefined, "Its money comes separately.")}`;
}

/** What's left of a record is kept for the address, so the file is of use too in a browser that had no keys of theirs, and gets new ones for it.
 * The hub closes an operator 17,280 ledgers after somebody asked, about a day, and pays then. */
const SECRET = "If the session stays away, the file gets you your money from Stellar, about a day after you ask. Keep it to yourself: whoever has it can use your money here.";

/** Sets apart what belongs to this contract from what is of one that it replaced. */
export const markOf = (home: string) => home.slice(0, 8);

/** Joins the session as `join` does, for a page whose player signs in. While it's away, they get home what they lent, and can save the file
 * that gets their money. `name` is what the app's keys start with, and `owner` whose records they are, if that isn't `who`.
 * `link` has the session that the page was opened for, if that may be another one, and the `markOf` its contract. One of another contract gets no
 * file, as its hub may be another too. `network` comes with the session, or after the first try that failed. `idle` is said while nothing is
 * lent, and hears whether the link is such a one. `ended` hears that one was ended or taken back, or may have been. */
export function joinOrLeave({ name, who, owner = who, link, records, idle, ended = () => {}, ...says }: { name: string; who: () => SignedIn | undefined; owner?: () => SignedIn | undefined; link?: { operator: number; mark?: string }; records: (on: On) => Numbered; idle: (isAway: boolean, isEarlier: boolean) => string; ended?: (on: On) => void } & Pick<Says, "what" | "lent" | "ask" | "take">) {
  let out: ReturnType<typeof waysOut> | undefined, loan: ReturnType<typeof lentBy> | undefined;
  let status: Contracts | undefined;
  let isKnown!: (network: StellarNetwork) => void;
  const network = new Promise<StellarNetwork>((done) => { isKnown = done; });
  /** One for each session that has money of theirs, by its operator. */
  const files = new Map<number, HTMLButtonElement>();
  const how = Object.assign(document.createElement("a"), { href: "https://flyby.network/leave/", target: "_blank", rel: "noopener", textContent: "How to use the file" });
  function offer(operators: number[]) {
    for (const operator of operators) {
      if (files.has(operator)) continue;
      const { tokens, network, operator: own } = status!, isOwn = operator === own;
      // Each session has dollars of its own.
      const known = isOwn ? tokens : tokens.filter(({ stellar }) => isXlm(network, stellar));
      const left = { status: { ...status!, operator, tokens: known }, ...(known.length < tokens.length && { partial: true as const }) };
      const file = Object.assign(document.createElement("button"), { type: "button", textContent: isOwn ? "Save the file for your money" : `Save the file of session ${operator}`, onclick: () => {
        saveWayOut(left, name, isOwn ? "" : `-${operator}`);
        noteSaved(left, name);
      } });
      files.set(operator, file);
      $("said").append(file);
    }
    for (const [operator, file] of files) file.hidden = !operators.includes(operator);
  }
  const joined = join((on, isAway) => {
    status = on;
    isKnown(on.network);
    const lent = (loan ??= lentBy(name, owner, on, records(on)));
    const ends = (call: (of: Lent) => Promise<void>) => (of: Lent) => call(of).then(() => ended(on), (e) => {
      // Any other error means that nothing changed.
      if (e instanceof NoAnswer) ended(on);
      throw e;
    });
    out ??= waysOut({ ...lent, ask: ends(lent.ask), takeBack: ends(lent.takeBack) }, {
      ...says, signs: ". Confirm it in your wallet or with your passkey. If your wallet shows nothing, reload this page.",
      after: moneyOf,
      draw: (free) => { for (const id of [says.ask, says.take]) $(id).hidden = !free.includes(id); },
    });
    const isEarlier = !!link && link.mark !== markOf(on.home);
    const text = out.tell(isAway), hasFile = isAway && !!who() && !isEarlier;
    offer(hasFile ? [link?.operator ?? on.operator, ...lent.operators] : []);
    // Whoever has a link of another contract is told to use the file that they saved from it.
    if (!hasFile && !(isAway && isEarlier)) how.remove();
    else if ($("said").lastElementChild !== how) $("said").append(how);
    return [text || idle(isAway, isEarlier), hasFile ? SECRET : ""].filter(Boolean).join(" ");
  }, name).then(async (there) => {
    for (const one of [...files.values(), how]) one.remove();
    // The session does the rest. What was noted, also at an earlier visit, would be old news the next time that it's away.
    loan?.stop();
    for (const place of Object.keys(localStorage)) if (place.startsWith(`${name}-lent-`)) localStorage.removeItem(place);
    await out?.end(WALLET_MS);
    return there;
  });
  void joined.then(({ flyby }) => isKnown(flyby.status.network));
  return { joined, network };
}
