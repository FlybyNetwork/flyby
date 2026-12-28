// Checks one bet against Stellar: the prices of its five seconds, the hash of them, and the transaction that has it.
// Usage: node keeper/check.ts <column> <row> [btc or xlm] [gateway] [address of the market on the session]
// Column and row are in the address of the page that a result in the board's History opens.

import { readFileSync } from "node:fs";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { PAIRS } from "../src/market.ts";
import { check } from "../src/proof.ts";
import { Tapline } from "../src/tapline.ts";
import { homeOf } from "../src/totals.ts";

const [column, row, board = "btc", gateway = "http://127.0.0.1:8787", market] = process.argv.slice(2);
if (!column || !row || !(board in PAIRS)) throw new Error("Usage: node keeper/check.ts <column> <row> [btc or xlm] [gateway] [market]");
const pair = PAIRS[board as keyof typeof PAIRS];
const flyby = await openFlyby(gateway, { background: true });
const app = engineAddress(market ?? JSON.parse(readFileSync(new URL(`../public/${pair.file}`, import.meta.url), "utf8")).app);
const home = await homeOf(flyby, app);
if (!home) throw new Error("This market has no contract on Stellar");
const { row: height, feed } = (await Tapline.v0_1.config.view({ client: flyby.client, address: app, args: undefined })).value;
const { bars, end, commits, isWhole, isSoon } = await check(flyby, { feed, home, height }, { column: Number(column), row: Number(row) });

const price = (units: bigint) => (Number(units) / 1e8).toFixed(pair.digits);
console.log(`The square: $${price(BigInt(row) * height)} up to $${price((BigInt(row) + 1n) * height)}`);
for (const { second, low, high } of bars) console.log(new Date(second * 1000).toISOString(), high ? `$${price(low)} to $${price(high)}` : "no price");
if (!end) throw new Error("The session doesn't have the prices of all five seconds, so there is nothing to compare. It keeps them for a week, and a new session starts without them");
console.log(`By these prices it ${{ won: "was touched", lost: "was missed", back: "is returned, as most prices are missing" }[end]}.`);
for (const { tx, ledger, from, until, hash, isSame, isOld } of commits) {
  console.log(`\nTransaction ${tx}, ledger ${ledger}\n  has the hash of ${until - from} seconds from ${new Date(from * 1000).toISOString()}: ${hash}\n  ${isOld ? "It is too old to check: the session no longer has all of its prices." : isSame ? "The session's prices give the same one." : "THE SESSION'S PRICES GIVE ANOTHER ONE."}`);
}
if (!isWhole) console.log(isSoon ? "Not all of these seconds are on Stellar yet. Try again in a minute or two." : "Stellar has no hash of all these seconds that this could find.");
process.exit(isWhole && commits.every(({ isSame }) => isSame) ? 0 : 1);
