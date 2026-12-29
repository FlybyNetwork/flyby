// Money that a player brings from the account that signed in, beside what they have already.

import { type ContractSigner, engineAddress, type Flyby, type Kept, openRpc, type StellarSigner } from "@flyby/sdk";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { type Account, inTurn } from "./account.ts";
import { Told } from "./money.ts";
import type { SignedIn } from "./signin.ts";
import { WalletError } from "./wallet.ts";

type Signer = StellarSigner | ContractSigner;

/** Calls `first` before it has somebody approve anything. */
const after = (first: () => Promise<void>, signer: Signer): Signer => "payer" in signer
  ? { ...signer, approve: (tx) => first().then(() => signer.approve(tx)) }
  : { ...signer, signTransaction: (...tx) => first().then(() => signer.signTransaction(...tx)) };
/** Signs nothing, for what goes on by itself. */
export const silent = (signer: Signer) => after(() => Promise.reject(new WalletError("Nobody was there to approve it")), signer);
/** In place of the account while nothing is to be signed: opening a passkey's takes answers that may not come. */
const absent = ({ address, how }: SignedIn): Signer => {
  const no = async () => { throw new WalletError("Nobody was there to approve it"); };
  return how === "passkey" ? { address, payer: Keypair.random(), approve: no } : { address, signTransaction: no };
};

/** So long a press waits for the deposit of another tab, which the browser may have put to sleep. */
const WAITS_MS = 60_000;

/** What a deposit tells, and what it needs to be a new one. */
export interface Steps {
  /** Gets the account that signed in ready. Without it no new deposit is made. */
  prepare?: () => Promise<void>;
  /** A passkey is asked first whether the account is its own. */
  proves?: () => void;
  /** The account is asked to approve it now. */
  asks?: () => void;
  /** They have approved it. */
  signed?: () => void;
  /** Another tab is at one, and this one waits for that. */
  waits?: () => void;
  sent?: (hash: string) => void;
}

export interface Bringing {
  flyby: Flyby;
  me: Pick<Account, "address" | "changed">;
  who: SignedIn;
  token: string;
  /** Where the one on its way is kept, in this browser. */
  deposit: Kept & { place: string };
  /** How much it is of. One that is kept has to be of the same again. */
  sum(signer: Signer, isNew: boolean): Promise<bigint>;
  /** What to do if one that is kept can't be sent any more. */
  again: string;
  /** Reads their balance: it is kept until that shows it. */
  seen(): Promise<unknown>;
}

/** Brings money. The transaction is kept until the session has it. Without `prepare` it only goes on with the one that is kept, once no
 * other tab is at it, and so it does if another tab is when this is called. Returns whether this tab saw one through. */
export async function bringMore(it: Bringing, { prepare, proves, asks, waits, sent }: Steps = {}, ms?: number): Promise<boolean> {
  const { flyby, me, who, token, deposit } = it;
  const signer = prepare ? await who.signer(proves) : absent(who);
  let [isFree, isDone] = [false, false];
  const work = async () => {
    isFree = true;
    if (!prepare && !deposit.get()) return;
    await prepare?.();
    const sum = await it.sum(signer, !!prepare);
    // It is only signed anew once Stellar can't take the one that is kept any more.
    const onlyThis = {
      get: () => deposit.get(),
      set: (xdr?: string) => deposit.set(xdr),
      anew() { throw new Told(`The deposit you approved wasn't sent in time, so nothing was taken. ${it.again}`); },
    };
    const hash = await flyby.deposit(prepare ? after(async () => asks?.(), signer) : signer, token, me.address, sum, prepare ? deposit : onlyThis);
    sent?.(hash);
    await arrives(flyby, me, hash);
    await it.seen();
    deposit.set();
    isDone = true;
  };
  await (prepare ? inTurn(deposit.place, work, true) : inTurn(deposit.place, work, false, ms)).catch((e) => {
    if (isFree) throw e;
    throw new Told("Your other tab is still adding money, so nothing was sent from this one. Finish it there or close that tab, then try again.", { cause: e });
  });
  if (isFree) return isDone;
  waits?.();
  return bringMore(it, { sent }, WAITS_MS);
}

/** Waits until the session has the deposit that Stellar has in this transaction. */
export async function arrives({ client, status: { network, port } }: Flyby, me: Pick<Account, "changed">, hash: string) {
  const call = { client, address: engineAddress(port), args: undefined };
  let arrival: bigint | undefined;
  for (const end = Date.now() + 90_000; ; await new Promise((done) => setTimeout(done, 300))) {
    // The hub numbers what comes to a session, and the session takes it in that order. A server that is behind does not know it yet.
    const found = arrival === undefined ? await openRpc(network).getTransaction(hash) : undefined;
    if (found?.status === "SUCCESS") arrival = scValToNative(found.returnValue!) as bigint;
    const { value, stateBlockHeight } = await FlybyPort.v0_1.nextArrival.view(call);
    if (arrival !== undefined && value > arrival) return me.changed(stateBlockHeight);
    if (Date.now() > end) throw new Error("The deposit has not arrived");
  }
}
