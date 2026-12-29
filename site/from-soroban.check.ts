// Follows /docs/from-soroban/ word for word in a copy of the repository without our offer: runs its commands, puts every sample and file
// where the page says, then builds, tests and typechecks it. The contract has to come out as the one in apps/offer. Takes the original from GitHub.
// Usage: npm run check:soroban [-- --keep]
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { put, repositoryCopy } from "../copy.ts";
import { snippets } from "./src/snippets.ts";

const root = join(import.meta.dirname, "..");
const { copy, run, done } = repositoryCopy("from-soroban");
const page = readFileSync(join(root, "site/docs/from-soroban/index.html"), "utf8");
for (const ours of ["apps/offer", "contracts/engine/offer.rv32a", "contracts/stellar/flyby_offer.wasm", "sdk/src/bindings/stellar/offer"]) rmSync(join(copy, ours), { recursive: true });

for (const sample of snippets(page)) {
  if (sample.name === "In your project") run("sh", ["-ec", sample.code]);
  if (sample.name === "In the folder stellar") run("sh", ["-ec", sample.code], join(copy, "stellar"));
  // The others are quotes from files that the page has the reader take whole.
  if (sample.src?.startsWith("apps/offer/stellar/")) put(copy, sample);
}
// Our copy says where it is from, and blank lines are the reader's.
const contract = (at: string) => readFileSync(join(at, "apps/offer/stellar/src/lib.rs"), "utf8").replace(/^[^]*?(?=\/\/! This contract implements)/, "").replace(/\n\s*\n/g, "\n");
assert.equal(contract(copy), contract(root));

for (const [, file] of page.matchAll(/<a data-file="([^"]+)"/g)) {
  mkdirSync(join(copy, dirname(file!)), { recursive: true });
  cpSync(join(root, file!), join(copy, file!));
}
run("npm", ["run", "contracts", "--", "offer"]);
run("npm", ["run", "check"]);
run("cargo", ["test", "-q", "-p", "offer"], join(copy, "engine"));
run("cargo", ["test", "-q", "-p", "flyby-offer"], join(copy, "stellar"));
run("npx", ["vite", "build", "--logLevel", "warn"], join(copy, "apps/offer"));
done();
console.log("The guide works as written.");
