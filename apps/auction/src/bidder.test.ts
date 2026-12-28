import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import nacl from "tweetnacl";
import { address, localStorage, session, signer } from "../../pretend.ts";
import { Auction, auction } from "./auction.ts";

/** As the contract: ids count up from nought, and a page is twenty lots at most. */
let count = 0n;
let over: bigint[] = [];
const lot = (id: bigint) => ({ title: `lot ${id}`, over: over.includes(id) });
const answer = <T>(value: T) => ({ result: { unwrap: () => value } });
const seller = Keypair.random();
/** What Stellar's server says that a sale needs approved, and how often somebody approved it. */
let asks: unknown[] = [];
let signed = 0;
const opened: { seller: string }[] = [];
mock.module("@flyby/sdk/bindings/stellar/auction/index.js", {
  namedExports: {
    Client: class {
      lots = async () => ({ result: count });
      open = async (args: { seller: string }) => ({
        built: { operations: [{ func: { type: "hostFunctionTypeInvokeContract" }, auth: asks }], hash: () => Buffer.alloc(32, 3) },
        signed: { signatures: [{ signature: seller.sign(Buffer.alloc(32, 3)) }] },
        sign: async () => void signed++,
        send: async () => (opened.push(args), answer(count)),
      });
      lot = async ({ id }: { id: bigint }) => answer(lot(id));
      page = async ({ from }: { from: bigint }) =>
        answer(Array.from({ length: Math.min(20, Number(count - from)) }, (_, i) => lot(from + BigInt(i))));
    },
  },
});
const { Bidder } = await import("./bidder.ts");
const { copyFor, readCopy } = await import("./seal.ts");
const { bid, open, reader, refund, settle } = Auction.v0_1;
const reads = nacl.box.keyPair();

const home = StrKey.encodeContract(Buffer.alloc(32, 7));
const app = toBase58(address(1));
const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

test("the list has the newest lots, open ones first, and older ones that this browser has to do with", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  const bidOn = (...ids: number[]) => localStorage.setItem(`auction-lots-${home}-${toBase58(address(2))}`, JSON.stringify(ids.map(String)));
  const shown = async (lots: bigint, pages?: number, linked?: bigint) => {
    count = lots;
    const found = await bidder.lots(pages, linked);
    for (const { id, title } of found.lots) assert.equal(title, `lot ${id}`);
    return [found.lots.map(({ id }) => Number(id)), found.more];
  };
  assert.deepEqual(await shown(0n), [[], false]);
  assert.deepEqual(await shown(20n), [down(19, 0), false]);
  assert.deepEqual(await shown(21n), [down(20, 1), true]);
  assert.deepEqual(await shown(21n, 2), [down(20, 0), false]);
  assert.deepEqual(await shown(21n, 1, 0n), [down(20, 0), true]);
  // A link to a lot that is not there yet.
  assert.deepEqual(await shown(21n, 1, 99n), [down(20, 1), true]);
  bidOn(0, 3, 30);
  assert.deepEqual(await shown(45n), [[...down(44, 25), 3, 0], true]);
  over = [44n, 3n];
  assert.deepEqual(await shown(45n), [[...down(43, 25), 0, 44, 3], true]);
  over = [];
});

test("what a player sells stays on their list, and is sold by whoever signed in", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  count = 7n;
  assert.equal(await bidder.sell(signer(seller.publicKey()), "A postcard", 10_000_000n, 20_000), 7n);
  assert.equal(opened.at(-1)!.seller, seller.publicKey());
  count = 60n;
  assert.equal((await bidder.lots()).lots.at(-1)!.id, 7n);
});

test("a page opens its own bid once the session says that bidding is over, and takes back what nobody opened", async (t) => {
  const { flyby } = session();
  let now = 0n;
  const ms = 1_000_000n;
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: 5n }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => blockHeight === 4n && { blockTimepoint: now },
  });
  const bidder = new Bidder(flyby, { home, app });
  const sent: [name: string, args: { seal?: Uint8Array; copy?: Uint8Array; amount?: bigint; salt?: Uint8Array }][] = [];
  for (const [name, method] of Object.entries({ bid, open, refund, settle })) t.mock.method(method, "invocation", (_app: unknown, _gas: unknown, args: unknown) => [name, args]);
  t.mock.method(reader, "view", async () => ({ value: reads.publicKey }));
  t.mock.method(bidder, "call" as never, async (args: typeof sent[0]) => void sent.push(args));
  await bidder.bid({ id: 0n, auction: 4n }, 5n);
  const { seal, copy } = sent.pop()![1];
  assert.equal(readCopy(reads, copy!)!.amount, 5n);
  const sale = { ends: 10_000n * ms, closes: 25_000n * ms, over: false };
  let left: { seal: Uint8Array } | undefined = { seal: seal! };
  t.mock.method(bidder, "look", async () => ({ sale, bid: left }));
  // Everyone can read what is refused, so nothing goes out early.
  now = 9_999n * ms;
  assert.equal(await bidder.tend(4n), 12_000n * ms);
  now = 11_999n * ms;
  await bidder.tend(4n);
  assert.equal(sent.length, 0);
  now = 12_000n * ms;
  assert.ok(await bidder.tend(4n));
  const [name, { amount, salt }] = sent.pop()!;
  assert.deepEqual([name, amount, salt!.length], ["open", 5n, 32]);
  // Its timer stopped.
  now = 31_000n * ms;
  await bidder.tend(4n);
  assert.deepEqual(sent.splice(0).map(([name]) => name), ["settle"]);
  sale.over = true;
  assert.equal(await bidder.tend(4n), undefined);
  assert.deepEqual(sent.splice(0).map(([name]) => name), ["refund"]);
  left = undefined;
  assert.equal(await bidder.tend(4n), undefined);
  assert.equal(sent.length, 0);
});

