// The way out of a session whose operator has gone silent. `stellar/hub` has the rules.

import { Address, Asset, hash, Keypair, scvSortedMap, StrKey, xdr } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { TOKEN } from "./engine.ts";
import { engineAddress } from "./flyby.ts";
import { playerOf } from "./keys.ts";
import { NotOnePasskeys, passkeyOf } from "./passkey.ts";
import { checkHub, checkPayee, checkTransfer, isLocked, needsMemo, openHub, openRpc, trustlineTrouble, type StellarNetwork, type StellarSigner, type Trouble } from "./stellar.ts";

/** Which session, and the addresses of its tokens on Stellar. All of it is in the session's status, which is gone with the operator. */
export interface Left {
  network: StellarNetwork;
  hub: string;
  operator: number;
  tokens: string[];
}

export interface Due {
  token: string;
  /** What the player can take out as Stellar knows it, in the token's smallest unit. */
  amount: bigint;
}

const keyOf = (seed: Uint8Array) => Keypair.fromRawEd25519Seed(seed);
const addressOf = (key: Keypair) => engineAddress(playerOf(key.rawPublicKey())) as Uint8Array;

const dueOf = ({ deposited, result, paid }: { deposited: bigint; result: bigint; paid: bigint }) => deposited + result - paid;

/** Whom a session's contracts name for a Stellar address, as `StellarAddress::stand_in` has it there. */
export const standIn = (address: string) => hash(Uint8Array.from([...new TextEncoder().encode("flyby_stellar_v1"), ...new Address(address).toScVal().toXdr()])) as Uint8Array as ContractAddress;

/** What Stellar counts for a player, with the operator or without it: all they put in and won, up to the last results that
 * the operator posted, less what they lost and took out. With `to` also what contracts of the session held for that address on Stellar. */
export async function dueTo({ network, hub, operator, tokens }: Left, { seed, to }: Pick<LeaveOptions, "seed"> & { to?: string }): Promise<Due[]> {
  const on = openHub(network, hub);
  const players = [...(seed ? [addressOf(keyOf(seed))] : []), ...(to ? [standIn(to) as Uint8Array] : [])];
  return Promise.all(tokens.map(async (token) => {
    const accounts = await Promise.all(players.map((player) => on.account({ operator, token, player })));
    return { token, amount: accounts.reduce((sum, { result }) => sum + dueOf(result), 0n) };
  }));
}

/** What a session key signs so that the hub pays its player out to `to`. */
export function leaveMessage({ network, hub, operator }: Omit<Left, "tokens">, token: string, player: Uint8Array, to: string) {
  const fields: Record<string, xdr.ScVal> = {
    domain: xdr.ScVal.scvSymbol("flyby_leave_v1"),
    network: xdr.ScVal.scvBytes(hash(new TextEncoder().encode(network.passphrase))),
    hub: new Address(hub).toScVal(),
    operator: xdr.ScVal.scvU32(operator),
    token: new Address(token).toScVal(),
    player: xdr.ScVal.scvBytes(player),
    to: new Address(to).toScVal(),
  };
  return scvSortedMap(Object.entries(fields).map(([name, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val }))).toXdr();
}

export interface LeaveOptions {
  /** The player's session key. Without it only what a contract of the session held for `to` itself is paid. */
  seed?: Uint8Array;
  /** Where on Stellar the money goes. It needs a trustline for each token but XLM. The player's own money goes to a contract only if it's the account
   * of one passkey alone, as Flyby's apps make them, and to no account that is locked. What the hub holds for this address itself is paid all the same,
   * as it can go nowhere else. A contract's address gets it also before the contract is there. One that starts with G has to be open, or due 1 XLM
   * or more in one part, which opens it: less waits in the hub until then. One that needs a memo gets neither, as an exchange could not tell whose it is: what
   * the hub holds for it waits until its owner takes the entry `config.memo_required` away. Whose passkey it is can't be told here. */
  to: string;
  /** Pays Stellar's fees. */
  payer: Keypair | StellarSigner;
}

export interface Leaving {
  /** Nothing can be had before this ledger of Stellar, and seconds until then: call again then. */
  waitFor?: { ledger: number; seconds: number };
  paid: { token: string; amount: bigint }[];
  /** What could not be paid, and why. The rest was paid all the same, and calling again tries these once more. With `waitFor` it's what couldn't be now,
   * as there's time to change that: a missing or frozen trustline, or too little to open the account. It keeps nobody from the rest, and is empty if Stellar doesn't say.
   * `kind` is there if it's the account that can't take it. A token can be there twice: for the user's own money, which another account can have, and for
   * what the hub holds for this address alone. */
  failed: { token: string; why: string; kind?: Trouble }[];
}

/** Why money that could go anywhere must not go there, also if Stellar can't say. */
async function whyNotOwn(network: StellarNetwork, to: string) {
  try {
    if (await isLocked(network, to)) return new Error("This account is locked: no key can move money out of it any more. Use another one");
    if (StrKey.isValidContract(to) && !(await passkeyOf(network, to))) return new Error("There is no account at this address on Stellar yet. Use another one");
  } catch (e) {
    return e instanceof NotOnePasskeys ? e : new Error("Stellar did not say who can spend from this address, so nothing that could go elsewhere goes there. Try again", { cause: e });
  }
}

