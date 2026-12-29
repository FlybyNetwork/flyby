// The Stellar accounts that Flyby's apps make for a passkey, and whether one of them is still its passkey's alone.

import { Address, contract, FeeBumpTransaction, hash, nativeToScVal, type rpc, scValToNative, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { openRpc, readOptions, type StellarNetwork } from "./stellar.ts";

/** Both are on the test network: the code of an account, and the contract that checks a passkey's signature. */
export const PASSKEY_ACCOUNT = {
  code: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  verifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
};
/** What the account's code keeps after one rule with one signer and no policy. The numbers of what was removed are not given out again,
 * so it also tells of a rule that is gone but may have let somebody approve a payment. */
const UNTOUCHED = "Count,1,NextId,1,NextSignerId,1";
/** Bytes of a passkey's public key. In a signer the credential follows it. */
const KEY = 65;

/** Said of a contract on Stellar that isn't an account which one passkey alone can sign for. */
export class NotOnePasskeys extends Error {
  constructor(why: string) {
    super(`This contract on Stellar isn't an account that one passkey alone can sign for. ${why}`);
  }
}

export interface AccountPasskey {
  publicKey: Uint8Array;
  credentialId: Uint8Array;
}

/** A contract's address, which follows from who made it and with what salt. */
export function contractAddress(net: StellarNetwork, contractIdPreimage: xdr.ContractIdPreimage) {
  const preimage = new xdr.HashIdPreimageContractId({ networkId: hash(new TextEncoder().encode(net.passphrase)), contractIdPreimage });
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(preimage).toXdr()));
}

/** Whether a transaction does nothing but make this account with the code that ours have. */
function makes(net: StellarNetwork, address: string, envelope: string | xdr.TransactionEnvelope) {
  const sent = TransactionBuilder.fromXdr(envelope, net.passphrase);
  const [operation] = (sent instanceof FeeBumpTransaction ? sent.innerTransaction : sent).operations;
  if (operation?.type !== "invokeHostFunction" || operation.func.type !== "hostFunctionTypeCreateContractV2") return false;
  const { contractIdPreimage, executable } = operation.func.createContractV2;
  return contractAddress(net, contractIdPreimage) === address && executable.type === "contractExecutableWasm" && xdr.encodeBytes(executable.wasmHash.toBytes(), "hex") === PASSKEY_ACCOUNT.code;
}

/** Rule and signer: what the making of an account tells of, and all that one of ours ever does. */
const MADE = 2;

/** The first events of an account, more than `MADE` only if there are more. The ledger of its last change mostly has them. Others can move
 * that on without a change, and Stellar does when it brings an old account back, so then all that Stellar remembers is looked through. */
async function historyOf(server: rpc.Server, address: string, changed: number, oldest: number) {
  const asked = { filters: [{ contractIds: [address] }], limit: MADE + 1 };
  const { events: last } = await server.getEvents({ ...asked, startLedger: changed, endLedger: changed + 1 });
  if (last.length) return last;
  const events: typeof last = [];
  let from: { startLedger: number } | { cursor: string } = { startLedger: oldest };
  for (;;) {
    const page = await server.getEvents({ ...asked, ...from });
    events.push(...page.events);
    // A cursor begins with the ledger that was looked at last.
    if (events.length > MADE || Number(BigInt(page.cursor.split("-")[0]!) >> 32n) >= changed) return events;
    if ("cursor" in from && from.cursor === page.cursor) throw new Error(`Stellar does not tell all about ${address}`);
    from = { cursor: page.cursor };
  }
}

/** Throws if anything but its making ever happened to the account. Another contract could have been there first, let somebody in where our
 * code does not show it, and then taken on our code. Stellar tells of the last seven days or so, and before that nobody knows. */
async function checkOrigin(net: StellarNetwork, address: string, changed: number) {
  const server = openRpc(net);
  // It forgets a ledger every few seconds, also while this asks.
  const oldest = (await server.getHealth()).oldestLedger + 20;
  if (changed <= oldest) return;
  const events = await historyOf(server, address, changed, oldest);
  if (!events.length) return;
  const { txHash } = events[0]!;
  if (events.length !== MADE || events[1]!.txHash !== txHash) throw new NotOnePasskeys("More happened to it than its making");
  const made = await server.getTransaction(txHash);
  if (made.status !== "SUCCESS") {
    if (events[0]!.ledger <= made.oldestLedger) return;
    throw new Error(`Stellar does not have the transaction that made ${address}`);
  }
  if (!makes(net, address, made.envelopeXdr)) throw new NotOnePasskeys("It was not made as ours are");
}

interface Rule { context_type: unknown[]; policies: string[]; signer_ids: number[]; signers: [string, string, Uint8Array][]; valid_until: number | null }

/** The passkey that alone can sign for the account at this address, as Stellar has it. Undefined if nothing is there. Anyone can make the account
 * of a passkey they have seen, with rules of their own, so whatever differs from what our apps make throws `NotOnePasskeys`, and so does any
 * other contract. It can't tell whose passkey it is: only the passkey itself can, by signing. */
export async function passkeyOf(net: StellarNetwork, address: string): Promise<AccountPasskey | undefined> {
  let code: string | undefined;
  let held: { key: xdr.ScVal; val: xdr.ScVal }[] = [];
  let changed = 0;
  try {
    const { val, lastModifiedLedgerSeq } = await openRpc(net).getContractData(address, xdr.ScVal.scvLedgerKeyContractInstance());
    if (!lastModifiedLedgerSeq) throw new Error(`Stellar does not say when ${address} was changed`);
    changed = lastModifiedLedgerSeq;
    const data = val.type === "contractData" ? val.contractData.val : undefined;
    const instance = data?.type === "scvContractInstance" ? data.instance : undefined;
    if (instance?.executable.type === "contractExecutableWasm") code = xdr.encodeBytes(instance.executable.wasmHash.toBytes(), "hex");
    held = instance?.storage ?? [];
  } catch (e) {
    if ((e as { code?: number }).code === 404) return;
    throw e;
  }
  if (code !== PASSKEY_ACCOUNT.code) throw new NotOnePasskeys("It runs other code");
  // Only now, as other code can hold what doesn't read.
  const state = String(held.map(({ key, val }) => [scValToNative(key), scValToNative(val)]));
  if (state !== UNTOUCHED) throw new NotOnePasskeys(`Its rules were changed: ${state}`);
  await checkOrigin(net, address, changed);
  const { result: { context_type, policies, signer_ids, signers, valid_until } } = await contract.AssembledTransaction.build<Rule>({
    ...readOptions(net), contractId: address, method: "get_context_rule", args: [nativeToScVal(0, { type: "u32" })], parseResultXdr: scValToNative,
  });
  const [kind, verifier, signer] = signers[0] ?? [];
  // The first signer that the account ever had, as this is read a moment after the state.
  const isAlone = signers.length === 1 && String(signer_ids) === "0" && kind === "External" && verifier === PASSKEY_ACCOUNT.verifier;
  if (!isAlone || String(context_type) !== "Default" || policies.length || valid_until !== null) throw new NotOnePasskeys("Its rule is not that of one passkey alone");
  const bytes = Uint8Array.from(signer!);
  return { publicKey: bytes.slice(0, KEY), credentialId: bytes.slice(KEY) };
}
