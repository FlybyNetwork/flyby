import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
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
const { bid, show } = Auction.v0_1;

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
  assert.equal(await bidder.sell(signer(seller.publicKey()), "A postcard", 20_000), 7n);
  assert.equal(opened.at(-1)!.seller, seller.publicKey());
  count = 60n;
  assert.equal((await bidder.lots()).lots.at(-1)!.id, 7n);
});

test("a bid is not sent to be shown while the session still takes bids, whatever the page's clock says", async () => {
  const { flyby } = session();
  let now = 9_999n;
  Object.assign(flyby.client, {
    getChainTip: async () => ({ blockHeight: 5n }),
    getBlockByHeight: async ({ blockHeight }: { blockHeight: bigint }) => blockHeight === 4n && { blockTimepoint: now },
  });
  const bidder = new Bidder(flyby, { home, app });
  const sent: { seal: unknown }[] = [];
  for (const method of [bid, show]) mock.method(method, "invocation", (_app: unknown, _gas: unknown, args: unknown) => args);
  mock.method(bidder, "call" as never, async (args: { seal: unknown }) => void sent.push(args));
  mock.method(bidder, "look", async () => ({ sale: { shows: 10_000n }, bid: undefined }));
  await bidder.bid({ id: 0n, auction: 4n }, 5n, 10_000_000n);
  const { seal } = sent[0]!;
  mock.method(bidder, "look", async () => ({ sale: { shows: 10_000n }, bid: { seal } }));
  await assert.rejects(bidder.show(4n), /still takes bids/);
  assert.equal(sent.length, 1);
  now = 10_000n;
  await bidder.show(4n);
  assert.equal(sent.length, 2);
});

test("the bids of others come without an amount until they are shown", async () => {
  const { flyby } = session();
  const event = (bidder: number, more: object) => ({ fields: { bidder: address(bidder), ...more } });
  // The newest first.
  const sealed = [event(2, { deposit: 45n }), event(6, { deposit: 20n }), event(5, { deposit: 50n })];
  const shown = [event(5, { amount: 31n })];
  Object.assign(flyby.client, { getContractEvents: async ({ event }: { event: unknown }) => ({ events: event === auction.v0_1.BidEvent ? sealed : shown }) });
  const who = (bidder: number) => toBase58(address(bidder));
  assert.deepEqual(await new Bidder(flyby, { home, app }).bids(4n), [
    { address: who(5), name: undefined, isMine: false, deposit: 50n, amount: 31n },
    { address: who(6), name: undefined, isMine: false, deposit: 20n, amount: undefined },
    { address: who(2), name: "You", isMine: true, deposit: 45n, amount: undefined },
  ]);
  assert.equal((await new Bidder(flyby, { home, app }).bids(4n, [who(6)]))[1]!.name?.replace("\u00ad", ""), "Computer");
});

test("nothing is approved if Stellar's server asks for more than the sale", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  asks = [{}, {}];
  const [before, sold] = [signed, opened.length];
  await assert.rejects(bidder.sell(signer(seller.publicKey()), "A postcard", 20_000), /nothing was signed/);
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
  await another.bid({ id: 9n, auction: 4n }, 6n, 10_000_000n);
  assert.equal(localStorage.getItem(bids + first), '[{"amount":"5","salt":[]}]');
  assert.equal(JSON.parse(localStorage.getItem(`${bids}-${toBase58(address(5))}`)!).length, 1);
  assert.equal(localStorage.getItem(`${lots}-${toBase58(address(5))}`), '["9"]');
  assert.equal(localStorage.getItem(lots + first), '["2","3"]');
});
