import { afterEach, mock } from "node:test";
import { addressOf, type CallWait, type ContractSigner, type Flyby, fromEngine, type Kept, type StellarSigner, TOKEN } from "@flyby/sdk";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Address, type Keypair, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";

export const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** As in a browser, what is stored shows as the object's own keys. */
export class Store {
  [key: string]: unknown;
  getItem(key: string) {
    return (this[key] as string) ?? null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}
/** Runs it without Node's Buffer, which a browser doesn't have. */
export async function inBrowser<T>(run: () => Promise<T>) {
  const kept = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined as never;
    return await run();
  } finally {
    globalThis.Buffer = kept;
  }
}
export const localStorage = new Store();
Object.assign(globalThis, { localStorage });

/** The notes of an app where the passkey of this account has signed, and Stellar has then said that the account is its alone. */
export function showTheirs(account: string) {
  localStorage.setItem(`passkey-proven-${account}`, "credential.key");
  localStorage.setItem(`passkey-checked-${account}`, `${Date.now()}.key`);
}

export const signer = (account: string) => ({
  address: account,
  signTransaction: async () => ({ signedTxXdr: "" }),
});

/** What each session's gateway says of itself, by where it is asked. */
const gateways = new Map<string, Flyby["status"]>();
const { fetch: real } = globalThis;
globalThis.fetch = async (at, init) => {
  const status = gateways.get(String(at));
  return status ? Response.json(status) : real(at, init);
};
/** From now on another session answers there, as after a new start, and the page still has the old one. */
export const replaced = ({ url, status }: Flyby, by: Partial<Flyby["status"]> = { operator: status.operator + 1000 }) => void gateways.set(`${url}/status`, { ...status, ...by });

/** A session where a deposit arrives at once, and what was asked of it. */
export function session(entry: { balance: bigint; numSubEntries: number; ext?: object } = { balance: 10_000n * TOKEN, numSubEntries: 0 }) {
  const asked = { deposits: [] as string[], exits: [] as string[], funded: [] as (string | undefined)[] };
  const balances: Record<string, bigint> = { [toBase58(address(8))]: 0n, [toBase58(address(9))]: 0n };
  let fail: Error | undefined;
  let blockHeight = 0n;
  mock.method(rpc.Server.prototype, "getAccount", async () => ({}));
  mock.method(rpc.Server.prototype, "getAccountEntry", async () => ({ ext: { type: "v0" }, ...entry }));
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 10n ** 20n }));
  const flyby = {
    url: `http://session-${gateways.size}`,
    client: { getBalance: async () => ({ rawBalance: 0n }), getEvents: async () => ({ events: [], nextCursor: null, latestIndexedBlockHeight: blockHeight }), getChainTip: async () => ({ blockHeight: blockHeight++ }) },
    status: {
      hub: "hub", operator: 1, blockMs: 10, port: toBase58(address(6)), random: toBase58(address(5)), network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" },
      tokens: [
        { symbol: "XLM", engine: toBase58(address(8)), stellar: "XLM" },
        { symbol: "TESTUSD", engine: toBase58(address(9)), stellar: "TESTUSD" },
      ],
    },
    hasRoom: async () => {},
    turn: async () => {},
    wallet: () => ({ account: { address: address(2) } }),
    faucet: async (_player: unknown, account?: string) => void asked.funded.push(account),
    balance: async (token: ContractAddress) => balances[toBase58(token)],
    deposit: async (from: Keypair | StellarSigner | ContractSigner, _token: string, _player: unknown, amount: bigint, kept: Kept) => {
      if (fail) throw fail;
      kept.set("signed");
      asked.deposits.push(addressOf(from));
      balances[toBase58(address(8))]! += amount;
      return "hash";
    },
    withdraw: async (_wallet: unknown, token: ContractAddress, to: string, amount: bigint) => {
      asked.exits.push(to);
      balances[toBase58(token)]! -= amount;
      return { receipt: { blockHeight: 1n } };
    },
  } as unknown as Flyby;
  gateways.set(`${flyby.url}/status`, flyby.status);
  exiting(flyby, async ({ token, to, amount }) => (await flyby.withdraw(undefined as never, token, to, amount)).receipt);
  return { flyby, asked, balances, failing: (e?: Error) => (fail = e) };
}

/** A call that sends money, the hash it was signed with, and the last block it can run in. */
export interface Exits { token: ContractAddress; to: string; amount: bigint; hash: string; until: bigint; player: ContractAddress }
/** The receipts of all that ran, by the hash. */
const ran = new Map<string, object>();
/** Has the session's wallets send money as `send` says, which gives the receipt. For players that are made after this. */
export function exiting(flyby: Flyby, send: (it: Exits) => Promise<object>) {
  type Call = { invocation: Omit<Exits, "hash" | "until" | "player">; blockExpiryHeight: bigint };
  // Once: of two over each other, one would stay behind.
  if (!("mock" in FlybyToken.v0_1.exit.invocation)) mock.method(FlybyToken.v0_1.exit, "invocation", ((token: ContractAddress, _gas: unknown, { to, amount }: { to: Uint8Array; amount: bigint }) => ({ token, to: fromEngine(to as never), amount })) as never);
  const { wallet } = flyby;
  // A test's own comes before it.
  if (!flyby.client.getTransactionReceipt) flyby.client.getTransactionReceipt = (async ({ transactionHash }: { transactionHash: Uint8Array }) => ran.get(toBase58(transactionHash)) ?? null) as never;
  flyby.wallet = ((seed: Uint8Array) => {
    const its = wallet(seed);
    return { ...its, executeAndWait: async ({ invocation, blockExpiryHeight: until }: Call, wait?: CallWait) => {
      const hash = crypto.getRandomValues(new Uint8Array(32));
      await wait?.onSigned?.(hash);
      const receipt = await send({ ...invocation, hash: toBase58(hash), until, player: its.account.address });
      ran.set(toBase58(hash), { ...receipt, execution: { result: "return" } });
      return { receipt };
    } };
  }) as never;
}

afterEach(() => {
  mock.restoreAll();
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
});

/** Has whatever a page asks of its elements, and does nothing. */
export function anything(has: Record<PropertyKey, unknown> = {}): never {
  return new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then") return undefined;
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return () => [1, 2, 3, 4].map(() => anything()).values();
      return (has[key] ??= anything());
    },
    set: (_, key, to) => ((has[key] = to), true),
    apply: () => anything(),
    construct: () => anything(),
  }) as never;
}

/** Stellar's answer about a contract itself: the hash of its code, and what it keeps for all of its records. */
export const instance = (wasm: string, storage: { key: xdr.ScVal; val: xdr.ScVal }[] | null = null) => ({ val: { type: "contractData", contractData: { val: { type: "scvContractInstance", instance: {
  executable: { type: "contractExecutableWasm", wasmHash: { toBytes: () => Buffer.from(wasm, "hex") } }, storage,
} } } } });
const [text, id] = [(word: string) => nativeToScVal(word, { type: "symbol" }), (contract: string) => new Address(contract).toScVal()];
/** Of the single offer's, whose prices are lent through `hub`, or home. */
export const offerLentTo = (hub?: string) =>
  instance("", hub ? [{ key: xdr.ScVal.scvVec([text("Lent")]), val: xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: text("hub"), val: id(hub) })]) }] : null);
/** Of one that was told of a session. */
export const toldOf = (wasm: string, session?: { operator: number; engine_app: Uint8Array }) =>
  instance(wasm, session ? [{ key: xdr.ScVal.scvVec([text("Session")]), val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(session.operator), xdr.ScVal.scvBytes(session.engine_app)]) }] : null);
