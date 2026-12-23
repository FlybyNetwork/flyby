import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { addressOf, type ContractSigner, type Flyby, type Kept, type StellarSigner } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { TooLittle } from "../../account.ts";
import { XLM } from "./market.ts";
import { Player } from "./player.ts";
import { tapline } from "./tapline.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;

/** As in a browser, what is stored shows as the object's own keys. */
class Store {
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
const localStorage = new Store();
Object.assign(globalThis, { localStorage });

const signer = (account: string) => ({
  address: account,
  signTransaction: async () => ({ signedTxXdr: "" }),
});

/** A session where a deposit arrives at once, and what was asked of it. */
function session(entry = { balance: 10_000n * XLM, numSubEntries: 0 }) {
  const asked = { deposits: [] as string[], exits: [] as string[], funded: [] as (string | undefined)[] };
  let balance = 0n;
  let fail: Error | undefined;
  mock.method(rpc.Server.prototype, "getAccount", async () => ({}));
  mock.method(rpc.Server.prototype, "getAccountEntry", async () => entry);
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 10n ** 20n }));
  const flyby = {
    status: {
      hub: "hub", operator: 1, network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" },
      tokens: [{ engine: toBase58(address(8)), stellar: "XLM" }],
    },
    wallet: () => ({ account: { address: address(2) } }),
    faucet: async (_player: unknown, account?: string) => void asked.funded.push(account),
    balance: async () => balance,
    deposit: async (from: Keypair | StellarSigner | ContractSigner, _token: string, _player: unknown, amount: bigint, kept: Kept) => {
      if (fail) throw fail;
      kept.set("signed");
      asked.deposits.push(addressOf(from));
      balance += amount;
      return "hash";
    },
    withdraw: async (_wallet: unknown, _token: unknown, to: string, amount: bigint) => {
      asked.exits.push(to);
      balance -= amount;
      return { receipt: { blockHeight: 1n } };
    },
  } as unknown as Flyby;
  return { flyby, asked, failing: (e?: Error) => (fail = e) };
}
const none = () => {};
afterEach(() => {
  mock.restoreAll();
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
});

test("a wallet's deposit still on its way comes back to the wallet, even if test money is chosen meanwhile", async () => {
  const { flyby, asked } = session();
  const wallet = Keypair.random().publicKey();
  const player = new Player(flyby, address(1));
  const deposit = flyby.deposit;
  flyby.deposit = async (_from, _token, _to, _amount, kept) => {
    kept!.set("signed");
    throw new Error("Stellar is slow");
  };
  await assert.rejects(player.start(none, none, signer(wallet)));
  flyby.deposit = deposit;
  await player.start(none, none);
  await player.cashOut(player.account);
  assert.deepEqual(asked.exits, [wallet]);
  // That deposit is done with, so the next choice counts.
  await player.balance();
  await player.start(none, none);
  assert.notEqual(player.account, wallet);
});

/** A session after some taps, 20 to a column: all but the last `open` are settled, latest first. */
function played(taps: number, open: number) {
  const made = (kind: "TapEvent" | "SettleEvent", rows: number[], from: number) =>
    rows.map((i, n) => {
      const { topics: wanted } = tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(2) } });
      const data = new CxsWriter();
      data.writeUint64(BigInt(1000 + Math.floor(i / 20)));
      data.writeUint64(BigInt(i));
      data.writeInt128(10n);
      data.writeInt128(30n);
      const event = { topics: [wanted!.topic0![0]!, wanted!.topic1![0]!], data: data.finish() };
      return { event, blockHeight: BigInt(from + n) };
    }).reverse();
  const rows = Array.from({ length: taps }, (_, i) => i);
  const logs = { TapEvent: made("TapEvent", rows, 100), SettleEvent: made("SettleEvent", rows.slice(0, taps - open).reverse(), 230) };
  const topic = (kind: keyof typeof logs) => tapline.v0_1[kind].filter({ addresses: [address(1)], topics: { player: address(2) } }).topics!.topic0![0]!;
  const tapTopic = toBase58(topic("TapEvent") as ContractAddress);
  return {
    status: { hub: "hub", tokens: [{ engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(2) } }),
    client: {
      getEvents: async ({ filters, cursor }: { filters: { topics: { topic0: ContractAddress[] } }[]; cursor?: string }) => {
        const log = logs[toBase58(filters[0]!.topics.topic0[0]!) === tapTopic ? "TapEvent" : "SettleEvent"];
        const from = Number(cursor ?? 0);
        return { events: log.slice(from, from + 50), nextCursor: from + 50 < log.length ? String(from + 50) : null };
      },
    },
  } as unknown as Flyby;
}

for (const taps of [3, 50, 51, 120]) {
  test(`of ${taps} taps, exactly those not settled come back as open`, async () => {
    const [seen, settlements] = await new Player(played(taps, 3), address(1)).history();
    const done = new Set(settlements!.map((e) => e.fields.row));
    const open = [taps - 3, taps - 2, taps - 1].map(BigInt);
    assert.deepEqual(seen!.map((e) => e.fields.row).filter((row) => !done.has(row)), open);
  });
}

