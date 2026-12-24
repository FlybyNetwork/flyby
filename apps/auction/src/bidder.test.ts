import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session } from "../../pretend.ts";

/** As the contract: ids count up from nought, and a page is twenty lots at most. */
let count = 0n;
const lot = (id: bigint) => ({ title: `lot ${id}` });
const answer = <T>(value: T) => ({ result: { unwrap: () => value } });
mock.module("@flyby/sdk/bindings/stellar/auction/index.js", {
  namedExports: {
    Client: class {
      lots = async () => ({ result: count });
      lot = async ({ id }: { id: bigint }) => answer(lot(id));
      page = async ({ from }: { from: bigint }) =>
        answer(Array.from({ length: Math.min(20, Number(count - from)) }, (_, i) => lot(from + BigInt(i))));
    },
  },
});
const { Bidder } = await import("./bidder.ts");

test("the list has the newest twenty lots, and older ones only if this browser bid on them", async () => {
  const home = StrKey.encodeContract(Buffer.alloc(32, 7));
  const bidder = new Bidder(session().flyby, { home, app: toBase58(address(1)) });
  const bidOn = (...ids: number[]) => localStorage.setItem(`auction-lots-${home}`, JSON.stringify(ids.map(String)));
  const shown = async (lots: bigint) => {
    count = lots;
    const found = await bidder.lots();
    for (const { id, title } of found) assert.equal(title, `lot ${id}`);
    return found.map(({ id }) => Number(id));
  };
  const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);
  assert.deepEqual(await shown(0n), []);
  assert.deepEqual(await shown(20n), down(19, 0));
  assert.deepEqual(await shown(21n), down(20, 1));
  bidOn(0, 3, 30);
  assert.deepEqual(await shown(45n), [...down(44, 25), 3, 0]);
});
