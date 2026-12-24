import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";
import { Auction } from "./auction.ts";

/** As the contract: ids count up from nought, and a page is twenty lots at most. */
let count = 0n;
let over: bigint[] = [];
const lot = (id: bigint) => ({ title: `lot ${id}`, over: over.includes(id) });
const answer = <T>(value: T) => ({ result: { unwrap: () => value } });
mock.module("@flyby/sdk/bindings/stellar/auction/index.js", {
  namedExports: {
    Client: class {
      lots = async () => ({ result: count });
      open = async () => ({ sign: async () => {}, send: async () => answer(count) });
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
  const bidOn = (...ids: number[]) => localStorage.setItem(`auction-lots-${home}`, JSON.stringify(ids.map(String)));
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

test("what this browser sells stays on its list", async () => {
  const bidder = new Bidder(session().flyby, { home, app });
  count = 7n;
  assert.equal(await bidder.sell("A postcard", 20_000), 7n);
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
