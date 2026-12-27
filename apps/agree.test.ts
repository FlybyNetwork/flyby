import assert from "node:assert/strict";
import { test } from "node:test";
import { NotTaken, TOKEN } from "@flyby/sdk";
import { Address, type contract, Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import { sendAs } from "./agree.ts";
import { WalletError } from "./wallet.ts";

/** A call that a player's account has to agree to, with what Stellar's server says that this allows beside it. */
function agreed(beside: xdr.SorobanAuthorizedInvocation[], sign: () => Promise<void>) {
  const contractId = StrKey.encodeContract(new Uint8Array(32).fill(3));
  const invoke = (functionName: string, ...args: xdr.ScVal[]) => new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contractId).toScAddress(), functionName, args });
  const rootInvocation = (subInvocations: xdr.SorobanAuthorizedInvocation[]) => new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke("open")), subInvocations,
  });
  const auth = [{ rootInvocation: rootInvocation(beside) }];
  const built = { operations: [{ func: xdr.HostFunction.hostFunctionTypeInvokeContract(invoke("open")), auth }] };
  return { tx: { sign, built, options: { contractId }, simulationData: {} } as unknown as contract.AssembledTransaction<unknown>, invoke };
}

test("a player's account is not asked to agree to a call that would take money along", async () => {
  const from = Keypair.random();
  let isAsked = false;
  const ask = async () => void (isAsked = true);
  const { invoke } = agreed([], ask);
  const [mine, thief] = [from, Keypair.random()].map((key) => Address.fromString(key.publicKey()).toScVal());
  const theft = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke("transfer", mine!, thief!, nativeToScVal(TOKEN, { type: "i128" }))), subInvocations: [],
  });
  await assert.rejects(sendAs(agreed([theft], ask).tx, from), /asks for more/);
  assert.equal(isAsked, false);
});

test("a call that the player did not confirm was not sent", async () => {
  const no = () => Promise.reject(new WalletError("closed"));
  await assert.rejects(sendAs(agreed([], no).tx, Keypair.random()), (e) => e instanceof NotTaken && /did not confirm/.test(e.message));
});
