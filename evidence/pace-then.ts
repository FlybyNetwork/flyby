// How many blocks a session made between two moments that are over, by the times its own blocks have.
// Usage: node evidence/pace-then.ts <session> <from> <until>, as in 2026-12-29T00:10:00Z
import { openFlyby } from "@flyby/sdk";

const end = (why: string): never => {
  console.error(why);
  process.exit(1);
};

const [session, ...asked] = process.argv.slice(2);
const [from, until] = asked.map((moment) => Date.parse(moment)) as [number, number];
if (!session || asked.length !== 2 || !(until - from >= 60_000)) end("Usage: node evidence/pace-then.ts <session> <from> <until>, two times as in 2026-12-29T00:10:00Z, the second at least a minute later");

const { client } = await openFlyby(session!, { background: true });
const time = async (blockHeight: bigint) => Number((await client.getBlockByHeight({ blockHeight }))!.blockTimepoint / 1_000_000n);
const newest = BigInt((await client.getChainTip()).blockHeight);
// Block 1 has no real time yet.
const [start, now] = [await time(2n), await time(newest)];
const say = (moment: number) => new Date(moment).toISOString();
if (from < start || until > now) end(`This session has blocks from ${say(start)} to ${say(now)} only, so it can't tell`);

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

const [first, last] = [await firstAt(from), await firstAt(until)];
const pace = (Number(last - first) * 1000) / (until - from);
console.log(`block ${first} at ${say(await time(first))}`);
console.log(`block ${last} at ${say(await time(last))}`);
console.log(`${pace.toFixed(1)} blocks a second, one every ${(1000 / pace).toFixed(1)} ms`);
process.exit(0);
