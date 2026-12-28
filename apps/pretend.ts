import { afterEach, mock } from "node:test";
import { addressOf, type ContractSigner, type Flyby, type Kept, type StellarSigner, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { type Keypair, rpc } from "@stellar/stellar-sdk";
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
export const localStorage = new Store();
Object.assign(globalThis, { localStorage });

export const signer = (account: string) => ({
  address: account,
  signTransaction: async () => ({ signedTxXdr: "" }),
});

/** A session where a deposit arrives at once, and what was asked of it. */
export function session(entry = { balance: 10_000n * TOKEN, numSubEntries: 0 }) {
  const asked = { deposits: [] as string[], exits: [] as string[], funded: [] as (string | undefined)[] };
  const balances: Record<string, bigint> = { [toBase58(address(8))]: 0n, [toBase58(address(9))]: 0n };
  let fail: Error | undefined;
  let blockHeight = 0n;
  mock.method(rpc.Server.prototype, "getAccount", async () => ({}));
  mock.method(rpc.Server.prototype, "getAccountEntry", async () => entry);
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 10n ** 20n }));
  const flyby = {
    client: { getBalance: async () => ({ rawBalance: 0n }), getEvents: async () => ({ events: [], nextCursor: null }), getChainTip: async () => ({ blockHeight: blockHeight++ }) },
    status: {
      hub: "hub", operator: 1, blockMs: 10, port: toBase58(address(6)), network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" },
      tokens: [
        { symbol: "XLM", engine: toBase58(address(8)), stellar: "XLM" },
        { symbol: "TESTUSD", engine: toBase58(address(9)), stellar: "TESTUSD" },
      ],
    },
    hasRoom: async () => {},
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
  return { flyby, asked, balances, failing: (e?: Error) => (fail = e) };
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
