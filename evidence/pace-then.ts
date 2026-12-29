// How many blocks a session made between two moments that are over, by the times its own blocks have.
// Usage: node evidence/pace-then.ts <session> <from> <until>, as in 2026-12-29T00:10:00Z
import { openFlyby } from "@flyby/sdk";

const [session, from, until] = process.argv.slice(2);
if (!session || !from || !until) throw new Error("Usage: node evidence/pace-then.ts <session> <from> <until>");
const { client } = await openFlyby(session, { background: true });
const time = async (blockHeight: bigint) => Number((await client.getBlockByHeight({ blockHeight }))!.blockTimepoint / 1_000_000n);
const newest = BigInt((await client.getChainTip()).blockHeight);

/** The first block made at `moment` or after it. */
async function firstAt(moment: number) {
  let [before, after] = [0n, newest];
  while (after - before > 1n) {
    const middle = (before + after) / 2n;
    if ((await time(middle)) < moment) before = middle;
    else after = middle;
  }
  return after;
}

const [first, last] = [await firstAt(Date.parse(from)), await firstAt(Date.parse(until))];
const pace = (Number(last - first) * 1000) / (Date.parse(until) - Date.parse(from));
console.log(`${from} to ${until}, blocks ${first} to ${last}`);
console.log(`${pace.toFixed(1)} blocks a second, one every ${(1000 / pace).toFixed(1)} ms`);
process.exit(0);