test("a balance read after a change is never from before it", async () => {
  const asked: (bigint | undefined)[] = [];
  const flyby = {
    status: { hub: "hub", tokens: [{ engine: toBase58(address(8)) }] },
    wallet: () => ({ account: { address: address(2) } }),
    balance: async (_token: unknown, _player: unknown, since?: bigint) => (asked.push(since), 0n),
  } as unknown as Flyby;
  const player = new Player(flyby, address(1));
  player.changed(9n);
  player.changed(7n);
  await player.balance();
  assert.deepEqual(asked, [9n]);
});

test("a cash-out goes to the account the player last put money in from", async () => {
  const { flyby, asked } = session();
  const [mine, other] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  const player = new Player(flyby, address(1));
  const throwaway = player.account;
  await player.start(none, none, signer(mine));
  const reopened = new Player(flyby, address(1));
  assert.equal(await reopened.cashOut(reopened.account), 100n * XLM);

  // Chosen while the cash-out waits its turn, so too late for that one.
  await player.start(none, none, signer(mine));
  const leaving = player.cashOut(player.account);
  await player.start(none, none, signer(other));
  await leaving;
  await player.start(none, none);
  await player.cashOut(player.account);
  // Only now is no one else's money in play.
  await player.start(none, none);
  await player.cashOut(player.account);
  assert.deepEqual(asked.deposits, [mine, mine, other, throwaway]);
  assert.deepEqual(asked.exits, asked.deposits);
});

test("a wallet's money already in play goes back to the wallet after a start with test money", async () => {
  const { flyby, asked } = session();
  const wallet = Keypair.random().publicKey();
  mock.method(ERC20.v0_1.allowance, "view", async () => ({ value: 0n }));
  flyby.approve = async () => { throw new Error("the page was closed"); };
  await assert.rejects(new Player(flyby, address(1)).start(none, none, signer(wallet)));
  const player = new Player(flyby, address(1));
  await player.balance();
  flyby.approve = async () => ({}) as never;
  await player.start(none, none);
  await player.cashOut(player.account);
  assert.deepEqual(asked, { deposits: [wallet], exits: [wallet], funded: [undefined, undefined] });
});

test("money from a passkey's account goes back there, never to the account that paid the fee", async () => {
  const { flyby, asked } = session();
  mock.method(rpc.Server.prototype, "getAccount", async () => { throw new Error("not found"); });
  const from = { address: `C${"A".repeat(55)}`, payer: Keypair.random(), approve: async () => {} };
  await new Player(flyby, address(1)).start(none, none, from);
  const reopened = new Player(flyby, address(1));
  await reopened.cashOut(reopened.account);
  assert.deepEqual(asked, { deposits: [from.address], exits: [from.address], funded: [undefined] });
});

test("a wallet that refuses leaves nothing behind and can try again", async () => {
  const { flyby, asked, failing } = session();
  const wallet = signer(Keypair.random().publicKey());
  const player = new Player(flyby, address(1));
  failing(new Error("declined"));
  await assert.rejects(player.start(none, none, wallet), /declined/);
  assert(!Object.values(localStorage).includes("signed"));
  failing();
  await player.start(none, none, wallet);
  assert.deepEqual(asked.deposits, [wallet.address]);
});

test("an account that cannot afford the deposit is told before it signs", async () => {
  const wallet = signer(Keypair.random().publicKey());
  // Two trustlines hold back half an XLM each.
  const short = session({ balance: 103n * XLM - 1n, numSubEntries: 2 });
  await assert.rejects(new Player(short.flyby, address(1)).start(none, none, wallet), TooLittle);
  assert.deepEqual(short.asked.deposits, []);
  const enough = session({ balance: 103n * XLM, numSubEntries: 2 });
  await new Player(enough.flyby, address(1)).start(none, none, wallet);
  assert.deepEqual(enough.asked.deposits, [wallet.address]);
});

test("the page's own account is filled up before it cannot pay for a deposit", async () => {
  const { flyby, asked } = session({ balance: 102n * XLM - 1n, numSubEntries: 0 });
  const refilling = mock.method(globalThis, "fetch", async () => {
    throw new Error("asked for a new account");
  });
  await assert.rejects(new Player(flyby, address(1)).start(none, none), /asked for a new account/);
  assert.equal(refilling.mock.callCount(), 1);
  assert.deepEqual(asked.deposits, []);
});

test("a deposit that lands after another account was chosen is not taken for the next one", async () => {
  const { flyby } = session();
  const player = new Player(flyby, address(1));
  const earlier = `tapline-deposit-hub-1-${Keypair.random().publicKey()}`;
  localStorage.setItem(earlier, "signed");
  await player.start(none, none);
  await player.balance();
  assert.equal(localStorage.getItem(earlier), null);
});