test("a copy is for its reader alone, and nothing in it can be changed", () => {
  const secret = { amount: (3n << 64n) + 7n, salt: new Uint8Array(32).fill(9) };
  const copy = copyFor(reads.publicKey, secret);
  assert.equal(copy.length, 96);
  assert.deepEqual(readCopy(reads, copy), secret);
  assert.notDeepEqual(copyFor(reads.publicKey, secret), copy);
  assert.equal(readCopy(nacl.box.keyPair(), copy), undefined);
  for (const at of [0, 40, 95]) assert.equal(readCopy(reads, copy.map((byte, i) => (i === at ? byte ^ 1 : byte))), undefined);
  assert.equal(readCopy(reads, new Uint8Array()), undefined);
});

test("the bids of others come without an amount until they are opened, and one that was refused not at all", async () => {
  const { flyby } = session();
  const event = (bidder: number, more: object) => ({ fields: { bidder: address(bidder), ...more } });
  // The newest first. Two were refused, and one of them bid again.
  const events = new Map<unknown, unknown[]>([
    [auction.v0_1.BidEvent, [event(2, { seal: 22 }), event(6, { seal: 6 }), event(5, { seal: 5 }), event(8, { seal: 8 }), event(2, { seal: 2 })]],
    [auction.v0_1.OpenEvent, [event(5, { amount: 31n })]],
    [auction.v0_1.RefuseEvent, [event(8, {}), event(2, {})]],
  ]);
  Object.assign(flyby.client, { getContractEvents: async ({ event }: { event: unknown }) => ({ events: [...events.get(event)!] }) });
  const who = (bidder: number) => toBase58(address(bidder));
  const found = await new Bidder(flyby, { home, app }).bids(4n);
  assert.deepEqual(found.toSorted((a, b) => Number(a.seal) - Number(b.seal)), [
    { address: who(5), name: "", isMine: false, seal: 5, amount: 31n },
    { address: who(6), name: "", isMine: false, seal: 6, amount: undefined },
    { address: who(2), name: "You", isMine: true, seal: 22, amount: undefined },
  ]);
  const named = await new Bidder(flyby, { home, app }).bids(4n, [who(6)]);
  assert.equal(named.find(({ seal }) => Number(seal) === 6)!.name.replace("\u00ad", ""), "Computer");
});

test("nothing is approved if Stellar's server asks for more than the sale", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  asks = [{}, {}];
  const [before, sold] = [signed, opened.length];
  await assert.rejects(bidder.sell(signer(seller.publicKey()), "A postcard", 10_000_000n, 20_000), /nothing was signed/);
  assert.deepEqual([signed, opened.length], [before, sold]);
  asks = [];
});

test("each player has lots and sealed bids of their own, and the first one those from before there was a sign-in", async () => {
  const [lots, bids] = [`auction-lots-${home}`, `auction-bids-${home}-1-4`];
  localStorage.setItem(lots, '["3"]');
  localStorage.setItem(bids, '[{"amount":"5","salt":[]}]');
  localStorage.setItem(`${lots}-${toBase58(address(2))}`, '["2","3"]');
  new Bidder(session().flyby, { home, app });
  assert.equal(localStorage.getItem(bids), null);
  const first = `-${toBase58(address(2))}`;
  assert.equal(localStorage.getItem(bids + first), '[{"amount":"5","salt":[]}]');
  const { flyby } = session();
  const another = new Bidder({ ...flyby, wallet: () => ({ account: { address: address(5) } }) } as never, { home, app });
  mock.method(another, "call" as never, async () => {});
  mock.method(reader, "view", async () => ({ value: undefined }));
  await another.bid({ id: 9n, auction: 4n }, 6n);
  assert.equal(localStorage.getItem(bids + first), '[{"amount":"5","salt":[]}]');
  assert.equal(JSON.parse(localStorage.getItem(`${bids}-${toBase58(address(5))}`)!).length, 1);
  assert.equal(localStorage.getItem(`${lots}-${toBase58(address(5))}`), '["9"]');
  assert.equal(localStorage.getItem(lots + first), '["2","3"]');
});
