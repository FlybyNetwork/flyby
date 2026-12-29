import { clientOptions, type ContractSigner, lateBy, openRpc, readOptions, sendSurely, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, Contract, type contract, hash, type Keypair, nativeToScVal, Operation, type rpc, SorobanDataBuilder, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { sendAs } from "../../agree.ts";
import { heldThere } from "../../trust.ts";

/** What contracts/stellar/flyby_allowance.wasm is called on Stellar. */
export const CODE = "12d0260293b73b861bc2550480ff051e1ad13bcaa3c6f12dcf2a40f474d12127";
const DAY_LEDGERS = 17_280;
/** So many of an owner's budgets are asked for at once. */
const PAGE = 50;

/** The most shops that one budget can pay, as the contract says. */
export const MOST_SHOPS = 20;

export type Signer = Keypair | StellarSigner | ContractSigner;

export interface Terms {
  /** The program's address on Stellar. */
  agent: string;
  token: string;
  /** The only ones that it can pay. */
  to: string[];
  perMinute: bigint;
  /** In seconds. */
  time: number;
  total: bigint;
}

function saltOf(n: number) {
  const salt = new Uint8Array(32);
  new DataView(salt.buffer).setUint32(28, n);
  return salt;
}

/** Where an owner's budget number `n` is on Stellar. It follows from the owner's address alone, so nobody has to remember it. */
export function placeOf({ passphrase }: Pick<StellarNetwork, "passphrase">, owner: string, n: number) {
  const contractIdPreimage = xdr.ContractIdPreimage.contractIdPreimageFromAddress(
    new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(owner).toScAddress(), salt: saltOf(n) }),
  );
  return StrKey.encodeContract(hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({ networkId: hash(passphrase), contractIdPreimage })).toXdr()));
}

/** All budgets that an owner ever opened, the oldest first, and the number for the next one. */
export async function budgetsOf(net: StellarNetwork, owner: string, server: Pick<rpc.Server, "getLedgerEntries"> = openRpc(net)) {
  const all: string[] = [];
  let next = 0;
  for (let from = 0; ; from += PAGE) {
    const places = Array.from({ length: PAGE }, (_, i) => placeOf(net, owner, from + i));
    const { entries } = await server.getLedgerEntries(...places.map((at) => new Contract(at).getFootprint()));
    const found = new Set(entries.map(({ key }) => Address.fromScAddress((key as xdr.LedgerKey & { contractData: xdr.LedgerKeyContractData }).contractData.contract).toString()));
    places.forEach((at, i) => {
      if (!found.has(at)) return;
      all.push(at);
      next = from + i + 1;
    });
    if (next < from + PAGE) return { all, next };
  }
}

/** A budget as it stands, with what is in it. */
export async function look(net: StellarNetwork, at: string) {
  const { result } = await new Account({ ...readOptions(net), contractId: at }).allowance();
  return { ...result, agent: StrKey.encodeEd25519PublicKey(result.agent), left: await heldThere(net, at, result.token) };
}

/** Puts `total` of the owner's money in budget number `n`, and returns its address. One transaction, which the owner signs. If its
 * answer is lost, the same number can't be opened twice. */
export async function open(net: StellarNetwork, owner: string, from: Signer, n: number, { agent, token, to, perMinute, time, total }: Terms) {
  const at = placeOf(net, owner, n);
  const tx = await Account.deploy(
    { owner, agent: StrKey.decodeEd25519PublicKey(agent), token, to, per_minute: perMinute, time: BigInt(time), total },
    { ...clientOptions(net, "payer" in from ? from.payer : from), wasmHash: CODE, salt: saltOf(n), address: owner },
  );
  await sendAs(tx, from, () => checkOpening(tx, at, owner, token, total));
  return at;
}

/** Has Stellar keep a budget's money at hand until its time is up, which `payer` pays for. The token renews it for 30 days at each
 * payment once a day of those is over, and who sends the payment pays for that: after a few quiet days it would be more than shops
 * take on. Nobody has to agree to this, so any account can do it at any time. */