const FROZEN = "The issuer has frozen it in that account or hasn't allowed the account yet, and it can't be paid until the issuer changes that";
/** Of what can go to no other account. */
const KEPT = "What the hub holds for it waits there until then";
/** What would be due to an account that can't take it as it is now. */
async function notYet(session: Left, { seed, to }: Pick<LeaveOptions, "seed" | "to">): Promise<Leaving["failed"]> {
  if (!StrKey.isValidEd25519PublicKey(to)) return [];
  const { network, tokens } = session;
  const parts = await Promise.all([...(seed ? [{ seed }] : []), { to }].map((whose) => dueTo(session, whose)));
  const all = await Promise.all(tokens.map(async (token, i): Promise<Leaving["failed"] | undefined> => {
    const most = parts.reduce((most, part) => (part[i]!.amount > most ? part[i]!.amount : most), 0n);
    if (!most) return;
    // The player's own can go elsewhere, so it is told apart, as after the closing.
    const refused = (kind: Trouble, why: string) => parts.flatMap((part, n) => (part[i]!.amount ? [{ token, kind, why: seed && !n ? why : `${why}. ${KEPT}` }] : []));
    const kind = await trustlineTrouble(network, token, to);
    if (kind === "missing") return refused(kind, "The account has no trustline for it yet, and can't be paid without one");
    if (kind) return refused(kind, FROZEN);
    if (most >= TOKEN || token !== Asset.native().contractId(network.passphrase)) return;
    const account = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(to).xdrAccountId() }));
    if (!(await openRpc(network).getLedgerEntries(account)).entries.length) return refused("reserve", "There is no account yet, and it takes 1 XLM or more to open it");
  }));
  return all.flatMap((one) => one ?? []);
}

/** A ledger closes every five seconds or so. */
const LEDGER_SECONDS = 5;

/** Leaves a session without its operator, one step at a time: asks the operator for a sign of life, closes it when none came in about
 * a day, and then has the player paid all that is due to them. An operator that is there can't be closed: cash out as usual then. */
export async function leave(session: Left, { seed, to, payer }: LeaveOptions): Promise<Leaving> {
  checkPayee(to);
  const { network, operator, tokens } = session;
  const hub = openHub(network, session.hub, payer);
  if (to === session.hub) throw new Error("The hub cannot give back what is sent to it");
  if (tokens.includes(to)) throw new Error("A token's own contract cannot give back what is sent to it");
  const isHeld = async () => (await dueTo(session, { to })).some(({ amount }) => amount > 0n);
  if (await needsMemo(network, to)) {
    throw new Error(`That address needs a memo, as an exchange's does, which this cannot carry. ${(await isHeld()) ? "What the hub holds for it waits there until its entry config.memo_required is taken away" : "Use an account of your own"}`);
  }
  /** Why nothing of the player's own goes there. What the hub holds for the address can go nowhere else, so it waits for none of this. */
  const someHeld = await isHeld(), refused = seed || !someHeld ? await whyNotOwn(network, to) : undefined;
  if (refused && !someHeld) throw refused;
  const { result: standing } = await hub.standing({ operator });
  if (!standing.closed) {
    let ledger = standing.close_from ?? undefined;
    if (ledger === undefined) {
      const asking = await hub.request_closing({ operator });
      checkHub(asking);
      ledger = (await asking.signAndSend()).result.unwrap();
    }
    const { sequence } = await openRpc(network).getLatestLedger();
    if (sequence < ledger) {
      // They hear it now, and not only after the wait.
      const stays = refused && seed ? (await dueTo(session, { seed })).filter(({ amount }) => amount > 0n) : [];
      const waits = await notYet(session, { seed: refused ? undefined : seed, to }).catch(() => []);
      return { waitFor: { ledger, seconds: (ledger - sequence) * LEDGER_SECONDS }, paid: [], failed: [...stays.map(({ token }) => ({ token, why: refused!.message })), ...waits] };
    }
    const closing = await hub.close({ operator });
    try {
      checkHub(closing);
      (await closing.signAndSend()).result.unwrap();
    } catch (e) {
      // Somebody else may have closed it at the same time.
      if (!(await hub.standing({ operator }).catch(() => undefined))?.result.closed) throw e;
    }
  }
  const [paid, failed]: [Leaving["paid"], Leaving["failed"]] = [[], []];
  const key = seed && keyOf(seed);
  for (const token of tokens) {
    const parts = await Promise.all((key ? [true, false] : [false]).map(async (own) => {
      const player = own ? addressOf(key!) : (standIn(to) as Uint8Array);
      const account = async () => (await hub.account({ operator, token, player })).result;
      return { own, player, account, now: await account().catch((e: unknown) => ({ e })) };
    }));
    // The larger one first, as it may open the account for the other.
    const size = ({ now }: (typeof parts)[number]) => ("e" in now ? 0n : dueOf(now));
    for (const { own, player, account, now } of parts.sort((a, b) => (size(a) < size(b) ? 1 : -1))) {
      let before: bigint | undefined;
      try {
        if ("e" in now) throw now.e;
        if (dueOf(now) <= 0n) continue;
        if (own && refused) throw refused;
        before = now.paid;
        const tx = own
          ? await hub.leave({ operator, token, key: key!.rawPublicKey(), to, signature: key!.sign(leaveMessage(session, token, player, to)) })
          : await hub.leave_to({ operator, token, to });
        await checkTransfer(network, tx, token, dueOf(now));
        paid.push({ token, amount: (await tx.signAndSend()).result.unwrap() });
      } catch (e) {
        // The answer can get lost although the money arrived.
        const got = before === undefined ? 0n : (await account().catch(() => undefined))?.paid ?? before;
        if (before !== undefined && got > before) paid.push({ token, amount: got - before });
        // One that cannot be paid must not hold up the others.
        else {
          const { kind } = Object(e) as { kind?: Trouble }, why = kind === "frozen" ? FROZEN : e instanceof Error ? e.message : String(e);
          failed.push({ token, why: !own && kind ? `${why}. ${KEPT}` : why, ...(kind && { kind }) });
        }
      }
    }
  }
  return { paid, failed };
}
