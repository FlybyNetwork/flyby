// Follows /docs/from-soroban/ word for word in a copy of the repository, under another name as our offer is there. sdk/create.check.ts does it in a
// project of its own.
// Usage: npm run check:soroban [-- --keep]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { followSoroban, repositoryCopy } from "../copy.ts";

const { copy, run, done } = repositoryCopy("from-soroban");
await followSoroban(copy, "sale", run);
// Or it would put our offer on Stellar.
assert.doesNotMatch(readFileSync(join(copy, "apps/sale/deploy.ts"), "utf8"), /offer(\.rv32a|\/|")/);
done();
console.log("The guide works as written.");
