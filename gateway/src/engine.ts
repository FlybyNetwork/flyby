import { readFileSync } from "node:fs";
import {
  type ContractAddress,
  createPubkeyAccount,
  createThruputClient,
  createWalletClient,
  type Ed25519Signer,
  gasAmount,
  type Invocation,
  localnet,
  prepareContractDeployment,
  UnsupportedRpcValue,
  type WaitForTransactionReceiptOptions,
} from "@thruputchain/client";
import { ERC20 } from "@thruputchain/client/contracts";
import { NATIVE_TOKEN_ADDRESS } from "@thruputchain/protocol";

const ARTIFACTS = new URL("../../engine/target/thruput/", import.meta.url);
const CALL_GAS = 25_000_000n;

/** One native token, which pays for storage on the engine. */
export const TOKEN = 10_000_000n;

export type Client = Awaited<ReturnType<typeof connect>>;
export type Wallet = ReturnType<typeof openWallet>;

export function connect(rpcUrl: string) {
  return createThruputClient({ cluster: localnet({ rpcUrl }) });
}

export function openWallet(client: Client, signer: Ed25519Signer) {
  const account = createPubkeyAccount({ signer, nonce: 0n });
  return createWalletClient({ client, account });
}

export function gas(limit = CALL_GAS) {
  return gasAmount(limit);
}

/** The client keeps polling a dropped transaction until it times out; this gives up at once. */
async function settled<T>(send: (wait: WaitForTransactionReceiptOptions) => Promise<T>) {
  const stop = new AbortController();
  return send({
    pollingIntervalMs: 5,
    timeoutMs: 15_000,
    signal: stop.signal,
    onStatus: (s) => {
      if (!(s instanceof UnsupportedRpcValue) && s.status === "dropped") {
        const why = "name" in s.error ? s.error.name : "unknown";
        stop.abort(new Error(`The engine dropped the transaction: ${why}`));
      }
    },
  });
}

/** Sends one call and waits for it; throws if the contract refuses it. */
export function run(wallet: Wallet, invocation: Invocation) {
  return settled((wait) =>
    wallet.executeAndWait(
      { invocation, gasLimit: gas(2n * CALL_GAS), expiryBlocks: 1000n },
      wait,
    ),
  );
}

/** Deploys a built contract with `fund` native tokens for its storage. */
export async function deploy(
  wallet: Wallet,
  name: string,
  fund: bigint,
  initializer: (address: ContractAddress) => Invocation,
) {
  const deployment = prepareContractDeployment({
    deployer: wallet.account.address,
    contract: readFileSync(new URL(`${name}.rv32a`, ARTIFACTS)),
  });
  const { address } = await settled((wait) =>
    wallet.deployContractAndWait(
      deployment,
      {
        gasLimit: gas(4n * CALL_GAS),
        amount: fund,
        initializer: initializer(deployment.address),
      },
      wait,
    ),
  );
  return address;
}

/** Gives an account native tokens so it can hold storage. */
export function fund(wallet: Wallet, receiver: ContractAddress, amount: bigint) {
  return run(
    wallet,
    ERC20.v0_1.transfer.invocation(NATIVE_TOKEN_ADDRESS, gas(), { receiver, amount }),
  );
}
