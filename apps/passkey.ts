import { Asset, Keypair, Operation, type Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { type ContractSigner, friendbot, lateBy, openRpc, sendOnce, type StellarNetwork } from "@flyby/sdk";
import { WalletError } from "./wallet.ts";

/** Both are on the test network: an account's code, and the contract that checks a passkey's signature. */
const ACCOUNT_CODE = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const VERIFIER = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

async function ask<T>(question: Promise<T>) {
  try {
    return await question;
  } catch (e) {
    const { name, cause } = e as { name?: string; cause?: { name?: string } };
    if ([name, cause?.name].includes("NotAllowedError")) throw new WalletError(String(e));
    throw e;
  }
}

/** A test account on Stellar that only the player's passkey can spend from, holding at
 * least `enough`. Made on first use; the browser remembers which one it is. */
export async function passkey(net: StellarNetwork, name: string, enough: bigint): Promise<ContractSigner> {
  const { IndexedDBStorage, SmartAccountKit } = await import("smart-account-kit");
  const storage = new IndexedDBStorage();
  const kit = new SmartAccountKit({
    rpcUrl: net.rpcUrl,
    networkPassphrase: net.passphrase,
    accountWasmHash: ACCOUNT_CODE,
    webauthnVerifierAddress: VERIFIER,
    storage,
    rpName: name,
    // About two minutes, so an approval is void once its deposit can no longer land.
    signatureExpirationLedgers: 24,
  });
  const server = openRpc(net);
  const payer = Keypair.random();
  const paid = friendbot(net, payer.publicKey());
  paid.catch(() => {});

  let [saved] = (await storage.getAll()).sort((a, b) => b.createdAt - a.createdAt);
  // The test network starts over every few months, and its accounts are gone then.
  if (saved?.creationLedger && !(await exists(saved.contractId))) {
    await storage.delete(saved.credentialId);
    saved = undefined;
  }
  let fresh: Awaited<ReturnType<typeof kit.createWallet>> | undefined;
  if (!saved) fresh = await ask(kit.createWallet(name, `${name} test account`, { autoSubmit: false }));
  const { credentialId, contractId } = saved ?? fresh!;

  async function exists(contractId: string) {
    try {
      return await server.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
    } catch (e) {
      if ((e as { code?: number }).code !== 404) throw e;
    }
  }
  const fund = async () => {
    const { balanceEntry } = await server.getSACBalance(contractId, Asset.native(), net.passphrase);
    if (BigInt(balanceEntry?.amount ?? 0) < enough) await friendbot(net, contractId);
  };
  const create = async () => {
    if (saved?.creationLedger) return;
    const place = `passkey-account-${contractId}`;
    const kept = {
      get: () => localStorage.getItem(place),
      set: (tx?: string) => (tx ? localStorage.setItem(place, tx) : localStorage.removeItem(place)),
    };
    const sign = async () => {
      const { relayerPayload } = fresh ?? (await kit.credentials.deploy(credentialId));
      await paid;
      return deployment(relayerPayload!);
    };
    const hash = await sendOnce(net, sign, kept);
    const landed = await server.getTransaction(hash);
    if (landed.status !== "SUCCESS") throw new Error(`Stellar does not show the transaction ${hash} yet`);
    // The kit checks the account against the transaction that made it.
    await storage.update(credentialId, {
      creationTransactionHash: hash, creationLedger: landed.ledger, deploymentStatus: "deployed",
    });
    kept.set();
  };
  async function deployment({ func, auth }: { func: string; auth: string[] }): Promise<Transaction> {
    const operation = Operation.invokeHostFunction({
      func: xdr.HostFunction.fromXdr(func, "base64"),
      auth: auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, "base64")),
    });
    const plain = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
      fee: "100000",
      networkPassphrase: net.passphrase,
    });
    const tx = await server.prepareTransaction(plain.addOperation(operation).setTimeout(60 + (await lateBy(server))).build());
    tx.sign(payer);
    return tx;
  }
  await Promise.all([create(), fund(), paid]);
  await ask(kit.connectWallet({ credentialId, contractId }));
  return { address: contractId, payer, approve: (tx) => ask(kit.sign(tx)) };
}
