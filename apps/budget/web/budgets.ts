import { clientOptions, type ContractSigner, openRpc, readOptions, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { Client as Account } from "@flyby/sdk/bindings/stellar/allowance/index.js";
import { Address, Contract, type contract, hash, type Keypair, nativeToScVal, type Operation, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { sendAs } from "../../agree.ts";
import { heldThere } from "../../trust.ts";

/** What contracts/stellar/flyby_allowance.wasm is called on Stellar. */
export const CODE = "12d0260293b73b861bc2550480ff051e1ad13bcaa3c6f12dcf2a40f474d12127";
/** So many of an owner's budgets are asked for at once. */
const PAGE = 50;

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

/** Ends a budget and has what is left sent to its owner. Until its time is up only the owner can, and after that anyone. */
export async function close(net: StellarNetwork, from: Signer, at: string) {
  const tx = await new Account({ ...clientOptions(net, "payer" in from ? from.payer : from), contractId: at }).close();
  return sendAs(tx, from);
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
