// The way out of a session whose operator has gone silent. `stellar/hub` has the rules.

import { Address, hash, Keypair, scvSortedMap, xdr } from "@stellar/stellar-sdk";
import { engineAddress } from "./flyby.ts";
import { playerOf } from "./keys.ts";
import { checkHub, needsMemo, openHub, openRpc, type StellarNetwork, type StellarSigner } from "./stellar.ts";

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
const addressOf = (key: Keypair) => engineAddress(playerOf(key.rawPublicKey())) as Uint8Array as Buffer;

const dueOf = ({ deposited, result, paid }: { deposited: bigint; result: bigint; paid: bigint }) => deposited + result - paid;

/** What Stellar counts for a player, with the operator or without it: all they put in and won, up to the last results that
 * the operator posted, less what they lost and took out. */
export async function dueTo({ network, hub, operator, tokens }: Left, seed: Uint8Array): Promise<Due[]> {
  const player = addressOf(keyOf(seed));
  const on = openHub(network, hub);
  return Promise.all(tokens.map(async (token) => ({ token, amount: dueOf((await on.account({ operator, token, player })).result) })));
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
  /** Where on Stellar the money goes. It needs a trustline for each token but XLM. */
  to: string;
  /** Pays Stellar's fees. */
  payer: Keypair | StellarSigner;
}

export interface Leaving {
  /** Nothing can be had before this ledger of Stellar, and seconds until then: call again then. */
  waitFor?: { ledger: number; seconds: number };
  paid: { token: string; amount: bigint }[];
  /** What could not be paid, and why. The rest was paid all the same, and calling again tries these once more. */
  failed: { token: string; why: string }[];
}

/** A ledger closes every five seconds or so. */
const LEDGER_SECONDS = 5;

/** Leaves a session without its operator, one step at a time: asks the operator for a sign of life, closes it when none came in about
 * a day, and then has the player paid all that is due to them. An operator that is there can't be closed: cash out as usual then. */
export async function leave(session: Left, { seed, to, payer }: LeaveOptions): Promise<Leaving> {
  const { network, operator, tokens } = session;
  const hub = openHub(network, session.hub, payer);
  if (to === session.hub) throw new Error("The hub cannot give back what is sent to it");
  if (await needsMemo(network, to)) throw new Error("That address needs a memo, as an exchange's does, which this cannot carry. Use an account of your own");
  const { result: standing } = await hub.standing({ operator });
  if (!standing.closed) {
    let ledger = standing.close_from ?? undefined;
    if (ledger === undefined) {
      const asking = await hub.request_closing({ operator });
      checkHub(asking);
      ledger = (await asking.signAndSend()).result.unwrap();
    }
    const { sequence } = await openRpc(network).getLatestLedger();
    if (sequence < ledger) return { waitFor: { ledger, seconds: (ledger - sequence) * LEDGER_SECONDS }, paid: [], failed: [] };
    const closing = await hub.close({ operator });
    checkHub(closing);
    (await closing.signAndSend()).result.unwrap();
  }
  const [paid, failed]: [Leaving["paid"], Leaving["failed"]] = [[], []];
  const key = seed && keyOf(seed);
  for (const token of tokens) {
    for (const own of key ? [true, false] : [false]) {
      try {
        const tx = own
          ? await hub.leave({ operator, token, key: key!.rawPublicKey(), to, signature: key!.sign(leaveMessage(session, token, addressOf(key!), to)) })
          : await hub.leave_to({ operator, token, to });
        checkHub(tx);
        paid.push({ token, amount: (await tx.signAndSend()).result.unwrap() });
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        // One that cannot be paid must not hold up the others.
        if (why !== "The hub refused: NothingDue") failed.push({ token, why });
      }
    }
  }
  return { paid, failed };
}