export async function keepReady(net: StellarNetwork, payer: Keypair, at: string, { token, ends }: { token: string; ends: bigint }, server = openRpc(net)) {
  const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(token).toScAddress(), key: nativeToScVal(["Balance", at], { type: ["symbol", "address"] }), durability: xdr.ContractDataDurability.persistent,
  }));
  const { entries: [entry], latestLedger } = await server.getLedgerEntries(key);
  const { closeTime } = await server.getLatestLedger();
  const seconds = Number(ends) - Number(closeTime);
  if (!entry) throw new Error("Stellar's server doesn't have the budget's money yet");
  // A ledger takes about five seconds, and counts as four to be sure.
  const least = Math.ceil(seconds / 4) + 29 * DAY_LEDGERS;
  if (entry.liveUntilLedgerSeq! - latestLedger >= least) return;
  let kept: string | undefined;
  await sendSurely(net, async () => {
    const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), { fee: "100000", networkPassphrase: net.passphrase })
      .addOperation(Operation.extendFootprintTtl({ extendTo: least + DAY_LEDGERS }))
      .setSorobanData(new SorobanDataBuilder().setReadOnly([key]).build())
      .setTimeout(60 + (await lateBy(server)))
      .build();
    const ready = await server.prepareTransaction(tx);
    ready.sign(payer);
    return ready;
  }, { get: () => kept, set: (tx) => void (kept = tx) }, server);
}

/** Ends a budget and has what is left sent to its owner. Until its time is up only the owner can, and after that anyone. */
export async function close(net: StellarNetwork, from: Signer, at: string) {
  const tx = await new Account({ ...clientOptions(net, "payer" in from ? from.payer : from), contractId: at }).close();
  // Once its time is up nobody has to agree, and a passkey can't sign for nothing.
  return sendAs(tx, "payer" in from && !tx.needsNonInvokerSigningBy().includes(from.address) ? from.payer : from);
}

/** Throws if signing would allow more than this budget and its money. What there is to allow comes from Stellar's server. */
export function checkOpening({ built }: contract.AssembledTransaction<unknown>, at: string, owner: string, token: string, total: bigint) {
  const { func, auth = [] } = built!.operations[0] as Operation.InvokeHostFunction;
  const transfer = [owner, at].map((address) => Address.fromString(address).toScVal()).concat(nativeToScVal(total, { type: "i128" }));
  const isCall = ({ function: asked }: xdr.SorobanAuthorizedInvocation, contract: string, name: string) =>
    asked.type === "sorobanAuthorizedFunctionTypeContractFn" && asked.contractFn.functionName.toString() === name
    && Address.fromScAddress(asked.contractFn.contractAddress).toString() === contract;
  const only = (from: xdr.SorobanAuthorizedInvocation, is: (one: xdr.SorobanAuthorizedInvocation) => boolean) => from.subInvocations.length <= 1 && from.subInvocations.every(is);
  const fits = func.type === "hostFunctionTypeCreateContractV2" && auth.length <= 1 && auth.every(({ rootInvocation: root }) =>
    root.function.type === "sorobanAuthorizedFunctionTypeCreateContractV2HostFn"
    && root.function.createContractV2HostFn.toXdr("base64") === func.createContractV2.toXdr("base64")
    && only(root, (made) => isCall(made, at, "__constructor") && only(made, (paid) =>
      isCall(paid, token, "transfer") && !paid.subInvocations.length
      && (paid.function as Extract<typeof paid.function, { type: "sorobanAuthorizedFunctionTypeContractFn" }>).contractFn.args.map((arg) => arg.toXdr("base64")).join() === transfer.map((arg) => arg.toXdr("base64")).join())));
  if (!fits) throw new Error("Stellar's server asks for more than this budget, so nothing was signed");
}
